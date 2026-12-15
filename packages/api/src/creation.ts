import { randomFillSync } from 'node:crypto';

import {
  DECOY_SEED_BYTES,
  SLOT_COUNT,
  HybridLogicalClock,
  deriveDeviceId,
  deriveKpw,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';
import {
  acquireContainerLock,
  assignSlots,
  capacityFor,
  createContainerFile,
  addKey,
  createVault,
  keepKeys,
  keepRecoveryKey,
  setRecoveryKey,
  openCreatedVault,
  planContainerSize,
  readContainerSnapshot,
  readSlotMetadata,
  FILE_SALT_BYTES,
  type Capacity,
  type JournalAccess,
} from '@wrenmi/container';
import {
  EntryRepository,
  NotebookRepository,
  KeyNameRepository,
  ensureVaultId,
  migrate,
} from '@wrenmi/db';

import { writeOpeningEntries } from './opening-entries.js';
import type { PreparedKey } from './security-keys.js';

const randomBytes: RandomBytesFn = (n) => randomFillSync(new Uint8Array(n));

export const SEED_ENTRY_COUNT = 3;

const UNKEPT_PASSWORD_BYTES = 32;

export interface VaultToCreate {
  readonly password: Uint8Array;
  readonly key?: { readonly record: PreparedKey['record']; readonly secret: Uint8Array; readonly name?: string };
  readonly recoveryKey?: Uint8Array;
}

export interface CreateContainerOptions {
  readonly fileSalt?: Uint8Array;
  readonly path: string;
  readonly vaults: readonly VaultToCreate[];
  readonly deviceId?: Uint8Array;
  readonly seedNowMs?: number;
  readonly presetId?: string;
  readonly containerBytes?: number;
  readonly argon2id: Argon2idFn;
  readonly onProgress?: (progress: CreationProgress) => void;
}

export type CreationPhase = 'writing' | 'sealing';

export interface CreationProgress {
  readonly phase: CreationPhase;
  readonly fraction: number;
  readonly vaultsSealed: number;
  readonly vaultCount: number;
}

export interface CreatedContainerSummary {
  readonly path: string;
  readonly capacity: Capacity;
  readonly vaultCount: number;
}

function wipe(bytes: Uint8Array): void {
  bytes.fill(0);
}

export async function createContainerWithVaults(
  options: CreateContainerOptions,
): Promise<CreatedContainerSummary> {
  const count = options.vaults.length;
  const planned = planContainerSize(randomBytes, {
    ...(options.presetId === undefined ? {} : { presetId: options.presetId }),
    ...(options.containerBytes === undefined ? {} : { containerBytes: options.containerBytes }),
  });
  const slots = assignSlots(count, randomBytes);

  const report = (progress: CreationProgress): void => options.onProgress?.(progress);

  // Every journal records this one instant, so none shows it was made after another.
  const createdAt = options.seedNowMs ?? Date.now();

  await createContainerFile(options.path, randomBytes, {
    regionBytes: planned.regionBytes,
    ...(options.fileSalt === undefined ? {} : { fileSalt: options.fileSalt }),
    ...(options.onProgress === undefined
      ? {}
      : {
          onProgress: (written, total) =>
            report({
              phase: 'writing',
              fraction: total === 0 ? 1 : written / total,
              vaultsSealed: 0,
              vaultCount: count,
            }),
        }),
  });

  report({ phase: 'sealing', fraction: 1, vaultsSealed: 0, vaultCount: count });

  const lock = acquireContainerLock(options.path);
  if (lock === null) throw new Error('the container could not be locked immediately after creation');

  try {
    const fileSalt = (await readContainerSnapshot(options.path)).read(0, FILE_SALT_BYTES);
    const owner = new Map(slots.map((slot, i) => [slot, i]));
    let sealed = 0;
    // Every slot gets a journal, the ones nobody asked for under a password nobody keeps, so creating
    // a container takes as long and writes as much whatever the count.
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const at = owner.get(slot);
      const wanted = at === undefined ? undefined : options.vaults[at]!;
      const password = wanted?.password ?? randomBytes(UNKEPT_PASSWORD_BYTES);
      let kPw: Uint8Array | undefined;
      try {
        kPw = await deriveKpw(options.argon2id, password, fileSalt);
        const vault = await createVault({
          path: options.path,
          slot,
          password,
          argon2id: options.argon2id,
          randomBytes,
          createdAt,
          kPw,
        });
        await seed(
          options.path,
          vault,
          randomBytes(DECOY_SEED_BYTES),
          options.deviceId,
          createdAt,
          wanted?.key?.name,
        );
        const geometry = (await readContainerSnapshot(options.path)).geometry.slots[slot]!;
        const newest = (await readSlotMetadata(options.path, geometry, vault.headerKey)).newest?.header ?? vault.header;
        let access: JournalAccess = { path: options.path, slot, headerKey: vault.headerKey, header: newest, kPw, opener: [kPw], randomBytes };
        access = {
          ...access,
          header: wanted?.recoveryKey === undefined ? await keepRecoveryKey(access) : await setRecoveryKey(access, wanted.recoveryKey),
        };
        if (wanted?.key === undefined) await keepKeys(access);
        else await addKey(access, { record: wanted.key.record, secret: wanted.key.secret, addedAt: createdAt });
      } finally {
        kPw?.fill(0);
        wipe(password);
      }
      if (wanted !== undefined) report({ phase: 'sealing', fraction: 1, vaultsSealed: ++sealed, vaultCount: count });
    }
  } finally {
    for (const vault of options.vaults) wipe(vault.password);
    lock.release();
  }

  return Object.freeze({
    path: options.path,
    capacity: capacityFor(planned.regionBytes),
    vaultCount: count,
  });
}

async function seed(
  path: string,
  created: Awaited<ReturnType<typeof createVault>>,
  vaultSeed: Uint8Array,
  deviceId: Uint8Array | undefined,
  nowMs: number,
  keyName: string | undefined,
): Promise<void> {
  const vault = await openCreatedVault({ path, created, randomBytes });
  try {
    migrate(vault.db);

    const startedAt = Date.now();
    const clockMs = (): number => nowMs + (Date.now() - startedAt);

    const vaultId = ensureVaultId(vault.db, randomBytes);
    new KeyNameRepository({ db: vault.db, masterKey: vault.session.header.masterKey, vaultId, randomBytes }).start(nowMs, keyName);
    const shared = {
      db: vault.db,
      masterKey: vault.session.header.masterKey,
      vaultId,
      clock: new HybridLogicalClock(deviceId ?? deriveDeviceId(vaultSeed), clockMs),
      randomBytes,
      nowMs: clockMs,
    };
    const repo = new EntryRepository(shared);

    const home = new NotebookRepository({ ...shared, entries: repo }).ensureHome();

    writeOpeningEntries({ ...shared, entries: repo, notebookId: home });
  } finally {
    await vault.close();
  }
}

