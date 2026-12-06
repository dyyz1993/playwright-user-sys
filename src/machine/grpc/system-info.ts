import fs from 'fs';
import os from 'os';
import { exec, execFileSync } from 'child_process';
import { promisify } from 'util';
import { logger } from '@shared/utils/logger.js';
import { machineEnv } from '../config.js';

let lastCpuInfo: { idle: number; total: number } | null = null;
/** 上一次算出的宿主机 CPU（两次采样落在同一毫秒、算不出差值时原样返回） */
let lastHostCpuUsage: number | null = null;

/**
 * CPU 读数口径（MACHINE_CPU_USAGE_BASIS）：
 * - own（默认）：只看机器自己的 CPU。容器内（cgroup v2 可读）用容器自身的 CPU%；裸机没有 cgroup 就是宿主机全局
 *   （裸机上宿主机的负载本来就是它自己的）。和别的负载共用宿主机时，别人的负载不会让这台机器被判过载（issue #119）
 * - host：只用宿主机全局 CPU
 * - max：max(容器自身, 宿主机全局)，2026-12 之前的旧行为
 */
export type CpuUsageBasis = 'own' | 'host' | 'max';

const CPU_USAGE_BASES: readonly CpuUsageBasis[] = ['own', 'host', 'max'];

/** 读 MACHINE_CPU_USAGE_BASIS；没配 / 配了不认识的值按 own（启动时已由 schema 校验过，这里只是兜底） */
export function getCpuUsageBasis(): CpuUsageBasis {
  const raw = machineEnv.MACHINE_CPU_USAGE_BASIS;
  return CPU_USAGE_BASES.includes(raw as CpuUsageBasis) ? (raw as CpuUsageBasis) : 'own';
}

/**
 * 一次采样同时给出两个口径，心跳里分别上报：
 * - cpu：过载判定用的读数，口径由 MACHINE_CPU_USAGE_BASIS 决定
 * - hostCpu：宿主机全局 CPU（管理端只用来在实例数相同的机器之间降权，不参与过载判定）
 * 宿主机两次采样必须在同一个函数里取：os.cpus() 差值只有一份状态，分开各取一次第二次的差值是 0
 */
export function getCpuUsages(): { cpu: number; hostCpu: number } {
  const hostCpu = getHostCpuUsage();
  const basis = getCpuUsageBasis();
  if (basis === 'host') {
    return { cpu: hostCpu, hostCpu };
  }
  const containerUsage = sampleContainerCpuUsage();
  const cpu = containerUsage === null ? hostCpu : basis === 'max' ? Math.max(hostCpu, containerUsage) : containerUsage;
  return { cpu, hostCpu };
}

/** 过载判定用的 CPU 使用率（口径见 CpuUsageBasis） */
export function getCpuUsage(): number {
  return getCpuUsages().cpu;
}

/** 宿主机全局 CPU 使用率（os.cpus() 两次采样的差值） */
export function getHostCpuUsage(): number {
  try {
    const cpus = os.cpus();

    if (!cpus || cpus.length === 0) {
      return 0;
    }

    let idle = 0;
    let total = 0;

    for (const cpu of cpus) {
      for (const type in cpu.times) {
        total += cpu.times[type as keyof typeof cpu.times];
      }
      idle += cpu.times.idle;
    }

    if (!lastCpuInfo) {
      lastCpuInfo = { idle, total };
      const loadavg = os.loadavg()[0];
      const cpuCount = cpus.length;
      return Math.min((loadavg / cpuCount) * 100, 100);
    }

    const idleDiff = idle - lastCpuInfo.idle;
    const totalDiff = total - lastCpuInfo.total;

    // 两次采样之间 CPU 计数没有变化（同一毫秒内又取了一次）：保留上一个采样点，返回上次的结果
    if (totalDiff <= 0) {
      return lastHostCpuUsage ?? 0;
    }
    lastCpuInfo = { idle, total };

    const cpuUsage = 100 - (idleDiff / totalDiff) * 100;
    lastHostCpuUsage = Math.min(Math.max(cpuUsage, 0), 100);
    return lastHostCpuUsage;
  } catch (error: unknown) {
    logger.error('计算CPU使用率失败:', error);
    try {
      const loadavg = os.loadavg()[0];
      const cpuCount = os.cpus().length;
      return Math.min((loadavg / cpuCount) * 100, 100);
    } catch (fallbackError: unknown) {
      logger.error('获取系统负载失败，使用默认CPU使用率:', fallbackError);
      return 50;
    }
  }
}

