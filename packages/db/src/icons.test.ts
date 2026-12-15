import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository } from './entries.js';
import { NotebookRepository } from './notebooks.js';
import { PinRepository } from './pins.js';
import { IconRepository } from './icons.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { reencryptUnderNewMasterKey } from './rekey.js';
import { verifyRecords } from './verify.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));

const body = (text: string): Uint8Array => encodeState(documentWithText(text));
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x73);

let workspace = '';
let header: SlotHeader;
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];
const sizesBySlot = new Map<number, SlotSizes>();

async function placeFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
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

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'icons-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

interface World {
  readonly db: SqlDriver;
  readonly entries: EntryRepository;
  readonly books: NotebookRepository;
  readonly pins: PinRepository;
  readonly icons: IconRepository;
  readonly vaultId: Uint8Array;
}

async function inVault<T>(slotIndex: number, run: (world: World) => T): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await placeFor(slotIndex);
  const { result, sizes } = await withMountedSlot(
    { path: place.path, slot: place.slot, header, sizes: sizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 } },
    (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      let tick = 0;
      const shared = {
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => 1_760_000_000_000 + tick++),
        randomBytes,
        nowMs: () => 1_760_000_000_000 + tick,
      };
      const entries = new EntryRepository(shared);
      const books = new NotebookRepository({ ...shared, entries });
      return run({ db, entries, books, pins: new PinRepository(shared), icons: new IconRepository(shared), vaultId });
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

function entryIn(world: World, title: string, tags: string[] = [], notebookId?: Uint8Array): Uint8Array {
  const docId = world.entries.create({ title, bodyState: body(title), tags });
  world.books.placeEntry(docId, notebookId ?? world.books.ensureHome());
  return docId;
}

function iconsUnder(world: World, masterKey: Uint8Array): IconRepository {
  let tick = 0;
  return new IconRepository({
    db: world.db,
    masterKey,
    vaultId: world.vaultId,
    clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => 1_770_000_000_000 + tick++),
    randomBytes,
    nowMs: () => 1_770_000_000_000,
  });
}

