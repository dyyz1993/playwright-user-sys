/**
 * system-info 内存压力口径用例
 * 验证内存压力 = max(内存使用率, swap 使用率) 的解析、计算、缓存和回退
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const osMock = vi.hoisted(() => ({
  platform: vi.fn(),
  totalmem: vi.fn(),
  freemem: vi.fn(),
  cpus: vi.fn(() => []),
  loadavg: vi.fn(() => [0, 0, 0]),
  networkInterfaces: vi.fn(() => ({})),
}));

const fsMock = vi.hoisted(() => ({
  readFileSync: vi.fn(),
}));

const childProcessMock = vi.hoisted(() => ({
  execFileSync: vi.fn(),
  exec: vi.fn(),
}));

// 只替换用到的方法，其余（如 logger 依赖的 fs.existsSync）保持真实实现
vi.mock('os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('os')>();
  const mocked = { ...actual.default, ...osMock };
  return { ...actual, default: mocked };
});
vi.mock('fs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('fs')>()),
  default: { ...(await importOriginal<typeof import('fs')>()).default, readFileSync: fsMock.readFileSync },
}));
vi.mock('child_process', async (importOriginal) => ({
  ...(await importOriginal<typeof import('child_process')>()),
  execFileSync: childProcessMock.execFileSync,
}));

async function loadModule() {
  return import('../../../../machine/grpc/system-info.js');
}

const LINUX_MEMINFO = `MemTotal:       16384000 kB
MemFree:         2048000 kB
MemAvailable:    8192000 kB
Buffers:          262144 kB
Cached:          4194304 kB
`;

const LINUX_SWAPS = `Filename\t\t\t\tType\t\tSize\t\tUsed\t\tPriority
/dev/sda2                               partition\t4194300\t1048575\t-2
/swapfile                              file\t\t1048576\t0\t-3
`;

const VM_STAT = `Mach Virtual Memory Statistics: (page size of 4096 bytes)
Pages free:                                373307.
Pages active:                              585284.
Pages inactive:                            245760.
Pages speculative:                          16384.
`;

const SWAPUSAGE = 'total = 4096.00M  used = 2732.00M  free = 1364.00M  (encrypted)';

describe('system-info 内存压力纯函数', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('parseLinuxMeminfo', () => {
    it('按 MemAvailable / MemTotal 计算内存使用率', async () => {
      const { parseLinuxMeminfo } = await loadModule();
      expect(parseLinuxMeminfo(LINUX_MEMINFO)).toBeCloseTo(50, 5);
    });

    it('MemAvailable 已扣除缓存，比按 MemFree 算更低', async () => {
      const { parseLinuxMeminfo } = await loadModule();
      const usage = parseLinuxMeminfo(LINUX_MEMINFO);
      expect(usage).toBeLessThan(85);
    });

    it('缺少 MemAvailable 时返回 null', async () => {
      const { parseLinuxMeminfo } = await loadModule();
      expect(parseLinuxMeminfo('MemTotal: 100 kB\nMemFree: 1 kB\n')).toBeNull();
    });

    it('缺少 MemTotal 时返回 null', async () => {
      const { parseLinuxMeminfo } = await loadModule();
      expect(parseLinuxMeminfo('MemAvailable: 100 kB\n')).toBeNull();
    });

    it('MemAvailable 为 0 时返回 100 而不是 null', async () => {
      const { parseLinuxMeminfo } = await loadModule();
      expect(parseLinuxMeminfo('MemTotal: 100 kB\nMemAvailable: 0 kB\n')).toBeCloseTo(100, 5);
    });
  });

  describe('parseLinuxSwaps', () => {
    it('跳过表头并按 KB 累加多行', async () => {
      const { parseLinuxSwaps } = await loadModule();
      expect(parseLinuxSwaps(LINUX_SWAPS)).toEqual({
        totalBytes: (4194300 + 1048576) * 1024,
        usedBytes: 1048575 * 1024,
      });
    });

    it('Size 全为 0 时忽略 swap（返回 null）', async () => {
      const { parseLinuxSwaps } = await loadModule();
      expect(
        parseLinuxSwaps('Filename\t\t\t\tType\t\tSize\tUsed\tPriority\n/dev/sda2\tpartition\t0\t0\t-2\n')
      ).toBeNull();
    });

    it('只有表头时返回 null', async () => {
      const { parseLinuxSwaps } = await loadModule();
      expect(parseLinuxSwaps('Filename\t\t\t\tType\t\tSize\tUsed\tPriority\n')).toBeNull();
    });
  });

  describe('parseVmStat', () => {
    it('可用页 = free + inactive + speculative，乘以 page size', async () => {
      const { parseVmStat } = await loadModule();
      expect(parseVmStat(VM_STAT)).toEqual({
        availableBytes: (373307 + 245760 + 16384) * 4096,
        pageSize: 4096,
      });
    });

    it('缺少 page size 时返回 null', async () => {
      const { parseVmStat } = await loadModule();
      expect(parseVmStat('Pages free:  100.\nPages inactive:  10.\n')).toBeNull();
    });

    it('缺少全部页计数时返回 null', async () => {
      const { parseVmStat } = await loadModule();
      expect(parseVmStat('Mach Virtual Memory Statistics: (page size of 4096 bytes)')).toBeNull();
    });
  });

  describe('parseSwapusage', () => {
    it('解析 M 单位的 total / used', async () => {
      const { parseSwapusage } = await loadModule();
      expect(parseSwapusage(SWAPUSAGE)).toEqual({
        totalBytes: 4096 * 1024 ** 2,
        usedBytes: 2732 * 1024 ** 2,
      });
    });

    it('支持 G / K 单位和无单位', async () => {
      const { parseSwapusage } = await loadModule();
      expect(parseSwapusage('total = 2.00G  used = 1.00G  free = 1.00G')).toEqual({
        totalBytes: 2 * 1024 ** 3,
        usedBytes: 1024 ** 3,
      });
      expect(parseSwapusage('total = 2048K  used = 512K  free = 1536K')).toEqual({
        totalBytes: 2048 * 1024,
        usedBytes: 512 * 1024,
      });
      expect(parseSwapusage('total = 1000  used = 250  free = 750')).toEqual({ totalBytes: 1000, usedBytes: 250 });
    });

    it('缺少 used 时返回 null', async () => {
      const { parseSwapusage } = await loadModule();
      expect(parseSwapusage('total = 4096.00M')).toBeNull();
    });

    it('total 为 0 时返回 null', async () => {
      const { parseSwapusage } = await loadModule();
      expect(parseSwapusage('total = 0.00M  used = 0.00M  free = 0.00M')).toBeNull();
    });
  });

  describe('computeMemoryUsage', () => {
    it('取内存使用率和 swap 使用率的较大值', async () => {
      const { computeMemoryUsage } = await loadModule();
      const swap = { totalBytes: 100, usedBytes: 95 };
      expect(computeMemoryUsage({ ramUsagePercent: 50, swap })).toBe(95);
      expect(computeMemoryUsage({ ramUsagePercent: 98, swap })).toBe(98);
    });

    it('没有 swap 时只用内存使用率', async () => {
      const { computeMemoryUsage } = await loadModule();
      expect(computeMemoryUsage({ ramUsagePercent: 61.234, swap: null })).toBe(61.23);
    });

    it('内存使用率未知时只用 swap 使用率', async () => {
      const { computeMemoryUsage } = await loadModule();
      expect(computeMemoryUsage({ ramUsagePercent: null, swap: { totalBytes: 200, usedBytes: 50 } })).toBe(25);
    });

    it('两者都未知时返回 null', async () => {
      const { computeMemoryUsage } = await loadModule();
      expect(computeMemoryUsage({ ramUsagePercent: null, swap: null })).toBeNull();
    });

    it('四舍五入到两位小数', async () => {
      const { computeMemoryUsage } = await loadModule();
      expect(computeMemoryUsage({ ramUsagePercent: 33.333333, swap: null })).toBe(33.33);
      expect(computeMemoryUsage({ ramUsagePercent: 33.335, swap: null })).toBe(33.34);
    });

    it('夹在 [0, 100]', async () => {
      const { computeMemoryUsage } = await loadModule();
      expect(computeMemoryUsage({ ramUsagePercent: 120, swap: null })).toBe(100);
      expect(computeMemoryUsage({ ramUsagePercent: -5, swap: null })).toBe(0);
      expect(computeMemoryUsage({ ramUsagePercent: null, swap: { totalBytes: 10, usedBytes: 50 } })).toBe(100);
    });
  });
});

describe('getMemoryUsage 取数 / 缓存 / 回退', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    const { resetMemoryUsageCache } = await loadModule();
    resetMemoryUsageCache();
  });

  it('Linux：读 /proc/meminfo 和 /proc/swaps，结果受 swap 拉高', async () => {
    osMock.platform.mockReturnValue('linux');
    fsMock.readFileSync.mockImplementation((path: string) => {
      if (path === '/proc/meminfo') return LINUX_MEMINFO;
      if (path === '/proc/swaps') return LINUX_SWAPS;
      throw new Error(`unexpected path: ${path}`);
    });
    const { getMemoryUsage } = await loadModule();

    // 内存 50%，swap 1048575/(4194300+1048576) = 20% → 取 50
    expect(getMemoryUsage()).toBe(50);
    expect(fsMock.readFileSync).toHaveBeenCalledWith('/proc/meminfo', 'utf8');
    expect(fsMock.readFileSync).toHaveBeenCalledWith('/proc/swaps', 'utf8');
  });

  it('Linux：/proc/swaps 读不到时只用内存使用率', async () => {
    osMock.platform.mockReturnValue('linux');
    fsMock.readFileSync.mockImplementation((path: string) => {
      if (path === '/proc/meminfo') return LINUX_MEMINFO;
      throw new Error('ENOENT');
    });
    const { getMemoryUsage } = await loadModule();

    expect(getMemoryUsage()).toBe(50);
  });

  it('macOS：用 vm_stat 和 sysctl vm.swapusage，取较大值', async () => {
    osMock.platform.mockReturnValue('darwin');
    osMock.totalmem.mockReturnValue(16 * 1024 ** 3);
    childProcessMock.execFileSync.mockImplementation((cmd: string) => {
      if (cmd === 'vm_stat') return VM_STAT;
      if (cmd === 'sysctl') return SWAPUSAGE;
      throw new Error(`unexpected cmd: ${cmd}`);
    });
    const { getMemoryUsage } = await loadModule();

    // 内存使用率 = 1 - 635451*4096/16G ≈ 84.85%，swap = 2732/4096 ≈ 66.7% → 取 84.85
    expect(getMemoryUsage()).toBe(84.85);
    expect(childProcessMock.execFileSync).toHaveBeenCalledWith('vm_stat', { encoding: 'utf8' });
    expect(childProcessMock.execFileSync).toHaveBeenCalledWith('sysctl', ['-n', 'vm.swapusage'], { encoding: 'utf8' });
  });

  it('macOS：vm_stat 输出无法解析时回退到 freemem 公式，忽略 swap', async () => {
    osMock.platform.mockReturnValue('darwin');
    osMock.totalmem.mockReturnValue(8000);
    osMock.freemem.mockReturnValue(2000);
    childProcessMock.execFileSync.mockImplementation((cmd: string) => {
      if (cmd === 'vm_stat') return 'garbage';
      return SWAPUSAGE;
    });
    const { getMemoryUsage } = await loadModule();

    expect(getMemoryUsage()).toBe(75);
  });

  it('macOS：vm_stat 抛错时回退到 freemem 公式', async () => {
    osMock.platform.mockReturnValue('darwin');
    osMock.totalmem.mockReturnValue(8000);
    osMock.freemem.mockReturnValue(4000);
    childProcessMock.execFileSync.mockImplementation(() => {
      throw new Error('spawn failed');
    });
    const { getMemoryUsage } = await loadModule();

    expect(getMemoryUsage()).toBe(50);
  });

  it('其它平台直接回退到 freemem 公式', async () => {
    osMock.platform.mockReturnValue('win32');
    osMock.totalmem.mockReturnValue(10000);
    osMock.freemem.mockReturnValue(1000);
    const { getMemoryUsage } = await loadModule();

    expect(getMemoryUsage()).toBe(90);
    expect(fsMock.readFileSync).not.toHaveBeenCalled();
    expect(childProcessMock.execFileSync).not.toHaveBeenCalled();
  });

  it('20 秒内重复调用走缓存，不重复取数', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T00:00:00.000Z'));
    try {
      osMock.platform.mockReturnValue('linux');
      fsMock.readFileSync.mockImplementation((path: string) =>
        path === '/proc/meminfo' ? LINUX_MEMINFO : LINUX_SWAPS
      );
      const { getMemoryUsage } = await loadModule();

      // 每次取数读 3 个文件：cgroup memory.max（这里读不到有效上限，回退）+ /proc/meminfo + /proc/swaps
      expect(getMemoryUsage()).toBe(50);
      expect(getMemoryUsage()).toBe(50);
      expect(fsMock.readFileSync).toHaveBeenCalledTimes(3);

      vi.setSystemTime(new Date('2026-12-05T00:00:10.000Z'));
      expect(getMemoryUsage()).toBe(50);
      expect(fsMock.readFileSync).toHaveBeenCalledTimes(3);

      // 过期后重新取数
      const stressed = LINUX_MEMINFO.replace('MemAvailable:    8192000', 'MemAvailable:    1638400');
      fsMock.readFileSync.mockImplementation((path: string) => (path === '/proc/meminfo' ? stressed : LINUX_SWAPS));
      vi.setSystemTime(new Date('2026-12-05T00:00:21.000Z'));
      expect(getMemoryUsage()).toBe(90);
      expect(fsMock.readFileSync).toHaveBeenCalledTimes(6);
    } finally {
      vi.useRealTimers();
    }
  });
});
