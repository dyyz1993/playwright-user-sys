/**
 * system-info 容器内 cgroup v2 用例
 * 验证容器自己读 cgroup 的 CPU / 内存用量：解析纯函数、容器 CPU% 计算、
 * 有 cgroup 时内存走容器路径、没有时回退宿主机、读文件抛错时回退且不抛
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type os from 'os';

const osMock = vi.hoisted(() => ({
  platform: vi.fn((): NodeJS.Platform => 'linux'),
  totalmem: vi.fn((): number => 16384000 * 1024),
  freemem: vi.fn((): number => 8192000 * 1024),
  cpus: vi.fn((): os.CpuInfo[] => []),
  loadavg: vi.fn((): number[] => [0, 0, 0]),
  networkInterfaces: vi.fn((): Record<string, os.NetworkInterfaceInfo[]> => ({})),
}));

const fsMock = vi.hoisted(() => ({
  readFileSync: vi.fn(),
}));

// 只替换用到的方法，其余（如 logger 依赖的 fs.existsSync）保持真实实现
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const mocked = { ...actual.default, ...osMock };
  return { ...mocked, default: mocked };
});
vi.mock('fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('fs')>()),
  default: { ...(await importOriginal<typeof import('fs')>()).default, readFileSync: fsMock.readFileSync },
}));
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFileSync: vi.fn(),
}));

async function loadModule() {
  return import('../../../../machine/grpc/system-info.js');
}

const T0 = 1760000000000;

const MEMINFO = `MemTotal:       16384000 kB
MemAvailable:    8192000 kB
`;

const SWAPS = `Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority
`;

function cpu(idle: number, user: number): os.CpuInfo {
  return {
    model: 'mock',
    speed: 1000,
    times: { idle, user, nice: 0, sys: 0, irq: 0, softirq: 0, steal: 0 } as os.CpuInfo['times'],
  } as os.CpuInfo;
}

/** 按 cgroup 路径返回文件内容；其它路径抛错（视为不存在） */
function mockCgroupFiles(files: Record<string, string>): void {
  fsMock.readFileSync.mockImplementation((path: unknown) => {
    const key = String(path);
    if (Object.prototype.hasOwnProperty.call(files, key)) {
      return files[key];
    }
    const error = new Error(`ENOENT: ${key}`) as NodeJS.ErrnoException;
    error.code = 'ENOENT';
    throw error;
  });
}

/** 让 Date.now() 按调用顺序返回给定值，用完后重复最后一个 */
function mockNow(...values: number[]): void {
  let index = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => values[Math.min(index++, values.length - 1)]);
}

