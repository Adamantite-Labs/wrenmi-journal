import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';

export type ExitRemoval = 'set' | 'unsupported' | 'failed';

interface ExitRemovalAddon {
  removeAtExit(dir: string): ExitRemoval;
}

const require = createRequire(import.meta.url);
let addon: ExitRemovalAddon | undefined;

function loadAddon(): ExitRemovalAddon {
  if (addon !== undefined) return addon;
  const path = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'Release', 'wrenmi_vfs.node');
  let loaded: ExitRemovalAddon;
  try {
    loaded = require(path) as ExitRemovalAddon;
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

export function removeAtExit(dir: string): ExitRemoval {
  return loadAddon().removeAtExit(dir);
}