// ============================================================
// cgroup v2：容器自身用量
// ============================================================

const CGROUP_CPU_STAT_PATH = '/sys/fs/cgroup/cpu.stat';
const CGROUP_CPU_MAX_PATH = '/sys/fs/cgroup/cpu.max';
const CGROUP_MEMORY_CURRENT_PATH = '/sys/fs/cgroup/memory.current';
const CGROUP_MEMORY_MAX_PATH = '/sys/fs/cgroup/memory.max';
const CGROUP_MEMORY_STAT_PATH = '/sys/fs/cgroup/memory.stat';

/** 一次 CPU 采样：采样时刻 + cgroup 累计 CPU 时间（微秒） */
export interface CpuUsageSample {
  atMs: number;
  usageUs: number;
}

// 解析 cgroup v2 cpu.stat，返回累计 CPU 时间 usage_usec；缺字段或非数值返回 null
export function parseCpuStat(text: string): number | null {
  const match = /^usage_usec\s+(\d+)\s*$/m.exec(text);
  if (!match) {
    return null;
  }
  const usageUs = parseInt(match[1], 10);
  return Number.isFinite(usageUs) ? usageUs : null;
}

// 解析 cgroup v2 cpu.max（"quota period" 或 "max period"），返回容器可用核数：
// 有配额时 = quota / period；max 或格式不对时用宿主机核数
export function parseCpuMax(text: string, hostCores: number): number {
  const parts = text.trim().split(/\s+/);
  if (parts.length < 2) {
    return hostCores;
  }
  const quota = parseInt(parts[0], 10);
  const period = parseInt(parts[1], 10);
  if (parts[0] === 'max' || !Number.isFinite(quota) || !Number.isFinite(period) || quota <= 0 || period <= 0) {
    return hostCores;
  }
  return quota / period;
}

// 解析 cgroup v2 memory.max：有限上限返回字节数；"max" 或非数值返回 null
export function parseMemoryLimit(text: string): number | null {
  const value = text.trim();
  if (value === 'max') {
    return null;
  }
  const limit = parseInt(value, 10);
  if (!Number.isFinite(limit) || limit <= 0) {
    return null;
  }
  return limit;
}

// 解析 cgroup v2 memory.current，返回字节数；非数值返回 null
export function parseMemoryCurrent(text: string): number | null {
  const current = parseInt(text.trim(), 10);
  if (!Number.isFinite(current) || current < 0) {
    return null;
  }
  return current;
}

// 从 cgroup v2 memory.stat 里取某个字段的字节数；缺字段或非数值返回 null
export function parseMemoryStatField(text: string, field: string): number | null {
  const pattern = new RegExp(`^${field}\\s+(\\d+)\\s*$`, 'm');
  const match = pattern.exec(text);
  if (!match) {
    return null;
  }
  const value = parseInt(match[1], 10);
  return Number.isFinite(value) ? value : null;
}

// 容器内存使用率 = 工作集 / 上限 × 100，工作集 = memory.current − inactive_file
// （inactive_file 是可回收的文件缓存，不算真实占用；没有这个字段就直接用 memory.current）
export function computeContainerMemoryUsage(
  currentBytes: number,
  limitBytes: number,
  inactiveFileBytes: number | null
): number | null {
  if (!Number.isFinite(limitBytes) || limitBytes <= 0 || !Number.isFinite(currentBytes)) {
    return null;
  }
  const workingSet = Math.max(currentBytes - (inactiveFileBytes ?? 0), 0);
  return clampPercentage((workingSet / limitBytes) * 100);
}

// 容器 CPU% = ΔusageUs / (ΔatMs × 1000 × capacityCores) × 100，夹在 [0, 100]；
// 采样间隔或差值无效、核数非正时返回 null
export function computeContainerCpuUsage(
  prev: CpuUsageSample,
  curr: CpuUsageSample,
  capacityCores: number
): number | null {
  const deltaMs = curr.atMs - prev.atMs;
  const deltaUs = curr.usageUs - prev.usageUs;
  if (deltaMs <= 0 || !Number.isFinite(deltaUs) || deltaUs < 0 || !(capacityCores > 0)) {
    return null;
  }
  return clampPercentage((deltaUs / (deltaMs * 1000 * capacityCores)) * 100);
}

