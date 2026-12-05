import { describe, it, expect, afterEach } from 'vitest';
import { getJwtSecret as getJwtSecretAuth } from '../../../utils/auth.js';
import { getJwtSecret as getJwtSecretWs } from '../../../services/websocket-proxy/utils.js';

/**
 * getJwtSecret 的两份实现（utils/auth.ts、services/websocket-proxy/utils.ts）
 * 改造只补了"生产环境密钥至少 32 位"的约束，读取时机（调用时读 process.env）和兜底优先级不变。
 */

const TEST_FALLBACK = 'test-secret-key-for-testing-only-32chars';
const DEV_FALLBACK = 'dev-only-secret-key';

function setEnv(nodeEnv: string | undefined, secret: string | undefined): void {
  if (nodeEnv === undefined) {
    delete process.env.NODE_ENV;
  } else {
    process.env.NODE_ENV = nodeEnv;
  }
  if (secret === undefined) {
    delete process.env.JWT_SECRET;
  } else {
    process.env.JWT_SECRET = secret;
  }
}

describe.each([
  ['utils/auth.ts', getJwtSecretAuth],
  ['websocket-proxy/utils.ts', getJwtSecretWs],
] as const)('getJwtSecret（%s）', (_name, getJwtSecret) => {
  const originals = { NODE_ENV: process.env.NODE_ENV, JWT_SECRET: process.env.JWT_SECRET };

  afterEach(() => {
    setEnv(originals.NODE_ENV, originals.JWT_SECRET);
  });

  it('设置了 JWT_SECRET 时优先用它，调用时读取（不缓存）', () => {
    setEnv('test', 'first-secret');
    expect(getJwtSecret()).toBe('first-secret');
    setEnv('test', 'second-secret');
    expect(getJwtSecret()).toBe('second-secret');
  });

  it('未设置时：test 环境用 test 兜底值', () => {
    setEnv('test', undefined);
    expect(getJwtSecret()).toBe(TEST_FALLBACK);
  });

  it('未设置时：development 环境用 dev 兜底值', () => {
    setEnv('development', undefined);
    expect(getJwtSecret()).toBe(DEV_FALLBACK);
  });

  it('非生产环境不限制长度', () => {
    setEnv('test', 'short');
    expect(getJwtSecret()).toBe('short');
    setEnv('development', 'short');
    expect(getJwtSecret()).toBe('short');
  });

  it('生产环境拒绝过短的密钥', () => {
    setEnv('production', 'a'.repeat(31));
    expect(() => getJwtSecret()).toThrow(/至少 32/);
    setEnv('production', 'a'.repeat(32));
    expect(getJwtSecret()).toBe('a'.repeat(32));
  });
});
