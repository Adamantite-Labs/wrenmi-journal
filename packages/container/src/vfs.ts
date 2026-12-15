import { deriveFromMasterKey, deriveRegionKeys } from '@wrenmi/core';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { assertAddonCurrent } from './addon-version.js';
import { subRegionsFor, walCheckpointPages, type SlotGeometry } from './geometry.js';
import { containerPath } from './lock.js';
import { REGION_CIPHER_VERSION, type SlotHeader } from './slot-header.js';

export interface SlotSizes {
  readonly dbSize: number;
  readonly walSize: number;
  readonly journalSize: number;
}

export interface MountStatus extends SlotSizes {
  readonly strayOpens: number;
  readonly lastStray: string;
}

export type SqlValue = null | number | bigint | boolean | string | Uint8Array;

export interface RunResult {
  readonly changes: number;
  readonly lastInsertRowid: number;
}

interface VfsAddon {
  register(): void;
  mount(options: Record<string, string | number | Uint8Array>): unknown;
  exec(handle: unknown, sql: string): void;
  query(handle: unknown, sql: string, params?: readonly SqlValue[]): unknown[][];
  run(handle: unknown, sql: string, params?: readonly SqlValue[]): RunResult;
  sizes(handle: unknown): MountStatus;
  settleLength(handle: unknown): void;
  rekey(handle: unknown, key: Uint8Array): void;
  unmount(handle: unknown): MountStatus;
}

const require = createRequire(import.meta.url);
let addon: VfsAddon | undefined;
let registered = false;

function loadAddon(): VfsAddon {
  if (addon !== undefined) return addon;
  const path = join(
    dirname(fileURLToPath(import.meta.url)),
    '..',
    'build',
    'Release',
    'wrenmi_vfs.node',
  );
  let loaded: VfsAddon;
  try {
    loaded = require(path) as VfsAddon;
  } catch (error) {
    throw new Error(
      `container VFS addon not found at ${path}. ` +
        'Run: npm run fetch:native && npm run build:addon -w @wrenmi/container',
      { cause: error },
    );
  }
  assertAddonCurrent(loaded, path);
  addon = loaded;
  if (!registered) {
    addon.register();
    registered = true;
  }
  return addon;
}

export class MountedSlot {
  #handle: unknown;
  readonly #addon: VfsAddon;
  #open = true;

  constructor(handle: unknown, vfs: VfsAddon) {
    this.#handle = handle;
    this.#addon = vfs;
  }

  #assertOpen(): void {
    if (!this.#open) throw new Error('slot is no longer mounted');
  }

  exec(sql: string): void {
    this.#assertOpen();
    this.#addon.exec(this.#handle, sql);
  }

  query(sql: string, params?: readonly SqlValue[]): unknown[][] {
    this.#assertOpen();
    return this.#addon.query(this.#handle, sql, params);
  }

  run(sql: string, params?: readonly SqlValue[]): RunResult {
    this.#assertOpen();
    return this.#addon.run(this.#handle, sql, params);
  }

  status(): MountStatus {
    this.#assertOpen();
    return this.#addon.sizes(this.#handle);
  }

  settleLength(): void {
    this.#assertOpen();
    this.#addon.settleLength(this.#handle);
  }

  rekey(newMasterKey: Uint8Array): Uint8Array {
    this.#assertOpen();
    const dbKey = deriveFromMasterKey(newMasterKey, 'db');
    try {
      this.#addon.rekey(this.#handle, dbKey);
    } finally {
      dbKey.fill(0);
    }
    const salt = this.query('PRAGMA cipher_salt')[0]?.[0];
    if (typeof salt !== 'string' || !/^[0-9a-f]{32}$/i.test(salt)) {
      throw new Error(`re-key did not report a usable cipher salt: ${String(salt)}`);
    }
    return Uint8Array.from(Buffer.from(salt, 'hex'));
  }

  close(): SlotSizes {
    this.#assertOpen();
    const { dbSize, walSize, journalSize } = this.#addon.unmount(this.#handle);
    this.#open = false;
    this.#handle = undefined;
    return { dbSize, walSize, journalSize };
  }
}

export interface MountOptions {
  readonly path: string;
  readonly slot: SlotGeometry;
  readonly header: SlotHeader;
  readonly sizes: SlotSizes;
  readonly regionMasterKey?: Uint8Array;
}

export function mountSlot(options: MountOptions): MountedSlot {
  const vfs = loadAddon();
  const sub = subRegionsFor(options.slot.regionBytes);

  const dbKey = deriveFromMasterKey(options.header.masterKey, 'db');
  const legacy = options.header.version < REGION_CIPHER_VERSION;
  const regionKey = legacy
    ? undefined
    : deriveRegionKeys(options.regionMasterKey ?? options.header.masterKey);
  const handle = vfs.mount({
    path: containerPath(options.path),
    slot: options.slot.index,
    regionOffset: options.slot.offset,
    metaBytes: sub.metaBytes,
    mainBytes: sub.mainBytes,
    walBytes: sub.walBytes,
    journalBytes: sub.journalBytes,
    dbSize: options.sizes.dbSize,
    walSize: options.sizes.walSize,
    journalSize: options.sizes.journalSize,
    key: dbKey,
    cipherSalt: options.header.dbKeySalt,
    ...(regionKey === undefined ? {} : { regionKey }),
  });
  dbKey.fill(0);
  regionKey?.fill(0);

  const mounted = new MountedSlot(handle, vfs);
  try {
    mounted.exec('PRAGMA locking_mode=EXCLUSIVE');
    mounted.exec('PRAGMA journal_mode=WAL');
    mounted.exec(`PRAGMA wal_autocheckpoint=${String(walCheckpointPages(sub.walBytes))}`);
    mounted.exec(`PRAGMA journal_size_limit=${String(sub.walBytes)}`);
    mounted.query('SELECT count(*) FROM sqlite_schema');
    mounted.settleLength();
  } catch (error) {
    mounted.close();
    throw new Error('slot did not open with this key', { cause: error });
  }
  return mounted;
}

export async function withMountedSlot<T>(
  options: MountOptions,
  fn: (slot: MountedSlot) => T | Promise<T>,
): Promise<{ readonly result: T; readonly sizes: SlotSizes }> {
  const mounted = mountSlot(options);
  try {
    const result = await fn(mounted);
    return { result, sizes: mounted.close() };
  } catch (error) {
    try {
      mounted.close();
    } catch { /* ignored */ }
    throw error;
  }
}