// 容器 CPU 采样与 cpu.max 缓存
let lastCpuSample: CpuUsageSample | null = null;
let capacityCoresCache: number | null = null;

// 仅供测试重置缓存（宿主机和容器的 CPU 采样、cpu.max 缓存）
export function resetCpuUsageCache(): void {
  lastCpuInfo = null;
  lastHostCpuUsage = null;
  lastCpuSample = null;
  capacityCoresCache = null;
  waitingForFirstContainerDelta = true;
}

// 读 cgroup 文件，返回去掉首尾空白的内容；读不到返回 null
function readCgroupFile(path: string): string | null {
  try {
    return fs.readFileSync(path, 'utf8');
  } catch (error: unknown) {
    logger.debug(`读取 cgroup 文件失败 (${path}):`, error);
    return null;
  }
}

// 读容器可用核数：来自 cpu.max，内容很少变，读到一次就缓存
function getContainerCapacityCores(): number {
  if (capacityCoresCache !== null) {
    return capacityCoresCache;
  }
  const text = readCgroupFile(CGROUP_CPU_MAX_PATH);
  if (text === null) {
    return os.cpus().length;
  }
  capacityCoresCache = parseCpuMax(text, os.cpus().length);
  return capacityCoresCache;
}

/** 读一次 cgroup cpu.stat 的累计 CPU 时间；非 Linux / 读不到 / 没有该字段返回 null */
function readCpuUsageSample(): CpuUsageSample | null {
  if (os.platform() !== 'linux') {
    return null;
  }
  try {
    const statText = readCgroupFile(CGROUP_CPU_STAT_PATH);
    if (statText === null) {
      return null;
    }
    const usageUs = parseCpuStat(statText);
    if (usageUs === null) {
      return null;
    }
    return { atMs: Date.now(), usageUs };
  } catch (error: unknown) {
    logger.debug('读取容器 CPU 用量失败，忽略:', error);
    return null;
  }
}

/** 进程启动时还没有可用基线的话，首次读数阻塞这么久补一次差值（整个进程只发生一次） */
export const FIRST_CPU_SAMPLE_INTERVAL_MS = 200;

