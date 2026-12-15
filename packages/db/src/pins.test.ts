import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository } from './entries.js';
import { NotebookRepository } from './notebooks.js';
import { MAX_PINS, MAX_PIN_GROUPS, PinError, PinRepository, type LivePinItem, type StoredPinItem } from './pins.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { reencryptUnderNewMasterKey } from './rekey.js';
import { verifyRecords } from './verify.js';
import type { SqlDriver } from './driver.js';

const ON_A_MAC = process.platform === 'darwin' ? 120_000 : undefined;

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
  workspace = mkdtempSync(join(scratch, 'pins-'));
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
      return run({ db, entries, books, pins: new PinRepository(shared), vaultId });
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

const idsIn = (items: readonly StoredPinItem[]): string[] => items.flatMap((i) => (i.kind === 'pin' ? [i.id] : i.ids));

const shape = (items: readonly LivePinItem[]): unknown[] =>
  items.map((item) => (item.type === 'pin' ? [item.docId, item.kind] : [item.name, item.pins.map((p) => p.docId)]));

function entryIn(world: World, title: string, notebookId?: Uint8Array): Uint8Array {
  const docId = world.entries.create({ title, bodyState: body(title) });
  world.books.placeEntry(docId, notebookId ?? world.books.ensureHome());
  return docId;
}

