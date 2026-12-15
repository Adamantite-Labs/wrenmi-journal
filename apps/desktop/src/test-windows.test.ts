import { describe, expect, it } from 'vitest';

import { TEST_WINDOWS_BACKGROUND, TEST_WINDOWS_VARIABLE, outOfSight, windowsInBackground } from './test-windows.js';

const asked = { [TEST_WINDOWS_VARIABLE]: TEST_WINDOWS_BACKGROUND };

describe('windows in the background', () => {
  it('is a test run on a Mac or Windows that asked for it', () => {
    expect(windowsInBackground({ packaged: false, platform: 'darwin', env: asked })).toBe(true);
    expect(windowsInBackground({ packaged: false, platform: 'win32', env: asked })).toBe(true);
  });

  it('is never a packaged build, whatever is set', () => {
    expect(windowsInBackground({ packaged: true, platform: 'darwin', env: asked })).toBe(false);
  });

  it('is not Linux, where Xvfb does it, nor a run that did not ask, nor another value', () => {
    expect(windowsInBackground({ packaged: false, platform: 'linux', env: asked })).toBe(false);
    expect(windowsInBackground({ packaged: true, platform: 'win32', env: asked })).toBe(false);
    expect(windowsInBackground({ packaged: false, platform: 'darwin', env: {} })).toBe(false);
    expect(windowsInBackground({ packaged: false, platform: 'darwin', env: { [TEST_WINDOWS_VARIABLE]: '1' } })).toBe(false);
  });

  it('places the window wholly beyond every screen, including one left of or above the main one', () => {
    const size = { width: 1600, height: 1000 };
    const screens = [
      { bounds: { x: 0, y: 0, width: 1792, height: 1120 } },
      { bounds: { x: -2560, y: -400, width: 2560, height: 1440 } },
    ];
    const { x, y } = outOfSight(screens, size);
    for (const { bounds } of screens) {
      const overlaps =
        x < bounds.x + bounds.width && x + size.width > bounds.x && y < bounds.y + bounds.height && y + size.height > bounds.y;
      expect(overlaps).toBe(false);
    }
    expect(x + size.width).toBeLessThan(-2560);
    expect(y + size.height).toBeLessThan(-400);
  });
});
