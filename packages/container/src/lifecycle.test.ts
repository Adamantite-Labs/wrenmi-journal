import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import {
  ascii,
  deriveKek,
  deriveKpw,
  generateSlotKeys,
  hkdfSha512,
  sealAuthWrap,
  type Argon2idFn,
} from '@wrenmi/core';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, type ContainerGeometry } from './geometry.js';
import { acquireContainerLock, type ContainerLock } from './lock.js';
import {
  SLOT_FLAGS,
  SLOT_HEADER_NONCE_OFFSET,
  newSlotHeader,
  sealSlotHeader,
  type SlotHeader,
} from './slot-header.js';
import type { SlotSizes } from './vfs.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const OLD_PASSWORD = ascii('correct horse battery staple');
const NEW_PASSWORD = ascii('a different passphrase entirely');
const EMPTY: SlotSizes = { dbSize: 0, walSize: 0, journalSize: 0 };

const SLOT = 2;

const argon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(
      Uint8Array.from([...password, ...salt]),
      ascii(`stub/${String(params.m)}/${String(params.t)}/${String(params.p)}`),
      params.dkLen,
    ),
  );

let workspace = '';
let containerFile = '';
let geometry: ContainerGeometry;
let lock: ContainerLock | null = null;
let headerKey: Uint8Array;
let sizes: SlotSizes;

async function makeVault(): Promise<void> {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'lifecycle-'));
  containerFile = join(workspace, 'container.bin');

  const created = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 321 });
  geometry = created.geometry;
  writeFileSync(containerFile, created.bytes);
  lock = acquireContainerLock(containerFile);

  const keys = generateSlotKeys(random);
  headerKey = keys.headerKey;
  const header = newSlotHeader(random, keys.masterKey, Date.now());

  const kPw = await deriveKpw(argon2id, OLD_PASSWORD, created.fileSalt);
  const entry = sealAuthWrap(deriveKek([kPw]), SLOT, 0, headerKey, random);

  const slot = geometry.slots[SLOT]!;
  const { writeAt } = await import('./file.js');
  await writeAt(containerFile, slot.offset, entry);
  await writeAt(
    containerFile,
    slot.offset + SLOT_HEADER_NONCE_OFFSET,
    sealSlotHeader(headerKey, header, random),
  );

  const { withMountedSlot } = await import('./vfs.js');
  const written = await withMountedSlot(
    { path: containerFile, slot, header, sizes: EMPTY },
    (db) => {
      db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
      db.exec("INSERT INTO entries(body) VALUES('the vault survives')");
    },
  );
  sizes = written.sizes;

  await writeAt(
    containerFile,
    slot.offset + SLOT_HEADER_NONCE_OFFSET,
    sealSlotHeader(
      headerKey,
      { ...header, dbSize: sizes.dbSize, walSize: sizes.walSize },
      random,
    ),
  );
}

async function open(password: Uint8Array) {
  const { readContainerSnapshot } = await import('./file.js');
  const { unlockContainer } = await import('./unlock.js');
  const snapshot = await readContainerSnapshot(containerFile);
  return unlockContainer({
    read: snapshot.read,
    fileSize: snapshot.fileSize,
    password,
    argon2id,
  });
}

async function readRow(header: SlotHeader, at: SlotSizes): Promise<unknown> {
  const { withMountedSlot } = await import('./vfs.js');
  const { result } = await withMountedSlot(
    { path: containerFile, slot: geometry.slots[SLOT]!, header, sizes: at },
    (db) => db.query('SELECT body FROM entries')[0]?.[0],
  );
  return result;
}

beforeEach(async () => {
  if (!addonBuilt) return;
  lock?.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  await makeVault();
});

