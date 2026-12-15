import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  SLOT_COUNT,
  deriveFromMasterKey,
  documentWithText,
  encodeState,
} from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { BlobRepository } from './blobs.js';
import { EntryRepository } from './entries.js';
import { collectAttachmentInfos, collectEntries, collectPayload, streamAttachments } from './export.js';
import { NotebookRepository } from './notebooks.js';
import { migrate } from './migrations.js';
import { ensureVaultId } from './vault-meta.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const body = (text: string): Uint8Array => encodeState(documentWithText(text));
const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x5a);

let workspace = '';
let header: SlotHeader;
const sizesBySlot = new Map<number, SlotSizes>();

const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];

async function placeFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  while (containers.length <= Math.floor(index / SLOT_COUNT)) {
    const path = join(workspace, `container-${String(containers.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    containers.push({ path, geometry: created.geometry, release: () => lock?.release() });
  }
  const container = containers[Math.floor(index / SLOT_COUNT)]!;
  return { path: container.path, slot: container.geometry.slots[index % SLOT_COUNT]! };
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'export-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function withRepos<T>(
  slotIndex: number,
  run: (entries: EntryRepository, blobs: BlobRepository, notebooks: NotebookRepository) => T,
): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await placeFor(slotIndex);
  const { result, sizes } = await withMountedSlot(
    {
      path: place.path,
      slot: place.slot,
      header,
      sizes: sizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 },
    },
    (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      let ticks = 0;
      const entries = new EntryRepository({
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(3), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      });
      const blobs = new BlobRepository({
        db,
        blobKey: deriveFromMasterKey(MASTER_KEY, 'blob'),
        vaultId,
        randomBytes,
        nowMs: () => 1_756_000_000_000,
      });
      const notebooks = new NotebookRepository({
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(4), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
        entries,
      });
      return run(entries, blobs, notebooks);
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

describe.skipIf(!addonBuilt)('the export walk', () => {
  it('renders every entry body to text', async () => {
    const got = await withRepos(0, (entries, blobs) => {
      entries.create({ title: 'One', bodyState: body('It rained.'), tags: ['weather'] });
      return collectEntries(entries, blobs);
    });

    expect(got).toHaveLength(1);
    expect(got[0]?.title).toBe('One');
    expect(got[0]?.text).toBe('It rained.');
    expect(got[0]?.tags).toEqual(['weather']);
  });

  it('exports the trash, marked, rather than dropping it', async () => {
    const got = await withRepos(1, (entries, blobs) => {
      entries.create({ title: 'Kept', bodyState: body('a') });
      const doomed = entries.create({ title: 'Trashed', bodyState: body('b') });
      entries.softDelete(doomed);
      return collectEntries(entries, blobs);
    });

    const trashed = got.find((e) => e.title === 'Trashed');
    expect(got).toHaveLength(2);
    expect(trashed?.deletedAt).not.toBeNull();
    expect(got.find((e) => e.title === 'Kept')?.deletedAt).toBeNull();
  });

  it('pages past the batch size rather than stopping at it', async () => {
    const counts = await withRepos(2, (entries, blobs) => {
      for (let i = 0; i < 5; i++) {
        entries.create({ title: `n${String(i)}`, bodyState: body(`body ${String(i)}`) });
      }
      return [2, 5].map((size) => collectEntries(entries, blobs, size).length);
    });
    expect(counts).toEqual([5, 5]);
  });

  it('describes attachments without reading them, then streams the bytes', async () => {
    const { infos, streamed } = await withRepos(3, (_entries, blobs) => {
      const bytes = new Uint8Array([0xff, 0xd8, 0xff, 0x01]);
      blobs.put(bytes, 'image/jpeg');
      const found = collectAttachmentInfos(blobs);
      return { infos: found, streamed: [...streamAttachments(blobs, found)] };
    });

    expect(infos).toHaveLength(1);
    expect(infos[0]?.mediaType).toBe('image/jpeg');
    expect(infos[0]?.byteLength).toBe(4);
    expect(streamed[0]?.bytes).toEqual(new Uint8Array([0xff, 0xd8, 0xff, 0x01]));
  });

  it('keeps an attachment nothing references any more', async () => {
    const infos = await withRepos(4, (_entries, blobs) => {
      blobs.put(new Uint8Array([1, 2, 3]), 'image/png');
      return collectAttachmentInfos(blobs);
    });
    expect(infos).toHaveLength(1);
  });

  it('skips an attachment that vanished mid-export rather than failing the lot', async () => {
    const streamed = await withRepos(5, (_entries, blobs) => {
      const stored = blobs.put(new Uint8Array([4, 5]), 'image/png');
      const infos = collectAttachmentInfos(blobs);
      blobs.removeMany([stored.blobId]);
      return [...streamAttachments(blobs, infos)];
    });
    expect(streamed).toHaveLength(0);
  });

  it('reports a whole payload with no attachment bytes in it', async () => {
    const payload = await withRepos(6, (entries, blobs) => {
      entries.create({ title: 'One', bodyState: body('x') });
      blobs.put(new Uint8Array([7]), 'image/png');
      return collectPayload(entries, blobs, () => 1_756_000_999_000, null);
    });

    expect(payload.exportedAt).toBe(1_756_000_999_000);
    expect(payload.entries).toHaveLength(1);
    expect(payload.attachments).toHaveLength(1);
    expect(Object.hasOwn(payload.attachments[0]!, 'bytes')).toBe(false);
  });

  it('carries the live notebook tree, and which notebook each entry sat in', async () => {
    const found = await withRepos(5, (entries, blobs, notebooks) => {
      const travel = notebooks.create({ title: 'Travel', parentId: null });
      const europe = notebooks.create({ title: 'Europe', parentId: travel });
      const gone = notebooks.create({ title: 'Set aside', parentId: null });
      notebooks.remove(gone);
      const docId = entries.create({ title: 'Lisbon', bodyState: body('x'), notebookId: europe });
      const payload = collectPayload(entries, blobs, () => 1, notebooks);
      return { payload, travel, europe, docId };
    });

    const titles = found.payload.notebooks.map((n) => n.title);
    expect(titles).toContain('Travel');
    expect(titles).toContain('Europe');
    expect(titles).not.toContain('Set aside');
    const europe = found.payload.notebooks.find((n) => n.title === 'Europe');
    expect(europe?.parentId).toEqual(found.travel);
    const lisbon = found.payload.entries.find((e) => e.title === 'Lisbon');
    expect(lisbon?.notebookId).toEqual(found.europe);
  });

  it('walks two vaults of different sizes by the same route', async () => {
    const small = await withRepos(7, (entries, blobs) => {
      for (let i = 0; i < 3; i++) entries.create({ title: `s${String(i)}`, bodyState: body('a') });
      return collectPayload(entries, blobs, () => 1_756_000_999_000, null);
    });
    const large = await withRepos(0, (entries, blobs) => {
      for (let i = 0; i < 30; i++) entries.create({ title: `l${String(i)}`, bodyState: body('a') });
      return collectPayload(entries, blobs, () => 1_756_000_999_000, null);
    });

    const shape = (p: typeof small): string =>
      JSON.stringify(Object.keys(p).sort()) + JSON.stringify(Object.keys(p.entries[0]!).sort());
    expect(shape(small)).toBe(shape(large));
    expect(small.entries.every((e) => e.deletedAt === null)).toBe(true);
  });
});
