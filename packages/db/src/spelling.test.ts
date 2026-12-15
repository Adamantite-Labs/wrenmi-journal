import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { SpellingRepository } from './spelling.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { reencryptUnderNewMasterKey } from './rekey.js';
import { verifyRecords } from './verify.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));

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
  workspace = mkdtempSync(join(scratch, 'spelling-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

interface World {
  readonly db: SqlDriver;
  readonly vaultId: Uint8Array;
  readonly under: (masterKey: Uint8Array) => SpellingRepository;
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
      return run({ db, vaultId, under: (masterKey) => new SpellingRepository({ db, masterKey, vaultId, randomBytes }) });
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

describe.skipIf(!addonBuilt)('the words added to spellcheck', () => {
  it('keeps a word sealed — nothing of it in the clear — once, in lower case, and leaves no record when the last goes', async () => {
    const outcome = await inVault(0, (world) => {
      const spelling = world.under(MASTER_KEY);
      const added = [spelling.add('Ottoline'), spelling.add('ottoline'), spelling.add('Kaszubska’s'), spelling.add('not a word'), spelling.add('x'.repeat(65))];
      const raw = world.db.query("SELECT value FROM meta WHERE key = 'spelling'")[0]![0] as Uint8Array;
      const words = spelling.words();
      spelling.remove('OTTOLINE');
      spelling.remove("kaszubska's");
      return { added, words, plain: Buffer.from(raw).toString('latin1'), left: world.db.query("SELECT 1 FROM meta WHERE key = 'spelling'").length };
    });
    expect(outcome.added).toEqual([true, true, true, false, false]);
    expect(outcome.words).toEqual(["kaszubska's", 'ottoline']);
    for (const word of ['ttoline', 'aszubska', 'Ottoline']) expect(outcome.plain).not.toContain(word);
    expect(outcome.left).toBe(0);
  });

  it('is this journal’s alone: another key reads none of it', async () => {
    const outcome = await inVault(1, (world) => {
      world.under(MASTER_KEY).add('Ottoline');
      return world.under(new Uint8Array(32).fill(0x11)).words();
    });
    expect(outcome).toEqual([]);
  });

  it('keeps every word through a rotation, and Check this journal opens them', async () => {
    const outcome = await inVault(2, (world) => {
      world.under(MASTER_KEY).add('Ottoline');
      world.under(MASTER_KEY).add('Greenwich-on-Sea');
      const next = new Uint8Array(32).fill(0x74);
      reencryptUnderNewMasterKey({ db: world.db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId: world.vaultId, keyEpoch: 1, randomBytes });
      return { problems: verifyRecords({ db: world.db, masterKey: next, vaultId: world.vaultId }).problems, words: world.under(next).words() };
    });
    expect(outcome.problems).toEqual([]);
    expect(outcome.words).toEqual(['greenwich-on-sea', 'ottoline']);
  });

  it('is reported by Check this journal when the record will not open, and reads as no words', async () => {
    const outcome = await inVault(3, (world) => {
      world.under(MASTER_KEY).add('Ottoline');
      world.db.run("UPDATE meta SET value = ? WHERE key = 'spelling'", [new Uint8Array(64).fill(1)]);
      return {
        problems: verifyRecords({ db: world.db, masterKey: MASTER_KEY, vaultId: world.vaultId }).problems.map((p) => p.kind),
        words: world.under(MASTER_KEY).words(),
      };
    });
    expect(outcome.problems).toEqual(['spelling-list']);
    expect(outcome.words).toEqual([]);
  });
});
