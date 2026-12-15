import { createHash, randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CHUNK_BYTES, deriveFromMasterKey, scrubMetadata } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { BlobRepository } from './blobs.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);
const PHOTO = join(here, '..', '..', '..', 'fixtures', 'attachments', 'yellow-coupe.png');

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x7a);

let workspace = '';
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];

async function containersPlaceFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  const make = (): void => {
    const path = join(workspace, `container-${String(containers.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 });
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
const sizesBySlot = new Map<number, SlotSizes>();
let digestBefore = '';

const photo = (): Uint8Array => new Uint8Array(readFileSync(PHOTO));
const has = (bytes: Uint8Array, text: string): boolean =>
  Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));

async function withBlobs<T>(
  slot: number,
  body: (repo: BlobRepository, db: SqlDriver) => T,
): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await containersPlaceFor(slot);
  const { result, sizes } = await withMountedSlot(
    {
      path: place.path,
      slot: place.slot,
      header,
      sizes: sizesBySlot.get(slot) ?? { dbSize: 0, walSize: 0, journalSize: 0 },
    },
    (mounted) => {
      const db = mounted as unknown as SqlDriver;
      migrate(db);
      const repo = new BlobRepository({
        db,
        blobKey: deriveFromMasterKey(MASTER_KEY, 'blob'),
        vaultId: ensureVaultId(db, randomBytes),
        randomBytes,
        nowMs: () => 1_756_000_000_000,
      });
      return body(repo, db);
    },
  );
  sizesBySlot.set(slot, sizes);
  return result as T;
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import(
    '@wrenmi/container'
  );
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'photo-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
  digestBefore = createHash('sha256').update(photo()).digest('hex');
}, 120_000);

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('the standard photograph in a container', () => {
  it('comes back byte-for-byte after sealing and chunking', async () => {
    const file = photo();
    const got = await withBlobs(0, (repo) => {
      const stored = repo.put(file, 'image/png');
      return { stored, read: repo.get(stored.blobId) };
    });

    expect(got.stored.byteLength).toBe(file.length);
    expect(got.read?.mediaType).toBe('image/png');
    expect(got.read?.bytes).toEqual(file);
    expect(Math.ceil(file.length / CHUNK_BYTES)).toBe(45);
  }, 120_000);

  it('stores the C2PA manifest when metadata is kept, which is the default', async () => {
    const file = photo();
    const read = await withBlobs(1, (repo) => repo.get(repo.put(file, 'image/png').blobId));
    expect(has(read!.bytes, 'urn:c2pa:')).toBe(true);
    expect(has(read!.bytes, 'Example Camera Service')).toBe(true);
    expect(has(read!.bytes, '6002145')).toBe(true);
    expect(has(read!.bytes, 'Bea Wolfram')).toBe(true);
    expect(has(read!.bytes, '2024:06:18 14:23:51')).toBe(true);
    expect(has(read!.bytes, 'WGS-84')).toBe(true);
  });

  it('stores none of it when the user asks for a scrub', async () => {
    const scrubbed = scrubMetadata(photo());
    const read = await withBlobs(2, (repo) => repo.get(repo.put(scrubbed.bytes, 'image/png').blobId));
    expect(has(read!.bytes, 'urn:c2pa:')).toBe(false);
    expect(has(read!.bytes, 'caBX')).toBe(false);
    for (const planted of ['6002145', 'Bea Wolfram', '2024:06:18 14:23:51', 'WGS-84']) {
      expect(has(read!.bytes, planted), planted).toBe(false);
    }
    expect(has(read!.bytes, 'IDAT')).toBe(true);
    const ihdr = Buffer.from(read!.bytes).indexOf(Buffer.from('IHDR', 'latin1'));
    expect(Buffer.from(read!.bytes).readUInt32BE(ihdr + 4)).toBe(1448);
  });

  it('gives the scrubbed and unscrubbed files different identifiers', async () => {
    const ids = await withBlobs(3, (repo) => ({
      kept: repo.put(photo(), 'image/png').blobId,
      scrubbed: repo.put(scrubMetadata(photo()).bytes, 'image/png').blobId,
    }));
    expect(ids.kept).not.toEqual(ids.scrubbed);
  });

  it('leaves the committed fixture untouched', () => {
    expect(createHash('sha256').update(photo()).digest('hex')).toBe(digestBefore);
    expect(photo().length).toBe(2_923_469);
  });
});
