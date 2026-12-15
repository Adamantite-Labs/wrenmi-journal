import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';

export type ClipboardMark = 'marked' | 'unsupported' | 'changed' | 'failed';

interface ClipboardAddon {
  markClipboardConcealed(text: string): ClipboardMark;
  clearClipboardThroughX11(): Promise<boolean>;
}

const require = createRequire(import.meta.url);
let addon: ClipboardAddon | undefined;

function loadAddon(): ClipboardAddon {
  if (addon !== undefined) return addon;
  const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_vfs.node');
  let loaded: ClipboardAddon;
  try {
    loaded = require(path) as ClipboardAddon;
  } catch (error) {
    throw new Error(
      `container VFS addon not found at ${path}. ` +
        'Run: npm run fetch:native && npm run build:addon -w @wrenmi/container',
      { cause: error },
    );
  }
  assertAddonCurrent(loaded, path);
  addon = loaded;
  return addon;
}

export function markClipboardConcealed(text: string): ClipboardMark {
  return loadAddon().markClipboardConcealed(text);
}

/** Empties a Wayland desktop's clipboard, whichever window is in front. False if it could not. */
export function clearClipboardThroughX11(): Promise<boolean> {
  return loadAddon().clearClipboardThroughX11();
}
