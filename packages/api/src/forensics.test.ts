import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  documentWithText,
  encodeState,
  utf8,
  type Argon2idFn,
} from '@wrenmi/core';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  acquireContainerLock,
  changePassword,
  diffImages,
  loadArgon2id,
  NO_MASTER_KEY_RECORDS,
  openVault,
  rotateMasterKey,
  snapshotContainer,
  summarise,
  type ContainerDiff,
  type ContainerImage,
} from '@wrenmi/container';
import { EntryRepository, ensureVaultId, migrate } from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const QUANTA = Number(process.env['WJ_DIFF_QUANTA'] ?? '2');
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const DAILY = 'the journal this person actually writes in';
const OTHERS = ['the journal they would hand over', 'and the second one'];
const PASSWORDS = [DAILY, ...OTHERS];

let workspace = '';
let home = '';
let images = '';
let path = '';
let argon2id: Argon2idFn;
let lock: ReturnType<typeof acquireContainerLock> = null;
let snapshots = 0;
const slotOf = new Map<string, number>();

async function snapshot(): Promise<ContainerImage> {
  snapshots += 1;
  return snapshotContainer(path, join(images, `image-${String(snapshots)}.bin`));
}

async function inVault<T>(
  password: string,
  fn: (repo: EntryRepository) => T,
): Promise<{ result: T; slot: number }> {
  const vault = await openVault({ path, password: utf8(password), argon2id, randomBytes });
  if (vault === null) throw new Error(`the vault for ${password} did not open`);
  try {
    migrate(vault.db);
    const repo = new EntryRepository({
      db: vault.db,
      masterKey: vault.session.header.masterKey,
      vaultId: ensureVaultId(vault.db, randomBytes),
      clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
      randomBytes,
      nowMs: () => Date.now(),
    });
    return { result: fn(repo), slot: vault.session.slot };
  } finally {
    await vault.close();
  }
}

function report(title: string, diff: ContainerDiff): void {
  const slots = diff.slotsTouched.map(String).join(', ');
  console.log(
    `${title}: ${String(diff.ranges.length)} range(s) across ${String(diff.slotsTouched.length)} slot(s) [${slots}], ` +
      `${String(diff.differingBytes)} bytes differing in ${String(diff.changedExtentBytes)} bytes of pages, ` +
      `length ${String(diff.beforeSize)} → ${String(diff.afterSize)}`,
  );
  for (const line of summarise(diff)) console.log(`    ${line}`);
}