describe('system-info 容器 cgroup v2 解析纯函数', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    osMock.platform.mockReturnValue('linux');
  });

  describe('parseCpuStat', () => {
    it('取 usage_usec', async () => {
      const { parseCpuStat } = await loadModule();
      expect(
        parseCpuStat(`usage_usec 2375767061
user_usec 1952915000
system_usec 422852061
nr_periods 0
`)
      ).toBe(2375767061);
    });

    it('缺少 usage_usec 返回 null', async () => {
      const { parseCpuStat } = await loadModule();
      expect(parseCpuStat('user_usec 1952915000\nsystem_usec 422852061\n')).toBeNull();
      expect(parseCpuStat('')).toBeNull();
    });

    it('非数值返回 null', async () => {
      const { parseCpuStat } = await loadModule();
      expect(parseCpuStat('usage_usec abc\n')).toBeNull();
    });
  });

  describe('parseCpuMax', () => {
    it('两个数字时 = quota / period', async () => {
      const { parseCpuMax } = await loadModule();
      expect(parseCpuMax('50000 100000\n', 8)).toBe(0.5);
      expect(parseCpuMax('200000 100000', 8)).toBe(2);
    });

    it('max 时用宿主机核数', async () => {
      const { parseCpuMax } = await loadModule();
      expect(parseCpuMax('max 100000', 8)).toBe(8);
    });

    it('非数值 / 字段不足 / 非正数时用宿主机核数', async () => {
      const { parseCpuMax } = await loadModule();
      expect(parseCpuMax('', 4)).toBe(4);
      expect(parseCpuMax('100000', 4)).toBe(4);
      expect(parseCpuMax('abc 100000', 4)).toBe(4);
      expect(parseCpuMax('0 100000', 4)).toBe(4);
      expect(parseCpuMax('50000 0', 4)).toBe(4);
    });
  });

  describe('parseMemoryLimit / parseMemoryCurrent / parseMemoryStatField', () => {
    it('有限的 memory.max 返回字节数，max 返回 null', async () => {
      const { parseMemoryLimit } = await loadModule();
      expect(parseMemoryLimit('2147483648\n')).toBe(2147483648);
      expect(parseMemoryLimit('max\n')).toBeNull();
      expect(parseMemoryLimit('abc')).toBeNull();
      expect(parseMemoryLimit('0')).toBeNull();
    });

    it('memory.current 返回字节数，非数值返回 null', async () => {
      const { parseMemoryCurrent } = await loadModule();
      expect(parseMemoryCurrent('1073741824\n')).toBe(1073741824);
      expect(parseMemoryCurrent('0')).toBe(0);
      expect(parseMemoryCurrent('n/a')).toBeNull();
      expect(parseMemoryCurrent('-5')).toBeNull();
    });

    it('memory.stat 按字段名取值，缺字段返回 null', async () => {
      const { parseMemoryStatField } = await loadModule();
      const stat = `anon 104857600
file 268435456
inactive_file 134217728
active_file 134217728
inactive_anon 123
`;
      expect(parseMemoryStatField(stat, 'inactive_file')).toBe(134217728);
      expect(parseMemoryStatField(stat, 'active_file')).toBe(134217728);
      expect(parseMemoryStatField(stat, 'inactive_anon')).toBe(123);
      expect(parseMemoryStatField(stat, 'slab')).toBeNull();
      // 只匹配完整字段名，不是前缀 / 子串匹配
      expect(parseMemoryStatField(stat, 'anon 1048576')).toBeNull();
      expect(parseMemoryStatField(stat, 'active_fil')).toBeNull();
      expect(parseMemoryStatField(stat, 'nactive_file')).toBeNull();
    });
  });

  describe('computeContainerMemoryUsage', () => {
    it('工作集 = memory.current − inactive_file', async () => {
      const { computeContainerMemoryUsage } = await loadModule();
      // (1G - 256M) / 4G = 18.75%
      expect(computeContainerMemoryUsage(1073741824, 4294967296, 268435456)).toBe(18.75);
    });

    it('没有 inactive_file 时直接用 memory.current', async () => {
      const { computeContainerMemoryUsage } = await loadModule();
      expect(computeContainerMemoryUsage(1073741824, 4294967296, null)).toBe(25);
    });

    it('工作集不会小于 0，结果不超过 100', async () => {
      const { computeContainerMemoryUsage } = await loadModule();
      expect(computeContainerMemoryUsage(1000, 4000, 5000)).toBe(0);
      expect(computeContainerMemoryUsage(8000, 4000, 0)).toBe(100);
    });

    it('上限无效时返回 null', async () => {
      const { computeContainerMemoryUsage } = await loadModule();
      expect(computeContainerMemoryUsage(1000, 0, 0)).toBeNull();
      expect(computeContainerMemoryUsage(Number.NaN, 4000, 0)).toBeNull();
    });
  });

  describe('computeContainerCpuUsage', () => {
    it('capacityCores 来自配额：Δusage / (Δt × capacityCores)', async () => {
      const { computeContainerCpuUsage } = await loadModule();
      // 0.5 核配额，10 秒里用了 5 秒 CPU → 100%
      expect(computeContainerCpuUsage({ atMs: T0, usageUs: 0 }, { atMs: T0 + 10000, usageUs: 5000000 }, 0.5)).toBe(100);
      // 10 秒里用了 2 秒 CPU → 40%
      expect(computeContainerCpuUsage({ atMs: T0, usageUs: 0 }, { atMs: T0 + 10000, usageUs: 2000000 }, 0.5)).toBe(40);
    });

    it('capacityCores 来自宿主机核数', async () => {
      const { computeContainerCpuUsage } = await loadModule();
      // 4 核，10 秒里用了 5 秒 CPU → 12.5%
      expect(computeContainerCpuUsage({ atMs: T0, usageUs: 0 }, { atMs: T0 + 10000, usageUs: 5000000 }, 4)).toBe(12.5);
      expect(computeContainerCpuUsage({ atMs: T0, usageUs: 0 }, { atMs: T0 + 10000, usageUs: 5000000 }, 1)).toBe(50);
    });

    it('结果夹在 [0, 100]', async () => {
      const { computeContainerCpuUsage } = await loadModule();
      expect(computeContainerCpuUsage({ atMs: T0, usageUs: 0 }, { atMs: T0 + 1000, usageUs: 5000000 }, 0.5)).toBe(100);
    });

    it('间隔 / 差值 / 核数无效时返回 null', async () => {
      const { computeContainerCpuUsage } = await loadModule();
      const prev = { atMs: T0, usageUs: 5000000 };
      expect(computeContainerCpuUsage(prev, { atMs: T0, usageUs: 6000000 }, 1)).toBeNull();
      // usage 回退（容器重启）视为无效
      expect(computeContainerCpuUsage(prev, { atMs: T0 + 1000, usageUs: 1000 }, 1)).toBeNull();
      expect(computeContainerCpuUsage(prev, { atMs: T0 + 1000, usageUs: 6000000 }, 0)).toBeNull();
      expect(computeContainerCpuUsage(prev, { atMs: T0 + 1000, usageUs: Number.NaN }, 1)).toBeNull();
    });
  });
});