// 同步等待（Atomics.wait）。只在首次读数补差值时用一次：心跳是同步构造的，等不了异步
function sleepSync(ms: number): void {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// 进程启动时先采一次容器 CPU 做基线：own 口径下第一份心跳就必须是容器自身的读数，
// 不能因为没有差值回退成宿主机全局值（会把宿主机上别人的负载带进来）
function primeContainerCpuBaseline(): void {
  if (lastCpuSample === null) {
    lastCpuSample = readCpuUsageSample();
  }
}

// 还没算出过一次有效的容器 CPU 差值。为 true 时基线不可用会同步等一小段补采，之后不再等
let waitingForFirstContainerDelta = true;

/**
 * 采样容器 CPU：Linux 上读 cpu.stat 并与上一次采样求差；非 Linux / 读不到返回 null。
 * 启动时的基线不可用（没读到 / 离第一次调用太近，没有差值）时，首次调用同步等一小段再采一次
 */
function sampleContainerCpuUsage(): number | null {
  if (os.platform() !== 'linux') {
    return null;
  }
  try {
    let baseline = lastCpuSample;
    let curr = readCpuUsageSample();
    if (curr === null) {
      return null;
    }

    let usage = baseline === null ? null : computeContainerCpuUsage(baseline, curr, getContainerCapacityCores());
    if (usage === null && waitingForFirstContainerDelta) {
      // 以现在这次采样为基线，等一小段再采一次
      baseline = curr;
      sleepSync(FIRST_CPU_SAMPLE_INTERVAL_MS);
      curr = readCpuUsageSample();
      if (curr === null) {
        return null;
      }
      usage = computeContainerCpuUsage(baseline, curr, getContainerCapacityCores());
    }
    // 不管算不算得出来都记下这次采样：差值无效（比如容器重启后计数回退）时下一次以它为基线，不会一直无效
    lastCpuSample = curr;
    if (usage === null) {
      return null;
    }
    waitingForFirstContainerDelta = false;
    return usage;
  } catch (error: unknown) {
    logger.debug('采样容器 CPU 使用率失败，忽略:', error);
    return null;
  }
}

primeContainerCpuBaseline();

// 容器内存使用率：Linux 上 memory.max 是有限数值时按 (memory.current − inactive_file) / memory.max；
// 其它情况返回 null，由调用方走 /proc/meminfo
function getContainerMemoryUsage(): number | null {
  if (os.platform() !== 'linux') {
    return null;
  }
  try {
    const limitText = readCgroupFile(CGROUP_MEMORY_MAX_PATH);
    if (limitText === null) {
      return null;
    }
    const limitBytes = parseMemoryLimit(limitText);
    if (limitBytes === null) {
      return null;
    }
    const currentText = readCgroupFile(CGROUP_MEMORY_CURRENT_PATH);
    const currentBytes = currentText === null ? null : parseMemoryCurrent(currentText);
    if (currentBytes === null) {
      return null;
    }
    const statText = readCgroupFile(CGROUP_MEMORY_STAT_PATH);
    const inactiveFileBytes = statText === null ? null : parseMemoryStatField(statText, 'inactive_file');
    return computeContainerMemoryUsage(currentBytes, limitBytes, inactiveFileBytes);
  } catch (error: unknown) {
    logger.debug('读取容器内存用量失败，忽略:', error);
    return null;
  }
}

// 内存压力指标缓存有效期（毫秒）。vm_stat / sysctl 要起子进程，不必每次调用都取
export const MEMORY_USAGE_CACHE_TTL_MS = 20 * 1000;

export interface SwapUsage {
  /** swap 总量（字节） */
  totalBytes: number;
  /** swap 已用（字节） */
  usedBytes: number;
}

export interface MemoryPressureInput {
  /** 内存使用率（0~100），解析失败时为 null */
  ramUsagePercent: number | null;
  /** swap 用量，解析失败或没有 swap 时为 null */
  swap: SwapUsage | null;
}

// 解析 /proc/meminfo，返回内存使用率（0~100）；缺少 MemTotal / MemAvailable 时返回 null
export function parseLinuxMeminfo(text: string): number | null {
  let memTotal = 0;
  let memAvailable = Number.NaN;
  for (const line of text.split('\n')) {
    const match = /^(MemTotal|MemAvailable):\s+(\d+)/.exec(line);
    if (!match) continue;
    const value = parseInt(match[2], 10);
    if (match[1] === 'MemTotal') {
      memTotal = value;
    } else {
      memAvailable = value;
    }
  }
  if (memTotal <= 0 || !Number.isFinite(memAvailable)) {
    return null;
  }
  return (1 - memAvailable / memTotal) * 100;
}

// 解析 /proc/swaps（跳过表头，单位 KB）；没有 swap 或总容量为 0 时返回 null
export function parseLinuxSwaps(text: string): SwapUsage | null {
  let totalBytes = 0;
  let usedBytes = 0;
  for (const line of text.split('\n')) {
    const parts = line.trim().split(/\s+/);
    // 每行: Filename Type Size Used Priority
    if (parts.length < 4 || parts[0] === 'Filename') continue;
    const size = parseInt(parts[2], 10);
    const used = parseInt(parts[3], 10);
    if (!Number.isFinite(size) || !Number.isFinite(used) || size <= 0) continue;
    totalBytes += size * 1024;
    usedBytes += used * 1024;
  }
  if (totalBytes <= 0) {
    return null;
  }
  return { totalBytes, usedBytes };
}

// 解析 macOS `vm_stat` 输出，返回可用字节数（free + inactive + speculative）；缺字段时返回 null
export function parseVmStat(text: string): { availableBytes: number; pageSize: number } | null {
  const pageSizeMatch = /page size of (\d+) bytes/.exec(text);
  if (!pageSizeMatch) {
    return null;
  }
  const pageSize = parseInt(pageSizeMatch[1], 10);
  let availablePages = 0;
  let found = 0;
  for (const name of ['free', 'inactive', 'speculative']) {
    const match = new RegExp(`Pages ${name}:\\s+(\\d+)`).exec(text);
    if (!match) continue;
    availablePages += parseInt(match[1], 10);
    found += 1;
  }
  if (found === 0 || !pageSize) {
    return null;
  }
  return { availableBytes: availablePages * pageSize, pageSize };
}

// 解析 macOS `sysctl -n vm.swapusage` 输出，形如:
// total = 4096.00M  used = 2732.00M  free = 1364.00M  (encrypted)
export function parseSwapusage(text: string): SwapUsage | null {
  const totalMatch = /total\s*=\s*([\d.]+)([KMG])?/i.exec(text);
  const usedMatch = /used\s*=\s*([\d.]+)([KMG])?/i.exec(text);
  if (!totalMatch || !usedMatch) {
    return null;
  }
  const unitBytes: Record<string, number> = { K: 1024, M: 1024 ** 2, G: 1024 ** 3 };
  const toBytes = (value: string, unit?: string): number => {
    const num = parseFloat(value);
    return num * (unit ? unitBytes[unit.toUpperCase()] || 1 : 1);
  };
  const totalBytes = toBytes(totalMatch[1], totalMatch[2]);
  const usedBytes = toBytes(usedMatch[1], usedMatch[2]);
  if (!Number.isFinite(totalBytes) || !Number.isFinite(usedBytes) || totalBytes <= 0) {
    return null;
  }
  return { totalBytes, usedBytes };
}

// 内存压力 = max(内存使用率, swap 使用率)，四舍五入到两位小数并夹在 [0, 100]。
// swap 不可用就只用内存使用率；内存使用率不可用返回 null（由调用方兜底）
export function computeMemoryUsage(input: MemoryPressureInput): number | null {
  const { ramUsagePercent, swap } = input;
  if (ramUsagePercent === null && swap === null) {
    return null;
  }

  let pressure = 0;
  if (ramUsagePercent !== null) {
    pressure = Math.max(pressure, ramUsagePercent);
  }
  if (swap && swap.totalBytes > 0) {
    pressure = Math.max(pressure, (swap.usedBytes / swap.totalBytes) * 100);
  }

  return clampPercentage(pressure);
}

// 四舍五入到两位小数并夹在 [0, 100]
function clampPercentage(value: number): number {
  return Math.round(Math.min(Math.max(value, 0), 100) * 100) / 100;
}

let memoryUsageCache: { value: number; expiresAt: number } | null = null;

// 内存压力百分比 = max(内存使用率, swap 使用率)。
// 内存使用率按"可用内存"算（Linux 用 MemAvailable，macOS 用 free + inactive + speculative），
// 比 (total - freemem) 更接近机器真实的紧张程度；swap 用量高说明内存已经不够用了。
// 取数失败时回退到 (1 - os.freemem()/os.totalmem()) * 100。
export function getMemoryUsage(): number {
  const now = Date.now();
  if (memoryUsageCache && memoryUsageCache.expiresAt > now) {
    return memoryUsageCache.value;
  }

  const value = clampPercentage(measureMemoryUsage());
  memoryUsageCache = { value, expiresAt: now + MEMORY_USAGE_CACHE_TTL_MS };
  return value;
}

// 仅供测试重置缓存
export function resetMemoryUsageCache(): void {
  memoryUsageCache = null;
}

function measureMemoryUsage(): number {
  try {
    const platform = os.platform();
    let ramUsagePercent: number | null = null;
    let swap: SwapUsage | null = null;

    if (platform === 'linux') {
      // 容器内（cgroup v2）优先读自己的用量：同一宿主机上的容器读 /proc/meminfo 看到的都是宿主机全局的数
      ramUsagePercent = getContainerMemoryUsage();
      if (ramUsagePercent === null) {
        ramUsagePercent = parseLinuxMeminfo(fs.readFileSync('/proc/meminfo', 'utf8'));
      }
    } else if (platform === 'darwin') {
      const totalMemBytes = os.totalmem();
      const vmStat = parseVmStat(execFileSync('vm_stat', { encoding: 'utf8' }));
      if (vmStat && totalMemBytes > 0) {
        ramUsagePercent = (1 - vmStat.availableBytes / totalMemBytes) * 100;
      }
    } else {
      return fallbackMemoryUsage();
    }

    // 内存部分取不到就无法判断内存压力，直接回退到现有公式
    if (ramUsagePercent === null) {
      return fallbackMemoryUsage();
    }

    try {
      swap = readSwapUsage(platform);
    } catch (swapError: unknown) {
      // swap 取不到就只用内存使用率
      logger.debug('读取 swap 用量失败，忽略 swap:', swapError);
    }

    // 走到这里 ramUsagePercent 一定有值，computeMemoryUsage 不会返回 null
    const value = computeMemoryUsage({ ramUsagePercent, swap });
    return value === null ? fallbackMemoryUsage() : value;
  } catch (error: unknown) {
    logger.error('获取内存压力失败，使用默认内存使用率:', error);
    return fallbackMemoryUsage();
  }
}

// 读取 swap 用量；平台不支持或解析失败时返回 null
function readSwapUsage(platform: NodeJS.Platform): SwapUsage | null {
  if (platform === 'linux') {
    return parseLinuxSwaps(fs.readFileSync('/proc/swaps', 'utf8'));
  }
  if (platform === 'darwin') {
    return parseSwapusage(execFileSync('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' }));
  }
  return null;
}

