/** Required: the VFS has no shared memory methods, so one process only. */
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';

interface LockAddon {
  lockAcquire(path: string): unknown;
  lockRelease(handle: unknown): void;
}

const require = createRequire(import.meta.url);
let addon: LockAddon | undefined;

function loadAddon(): LockAddon {
  if (addon !== undefined) return addon;
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'build',
    'Release',
    'wrenmi_vfs.node',
  );
  let loaded: LockAddon;
  try {
    loaded = require(path) as LockAddon;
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

export function containerPath(path: string): string {
  return resolve(path);
}

export class ContainerLock {
  #handle: unknown;
  readonly #addon: LockAddon;
  readonly path: string;
  #held = true;

  constructor(handle: unknown, lockAddon: LockAddon, path: string) {
    this.#handle = handle;
    this.#addon = lockAddon;
    this.path = path;
  }

  get held(): boolean {
    return this.#held;
  }

  release(): void {
    if (!this.#held) return;
    this.#addon.lockRelease(this.#handle);
    this.#handle = undefined;
    this.#held = false;
  }
}

export function acquireContainerLock(path: string): ContainerLock | null {
  const lockAddon = loadAddon();
  const absolute = containerPath(path);
  const handle = lockAddon.lockAcquire(absolute);
  if (handle === undefined || handle === null) return null;
  return new ContainerLock(handle, lockAddon, absolute);
}

export class ContainerBusyError extends Error {
  constructor(readonly path: string) {
    super(`container is already open in another instance: ${path}`);
    this.name = 'ContainerBusyError';
  }
}

export async function withContainerLock<T>(
  path: string,
  fn: (lock: ContainerLock) => T | Promise<T>,
): Promise<T> {
  const lock = acquireContainerLock(path);
  if (lock === null) throw new ContainerBusyError(containerPath(path));
  try {
    return await fn(lock);
  } finally {
    lock.release();
  }
}
