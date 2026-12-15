import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { readFileSync, writeFileSync } from 'node:fs';

import {
  CUT_TIMEOUT,
  ENTRIES,
  NEW,
  OLD,
  SLOT,
  addonBuilt,
  argon2id,
  closeWorkspace,
  cutEverywhere,
  entriesIn,
  freshContainer,
  openWorkspace,
  random,
  record,
  same,
  scratchFile,
  summarise,
  vaultWithEntries,
  withLock,
} from './power-cut.harness.js';
import { destroyVault } from './destroy.js';
import { deriveGeometry, SLOT_META_BYTES } from './geometry.js';
import { commitSlotMetadata } from './metadata.js';
import { openCreatedVault, openVault } from './session.js';
import { SLOT_HEADER_NONCE_OFFSET, sealSlotHeader } from './slot-header.js';
import { readerFor, unlockContainer } from './unlock.js';
import { createVault } from './vault.js';

vi.mock('./file.js', async (importOriginal) => {
  const { recordingFileModule } = await import('./power-cut.tape.js');
  return recordingFileModule(await importOriginal<typeof import('./file.js')>());
});

beforeAll(openWorkspace);
afterAll(closeWorkspace);

describe.skipIf(!addonBuilt)('no power cut makes a journal unopenable', () => {
  it(
    'locking after writing: the journal opens with every entry',
    async () => {
      const path = await vaultWithEntries('lock.bin', OLD);
      const writes = await record(() =>
        withLock(path, async () => {
          const vault = await openVault({ path, password: OLD, argon2id, randomBytes: random });
          if (vault === null) throw new Error('did not open');
          for (let i = 0; i < 12; i++) {
            vault.db.run('INSERT INTO entries(body) VALUES (?)', ['x'.repeat(1500)]);
          }
          vault.db.run('DELETE FROM entries WHERE id > ?', [ENTRIES]);
          await vault.close();
        }),
      );
      const violations = await cutEverywhere(writes, { passwords: [OLD], entries: () => ENTRIES });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );

  it(
    'destroying a journal: the old one opens whole, or the new one opens empty — never neither',
    async () => {
      const path = await vaultWithEntries('destroy.bin', OLD);
      const writes = await record(() =>
        withLock(path, () =>
          destroyVault({
            path,
            slot: SLOT,
            password: NEW,
            argon2id,
            randomBytes: random,
          }),
        ),
      );
      const violations = await cutEverywhere(writes, {
        passwords: [OLD, NEW],
        entries: (password) => (same(password, OLD) ? ENTRIES : 0),
      });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );

  it(
    'opening a new journal for the first time, which records that its database exists',
    async () => {
      const path = freshContainer('establish.bin');
      await withLock(path, () =>
        createVault({ path, slot: SLOT, password: OLD, argon2id, randomBytes: random }),
      );
      const writes = await record(() =>
        withLock(path, async () => {
          const vault = await openVault({ path, password: OLD, argon2id, randomBytes: random });
          await vault?.close();
        }),
      );
      expect(writes.length).toBeGreaterThan(0);
      const violations = await cutEverywhere(writes, { passwords: [OLD], entries: () => 0 });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );

  it(
    'a container with one metadata copy gains its second copy on first opening, and a cut there loses nothing',
    async () => {
      const path = await vaultWithEntries('legacy.bin', OLD);
      const bytes = new Uint8Array(readFileSync(path));
      const slot = deriveGeometry(bytes.length).slots[SLOT]!;
      const opened = (await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password: OLD,
        argon2id,
      }))!;
      bytes.set(
        sealSlotHeader(opened.headerKey, { ...opened.header, generation: 0 }, random),
        slot.offset + SLOT_HEADER_NONCE_OFFSET,
      );
      bytes.set(random(SLOT_META_BYTES), slot.mirrorOffset);
      writeFileSync(path, bytes);

      const writes = await record(() =>
        withLock(path, async () => {
          const vault = await openVault({ path, password: OLD, argon2id, randomBytes: random });
          await vault?.close();
        }),
      );
      expect(writes.length).toBeGreaterThan(0);
      const violations = await cutEverywhere(writes, { passwords: [OLD], entries: () => ENTRIES });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );

  it(
    'a version-1 slot upgraded to the region cipher at lock loses nothing to a cut',
    async () => {
      const path = freshContainer('upgrade.bin');
      await withLock(path, async () => {
        const created = await createVault({
          path,
          slot: SLOT,
          password: OLD,
          argon2id,
          randomBytes: random,
        });
        await commitSlotMetadata({
          path,
          slot: deriveGeometry(readFileSync(path).length).slots[SLOT]!,
          headerKey: created.headerKey,
          header: { ...created.header, version: 1 },
          randomBytes: random,
        });
        const vault = await openVault({ path, password: OLD, argon2id, randomBytes: random });
        if (vault === null) throw new Error('did not open');
        vault.db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
        for (let i = 0; i < ENTRIES; i++) {
          vault.db.run('INSERT INTO entries(body) VALUES (?)', [`v1 ${String(i)}`]);
        }
        vault.db.close();
      });

      const writes = await record(() =>
        withLock(path, async () => {
          const vault = await openVault({ path, password: OLD, argon2id, randomBytes: random });
          await vault?.close();
        }),
      );
      expect(writes.length).toBeGreaterThan(0);
      const violations = await cutEverywhere(writes, { passwords: [OLD], entries: () => ENTRIES });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );
});

describe.skipIf(!addonBuilt)('a power cut before the first lock loses nothing', () => {
  it('a new journal written to and never locked opens with what was written', async () => {
    const path = freshContainer('first-session.bin');
    await withLock(path, async () => {
      const created = await createVault({
        path,
        slot: SLOT,
        password: OLD,
        argon2id,
        randomBytes: random,
      });
      const vault = await openCreatedVault({ path, created, randomBytes: random });
      vault.db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
      for (let i = 0; i < ENTRIES; i++) {
        vault.db.run('INSERT INTO entries(body) VALUES (?)', [`first ${String(i)}`]);
      }
      vault.db.close();
    });
    const copy = scratchFile('first-session-after.bin', new Uint8Array(readFileSync(path)));
    expect(await entriesIn(copy, OLD)).toBe(ENTRIES);
  });
});
