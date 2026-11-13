import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@machine/browser.service.js', () => ({
  browserService: {
    getTransformedCoordinates: vi.fn(() => ({ tx: 100, ty: 80 })),
  },
}));

import { browserService } from '@machine/browser.service.js';
import { handleMouseEvents } from '@machine/session_handlers/events-mouse.js';

describe('mouse event forwarding', () => {
  beforeEach(() => {
    vi.mocked(browserService.getTransformedCoordinates).mockClear();
  });

  it('ignores duplicate left-button down and up edges', async () => {
    const down = vi
      .fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error("'left' is already pressed."));
    const up = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("'left' is not pressed."));
    const page = {
      mouse: { move: vi.fn().mockResolvedValue(undefined), down, up },
    } as never;

    await expect(
      handleMouseEvents('mouseDown', { x: 1, y: 2 }, page, {} as never, 'session', 'response')
    ).resolves.toBe(true);
    await expect(
      handleMouseEvents('mouseDown', { x: 3, y: 4 }, page, {} as never, 'session', 'response')
    ).resolves.toBe(true);
    await expect(handleMouseEvents('mouseUp', {}, page, {} as never, 'session', 'response')).resolves.toBe(true);
    await expect(handleMouseEvents('mouseUp', {}, page, {} as never, 'session', 'response')).resolves.toBe(true);

    expect(down).toHaveBeenCalledTimes(1);
    expect(up).toHaveBeenCalledTimes(2);
  });
});
