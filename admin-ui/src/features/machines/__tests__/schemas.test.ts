import { describe, expect, it } from 'vitest';
import { machineFormSchema, machineListParamsSchema } from '../schemas';

describe('machineListParamsSchema (AC-machines-44)', () => {
  it('applies defaults for empty input and strips drawer param machine', () => {
    const parsed = machineListParamsSchema.parse({ machine: 'machine-a' });
    expect(parsed).toEqual({
      status: undefined,
      q: undefined,
      sort: 'hostname',
      order: 'asc',
    });
    expect('machine' in parsed).toBe(false);
  });

  it('falls back invalid values to defaults', () => {
    const parsed = machineListParamsSchema.parse({
      status: 'foo',
      q: 'a'.repeat(101),
      sort: 'cpu',
      order: 'up',
    });
    expect(parsed).toEqual({
      status: undefined,
      q: undefined,
      sort: 'hostname',
      order: 'asc',
    });
  });

  it('trims q and preserves valid values', () => {
    const parsed = machineListParamsSchema.parse({
      status: 'busy',
      q: '  gpu-node-01  ',
      sort: 'lastSeen',
      order: 'desc',
    });
    expect(parsed).toEqual({
      status: 'busy',
      q: 'gpu-node-01',
      sort: 'lastSeen',
      order: 'desc',
    });
  });

  it('normalizes whitespace-only q to undefined', () => {
    const parsed = machineListParamsSchema.parse({ q: '   ' });
    expect(parsed.q).toBeUndefined();
  });
});

describe('machineFormSchema (AC-machines-45)', () => {
  const validBase = {
    hostname: 'gpu-node-01',
    ip: '192.0.2.10',
    grpcPort: 50051,
    proxyPort: 3000,
    maxInstances: 10,
    schedulingTier: 'primary' as const,
  };

  it('accepts full 5 fields and optional empty ports', () => {
    expect(machineFormSchema.safeParse(validBase).success).toBe(true);
    const minimal = machineFormSchema.safeParse({
      hostname: 'node-02',
      ip: '0.0.0.0',
      grpcPort: undefined,
      proxyPort: Number.NaN,
      maxInstances: 1,
      schedulingTier: 'primary',
    });
    expect(minimal.success).toBe(true);
    if (minimal.success) {
      expect(minimal.data.grpcPort).toBeUndefined();
      expect(minimal.data.proxyPort).toBeUndefined();
    }
    expect(
      machineFormSchema.safeParse({
        hostname: 'node-03',
        ip: '255.255.255.255',
        grpcPort: 1,
        proxyPort: 65535,
        maxInstances: 1000,
        schedulingTier: 'fallback',
      }).success
    ).toBe(true);
  });

  it('validates hostname empty, whitespace, and max length', () => {
    for (const hostname of ['', '   ']) {
      const res = machineFormSchema.safeParse({ ...validBase, hostname });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.flatten().fieldErrors.hostname).toContain('请输入主机名');
      }
    }
    const tooLong = machineFormSchema.safeParse({ ...validBase, hostname: 'a'.repeat(254) });
    expect(tooLong.success).toBe(false);
    if (!tooLong.success) {
      expect(tooLong.error.flatten().fieldErrors.hostname).toContain('主机名不能超过 253 个字符');
    }
  });

  it('validates IPv4 format and required message', () => {
    const emptyIp = machineFormSchema.safeParse({ ...validBase, ip: '' });
    expect(emptyIp.success).toBe(false);
    if (!emptyIp.success) {
      expect(emptyIp.error.flatten().fieldErrors.ip).toContain('请输入 IP 地址');
    }

    for (const ip of ['256.1.1.1', '192.0.2.1.1', 'abc']) {
      const res = machineFormSchema.safeParse({ ...validBase, ip });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.flatten().fieldErrors.ip).toContain('请输入有效的 IPv4 地址');
      }
    }
  });

  it('validates port bounds, integer requirement, and rejects null', () => {
    for (const port of [0, 65536, 1.5, null]) {
      const res = machineFormSchema.safeParse({ ...validBase, grpcPort: port, proxyPort: port });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.flatten().fieldErrors.grpcPort).toContain('端口必须是 1–65535 的整数');
        expect(res.error.flatten().fieldErrors.proxyPort).toContain('端口必须是 1–65535 的整数');
      }
    }
  });

  it('validates maxInstances bounds and integer requirement', () => {
    for (const maxInstances of [0, 1001, 2.5, Number.NaN]) {
      const res = machineFormSchema.safeParse({ ...validBase, maxInstances });
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.flatten().fieldErrors.maxInstances).toContain('最大实例数必须是 1–1000 的整数');
      }
    }
  });
});