describe.skipIf(!addonBuilt)('icons', () => {
  it('gives a notebook and a tag an icon, sealed — nothing of either in the clear — and moves neither date', async () => {
    const outcome = await inVault(0, (world) => {
      const book = world.books.create({ title: 'Travel', parentId: null });
      entryIn(world, 'A', ['Medicine']);
      const before = world.books.list().find((n) => hex(n.docId) === hex(book))!;
      expect(world.icons.setNotebookIcon(book, 'emoji:🧳')).toBe(true);
      expect(world.icons.setTagIcon('medicine', 'lucide:pill')).toBe(true);
      const after = world.books.list().find((n) => hex(n.docId) === hex(book))!;
      const raw = world.db.query("SELECT value FROM meta WHERE key = 'icons'")[0]![0] as Uint8Array;
      return {
        notebooks: world.icons.notebooks(),
        tag: world.icons.tagIcon('MEDICINE'),
        book: hex(book),
        dates: [before.createdAt === after.createdAt, before.updatedAt === after.updatedAt],
        plain: Buffer.from(raw).toString('latin1'),
      };
    });
    expect(outcome.notebooks).toEqual({ [outcome.book]: 'emoji:🧳' });
    expect(outcome.tag).toBe('lucide:pill');
    expect(outcome.dates).toEqual([true, true]);
    for (const word of ['pill', 'lucide', 'emoji', outcome.book]) expect(outcome.plain).not.toContain(word);
  });

  it('refuses what is not an icon, a tag nobody carries, and a notebook that is not there', async () => {
    const outcome = await inVault(1, (world) => {
      const book = world.books.create({ title: 'Travel', parentId: null });
      return [
        world.icons.setNotebookIcon(book, 'emoji:two words'),
        world.icons.setNotebookIcon(book, 'other:sun'),
        world.icons.setNotebookIcon(new Uint8Array(16).fill(9), 'emoji:🌻'),
        world.icons.setTagIcon('nobody', 'emoji:🌻'),
      ];
    });
    expect(outcome).toEqual([false, false, false, false]);
  });

  it('takes a tag’s icon away with its last entry, and a notebook’s when it is deleted for good', async () => {
    const outcome = await inVault(2, (world) => {
      const top = world.books.create({ title: 'Top', parentId: null });
      const keep = world.books.create({ title: 'Keep', parentId: null });
      const a = entryIn(world, 'A', ['gone'], keep);
      entryIn(world, 'B', ['kept'], keep);
      world.icons.setNotebookIcon(top, 'emoji:🗑️');
      world.icons.setNotebookIcon(keep, 'emoji:📌');
      world.icons.setTagIcon('gone', 'emoji:👻');
      world.icons.setTagIcon('kept', 'emoji:🔑');
      world.entries.update(a, { tags: [] });
      world.books.remove(top);
      for (const entryId of world.books.purge(top) ?? []) world.entries.purge(entryId);
      return { notebooks: world.icons.notebooks(), gone: world.icons.tagIcon('gone'), kept: world.icons.tagIcon('kept'), keep: hex(keep) };
    });
    expect(outcome.notebooks).toEqual({ [outcome.keep]: 'emoji:📌' });
    expect(outcome.gone).toBeNull();
    expect(outcome.kept).toBe('emoji:🔑');
  });

  it('moves a tag’s icon with a rename, and keeps the icon of the tag a merge goes into', async () => {
    const outcome = await inVault(3, (world) => {
      entryIn(world, 'A', ['trips']);
      entryIn(world, 'B', ['travel', 'walks']);
      world.icons.setTagIcon('trips', 'emoji:✈️');
      world.icons.setTagIcon('travel', 'emoji:🧭');
      world.entries.renameTag('trips', 'journeys');
      world.entries.renameTag('walks', 'travel');
      return { journeys: world.icons.tagIcon('journeys'), trips: world.icons.tagIcon('trips'), travel: world.icons.tagIcon('travel') };
    });
    expect(outcome).toEqual({ journeys: 'emoji:✈️', trips: null, travel: 'emoji:🧭' });
  });

  it('keeps every icon through a rotation, the tags’ moved to the new fingerprints, and Check this journal opens them', async () => {
    const outcome = await inVault(4, (world) => {
      const book = world.books.create({ title: 'Travel', parentId: null });
      entryIn(world, 'A', ['Medicine']);
      world.icons.setNotebookIcon(book, 'phosphor:suitcase');
      world.icons.setTagIcon('Medicine', 'lucide:pill');
      const group = world.pins.createGroup('Now');
      world.pins.setGroupIcon(group, 'emoji:⭐');
      const next = new Uint8Array(32).fill(0x74);
      reencryptUnderNewMasterKey({ db: world.db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId: world.vaultId, keyEpoch: 1, randomBytes });
      const rotated = iconsUnder(world, next);
      let tick = 0;
      const pins = new PinRepository({
        db: world.db,
        masterKey: next,
        vaultId: world.vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => 1_770_000_000_000 + tick++),
        randomBytes,
        nowMs: () => 1_770_000_000_000,
      });
      return {
        problems: verifyRecords({ db: world.db, masterKey: next, vaultId: world.vaultId }).problems,
        notebooks: rotated.notebooks(),
        tag: rotated.tagIcon('medicine'),
        group: pins.list().find((item) => item.type === 'group'),
        book: hex(book),
      };
    });
    expect(outcome.problems).toEqual([]);
    expect(outcome.notebooks).toEqual({ [outcome.book]: 'phosphor:suitcase' });
    expect(outcome.tag).toBe('lucide:pill');
    expect(outcome.group).toMatchObject({ name: 'Now', icon: 'emoji:⭐' });
  });

  it('is reported by Check this journal when the record will not open, and reads as no icons', async () => {
    const outcome = await inVault(5, (world) => {
      world.icons.setNotebookIcon(world.books.create({ title: 'Travel', parentId: null }), 'emoji:🧳');
      world.db.run("UPDATE meta SET value = ? WHERE key = 'icons'", [new Uint8Array(64).fill(1)]);
      return {
        problems: verifyRecords({ db: world.db, masterKey: MASTER_KEY, vaultId: world.vaultId }).problems.map((p) => p.kind),
        notebooks: world.icons.notebooks(),
      };
    });
    expect(outcome.problems).toEqual(['icon-list']);
    expect(outcome.notebooks).toEqual({});
  });
});
