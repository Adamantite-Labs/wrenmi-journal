import { execFileSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  deriveFromMasterKey,
  deriveKpw,
  documentWithText,
  encodeState,
  withFieldValues,
  fromUtf8,
  openArchiveChunk,
  readArchiveHeader,
  readBundle,
  ARCHIVE_HEADER_BYTES,
  utf8,
  type Argon2idFn,
} from '@wrenmi/core';
import { BlobRepository, EntryRepository, FieldRepository, migrate, ensureVaultId } from '@wrenmi/db';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';
import type { SqlDriver } from '@wrenmi/db';

import { parseJournal } from './import-source.js';
import { writeExport } from './export.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const body = (text: string): Uint8Array => encodeState(documentWithText(text));

function tool(name: string, probe: string): boolean {
  try {
    execFileSync(name, [probe], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const have7z = (): boolean => tool('7z', 'i');
const haveUnzip = (): boolean => tool('unzip', '-v');
const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x5a);
const PASSWORD = utf8('correct horse battery staple');

let workspace = '';
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];

async function containersPlaceFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  const make = (): void => {
    const path = join(workspace, `container-${String(containers.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    containers.push({ path, geometry: created.geometry, release: () => lock?.release() });
  };
  if (containers.length === 0) make();
  const perContainer = containers[0]!.geometry.slots.length;
  while (containers.length <= Math.floor(index / perContainer)) make();
  const container = containers[Math.floor(index / perContainer)]!;
  return { path: container.path, slot: container.geometry.slots[index % perContainer]! };
}
let header: SlotHeader;
let argon2id: Argon2idFn;
const sizesBySlot = new Map<number, SlotSizes>();

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader, loadArgon2id } = await import('@wrenmi/container');
  argon2id = await loadArgon2id();
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'export-writer-'));

  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());

}, 120_000);

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function withRepos<T>(
  slotIndex: number,
  run: (entries: EntryRepository, blobs: BlobRepository, fields: FieldRepository) => Promise<T> | T,
): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await containersPlaceFor(slotIndex);
  const { result, sizes } = await withMountedSlot(
    {
      path: place.path,
      slot: place.slot,
      header,
      sizes: sizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 },
    },
    async (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      let ticks = 0;
      const shared = {
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(3), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      };
      const entries = new EntryRepository(shared);
      const blobs = new BlobRepository({
        db,
        blobKey: deriveFromMasterKey(MASTER_KEY, 'blob'),
        vaultId,
        randomBytes,
        nowMs: () => 1_756_000_000_000,
      });
      return await run(entries, blobs, new FieldRepository({ ...shared, entries }));
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

describe.skipIf(!addonBuilt)('writeExport', () => {
  it('writes an archive that opens back to what went in', async () => {
    const destination = join(workspace, 'archive-1');
    const report = await withRepos(0, async (entries, blobs) => {
      entries.create({ title: 'A day', bodyState: body('It rained.'), tags: ['weather'] });
      blobs.put(new Uint8Array([0xff, 0xd8, 0xff, 0x01]), 'image/jpeg');
      return writeExport(
        { destination, format: 'markdown', encrypted: true, packaging: 'folder' },
        {
          entries,
          blobs,
          notebooks: null,
          password: PASSWORD,
          argon2id,
          randomBytes,
          nowMs: () => 1_756_000_999_000,
        },
      );
    });

    expect(report.encrypted).toBe(true);
    expect(report.files).toBe(2);

    const bytes = new Uint8Array(readFileSync(destination));
    const head = readArchiveHeader(bytes);

    const key = await deriveKpw(argon2id, PASSWORD, head.salt);
    const headerBytes = bytes.subarray(0, ARCHIVE_HEADER_BYTES);
    const opened: Uint8Array[] = [];
    let at = ARCHIVE_HEADER_BYTES;
    for (let i = 0; i < head.chunkCount; i++) {
      opened.push(openArchiveChunk(key, headerBytes, i, head.chunkCount, bytes.subarray(at)));
      at = bytes.length;
    }
    const members = readBundle(opened[0]!);
    const entry = members.find((m) => m.path.startsWith('entries/'));
    expect(fromUtf8(entry!.bytes)).toContain('It rained.');
    expect(members.find((m) => m.path.startsWith('attachments/'))?.bytes).toEqual(
      new Uint8Array([0xff, 0xd8, 0xff, 0x01]),
    );
  }, 120_000);

  it('does not open under the wrong password', async () => {
    const destination = join(workspace, 'archive-2');
    await withRepos(1, async (entries, blobs) => {
      entries.create({ title: 'Secret', bodyState: body('x') });
      return writeExport(
        { destination, format: 'json', encrypted: true, packaging: 'folder' },
        { entries, blobs, notebooks: null, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      );
    });

    const bytes = new Uint8Array(readFileSync(destination));
    const head = readArchiveHeader(bytes);
    const wrong = await deriveKpw(argon2id, utf8('not the password'), head.salt);
    expect(() =>
      openArchiveChunk(wrong, bytes.subarray(0, ARCHIVE_HEADER_BYTES), 0, head.chunkCount, bytes.subarray(ARCHIVE_HEADER_BYTES)),
    ).toThrow();
  }, 120_000);

  it('refuses to overwrite something already there', async () => {
    const destination = join(workspace, 'occupied');
    writeFileSync(destination, 'do not lose me');
    await expect(
      withRepos(2, async (entries, blobs) =>
        writeExport(
          { destination, format: 'json', encrypted: true, packaging: 'folder' },
          { entries, blobs, notebooks: null, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
        ),
      ),
    ).rejects.toThrow();
    expect(readFileSync(destination, 'utf8')).toBe('do not lose me');
  }, 120_000);

  it('writes plaintext as files, under the directory the user chose', async () => {
    const destination = join(workspace, 'plain');
    const report = await withRepos(3, async (entries, blobs) => {
      entries.create({ title: '../escape attempt', bodyState: body('still inside') });
      return writeExport(
        { destination, format: 'markdown', encrypted: false, packaging: 'folder' },
        { entries, blobs, notebooks: null, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      );
    });

    expect(report.encrypted).toBe(false);
    expect(readdirSync(destination)).toContain('entries');
    const written = readdirSync(join(destination, 'entries'));
    expect(written).toHaveLength(1);
    expect(written[0]).not.toContain('..');
    expect(existsSync(join(workspace, 'escape attempt.md'))).toBe(false);
  }, 120_000);
  it('writes a locked zip that 7-Zip opens and this repository did not', async () => {
    const destination = join(workspace, 'locked.zip');
    const phrase = 'ritual sponsor mango velvet tribe olive';
    const report = await withRepos(4, async (entries, blobs) => {
      entries.create({ title: 'A locked day', bodyState: body('It rained here too.') });
      return writeExport(
        {
          destination,
          format: 'markdown',
          encrypted: false,
          packaging: 'zip',
          zipPassphrase: phrase,
        },
        { entries, blobs, notebooks: null, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      );
    });

    expect(report.encrypted).toBe(false);
    expect(report.locked).toBe(true);

    const raw = readFileSync(destination);
    expect(raw.includes(Buffer.from('It rained here too.'))).toBe(false);

    if (!have7z()) return;
    const out = join(workspace, 'locked-out');
    mkdirSync(out, { recursive: true });
    execFileSync('7z', ['x', '-y', `-p${phrase}`, `-o${out}`, destination], { stdio: 'ignore' });
    const written = readdirSync(join(out, 'entries'));
    expect(written).toHaveLength(1);
    expect(readFileSync(join(out, 'entries', written[0]!), 'utf8')).toContain('It rained here too.');

    expect(() =>
      execFileSync('7z', ['t', '-y', '-pwrong-phrase', destination], { stdio: 'ignore' }),
    ).toThrow();
  }, 120_000);

  it('leaves an unlocked zip readable by anything, which is the ordinary case', async () => {
    const destination = join(workspace, 'plain.zip');
    const report = await withRepos(5, async (entries, blobs) => {
      entries.create({ title: 'An open day', bodyState: body('Nothing to hide here.') });
      return writeExport(
        { destination, format: 'markdown', encrypted: false, packaging: 'zip' },
        { entries, blobs, notebooks: null, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      );
    });

    expect(report.locked).toBe(false);
    if (!haveUnzip()) return;
    const report2 = execFileSync('unzip', ['-t', destination], { encoding: 'utf8' });
    expect(report2).toContain('No errors detected');
  }, 120_000);
});

describe.skipIf(!addonBuilt)('an export carries the journal as it is, places included', () => {
  const exportOne = (slot: number, request: Parameters<typeof writeExport>[0]) =>
    withRepos(slot, async (entries, blobs, fields) => {
      const place = fields.create({ name: 'Place', type: 'place', options: [], scope: { kind: 'all' } });
      const mood = fields.create({ name: 'Mood', type: 'text', options: [], scope: { kind: 'all' } });
      const hexOf = (id: Uint8Array) => Buffer.from(id).toString('hex');
      entries.create({
        title: 'Lisbon',
        bodyState: withFieldValues(body('By the river.'), {
          [hexOf(place)]: { name: 'Belém' },
          [hexOf(mood)]: 'calm',
        })!,
      });
      return writeExport(request, {
        entries,
        blobs,
        notebooks: null,
        fields,
        password: PASSWORD,
        argon2id,
        randomBytes,
        nowMs: () => 1,
      });
    });

  it('carries how a field is shown, and an import reads it back', async () => {
    const destination = join(workspace, 'fields-shown');
    await withRepos(8, async (entries, blobs, fields) => {
      fields.create({ name: 'Energy', type: 'number', options: [], scope: { kind: 'all' }, showName: true, icon: 'lucide:zap' });
      fields.create({ name: 'Plain', type: 'text', options: [], scope: { kind: 'all' } });
      entries.create({ title: 'Monday', bodyState: body('A day.') });
      return writeExport(
        { destination, format: 'json', encrypted: false, packaging: 'folder' },
        { entries, blobs, notebooks: null, fields, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      );
    });
    const journal = parseJournal(readFileSync(join(destination, 'journal.json')));
    expect((journal.fields ?? []).map((f) => [f.name, f.showName ?? false, f.icon ?? null])).toEqual([
      ['Energy', true, 'lucide:zap'],
      ['Plain', false, null],
    ]);
  }, 120_000);

  it('keeps an entry’s place in a readable export: what the journal holds, the export holds', async () => {
    const destination = join(workspace, 'places-md');
    const report = await exportOne(7, { destination, format: 'markdown', encrypted: false, packaging: 'folder' });
    expect(report.files).toBeGreaterThan(0);
    expect(readFileSync(join(destination, 'entries', readdirSync(join(destination, 'entries'))[0]!), 'utf8')).toContain(
      'Belém',
    );
  }, 120_000);
});
