/**
 * resolveCloudPlacement 单元测试（设计 §3.1 每一行一条）
 * 放置意图只看请求形态 + 账号开关，纯函数不查库
 */
import { describe, it, expect } from 'vitest';
import { resolveCloudPlacement, CloudNotAllowedError } from '../../../services/cloud-placement.js';

describe('resolveCloudPlacement', () => {
  const noLocalCapability = {
    proxy: undefined,
    proxyBypass: undefined,
    sharedUserData: undefined,
    storageStatePath: undefined,
  };

  it('带 proxy → local（代理只有本地机器有）', () => {
    expect(
      resolveCloudPlacement({ options: { ...noLocalCapability, proxy: 'http://192.0.2.1:8080' }, allowCloud: true })
    ).toBe('local');
  });

  it('带 proxyBypass → local', () => {
    expect(
      resolveCloudPlacement({ options: { ...noLocalCapability, proxyBypass: 'example.com' }, allowCloud: true })
    ).toBe('local');
  });

  it('带 sharedUserData → local（共享登录态在远程会话不可用）', () => {
    expect(resolveCloudPlacement({ options: { ...noLocalCapability, sharedUserData: true }, allowCloud: true })).toBe(
      'local'
    );
  });

  it('带 storageStatePath → local（本地登录态文件在云端读不到）', () => {
    expect(
      resolveCloudPlacement({
        options: { ...noLocalCapability, storageStatePath: 'data/state.json' },
        allowCloud: true,
      })
    ).toBe('local');
  });

  it('cloud: false → local（显式要求本地，即使账号开了云端）', () => {
    expect(resolveCloudPlacement({ options: { ...noLocalCapability, cloud: false }, allowCloud: true })).toBe('local');
    expect(resolveCloudPlacement({ options: { ...noLocalCapability, cloud: false }, allowCloud: false })).toBe('local');
  });

  it('cloud: true + 账号开了云端 → remote', () => {
    expect(resolveCloudPlacement({ options: { ...noLocalCapability, cloud: true }, allowCloud: true })).toBe('remote');
  });

  it('cloud: true + 账号没开云端 → 抛 CloudNotAllowedError，文案含「该账号未开通云端浏览器」', () => {
    try {
      resolveCloudPlacement({ options: { ...noLocalCapability, cloud: true }, allowCloud: false });
      expect.fail('应当抛出 CloudNotAllowedError');
    } catch (error) {
      expect(error).toBeInstanceOf(CloudNotAllowedError);
      expect((error as Error).message).toContain('该账号未开通云端浏览器');
    }
  });

  it('不传 cloud + 账号开了云端 → any（主力 / 扩容 / 兜底都能落）', () => {
    expect(resolveCloudPlacement({ options: { ...noLocalCapability }, allowCloud: true })).toBe('any');
  });

  it('不传 cloud + 账号没开云端 → local（行为与从前一致）', () => {
    expect(resolveCloudPlacement({ options: { ...noLocalCapability }, allowCloud: false })).toBe('local');
  });

  it('Demo 会话一律 local（即使账号开了云端、即使显式 cloud: true）', () => {
    expect(resolveCloudPlacement({ options: { ...noLocalCapability }, allowCloud: true, isDemo: true })).toBe('local');
    expect(
      resolveCloudPlacement({ options: { ...noLocalCapability, cloud: true }, allowCloud: true, isDemo: true })
    ).toBe('local');
  });

  it('本地能力字段优先级最高：带 proxy + cloud: true 也落 local 而不是报错', () => {
    expect(
      resolveCloudPlacement({
        options: { ...noLocalCapability, proxy: 'http://192.0.2.1:8080', cloud: true },
        allowCloud: false,
      })
    ).toBe('local');
  });
});
