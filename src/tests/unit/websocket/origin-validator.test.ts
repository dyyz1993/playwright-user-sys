import { describe, expect, it, vi } from 'vitest';
import { validateOrigin } from '../../../services/websocket-proxy/origin-validator.js';

function createSocket() {
  return { destroy: vi.fn(), writable: true } as never;
}

describe('websocket origin validator', () => {
  it('allows a browser origin that matches the public request host', () => {
    const socket = createSocket();
    const allowed = validateOrigin('https://viewer.example.com:8443', socket, {
      headers: { host: 'viewer.example.com:8443' },
    } as never);

    expect(allowed).toBe(true);
  });

  it('rejects a cross-site browser origin', () => {
    const socket = createSocket();
    const allowed = validateOrigin('https://evil.example', socket, {
      headers: { host: 'viewer.example.com:8443' },
    } as never);

    expect(allowed).toBe(false);
  });
});