function fallbackMemoryUsage(): number {
  const total = os.totalmem();
  if (total <= 0) {
    return 0;
  }
  return ((total - os.freemem()) / total) * 100;
}

export function getLocalIpAddress(): string {
  const envIp = machineEnv.MACHINE_IP;
  if (envIp) {
    return envIp;
  }
  const interfaces = os.networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name] || []) {
      if (iface.family === 'IPv4' && !iface.internal) {
        return iface.address;
      }
    }
  }
  return '127.0.0.1';
}

export async function getDiskSpace(): Promise<number> {
  try {
    const execAsync = promisify(exec);
    let command = '';

    if (os.platform() === 'win32') {
      command = 'wmic logicaldisk get size';
    } else if (os.platform() === 'darwin') {
      command = "df -k / | tail -1 | awk '{ print $2 }'";
    } else {
      command = "df -k / | tail -1 | awk '{ print $2 }'";
    }

    const { stdout } = await execAsync(command);

    if (os.platform() === 'win32') {
      const lines = stdout
        .trim()
        .split('\n')
        .filter((line) => line.trim() !== 'Size');
      if (lines.length > 0) {
        const size = parseInt(lines[0].trim(), 10);
        return isNaN(size) ? 1000000000 : size;
      }
    } else {
      const size = parseInt(stdout.trim(), 10) * 1024;
      return isNaN(size) ? 1000000000 : size;
    }

    return 1000000000;
  } catch (error: unknown) {
    logger.error('获取磁盘空间失败:', error);
    return 1000000000;
  }
}