describe('system-info getCpuUsage 口径（MACHINE_CPU_USAGE_BASIS，issue #119）', () => {
  const DEFAULT_BASIS = 'own';
  let waitSpy: ReturnType<typeof vi.spyOn>;
  let machineEnv: { MACHINE_CPU_USAGE_BASIS: string };

  /** 0.5 核配额的容器，初始累计 CPU 时间为 baseUsageUs */
  function mockContainer(baseUsageUs = 0): void {
    mockCgroupFiles({
      '/sys/fs/cgroup/cpu.stat': `usage_usec ${baseUsageUs}\n`,
      '/sys/fs/cgroup/cpu.max': '50000 100000\n',
    });
  }

  /** 宿主机单核：idle +500、total +1000 → 50% */
  function host50() {
    osMock.cpus.mockReturnValue([cpu(1000, 0)]);
  }

  function setBasis(basis: string): void {
    machineEnv.MACHINE_CPU_USAGE_BASIS = basis;
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    osMock.platform.mockReturnValue('linux');
    osMock.loadavg.mockReturnValue([0, 0, 0]);
    ({ machineEnv } = await import('../../../../machine/config.js'));
    setBasis(DEFAULT_BASIS);
    // 首次读数补差值时的同步等待：测试里不真等，Date.now 由 mockNow 给
    waitSpy = vi.spyOn(Atomics, 'wait').mockReturnValue('timed-out');
  });

  afterEach(() => {
    setBasis(DEFAULT_BASIS);
    vi.restoreAllMocks();
  });

  it('CU-01: own（默认）：容器自身低、宿主机高时读数是容器自身的', async () => {
    const { getCpuUsages, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    mockContainer(0);
    // 首次调用：loadavg 4 / 1 核 → 宿主机 100%；容器补采的 200ms 里用了 40ms CPU（0.5 核配额）→ 40%
    osMock.loadavg.mockReturnValue([4, 0, 0]);
    host50();
    mockNow(T0, T0 + 200, T0 + 10200, T0 + 20200);
    waitSpy.mockImplementation(() => {
      mockContainer(40_000);
      return 'timed-out';
    });

    const first = getCpuUsages();
    expect(first).toEqual({ cpu: 40, hostCpu: 100 });
    expect(waitSpy).toHaveBeenCalledTimes(1);

    // 10 秒里容器用了 2 秒 CPU → 40%；宿主机 50%
    mockContainer(2_040_000);
    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getCpuUsages()).toEqual({ cpu: 40, hostCpu: 50 });

    // 宿主机被别的负载顶到 96%，容器自己还是 40% → 不取 max
    osMock.cpus.mockReturnValue([cpu(1520, 980)]);
    mockContainer(4_040_000);
    expect(getCpuUsages()).toEqual({ cpu: 40, hostCpu: 96 });

    // 补差值的等待只发生一次
    expect(waitSpy).toHaveBeenCalledTimes(1);
  });

  it('CU-02: own：容器自身高时读数跟着高（自身 100%，宿主机 50%）', async () => {
    const { getCpuUsages, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    mockContainer(0);
    host50();
    mockNow(T0, T0 + 200, T0 + 10200);
    waitSpy.mockImplementation(() => {
      mockContainer(100_000);
      return 'timed-out';
    });
    getCpuUsages();

    // 10 秒里用了 5 秒 CPU → 0.5 核配额的 100%
    mockContainer(5_100_000);
    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getCpuUsages()).toEqual({ cpu: 100, hostCpu: 50 });
  });

  it('CU-03: host：读数就是宿主机全局 CPU', async () => {
    const { getCpuUsages, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    setBasis('host');
    mockContainer(0);
    osMock.loadavg.mockReturnValue([4, 0, 0]);
    host50();
    mockNow(T0, T0 + 10200);

    expect(getCpuUsages()).toEqual({ cpu: 100, hostCpu: 100 });

    mockContainer(2_400_000);
    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getCpuUsages()).toEqual({ cpu: 50, hostCpu: 50 });
  });

  it('CU-04: max：max(容器自身, 宿主机全局)，与旧行为一致', async () => {
    const { getCpuUsage, getCpuUsages, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    setBasis('max');
    mockContainer(0);
    host50();
    mockNow(T0, T0 + 200, T0 + 10200, T0 + 20200);
    waitSpy.mockImplementation(() => {
      mockContainer(40_000);
      return 'timed-out';
    });
    expect(getCpuUsages()).toEqual({ cpu: 40, hostCpu: 0 });

    // 容器 40%、宿主机 50% → 50
    mockContainer(2_400_000);
    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getCpuUsage()).toBe(50);

    // 容器 100%、宿主机 50% → 100
    mockContainer(7_400_000);
    osMock.cpus.mockReturnValue([cpu(2000, 1000)]);
    expect(getCpuUsage()).toBe(100);
  });

  it('CU-05: 裸机（cpu.stat 读不到）：own 就是宿主机全局 CPU', async () => {
    const { getCpuUsages, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    mockCgroupFiles({});
    host50();
    mockNow(T0, T0 + 10200);
    getCpuUsages();

    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getCpuUsages()).toEqual({ cpu: 50, hostCpu: 50 });
    expect(waitSpy).not.toHaveBeenCalled();
  });

  it('CU-06: own：容器内首次读数不回退成宿主机全局值', async () => {
    const { getCpuUsage, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    mockContainer(0);
    // 宿主机侧：loadavg 估算和 os.cpus() 差值都是高负载
    osMock.loadavg.mockReturnValue([4, 0, 0]);
    host50();
    mockNow(T0, T0 + 200);
    waitSpy.mockImplementation(() => {
      mockContainer(20_000);
      return 'timed-out';
    });

    // 200ms 里用了 20ms CPU（0.5 核配额）→ 20%，不是宿主机的 100%
    expect(getCpuUsage()).toBe(20);
  });

  it('CU-07: own：启动时已有基线（进程启动先采一次）时首次读数直接用差值，不再等', async () => {
    vi.resetModules();
    mockContainer(0);
    host50();
    osMock.loadavg.mockReturnValue([4, 0, 0]);
    // 模块加载时采基线（T0），10 秒后第一次读数（T0 + 10000）
    // 用「可改的时钟」而不是按调用次数给值：模块加载时别处也可能读 Date.now，按次数给会错位
    let now = T0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const { getCpuUsage } = await loadModule();

    now = T0 + 10000;
    mockContainer(2_000_000);
    expect(getCpuUsage()).toBe(40);
    expect(waitSpy).not.toHaveBeenCalled();
  });

  it('CU-08: own：基线离首次调用太近（同一毫秒）时补采一次', async () => {
    vi.resetModules();
    mockContainer(0);
    host50();
    let now = T0;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    waitSpy.mockImplementation(() => {
      now = T0 + 200;
      mockContainer(100_000);
      return 'timed-out';
    });
    const { getCpuUsage } = await loadModule();

    expect(getCpuUsage()).toBe(100);
    expect(waitSpy).toHaveBeenCalledTimes(1);
  });

  it('CU-09: getCpuUsage / getHostCpuUsage 各自可取；宿主机计数没变化时连取两次返回上次的值而不是 0', async () => {
    const { getCpuUsage, getHostCpuUsage, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    mockCgroupFiles({});
    host50();
    expect(getHostCpuUsage()).toBe(0);

    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getHostCpuUsage()).toBe(50);
    // os.cpus() 的计数没变
    expect(getHostCpuUsage()).toBe(50);
    expect(getCpuUsage()).toBe(50);
  });

  it('CU-10: 容器重启后 cpu.stat 计数回退：这一次算不出，下一次恢复', async () => {
    const { getCpuUsages, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    mockContainer(5_000_000);
    host50();
    mockNow(T0, T0 + 200, T0 + 10200, T0 + 20200, T0 + 30200);
    waitSpy.mockImplementation(() => {
      mockContainer(5_040_000);
      return 'timed-out';
    });
    expect(getCpuUsages().cpu).toBe(40);

    // 计数回退 → 差值无效 → 回退成宿主机读数
    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    mockContainer(1_000);
    expect(getCpuUsages().cpu).toBe(50);
    expect(waitSpy).toHaveBeenCalledTimes(1);

    // 以回退后的值为基线，恢复
    mockContainer(2_001_000);
    expect(getCpuUsages().cpu).toBe(40);
  });

  it('CU-11: 配了不认识的值按 own 处理', async () => {
    const { getCpuUsageBasis } = await loadModule();
    setBasis('nonsense');
    expect(getCpuUsageBasis()).toBe('own');
    setBasis('max');
    expect(getCpuUsageBasis()).toBe('max');
  });

  it('cpu.max 为 max 时 capacityCores 用宿主机核数', async () => {
    const { getCpuUsage, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    mockCgroupFiles({
      '/sys/fs/cgroup/cpu.stat': 'usage_usec 0\n',
      '/sys/fs/cgroup/cpu.max': 'max 100000\n',
    });
    mockNow(T0, T0 + 200, T0 + 10200);
    // 宿主机两核且两次采样相同（差值 0 → 沿用首次的 0%），只验证容器数值
    osMock.cpus.mockReturnValue([cpu(1000, 0), cpu(1000, 0)]);
    waitSpy.mockImplementation(() => {
      mockCgroupFiles({
        '/sys/fs/cgroup/cpu.stat': 'usage_usec 2000000\n',
        '/sys/fs/cgroup/cpu.max': 'max 100000\n',
      });
      return 'timed-out';
    });
    getCpuUsage();

    // 两核，10 秒里用了 2 秒 CPU → 10%
    mockCgroupFiles({
      '/sys/fs/cgroup/cpu.stat': 'usage_usec 4000000\n',
      '/sys/fs/cgroup/cpu.max': 'max 100000\n',
    });
    expect(getCpuUsage()).toBe(10);
  });

  it('非 Linux 平台不读 cgroup', async () => {
    const { getCpuUsage, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    osMock.platform.mockReturnValue('darwin');
    mockCgroupFiles({});
    mockNow(T0, T0 + 10000);
    host50();
    getCpuUsage();

    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getCpuUsage()).toBe(50);
    expect(fsMock.readFileSync).not.toHaveBeenCalled();
  });

  it('读 cgroup 文件抛错时回退且不抛', async () => {
    const { getCpuUsage, resetCpuUsageCache } = await loadModule();
    resetCpuUsageCache();
    fsMock.readFileSync.mockImplementation(() => {
      throw new Error('EIO');
    });
    mockNow(T0, T0 + 10000);
    host50();
    expect(() => getCpuUsage()).not.toThrow();

    osMock.cpus.mockReturnValue([cpu(1500, 500)]);
    expect(getCpuUsage()).toBe(50);
  });
});

describe('system-info getMemoryUsage 容器内存', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    osMock.platform.mockReturnValue('linux');
  });

  afterEach(async () => {
    const { resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
    vi.restoreAllMocks();
  });

  it('有 cgroup 时内存走容器路径：(memory.current − inactive_file) / memory.max', async () => {
    const { getMemoryUsage, resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
    // 宿主机 /proc/meminfo 用了 50%，容器自己的工作集只占上限的 31.25% → 应上报容器口径
    mockCgroupFiles({
      '/proc/meminfo': MEMINFO,
      '/proc/swaps': SWAPS,
      '/sys/fs/cgroup/memory.max': '4294967296\n', // 4G
      '/sys/fs/cgroup/memory.current': '1610612736\n', // 1.5G
      '/sys/fs/cgroup/memory.stat': `anon 1073741824
file 536870912
inactive_file 268435456
`, // 256M
    });

    // (1.5G − 256M) / 4G = 31.25%，而不是宿主机的 50%
    expect(getMemoryUsage()).toBe(31.25);
  });

  it('memory.max 是 max 时回退到 /proc/meminfo', async () => {
    const { getMemoryUsage, resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
    mockCgroupFiles({
      '/proc/meminfo': MEMINFO,
      '/proc/swaps': SWAPS,
      '/sys/fs/cgroup/memory.max': 'max\n',
      '/sys/fs/cgroup/memory.current': '1610612736\n',
    });

    expect(getMemoryUsage()).toBe(50);
  });

  it('cgroup 文件都读不到时回退到 /proc/meminfo', async () => {
    const { getMemoryUsage, resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
    mockCgroupFiles({
      '/proc/meminfo': MEMINFO,
      '/proc/swaps': SWAPS,
    });

    expect(getMemoryUsage()).toBe(50);
  });

  it('memory.current 读不到时回退到 /proc/meminfo', async () => {
    const { getMemoryUsage, resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
    mockCgroupFiles({
      '/proc/meminfo': MEMINFO,
      '/proc/swaps': SWAPS,
      '/sys/fs/cgroup/memory.max': '4294967296\n',
    });

    expect(getMemoryUsage()).toBe(50);
  });

  it('memory.stat 没有 inactive_file 时直接用 memory.current', async () => {
    const { getMemoryUsage, resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
    mockCgroupFiles({
      '/proc/meminfo': MEMINFO,
      '/proc/swaps': SWAPS,
      '/sys/fs/cgroup/memory.max': '4294967296\n',
      '/sys/fs/cgroup/memory.current': '1073741824\n', // 1G / 4G = 25%
    });

    expect(getMemoryUsage()).toBe(25);
  });

  it('读 cgroup 文件抛错时回退到 /proc/meminfo 且不抛', async () => {
    const { getMemoryUsage, resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
    fsMock.readFileSync.mockImplementation((path: unknown) => {
      if (String(path).startsWith('/sys/fs/cgroup')) {
        throw new Error('EIO');
      }
      if (String(path) === '/proc/meminfo') return MEMINFO;
      if (String(path) === '/proc/swaps') return SWAPS;
      throw new Error(`ENOENT: ${String(path)}`);
    });

    expect(() => getMemoryUsage()).not.toThrow();
    expect(getMemoryUsage()).toBe(50);
  });
});

// ============================================================
// 生产容器真实样本（2026-12-05 从生产机器端容器只读采集，两次采样相隔约 7 秒）
// 文件内容原样照抄，不手改数值；用来验证纯函数在真实 cgroup v2 文件上算出来的数对得上 docker stats
// ============================================================

const PROD_MACHINE_1_SAMPLE_1 = `## cpu.max
max 100000
## cpu.stat
usage_usec 2392907807
user_usec 1912520337
system_usec 480387469
nr_periods 0
nr_throttled 0
throttled_usec 0
nr_bursts 0
burst_usec 0
## memory.max
2684354560
## memory.current
518037504
## memory.stat(inactive_file)
anon 460361728
file 18595840
inactive_file 2908160
## nproc(os.cpus)
8
## date_ms
1796466767190
`;

const PROD_MACHINE_1_SAMPLE_2 = `## cpu.max
max 100000
## cpu.stat
usage_usec 2393175376
user_usec 1912739984
system_usec 480435391
nr_periods 0
nr_throttled 0
throttled_usec 0
nr_bursts 0
burst_usec 0
## memory.max
2684354560
## memory.current
521142272
## memory.stat(inactive_file)
anon 460144640
file 21090304
inactive_file 5328896
## nproc(os.cpus)
8
## date_ms
1796466774174
`;

const PROD_MACHINE_2_SAMPLE_1 = `## cpu.max
max 100000
## cpu.stat
usage_usec 1646816366
user_usec 1340061407
system_usec 306754958
nr_periods 0
nr_throttled 0
throttled_usec 0
nr_bursts 0
burst_usec 0
## memory.max
2684354560
## memory.current
428781568
## memory.stat(inactive_file)
anon 351395840
file 49840128
inactive_file 24276992
## nproc(os.cpus)
8
## date_ms
1796466775209
`;

const PROD_MACHINE_2_SAMPLE_2 = `## cpu.max
max 100000
## cpu.stat
usage_usec 1647111958
user_usec 1340295845
system_usec 306816112
nr_periods 0
nr_throttled 0
throttled_usec 0
nr_bursts 0
burst_usec 0
## memory.max
2684354560
## memory.current
427192320
## memory.stat(inactive_file)
anon 351326208
file 48291840
inactive_file 22794240
## nproc(os.cpus)
8
## date_ms
1796466782378
`;

/** 同一时刻宿主机上的 `docker stats` 输出（列：容器、CPU%、内存用量、内存%） */
const PROD_DOCKER_STATS = [
  { container: 'playwright-machine-1-prod', cpuPercent: 0.16, memPercent: 19.23 },
  { container: 'playwright-machine-2-prod', cpuPercent: 0.03, memPercent: 15.05 },
];

/** 把样本文件按 `## 标题` 切段：值 = 标题后面到下一个标题之前的全部行（去掉首尾空白） */
function parseSample(text: string): Record<string, string> {
  const sections: Record<string, string> = {};
  let current = '';
  for (const line of text.split('\n')) {
    const heading = /^## (.+)$/.exec(line);
    if (heading) {
      current = heading[1].trim();
      sections[current] = '';
    } else if (current) {
      sections[current] += `${line}\n`;
    }
  }
  for (const key of Object.keys(sections)) {
    sections[key] = sections[key].trim();
  }
  return sections;
}

interface ProdSample {
  cpuMax: string;
  cpuStat: string;
  memoryMax: string;
  memoryCurrent: string;
  memoryStat: string;
  hostCores: number;
  dateMs: number;
}

function toProdSample(text: string): ProdSample {
  const s = parseSample(text);
  return {
    cpuMax: s['cpu.max'],
    cpuStat: s['cpu.stat'],
    memoryMax: s['memory.max'],
    memoryCurrent: s['memory.current'],
    memoryStat: s['memory.stat(inactive_file)'],
    hostCores: parseInt(s['nproc(os.cpus)'], 10),
    dateMs: parseInt(s['date_ms'], 10),
  };
}

describe('system-info 生产容器真实样本', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('machine-1：容器 CPU ≈ 0.48%、内存 ≈ 19.19% / 19.22%，与 docker stats 的 19.23% 相差 0.02 个百分点', async () => {
    const {
      parseCpuStat,
      parseCpuMax,
      parseMemoryLimit,
      parseMemoryCurrent,
      parseMemoryStatField,
      computeContainerCpuUsage,
      computeContainerMemoryUsage,
    } = await loadModule();
    const s1 = toProdSample(PROD_MACHINE_1_SAMPLE_1);
    const s2 = toProdSample(PROD_MACHINE_1_SAMPLE_2);

    const usage1 = parseCpuStat(s1.cpuStat);
    const usage2 = parseCpuStat(s2.cpuStat);
    expect(usage1).toBe(2392907807);
    expect(usage2).toBe(2393175376);
    // 两次采样的差值和间隔，逐项核对样本
    expect((usage2 ?? 0) - (usage1 ?? 0)).toBe(267569);
    expect(s2.dateMs - s1.dateMs).toBe(6984);
    // cpu.max 是 "max 100000"：没有配额，核数取宿主机 8 核
    expect(s1.cpuMax).toBe('max 100000');
    expect(parseCpuMax(s1.cpuMax, s1.hostCores)).toBe(8);

    // 267569 µs / (6984 ms × 1000 × 8 核) × 100 = 0.4789%
    const cpu = computeContainerCpuUsage(
      { atMs: s1.dateMs, usageUs: usage1 ?? 0 },
      { atMs: s2.dateMs, usageUs: usage2 ?? 0 },
      parseCpuMax(s1.cpuMax, s1.hostCores)
    );
    expect(cpu).toBe(0.48);

    const limit = parseMemoryLimit(s1.memoryMax);
    expect(limit).toBe(2684354560);
    // 第 1 次采样：(518037504 − 2908160) / 2684354560 = 19.19%
    const mem1 = computeContainerMemoryUsage(
      parseMemoryCurrent(s1.memoryCurrent) ?? 0,
      limit ?? 0,
      parseMemoryStatField(s1.memoryStat, 'inactive_file')
    );
    expect(mem1).toBe(19.19);
    // 第 2 次采样：(521142272 − 5328896) / 2684354560 = 19.2155%
    const mem2 = computeContainerMemoryUsage(
      parseMemoryCurrent(s2.memoryCurrent) ?? 0,
      limit ?? 0,
      parseMemoryStatField(s2.memoryStat, 'inactive_file')
    );
    expect(mem2).toBe(19.22); // 19.2155 四舍五入到两位小数

    // docker stats 当时显示 492.4MiB / 2.5GiB = 19.23%；第 2 次采样的工作集 515813376 B = 491.9MiB，
    // 差 0.02 个百分点（采样时刻不同，不是公式差异）
    const stats = PROD_DOCKER_STATS.find((item) => item.container === 'playwright-machine-1-prod');
    expect(stats?.memPercent).toBe(19.23);
    expect(Math.abs((mem1 ?? 0) - (stats?.memPercent ?? 0))).toBeLessThan(0.05);
    expect(Math.abs((mem2 ?? 0) - (stats?.memPercent ?? 0))).toBeLessThan(0.05);
  });

  it('machine-2：容器 CPU ≈ 0.52%、内存 ≈ 15.07%，与 docker stats 的 15.05% 相差 0.02 个百分点', async () => {
    const {
      parseCpuStat,
      parseCpuMax,
      parseMemoryLimit,
      parseMemoryCurrent,
      parseMemoryStatField,
      computeContainerCpuUsage,
      computeContainerMemoryUsage,
    } = await loadModule();
    const s1 = toProdSample(PROD_MACHINE_2_SAMPLE_1);
    const s2 = toProdSample(PROD_MACHINE_2_SAMPLE_2);

    const usage1 = parseCpuStat(s1.cpuStat);
    const usage2 = parseCpuStat(s2.cpuStat);
    expect(usage1).toBe(1646816366);
    expect(usage2).toBe(1647111958);
    expect((usage2 ?? 0) - (usage1 ?? 0)).toBe(295592);
    expect(s2.dateMs - s1.dateMs).toBe(7169);
    expect(parseCpuMax(s1.cpuMax, s1.hostCores)).toBe(8);

    // 295592 µs / (7169 ms × 1000 × 8 核) × 100 = 0.5154%
    const cpu = computeContainerCpuUsage(
      { atMs: s1.dateMs, usageUs: usage1 ?? 0 },
      { atMs: s2.dateMs, usageUs: usage2 ?? 0 },
      parseCpuMax(s1.cpuMax, s1.hostCores)
    );
    expect(cpu).toBe(0.52);

    const limit = parseMemoryLimit(s1.memoryMax);
    expect(limit).toBe(2684354560);
    // 第 1 次采样：(428781568 − 24276992) / 2684354560 = 15.0690%
    const mem1 = computeContainerMemoryUsage(
      parseMemoryCurrent(s1.memoryCurrent) ?? 0,
      limit ?? 0,
      parseMemoryStatField(s1.memoryStat, 'inactive_file')
    );
    // 第 2 次采样：(427192320 − 22794240) / 2684354560 = 15.0650%
    const mem2 = computeContainerMemoryUsage(
      parseMemoryCurrent(s2.memoryCurrent) ?? 0,
      limit ?? 0,
      parseMemoryStatField(s2.memoryStat, 'inactive_file')
    );
    expect(mem1).toBe(15.07); // 15.0690
    expect(mem2).toBe(15.07); // 15.0650 四舍五入到两位小数

    // docker stats 当时显示 15.05%，差约 0.02 个百分点（采样时刻不同，不是公式差异）
    const stats = PROD_DOCKER_STATS.find((item) => item.container === 'playwright-machine-2-prod');
    expect(Math.abs((mem1 ?? 0) - (stats?.memPercent ?? 0))).toBeLessThan(0.05);
    expect(Math.abs((mem2 ?? 0) - (stats?.memPercent ?? 0))).toBeLessThan(0.05);
  });
});