afterAll(() => {
  lock?.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('password change', () => {
  it('swaps which password opens the vault, and nothing else', async () => {
    const before = (await open(OLD_PASSWORD))!;
    const { changePassword } = await import('./password.js');

    const changed = await changePassword({
      path: containerFile,
      oldPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
      argon2id,
      randomBytes: random,
    });
    expect(changed).toEqual({ slot: SLOT, wraps: [0], keysMoved: [], keysRemoved: [] });

    expect(await open(OLD_PASSWORD)).toBeNull();
    const after = (await open(NEW_PASSWORD))!;
    expect(after).not.toBeNull();

    expect(after.headerKey).toEqual(before.headerKey);
    expect(after.header.masterKey).toEqual(before.header.masterKey);
    expect(after.header.keyEpoch).toBe(before.header.keyEpoch);
    expect(after.header.dbKeySalt).toEqual(before.header.dbKeySalt);
    expect(await readRow(after.header, sizes)).toBe('the vault survives');
  });

  it('leaves what the header says alone, and writes nothing outside the two metadata blocks', async () => {
    const before = (await open(OLD_PASSWORD))!;
    const fileBefore = readFileSync(containerFile);

    const { changePassword } = await import('./password.js');
    await changePassword({
      path: containerFile,
      oldPassword: OLD_PASSWORD,
      newPassword: NEW_PASSWORD,
      argon2id,
      randomBytes: random,
    });

    const after = (await open(NEW_PASSWORD))!;
    expect(after.header.masterKey).toEqual(before.header.masterKey);
    expect(after.header.dbKeySalt).toEqual(before.header.dbKeySalt);
    expect(after.header.keyEpoch).toBe(before.header.keyEpoch);

    const fileAfter = readFileSync(containerFile);
    expect(fileAfter.length).toBe(fileBefore.length);
    const slot = geometry.slots[SLOT]!;
    const inside = (i: number): boolean =>
      (i >= slot.offset && i < slot.offset + 4096) ||
      (i >= slot.mirrorOffset && i < slot.mirrorOffset + 4096);
    const outside: number[] = [];
    for (let i = 0; i < fileAfter.length; i++) {
      if (fileAfter[i] !== fileBefore[i] && !inside(i)) outside.push(i);
    }
    expect(outside).toEqual([]);
  });

  it('reports a wrong old password as nothing at all', async () => {
    const { changePassword } = await import('./password.js');
    expect(
      await changePassword({
        path: containerFile,
        oldPassword: ascii('not the password'),
        newPassword: NEW_PASSWORD,
        argon2id,
        randomBytes: random,
      }),
    ).toBeNull();
    expect(await open(OLD_PASSWORD)).not.toBeNull();
  });
});

describe.skipIf(!addonBuilt)('key rotation', () => {
  it('changes MK and the epoch while the password keeps working', async () => {
    const before = (await open(OLD_PASSWORD))!;
    const { NO_MASTER_KEY_RECORDS, rotateMasterKey } = await import('./rotate.js');

    const rotated = await rotateMasterKey({
      path: containerFile,
      password: OLD_PASSWORD,
      argon2id,
      randomBytes: random,
      reencrypt: NO_MASTER_KEY_RECORDS,
    });
    expect(rotated?.slot).toBe(SLOT);
    expect(rotated?.keyEpoch).toBe(before.header.keyEpoch + 1);

    const after = (await open(OLD_PASSWORD))!;
    expect(after).not.toBeNull();
    expect(after.header.masterKey).not.toEqual(before.header.masterKey);
    expect(after.header.keyEpoch).toBe(1);
    expect(after.headerKey).toEqual(before.headerKey);
    expect(after.header.flags & SLOT_FLAGS.rotationPending).toBe(0);

    expect(await readRow(after.header, rotated!.sizes)).toBe('the vault survives');
  });

  it('re-keys the database, so the old K_db no longer opens it', async () => {
    const before = (await open(OLD_PASSWORD))!;
    const { NO_MASTER_KEY_RECORDS, rotateMasterKey } = await import('./rotate.js');
    const rotated = await rotateMasterKey({
      path: containerFile,
      password: OLD_PASSWORD,
      argon2id,
      randomBytes: random,
      reencrypt: NO_MASTER_KEY_RECORDS,
    });

    const { mountSlot } = await import('./vfs.js');
    expect(() =>
      mountSlot({
        path: containerFile,
        slot: geometry.slots[SLOT]!,
        header: before.header,
        sizes: rotated!.sizes,
      }),
    ).toThrow(/did not open with this key/);
  });

  it('seals whatever salt the re-key ended up using', async () => {
    const before = (await open(OLD_PASSWORD))!;
    const { NO_MASTER_KEY_RECORDS, rotateMasterKey } = await import('./rotate.js');
    await rotateMasterKey({
      path: containerFile,
      password: OLD_PASSWORD,
      argon2id,
      randomBytes: random,
      reencrypt: NO_MASTER_KEY_RECORDS,
    });
    const after = (await open(OLD_PASSWORD))!;

    expect(after.header.dbKeySalt).toEqual(before.header.dbKeySalt);

    const slot = geometry.slots[SLOT]!;
    const onDisk = readFileSync(containerFile).subarray(
      slot.offset + slot.subRegions.metaBytes,
      slot.offset + slot.subRegions.metaBytes + 16,
    );
    expect(Buffer.from(after.header.dbKeySalt).equals(onDisk)).toBe(true);
  });

  it('runs the record re-encryption seam inside the mount, before the re-key', async () => {
    const { rotateMasterKey } = await import('./rotate.js');
    const seen: { old: Uint8Array; next: Uint8Array }[] = [];

    const rotated = await rotateMasterKey({
      path: containerFile,
      password: OLD_PASSWORD,
      argon2id,
      randomBytes: random,
      reencrypt: (db, keys) => {
        db.exec("INSERT INTO entries(body) VALUES('written during rotation')");
        seen.push({ old: keys.oldMasterKey, next: keys.newMasterKey });
      },
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]!.old).not.toEqual(seen[0]!.next);

    const after = (await open(OLD_PASSWORD))!;
    const { withMountedSlot } = await import('./vfs.js');
    const { result } = await withMountedSlot(
      { path: containerFile, slot: geometry.slots[SLOT]!, header: after.header, sizes: rotated!.sizes },
      (db) => db.query('SELECT count(*) FROM entries')[0]?.[0],
    );
    expect(result).toBe(2);
  });

  it('reports a wrong password as nothing at all', async () => {
    const { NO_MASTER_KEY_RECORDS, rotateMasterKey } = await import('./rotate.js');
    expect(
      await rotateMasterKey({
        path: containerFile,
        password: ascii('not the password'),
        argon2id,
        randomBytes: random,
        reencrypt: NO_MASTER_KEY_RECORDS,
      }),
    ).toBeNull();
    expect((await open(OLD_PASSWORD))?.header.keyEpoch).toBe(0);
  });
});

describe.skipIf(!addonBuilt)('an interrupted rotation', () => {
  async function markPending(pendingMasterKey: Uint8Array): Promise<void> {
    const opened = (await open(OLD_PASSWORD))!;
    const { writeAt } = await import('./file.js');
    await writeAt(
      containerFile,
      geometry.slots[SLOT]!.offset + SLOT_HEADER_NONCE_OFFSET,
      sealSlotHeader(
        opened.headerKey,
        {
          ...opened.header,
          pendingMasterKey,
          flags: opened.header.flags | SLOT_FLAGS.rotationPending,
        },
        random,
      ),
    );
  }

  it('abandons a rotation whose re-key never committed', async () => {
    const wouldHaveBeen = random(32);
    await markPending(wouldHaveBeen);

    const { resumeRotation } = await import('./rotate.js');
    const resumed = await resumeRotation({
      path: containerFile,
      password: OLD_PASSWORD,
      argon2id,
      randomBytes: random,
    });
    expect(resumed).toEqual({
      slot: SLOT,
      resumed: true,
      databaseWas: 'old',
      keyEpoch: 0,
    });

    const after = (await open(OLD_PASSWORD))!;
    expect(after.header.flags & SLOT_FLAGS.rotationPending).toBe(0);
    expect(after.header.keyEpoch).toBe(0);
    expect(after.header.pendingMasterKey).toEqual(wouldHaveBeen);
    expect(await readRow(after.header, sizes)).toBe('the vault survives');
  });

  it('finishes a rotation whose re-key committed but whose last write was lost', async () => {
    const before = (await open(OLD_PASSWORD))!;
    const { NO_MASTER_KEY_RECORDS, rotateMasterKey, resumeRotation } = await import('./rotate.js');
    const rotated = (await rotateMasterKey({
      path: containerFile,
      password: OLD_PASSWORD,
      argon2id,
      randomBytes: random,
      reencrypt: NO_MASTER_KEY_RECORDS,
    }))!;
    const newMasterKey = (await open(OLD_PASSWORD))!.header.masterKey;

    const { commitSlotMetadata } = await import('./metadata.js');
    await commitSlotMetadata({
      path: containerFile,
      slot: geometry.slots[SLOT]!,
      headerKey: before.headerKey,
      header: {
        ...before.header,
        dbSize: rotated.sizes.dbSize,
        walSize: rotated.sizes.walSize,
        pendingMasterKey: newMasterKey,
        flags: before.header.flags | SLOT_FLAGS.rotationPending,
      },
      randomBytes: random,
    });

    const resumed = await resumeRotation({
      path: containerFile,
      password: OLD_PASSWORD,
      argon2id,
      randomBytes: random,
    });
    expect(resumed?.databaseWas).toBe('new');
    expect(resumed?.keyEpoch).toBe(1);

    const after = (await open(OLD_PASSWORD))!;
    expect(after.header.masterKey).toEqual(newMasterKey);
    expect(after.header.flags & SLOT_FLAGS.rotationPending).toBe(0);
    expect(await readRow(after.header, rotated.sizes)).toBe('the vault survives');
  });

  it('does nothing to a vault with no rotation in flight', async () => {
    const { resumeRotation } = await import('./rotate.js');
    expect(
      await resumeRotation({
        path: containerFile,
        password: OLD_PASSWORD,
        argon2id,
        randomBytes: random,
      }),
    ).toEqual({ slot: SLOT, resumed: false, databaseWas: 'old', keyEpoch: 0 });
  });
});

describe.skipIf(!addonBuilt)('the whole lifecycle, with the production KDF', () => {
  it('creates, changes the password, rotates, and still reads the row', async () => {
    const { loadArgon2id } = await import('./argon2.js');
    const native = await loadArgon2id();

    const created = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 5 });
    const file = join(workspace, 'native.bin');
    writeFileSync(file, created.bytes);

    const held = acquireContainerLock(file);
    expect(held).not.toBeNull();
    try {
      const keys = generateSlotKeys(random);
      const header = newSlotHeader(random, keys.masterKey, Date.now());
      const slot = created.geometry.slots[SLOT]!;

      const kPw = await deriveKpw(native, OLD_PASSWORD, created.fileSalt);
      const { writeAt } = await import('./file.js');
      await writeAt(file, slot.offset, sealAuthWrap(deriveKek([kPw]), SLOT, 0, keys.headerKey, random));
      await writeAt(
        file,
        slot.offset + SLOT_HEADER_NONCE_OFFSET,
        sealSlotHeader(keys.headerKey, header, random),
      );

      const { withMountedSlot } = await import('./vfs.js');
      const seeded = await withMountedSlot({ path: file, slot, header, sizes: EMPTY }, (db) => {
        db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
        db.exec("INSERT INTO entries(body) VALUES('survives the whole lifecycle')");
      });
      await writeAt(
        file,
        slot.offset + SLOT_HEADER_NONCE_OFFSET,
        sealSlotHeader(
          keys.headerKey,
          { ...header, dbSize: seeded.sizes.dbSize, walSize: seeded.sizes.walSize },
          random,
        ),
      );

      const { changePassword } = await import('./password.js');
      const { NO_MASTER_KEY_RECORDS, rotateMasterKey } = await import('./rotate.js');
      expect(
        await changePassword({
          path: file,
          oldPassword: OLD_PASSWORD,
          newPassword: NEW_PASSWORD,
          argon2id: native,
          randomBytes: random,
        }),
      ).not.toBeNull();

      const rotated = await rotateMasterKey({
        path: file,
        password: NEW_PASSWORD,
        argon2id: native,
        randomBytes: random,
        reencrypt: NO_MASTER_KEY_RECORDS,
      });
      expect(rotated?.keyEpoch).toBe(1);

      const { readContainerSnapshot } = await import('./file.js');
      const { unlockContainer } = await import('./unlock.js');
      const snapshot = await readContainerSnapshot(file);
      const opened = await unlockContainer({
        read: snapshot.read,
        fileSize: snapshot.fileSize,
        password: NEW_PASSWORD,
        argon2id: native,
      });
      expect(opened).not.toBeNull();

      const { result } = await withMountedSlot(
        { path: file, slot: snapshot.geometry.slots[SLOT]!, header: opened!.header, sizes: rotated!.sizes },
        (db) => db.query('SELECT body FROM entries')[0]?.[0],
      );
      expect(result).toBe('survives the whole lifecycle');
    } finally {
      held?.release();
    }
  }, 180_000);
});