export async function getDiskUsage(): Promise<number> {
  try {
    const execAsync = promisify(exec);
    let command = '';

    if (os.platform() === 'win32') {
      command = 'wmic logicaldisk where "DeviceID=\'C:\'" get FreeSpace,Size';
    } else if (os.platform() === 'darwin') {
      command = 'df -k / | tail -1 | awk \'{ print $3 " " $2 }\'';
    } else {
      command = 'df -k / | tail -1 | awk \'{ print $3 " " $2 }\'';
    }

    const { stdout } = await execAsync(command);

    if (os.platform() === 'win32') {
      const lines = stdout
        .trim()
        .split('\n')
        .filter((line) => line.trim() && !line.includes('FreeSpace'));
      if (lines.length > 0) {
        const parts = lines[0].trim().split(/\s+/);
        if (parts.length >= 2) {
          const freeSpace = parseInt(parts[0], 10);
          const totalSpace = parseInt(parts[1], 10);
          if (!isNaN(freeSpace) && !isNaN(totalSpace) && totalSpace > 0) {
            return ((totalSpace - freeSpace) / totalSpace) * 100;
          }
        }
      }
    } else {
      const parts = stdout.trim().split(/\s+/);
      if (parts.length >= 2) {
        const used = parseInt(parts[0], 10);
        const total = parseInt(parts[1], 10);
        if (!isNaN(used) && !isNaN(total) && total > 0) {
          return (used / total) * 100;
        }
      }
    }

    return 50;
  } catch (error: unknown) {
    logger.error('获取磁盘使用率失败:', error);
    return 50;
  }
}