describe.skipIf(!addonBuilt)('two copies of a container, compared', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'forensics-'));
    home = join(workspace, 'home');
    images = join(workspace, 'images');
    mkdirSync(home);
    mkdirSync(images);
    argon2id = await loadArgon2id();
    path = join(home, 'container');

    await createContainerWithVaults({
      path,
      vaults: PASSWORDS.map((password) => ({ password: utf8(password) })),
      containerBytes: QUANTUM_BYTES * QUANTA * SLOT_COUNT + 65536,
      argon2id,
    });

    lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');

    for (const password of PASSWORDS) {
      const { slot } = await inVault(password, () => undefined);
      slotOf.set(password, slot);
    }
    console.log(
      `container ${String(statSync(path).size)} bytes, slots ${PASSWORDS.map((p) => String(slotOf.get(p))).join('/')}`,
    );
  }, 600_000);

  afterAll(() => {
    lock?.release();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('assigned every vault a slot of its own', () => {
    expect(slotOf.size).toBe(PASSWORDS.length);
    expect(new Set(slotOf.values()).size).toBe(PASSWORDS.length);
  });

  it('leaves the container byte-identical while a vault is open', async () => {
    const before = await snapshot();
    const vault = await openVault({ path, password: utf8(OTHERS[0]!), argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open');
    try {
      const diff = await diffImages(before, await snapshot());
      report('mounted, not yet closed', diff);
      expect(vault.session.slot).toBe(slotOf.get(OTHERS[0]!));
      expect(diff.identical).toBe(true);
      expect(diff.ranges).toEqual([]);
    } finally {
      await vault.close();
    }
  }, 600_000);

  it('changes no byte when a vault is opened and closed, having done nothing', async () => {
    const before = await snapshot();
    const vault = await openVault({ path, password: utf8(OTHERS[0]!), argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open');
    await vault.close();
    const diff = await diffImages(before, await snapshot());
    report('open and close, nothing read or written', diff);

    expect(diff.sizeDelta).toBe(0);
    expect(diff.identical).toBe(true);
    expect(diff.ranges).toEqual([]);
  }, 600_000);

  it('confines a write to the slot it was written in', async () => {
    const slot = slotOf.get(OTHERS[0]!)!;
    const before = await snapshot();
    await inVault(OTHERS[0]!, (repo) => {
      repo.create({
        title: 'a Tuesday',
        bodyState: encodeState(documentWithText('nothing in particular happened today')),
      });
    });
    const diff = await diffImages(before, await snapshot());
    report('one entry written', diff);

    expect(diff.ranges.length).toBeGreaterThan(0);
    expect(diff.differingBytes).toBeGreaterThan(0);
    expect(diff.sizeDelta).toBe(0);
    expect(diff.slotsTouched).toEqual([slot]);
    expect(diff.ranges.every((range) => range.region.slot === slot)).toBe(true);
  }, 600_000);

  it('touches a disjoint region for each vault written', async () => {
    const seen = new Map<string, readonly number[]>();
    for (const password of PASSWORDS) {
      const before = await snapshot();
      await inVault(password, (repo) => {
        repo.create({
          title: 'another day',
          bodyState: encodeState(documentWithText('a second entry, in a different vault')),
        });
      });
      const diff = await diffImages(before, await snapshot());
      report(`write in slot ${String(slotOf.get(password))}`, diff);
      expect(diff.sizeDelta).toBe(0);
      expect(diff.ranges.length).toBeGreaterThan(0);
      seen.set(password, diff.slotsTouched);
    }

    expect(seen.size).toBe(PASSWORDS.length);
    for (const password of PASSWORDS) {
      expect(seen.get(password)).toEqual([slotOf.get(password)]);
    }
    const all = [...seen.values()].flat();
    expect(new Set(all).size).toBe(all.length);
  }, 900_000);

  it('confines an edit and a deletion to the slot they happened in', async () => {
    const slot = slotOf.get(OTHERS[1]!)!;
    const { result: docId } = await inVault(OTHERS[1]!, (repo) =>
      repo.create({
        title: 'to be revised',
        bodyState: encodeState(documentWithText('a first draft of something')),
      }),
    );

    for (const [label, act] of [
      ['update', (repo: EntryRepository) => repo.update(docId, { title: 'revised' })],
      ['soft delete', (repo: EntryRepository) => repo.softDelete(docId)],
      ['purge', (repo: EntryRepository) => repo.purge(docId)],
    ] as const) {
      const before = await snapshot();
      const { result: changed } = await inVault(OTHERS[1]!, act);
      const diff = await diffImages(before, await snapshot());
      report(label, diff);

      expect(changed, `${label} did not change anything`).toBe(true);
      expect(diff.ranges.length).toBeGreaterThan(0);
      expect(diff.sizeDelta).toBe(0);
      expect(diff.slotsTouched).toEqual([slot]);
    }
  }, 900_000);

  it('confines a password change to the slot whose password changed', async () => {
    const slot = slotOf.get(OTHERS[1]!)!;
    const replacement = 'a different passphrase entirely';

    const before = await snapshot();
    const changed = await changePassword({
      path,
      oldPassword: utf8(OTHERS[1]!),
      newPassword: utf8(replacement),
      argon2id,
      randomBytes,
    });
    const diff = await diffImages(before, await snapshot());
    report('password change', diff);

    expect(changed).not.toBeNull();
    expect(changed!.wraps.length).toBeGreaterThan(0);
    expect(changed!.slot).toBe(slot);
    expect(diff.ranges.length).toBeGreaterThan(0);
    expect(diff.sizeDelta).toBe(0);
    expect(diff.slotsTouched).toEqual([slot]);
    expect(new Set(diff.ranges.map((range) => range.region.kind))).toEqual(new Set(['slot-meta']));

    const restored = await changePassword({
      path,
      oldPassword: utf8(replacement),
      newPassword: utf8(OTHERS[1]!),
      argon2id,
      randomBytes,
    });
    expect(restored?.wraps.length).toBeGreaterThan(0);
  }, 900_000);

  it('confines a master-key rotation to the slot being rotated', async () => {
    const solo = join(home, '..', 'solo');
    mkdirSync(solo, { recursive: true });
    const soloPath = join(solo, 'container');
    const password = 'the only vault in this file';
    await createContainerWithVaults({
      path: soloPath,
      vaults: [{ password: utf8(password) }],
      containerBytes: QUANTUM_BYTES * QUANTA * SLOT_COUNT + 65536,
      argon2id,
    });

    const soloLock = acquireContainerLock(soloPath);
    if (soloLock === null) throw new Error('could not lock the second container');
    try {
      const vault = await openVault({ path: soloPath, password: utf8(password), argon2id, randomBytes });
      if (vault === null) throw new Error('the solo vault did not open');
      let slot = -1;
      try {
        slot = vault.session.slot;
        migrate(vault.db);
        const repo = new EntryRepository({
          db: vault.db,
          masterKey: vault.session.header.masterKey,
          vaultId: ensureVaultId(vault.db, randomBytes),
          clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
          randomBytes,
          nowMs: () => Date.now(),
        });
        repo.create({
          title: 'something to re-key',
          bodyState: encodeState(documentWithText('a row that has to survive the rotation')),
        });
      } finally {
        await vault.close();
      }

      const before = await snapshotContainer(soloPath, join(images, 'solo-before.bin'));
      const rotated = await rotateMasterKey({
        path: soloPath,
        password: utf8(password),
        argon2id,
        randomBytes,
        reencrypt: NO_MASTER_KEY_RECORDS,
      });
      const diff = await diffImages(
        before,
        await snapshotContainer(soloPath, join(images, 'solo-after.bin')),
      );
      report('master-key rotation', diff);

      expect(rotated).not.toBeNull();
      expect(rotated!.keyEpoch).toBeGreaterThan(0);
      expect(rotated!.slot).toBe(slot);
      expect(diff.ranges.length).toBeGreaterThan(0);
      expect(diff.sizeDelta).toBe(0);
      expect(diff.slotsTouched).toEqual([slot]);
      expect(readdirSync(solo)).toEqual(['container']);
    } finally {
      soloLock.release();
    }
  }, 900_000);

  it('never puts a file beside the container', async () => {
    expect(readdirSync(home)).toEqual(['container']);
  });

  it('is all that is claimed', () => {
    expect(slotOf.size).toBe(PASSWORDS.length);
    expect(new Set(slotOf.values()).size).toBe(PASSWORDS.length);
  });
});
