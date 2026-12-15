import { describe, expect, it, vi } from 'vitest';

import { onWayland, waylandClipboard } from './wayland-clipboard.js';

const system = () => ({ readText: vi.fn(async () => 'x'), writeText: vi.fn(async () => undefined) });

describe('the clipboard on Wayland', () => {
  it('is cleared through X11, and nothing is written', async () => {
    const held = system();
    await waylandClipboard(held, async () => true).clear();
    expect(held.writeText).not.toHaveBeenCalled();
  });

  it.each([
    ['could not', async () => false],
    ['failed', async () => Promise.reject(new Error('no X11'))],
  ])('is written over when X11 %s', async (_, clear) => {
    const held = system();
    await waylandClipboard(held, clear).clear();
    expect(held.writeText).toHaveBeenCalledExactlyOnceWith(' ');
  });

  it('is used only in a Wayland session on Linux', () => {
    expect(onWayland('linux', { WAYLAND_DISPLAY: 'wayland-0' })).toBe(true);
    expect(onWayland('linux', {})).toBe(false);
    expect(onWayland('darwin', { WAYLAND_DISPLAY: 'wayland-0' })).toBe(false);
  });
});
