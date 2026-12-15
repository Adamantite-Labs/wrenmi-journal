import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';

export interface CoreDumpStatus {
  readonly supported: boolean;
  readonly disabled: boolean;
  readonly soft: number;
  readonly hard: number;
  readonly errno: number;
  readonly failedCall: string | null;
}

interface CoreDumpAddon {
  disableCoreDumps(): CoreDumpStatus;
}

const require = createRequire(import.meta.url);
let addon: CoreDumpAddon | undefined;

function loadAddon(): CoreDumpAddon {
  if (addon !== undefined) return addon;
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'build',
    'Release',
    'wrenmi_vfs.node',
  );
  let loaded: CoreDumpAddon;
  try {
    loaded = require(path) as CoreDumpAddon;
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

export function disableCoreDumps(): CoreDumpStatus {
  return loadAddon().disableCoreDumps();
}

export function assertCoreDumpsDisabled(
  status: CoreDumpStatus = disableCoreDumps(),
): CoreDumpStatus {
  if (!status.supported) return status;
  if (status.disabled) return status;

  const why =
    status.failedCall === null
      ? `the limit read back as soft=${String(status.soft)} hard=${String(status.hard)} rather than zero`
      : `${status.failedCall} failed with errno ${String(status.errno)}`;
  throw new Error(
    `refusing to start: core dumps could not be disabled — ${why}. ` +
      'This process holds the master key and decrypted entries in memory, and a ' +
      'core file would write both to disk.',
  );
}
