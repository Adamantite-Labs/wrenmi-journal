import type { SystemClipboard } from './guarded-clipboard.js';

export function onWayland(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): boolean {
  return platform === 'linux' && (env['WAYLAND_DISPLAY'] ?? '') !== '';
}

/**
 * On Wayland, Electron's clear and an empty write leave the clipboard as it was. A space does
 * replace it, but only while the window is in front, so it is what is tried when X11 is not there.
 */
export function waylandClipboard(
  system: Omit<SystemClipboard, 'clear'>,
  clearThroughX11: () => Promise<boolean>,
): SystemClipboard {
  return {
    readText: () => system.readText(),
    writeText: (text) => system.writeText(text),
    clear: async () => {
      if (!(await clearThroughX11().catch(() => false))) await system.writeText(' ');
    },
  };
}
