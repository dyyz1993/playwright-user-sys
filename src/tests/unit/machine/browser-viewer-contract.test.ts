import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const viewerSource = readFileSync(join(process.cwd(), 'public', 'browser-viewer', 'browser-viewer.js'), 'utf-8');

describe('browser viewer interaction contract', () => {
  it('keeps the calibrated remote cursor off by default', () => {
    expect(viewerSource).toContain('this.remoteCursorEnabled = false;');
    expect(viewerSource).toContain('remoteCursorPreview');
    expect(viewerSource).toContain('remoteCursorCalibrated');
  });

  it('keeps local pointer, direct touch and local zoom paths available', () => {
    expect(viewerSource).toContain("this._touchMode = 'touchpad';");
    expect(viewerSource).toContain('_setTouchMode(mode)');
    expect(viewerSource).toContain('_applyLocalViewerZoom(nextScale)');
    expect(viewerSource).toContain('interactionMode');
  });

  it('keeps tab creation, switching and active-tab rendering', () => {
    expect(viewerSource).toContain("msg.type === 'tabList'");
    expect(viewerSource).toContain("type: 'tab', action: 'switch', tabId: tab.id");
    expect(viewerSource).toContain("type: 'tab', action: 'create'");
    expect(viewerSource).toContain('tabs.find(function(tab) { return tab.active; })');
  });

  it('keeps remote clipboard read and write synchronization', () => {
    expect(viewerSource.match(/navigator\.clipboard\.readText/g)?.length ?? 0).toBeGreaterThan(1);
    expect(viewerSource.match(/navigator\.clipboard\.writeText/g)?.length ?? 0).toBeGreaterThan(1);
    expect(viewerSource).toContain("msg.type === 'clipboard'");
  });

  it('keeps the mobile remote keyboard available', () => {
    expect(viewerSource).toContain('_createRemoteKeyboard()');
    expect(viewerSource).toContain('_toggleRemoteKeyboard(force)');
    expect(viewerSource).toContain('远程键盘');
    expect(viewerSource).toContain('远程输入框');
  });

  it('reports render and buffer statistics to the adaptive stream', () => {
    expect(viewerSource).toContain('sendStreamStats(stats)');
    expect(viewerSource).toContain("type: 'streamStats'");
    expect(viewerSource).toContain('renderMs');
    expect(viewerSource).toContain('bufferedBytes');
  });
});