describe.skipIf(!addonBuilt)('pins', () => {
  it('pins entries and notebooks in the order they were pinned, once each, and unpins them', async () => {
    const listed = await inVault(0, (world) => {
      const a = entryIn(world, 'A');
      const book = world.books.create({ title: 'Travel', parentId: null });
      const b = entryIn(world, 'B');
      world.pins.pin(b);
      world.pins.pin(book);
      world.pins.pin(a);
      world.pins.pin(b);
      const before = shape(world.pins.list());
      world.pins.unpin(book);
      world.pins.unpin(book);
      return { before, after: shape(world.pins.list()).map((p) => (p as string[])[0]), ids: [a, book, b].map(hex) };
    });
    const [a, book, b] = listed.ids;
    expect(listed.before).toEqual([
      [b, 'entry'],
      [book, 'notebook'],
      [a, 'entry'],
    ]);
    expect(listed.after).toEqual([b, a]);
  });

  it('refuses what is not a live entry or notebook, and a pin past the most', async () => {
    const reasons = await inVault(1, (world) => {
      const attempt = (act: () => void): string => {
        try {
          act();
          return 'ok';
        } catch (error) {
          return error instanceof PinError ? error.reason : 'wrong error';
        }
      };
      const trashed = entryIn(world, 'Trashed');
      world.entries.softDelete(trashed);
      const out = [attempt(() => world.pins.pin(new Uint8Array(16).fill(9))), attempt(() => world.pins.pin(trashed))];
      for (let i = 0; i < MAX_PINS; i += 1) world.pins.pin(entryIn(world, `E${String(i)}`));
      out.push(attempt(() => world.pins.pin(entryIn(world, 'One more'))));
      return out;
    });
    expect(reasons).toEqual(['no-such-item', 'no-such-item', 'too-many']);
  }, ON_A_MAC);

  it('hides a pin while its entry or notebook is in the trash, and brings it back with a restore', async () => {
    const seen = await inVault(2, (world) => {
      const book = world.books.create({ title: 'Travel', parentId: null });
      const inside = entryIn(world, 'Lisbon', book);
      world.pins.pin(book);
      world.pins.pin(inside);
      world.books.remove(book);
      const trashed = world.pins.list().length;
      world.books.restore(book);
      return { trashed, restored: shape(world.pins.list()).map((p) => (p as string[])[0]), ids: [book, inside].map(hex) };
    });
    expect(seen.trashed).toBe(0);
    expect(seen.restored).toEqual(seen.ids);
  });

  it('forgets a pin when its entry is deleted for good, so the same id written again is not pinned', async () => {
    const after = await inVault(3, (world) => {
      const docId = entryIn(world, 'Brought in');
      world.pins.pin(docId);
      world.entries.purge(docId);
      const stored = idsIn(world.pins.stored());
      world.entries.importEntry({
        docId,
        title: 'Brought in',
        bodyState: body('again'),
        createdAt: 1,
        updatedAt: 1,
        deletedAt: null,
        notebookId: world.books.ensureHome(),
      });
      return { stored, listed: world.pins.list() };
    });
    expect(after.stored).toEqual([]);
    expect(after.listed).toEqual([]);
  });

  it('forgets a notebook\'s pin, and those of the notebooks inside it, when it is deleted for good', async () => {
    const stored = await inVault(4, (world) => {
      const top = world.books.create({ title: 'Top', parentId: null });
      const child = world.books.create({ title: 'Child', parentId: top });
      const keep = world.books.create({ title: 'Keep', parentId: null });
      for (const id of [top, child, keep]) world.pins.pin(id);
      world.books.remove(top);
      for (const entryId of world.books.purge(top) ?? []) world.entries.purge(entryId);
      return { stored: idsIn(world.pins.stored()), keep: hex(keep) };
    });
    expect(stored.stored).toEqual([stored.keep]);
  });

  it('keeps the pins through a rotation, and Check this journal opens them', async () => {
    const outcome = await inVault(5, (world) => {
      const a = entryIn(world, 'A');
      world.pins.pin(a);
      const next = new Uint8Array(32).fill(0x74);
      reencryptUnderNewMasterKey({ db: world.db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId: world.vaultId, keyEpoch: 1, randomBytes });
      const verified = verifyRecords({ db: world.db, masterKey: next, vaultId: world.vaultId });
      let tick = 0;
      const rotated = new PinRepository({
        db: world.db,
        masterKey: next,
        vaultId: world.vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => 1_770_000_000_000 + tick++),
        randomBytes,
        nowMs: () => 1_770_000_000_000,
      });
      return { problems: verified.problems, stored: idsIn(rotated.stored()), a: hex(a) };
    });
    expect(outcome.problems).toEqual([]);
    expect(outcome.stored).toEqual([outcome.a]);
  });

  it('is reported by Check this journal when the list will not open', async () => {
    const problems = await inVault(6, (world) => {
      world.pins.pin(entryIn(world, 'A'));
      world.db.run('UPDATE pins SET list_enc = ?', [new Uint8Array(64).fill(1)]);
      return verifyRecords({ db: world.db, masterKey: MASTER_KEY, vaultId: world.vaultId }).problems.map((p) => p.kind);
    });
    expect(problems).toEqual(['pin-list']);
  });

  it('pins several at once for an import, skipping what is pinned or gone', async () => {
    const outcome = await inVault(7, (world) => {
      const a = entryIn(world, 'A');
      const b = entryIn(world, 'B');
      world.pins.pin(a);
      const added = world.pins.pinMany([a, new Uint8Array(16).fill(3), b]);
      return { added, stored: idsIn(world.pins.stored()), ids: [a, b].map(hex) };
    });
    expect(outcome.added).toBe(1);
    expect(outcome.stored).toEqual(outcome.ids);
  });

  it('keeps groups one level deep: pins go in, a group never does, and a group’s pins stay pinned when it goes', async () => {
    const outcome = await inVault(8, (world) => {
      const a = entryIn(world, 'A');
      const b = entryIn(world, 'B');
      const book = world.books.create({ title: 'Travel', parentId: null });
      world.pins.pin(a);
      const important = world.pins.createGroup('Important pins');
      const thursday = world.pins.createGroup('By Thursday');
      world.pins.pin(b, important);
      world.pins.pin(book, important);
      world.pins.pin(a, thursday);
      const grouped = shape(world.pins.list());
      const refusals: string[] = [];
      for (const act of [
        () => world.pins.createGroup('important PINS'),
        () => world.pins.move({ kind: 'group', groupId: thursday }, important, null),
        () => world.pins.pin(b, 'ab'.repeat(16)),
      ]) {
        try {
          act();
          refusals.push('ok');
        } catch (error) {
          refusals.push(error instanceof PinError ? error.reason : 'wrong error');
        }
      }
      world.pins.removeGroup(important);
      return { grouped, refusals, after: shape(world.pins.list()), ids: [a, b, book].map(hex) };
    });
    const [a, b, book] = outcome.ids;
    expect(outcome.grouped).toEqual([
      ['Important pins', [b, book]],
      ['By Thursday', [a]],
    ]);
    expect(outcome.refusals).toEqual(['name-taken', 'bad-move', 'no-such-group']);
    expect(outcome.after).toEqual([
      [b, 'entry'],
      [book, 'notebook'],
      ['By Thursday', [a]],
    ]);
  });

  it('arranges pins and groups before a sibling, in and out of groups, and keeps names and folds', async () => {
    const outcome = await inVault(9, (world) => {
      const [a, b, c] = ['A', 'B', 'C'].map((t) => entryIn(world, t));
      for (const id of [a!, b!, c!]) world.pins.pin(id);
      const group = world.pins.createGroup('Later');
      world.pins.move({ kind: 'group', groupId: group }, null, hex(a!));
      world.pins.move({ kind: 'pin', docId: hex(c!) }, group, null);
      world.pins.move({ kind: 'pin', docId: hex(a!) }, group, hex(c!));
      world.pins.move({ kind: 'pin', docId: hex(c!) }, null, null);
      world.pins.updateGroup(group, { name: 'Soon', open: false });
      const list = world.pins.list();
      return { shape: shape(list), open: list.find((i) => i.type === 'group')?.type === 'group' ? (list.find((i) => i.type === 'group') as { open: boolean }).open : null, ids: [a!, b!, c!].map(hex) };
    });
    const [a, b, c] = outcome.ids;
    expect(outcome.shape).toEqual([['Soon', [a]], [b, 'entry'], [c, 'entry']]);
    expect(outcome.open).toBe(false);
  });

  it('forgets a purged entry’s pin inside a group too, and keeps a rotation’s groups', async () => {
    const outcome = await inVault(10, (world) => {
      const a = entryIn(world, 'A');
      const b = entryIn(world, 'B');
      const group = world.pins.createGroup('Work');
      world.pins.pin(a, group);
      world.pins.pin(b, group);
      world.entries.purge(a);
      const next = new Uint8Array(32).fill(0x75);
      reencryptUnderNewMasterKey({ db: world.db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId: world.vaultId, keyEpoch: 1, randomBytes });
      let tick = 0;
      const rotated = new PinRepository({
        db: world.db,
        masterKey: next,
        vaultId: world.vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => 1_770_000_000_000 + tick++),
        randomBytes,
        nowMs: () => 1_770_000_000_000,
      });
      return { stored: rotated.stored(), b: hex(b), group };
    });
    expect(outcome.stored).toEqual([{ kind: 'group', groupId: outcome.group, name: 'Work', open: true, ids: [outcome.b] }]);
  });

  it('refuses a group past the most', async () => {
    const reason = await inVault(11, (world) => {
      for (let i = 0; i < MAX_PIN_GROUPS; i += 1) world.pins.createGroup(`G${String(i)}`);
      try {
        world.pins.createGroup('One more');
        return 'ok';
      } catch (error) {
        return error instanceof PinError ? error.reason : 'wrong error';
      }
    });
    expect(reason).toBe('too-many-groups');
  });

  it('colours a loose pin and a group, keeps a loose pin’s through a move and a rotation, and gives a grouped pin none', async () => {
    const outcome = await inVault(12, (world) => {
      const [a, b, c] = ['A', 'B', 'C'].map((t) => entryIn(world, t));
      world.pins.pin(a!);
      world.pins.pin(b!);
      const group = world.pins.createGroup('Work');
      world.pins.pin(c!, group);
      world.pins.setColour({ kind: 'pin', docId: hex(a!) }, 'fern');
      world.pins.setColour({ kind: 'group', groupId: group }, 'amethyst');
      world.pins.move({ kind: 'pin', docId: hex(a!) }, null, null);
      const refused = (() => {
        try {
          world.pins.setColour({ kind: 'pin', docId: hex(c!) }, 'rose');
          return 'ok';
        } catch (error) {
          return error instanceof PinError ? error.reason : 'wrong error';
        }
      })();
      world.pins.setColour({ kind: 'pin', docId: hex(b!) }, 'saffron');
      world.pins.setColour({ kind: 'pin', docId: hex(b!) }, null);
      const next = new Uint8Array(32).fill(0x76);
      reencryptUnderNewMasterKey({ db: world.db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId: world.vaultId, keyEpoch: 1, randomBytes });
      let tick = 0;
      const rotated = new PinRepository({
        db: world.db,
        masterKey: next,
        vaultId: world.vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => 1_780_000_000_000 + tick++),
        randomBytes,
        nowMs: () => 1_780_000_000_000,
      });
      const colours = rotated.list().map((item) => [item.type === 'pin' ? item.docId : item.name, item.colour]);
      rotated.move({ kind: 'pin', docId: hex(a!) }, group, null);
      rotated.move({ kind: 'pin', docId: hex(a!) }, null, null);
      const afterGroup = rotated.list().find((item) => item.type === 'pin' && item.docId === hex(a!));
      return { colours, refused, afterGroup: afterGroup?.colour, ids: [a!, b!].map(hex) };
    });
    const [a, b] = outcome.ids;
    expect(outcome.colours).toEqual([[b, null], ['Work', 'amethyst'], [a, 'fern']]);
    expect(outcome.refused).toBe('no-such-item');
    expect(outcome.afterGroup).toBeNull();
  });
});

