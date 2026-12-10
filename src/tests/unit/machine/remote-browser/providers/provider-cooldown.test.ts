/**
 * 失败后冷却（provider-cooldown）单元测试。
 * 时钟全部注入（now），不 sleep：失败进冷却 / Retry-After 遵守与封顶 /
 * 鉴权错误更长 / 到期恢复 / 成功清零 / Retry-After 两种格式解析。
 */
import { describe, it, expect } from 'vitest';
import { ProviderCooldown, parseRetryAfterSeconds } from '../../../../../machine/remote-browser/provider-cooldown.js';

describe('parseRetryAfterSeconds', () => {
  it('delta-seconds：整数秒原样返回', () => {
    expect(parseRetryAfterSeconds('120', 1_000)).toBe(120);
    expect(parseRetryAfterSeconds(' 0 ', 1_000)).toBe(0);
  });

  it('HTTP-date：按当前时钟换算成剩余秒数', () => {
    const nowMs = 1_700_000_000_000;
    const date = new Date(nowMs + 30_000).toUTCString();
    expect(parseRetryAfterSeconds(date, nowMs)).toBe(30);
  });

  it('过去的 HTTP-date：返回 0（立即重试）', () => {
    const nowMs = 1_700_000_000_000;
    const date = new Date(nowMs - 30_000).toUTCString();
    expect(parseRetryAfterSeconds(date, nowMs)).toBe(0);
  });

  it('解析不了的值 / 空值：返回 null（调用方按默认时长冷却）', () => {
    expect(parseRetryAfterSeconds('soon', 1_000)).toBeNull();
    expect(parseRetryAfterSeconds('', 1_000)).toBeNull();
    expect(parseRetryAfterSeconds(undefined, 1_000)).toBeNull();
    expect(parseRetryAfterSeconds(null, 1_000)).toBeNull();
  });
});

describe('ProviderCooldown', () => {
  it('默认 60 秒冷却：check 拒绝并带剩余秒数与失败摘要，到期恢复', () => {
    let nowMs = 1_700_000_000_000;
    const cooldown = new ProviderCooldown({ now: () => nowMs });

    expect(cooldown.check().ok).toBe(true);
    cooldown.noteFailure({});

    const rejected = cooldown.check();
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) {
      expect(rejected.reason).toContain('冷却中');
      expect(rejected.reason).toContain('剩余 60 秒');
      expect(rejected.reason).toContain('网络错误');
    }

    nowMs += 59_000;
    expect(cooldown.check().ok).toBe(false);
    nowMs += 1_000;
    expect(cooldown.check().ok).toBe(true);
  });

  it('Retry-After 被遵守：429 带 retry-after=120 时冷却 120 秒（不是默认 60）', () => {
    let nowMs = 1_700_000_000_000;
    const cooldown = new ProviderCooldown({ now: () => nowMs });
    cooldown.noteFailure({ status: 429, retryAfterRaw: '120' });

    nowMs += 60_000;
    expect(cooldown.check().ok).toBe(false);
    nowMs += 59_000;
    expect(cooldown.check().ok).toBe(false);
    nowMs += 1_000;
    expect(cooldown.check().ok).toBe(true);
  });

  it('Retry-After 封顶 1 小时：厂商给再久也不超过 3600 秒', () => {
    let nowMs = 1_700_000_000_000;
    const cooldown = new ProviderCooldown({ now: () => nowMs });
    cooldown.noteFailure({ status: 429, retryAfterRaw: '999999' });

    nowMs += 3_600_000;
    expect(cooldown.check().ok).toBe(true);
  });

  it('401 / 403 鉴权错误冷却 10 分钟，reason 里只有状态码', () => {
    let nowMs = 1_700_000_000_000;
    const cooldown = new ProviderCooldown({ now: () => nowMs });
    cooldown.noteFailure({ status: 401 });

    nowMs += 60_000;
    expect(cooldown.check().ok).toBe(false);
    const rejected = cooldown.check();
    if (!rejected.ok) {
      expect(rejected.reason).toContain('鉴权失败 HTTP 401');
    }
    nowMs += 600_000;
    expect(cooldown.check().ok).toBe(true);

    cooldown.noteFailure({ status: 403 });
    nowMs += 600_000 - 1_000;
    expect(cooldown.check().ok).toBe(false);
    nowMs += 1_000;
    expect(cooldown.check().ok).toBe(true);
  });

  it('传整个 error 对象也行（带 status / retryAfterRaw 字段的错误）', () => {
    let nowMs = 1_700_000_000_000;
    const cooldown = new ProviderCooldown({ now: () => nowMs });
    const httpLikeError = Object.assign(new Error('[remote-browser:x] 创建失败: HTTP 429'), {
      status: 429,
      retryAfterRaw: '30',
    });
    cooldown.noteFailure(httpLikeError);

    nowMs += 29_000;
    expect(cooldown.check().ok).toBe(false);
    nowMs += 1_000;
    expect(cooldown.check().ok).toBe(true);
  });

  it('成功一次清零：冷却中创建成功后立即恢复', () => {
    const nowMs = 1_700_000_000_000;
    const cooldown = new ProviderCooldown({ now: () => nowMs });
    cooldown.noteFailure({ status: 500 });
    expect(cooldown.check().ok).toBe(false);

    cooldown.noteSuccess();
    expect(cooldown.check().ok).toBe(true);
    // 清零后再失败，重新按默认时长冷却
    cooldown.noteFailure({ status: 500 });
    expect(cooldown.check().ok).toBe(false);
  });

  it('冷却状态是纯内存：新实例互不影响（重启即清的等价断言）', () => {
    const nowMs = 1_700_000_000_000;
    const first = new ProviderCooldown({ now: () => nowMs });
    first.noteFailure({ status: 401 });
    expect(new ProviderCooldown({ now: () => nowMs }).check().ok).toBe(true);
  });
});
