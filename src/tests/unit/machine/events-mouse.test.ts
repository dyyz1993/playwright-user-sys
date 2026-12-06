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

  it('ignores duplicate left-button down edges and dispatches release', async () => {
    const down = vi.fn().mockResolvedValue(undefined);
    const up = vi.fn().mockResolvedValue(undefined);
    const move = vi.fn().mockResolvedValue(undefined);
    const page = {
      mouse: { down, up, move },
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
    expect(move).toHaveBeenCalledWith(100, 80, { steps: 1 });
  });

  it('preserves button, double click and modifier state for pointer edges', async () => {
    const rawDispatch = vi.fn().mockResolvedValue(undefined);
    const page = {
      createCDPSession: vi.fn().mockResolvedValue({ send: rawDispatch }),
    } as never;

    await handleMouseEvents(
      'mouseDown',
      { x: 1, y: 2, button: 'right', clickCount: 2, ctrlKey: true },
      page,
      {} as never,
      'session',
      'response'
    );
    await handleMouseEvents(
      'mouseUp',
      { button: 'right', clickCount: 2, ctrlKey: true },
      page,
      {} as never,
      'session',
      'response'
    );

    expect(rawDispatch.mock.calls[0][0]).toBe('Input.dispatchMouseEvent');
    expect(rawDispatch.mock.calls[0][1]).toMatchObject({
      type: 'mousePressed',
      button: 'right',
      clickCount: 2,
      buttons: 2,
      modifiers: 2,
    });
    expect(rawDispatch.mock.calls[1][1]).toMatchObject({
      type: 'mouseReleased',
      button: 'right',
      clickCount: 2,
      buttons: 0,
      modifiers: 2,
    });
  });

  it('keeps context menu on the right button and forwards wheel deltas', async () => {
    const rawDispatch = vi.fn().mockResolvedValue(undefined);
    const wheel = vi.fn().mockResolvedValue(undefined);
    const page = {
      createCDPSession: vi.fn().mockResolvedValue({ send: rawDispatch }),
      mouse: { wheel },
    } as never;

    await handleMouseEvents('contextMenu', { x: 5, y: 6 }, page, {} as never, 'session', 'response');
    await handleMouseEvents('mouseWheel', { deltaX: 8, deltaY: 120 }, page, {} as never, 'session', 'response');

    const mouseEvents = rawDispatch.mock.calls.filter((call) => call[0] === 'Input.dispatchMouseEvent');
    expect(mouseEvents.map((call) => call[1]?.type)).toEqual(['mousePressed', 'mouseReleased', 'mouseWheel']);
    expect(mouseEvents[0][1]).toMatchObject({ button: 'right', clickCount: 1, buttons: 2 });
    expect(mouseEvents[2][1]).toMatchObject({ deltaX: 8, deltaY: 120, x: 100, y: 80 });
  });

  it('reuses one CDP session for wheel events instead of opening one per event', async () => {
    const rawDispatch = vi.fn().mockResolvedValue(undefined);
    const createCDPSession = vi.fn().mockResolvedValue({ send: rawDispatch });
    const page = { createCDPSession } as never;

    for (let i = 0; i < 3; i++) {
      await handleMouseEvents('mouseWheel', { deltaX: 0, deltaY: 120 }, page, {} as never, 'session', 'response');
    }

    expect(createCDPSession).toHaveBeenCalledTimes(1);
    expect(rawDispatch).toHaveBeenCalledTimes(3);
  });

  it('holds the modifiers for keyPress so Ctrl+A from chrome-viewer is not a bare "a"', async () => {
    const keyboard = {
      down: vi.fn().mockResolvedValue(undefined),
      up: vi.fn().mockResolvedValue(undefined),
      press: vi.fn().mockResolvedValue(undefined),
    };
    const page = { keyboard, createCDPSession: vi.fn() } as never;

    await handleMouseEvents('keyPress', { key: 'a', ctrlKey: true }, page, {} as never, 'session', 'response');
    await handleMouseEvents(
      'keyPress',
      { key: 'a', shiftKey: true, altKey: true },
      page,
      {} as never,
      'session',
      'response'
    );
    await handleMouseEvents('keyPress', { key: 'Enter' }, page, {} as never, 'session', 'response');

    // 修饰键先按下、主键按一下、修饰键最后松开
    expect(keyboard.down.mock.calls.map((call) => call[0])).toEqual(['Control', 'Alt', 'Shift']);
    expect(keyboard.press.mock.calls.map((call) => call[0])).toEqual(['a', 'a', 'Enter']);
    expect(keyboard.up.mock.calls.map((call) => call[0])).toEqual(['Control', 'Shift', 'Alt']);
  });

  it('maps numeric buttons from browser-viewer.js (0/1/2) to left/middle/right', async () => {
    const rawDispatch = vi.fn().mockResolvedValue(undefined);
    const page = {
      createCDPSession: vi.fn().mockResolvedValue({ send: rawDispatch }),
    } as never;

    await handleMouseEvents('mouseDown', { x: 1, y: 2, button: 2 }, page, {} as never, 'session', 'response');
    await handleMouseEvents('mouseDown', { x: 1, y: 2, button: 1 }, page, {} as never, 'session', 'response');

    expect(rawDispatch.mock.calls[0][1]).toMatchObject({ type: 'mousePressed', button: 'right', buttons: 2 });
    expect(rawDispatch.mock.calls[1][1]).toMatchObject({ type: 'mousePressed', button: 'middle', buttons: 4 });
  });
});
