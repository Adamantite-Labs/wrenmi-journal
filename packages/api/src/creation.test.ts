import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ROOM_SAVING_DEFAULTS, savesRoomByDefault } from '@wrenmi/api-contract';

import { SLOT_COUNT, utf8, type Argon2idFn } from '@wrenmi/core';
import {
  FILE_HEADER_BYTES,
  QUANTUM_BYTES,
  SIZE_JITTER,
  SLOT_META_BYTES,
  acquireContainerLock,
  capacityFor,
  deriveGeometry,
  loadArgon2id,
  openVault,
  regionForContainerSize,
} from '@wrenmi/container';

import {
  SEED_ENTRY_COUNT,
  createContainerWithVaults,
  type CreationProgress,
  type VaultToCreate,
} from './creation.js';
import { keptCopiesAt } from './kept-copies.js';
import { READ_ONLY_ROUTES, buildRoutes } from './routes.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

let workspace = '';
let argon2id: Argon2idFn;
let made = 0;

const SMALL = QUANTUM_BYTES * 4 * SLOT_COUNT + 65536;

const FLOOR = QUANTUM_BYTES * SLOT_COUNT + 65536;

const passwords = (...values: string[]) => values.map((value) => ({ password: utf8(value) }));

function target(): string {
  return join(workspace, `container-${String(made++)}`);
}

async function withOpenVault<T>(
  path: string,
  word: string,
  fn: (vault: NonNullable<Awaited<ReturnType<typeof openVault>>>) => T | Promise<T>,
): Promise<T | null> {
  const lock = acquireContainerLock(path);
  if (lock === null) throw new Error('could not lock the container');
  try {
    const vault = await openVault({ path, password: utf8(word), argon2id, randomBytes });
    if (vault === null) return null;
    try {
      return await fn(vault);
    } finally {
      await vault.close();
    }
  } finally {
    lock.release();
  }
}

describe.skipIf(!addonBuilt)('createContainerWithVaults', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'creation-'));
    argon2id = await loadArgon2id();
  }, 120_000);

  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('creates a container every supplied password opens', async () => {
    const path = target();
    const words = ['first pass phrase here', 'second pass phrase here', 'third pass phrase here'];
    const summary = await createContainerWithVaults({
      path,
      vaults: passwords(...words),
      containerBytes: SMALL,
      argon2id,
    });

    expect(summary.vaultCount).toBe(3);
    expect(existsSync(path)).toBe(true);

    for (const word of words) {
      expect(await withOpenVault(path, word, () => 'opened')).toBe('opened');
    }
  }, 120_000);

  it('opens nothing for a password that was never supplied', async () => {
    const path = target();
    await createContainerWithVaults({
      path,
      vaults: passwords('the only password for this one'),
      containerBytes: SMALL,
      argon2id,
    });
    expect(await withOpenVault(path, 'a password nobody chose', () => 'opened')).toBeNull();
  }, 120_000);

  it('wipes the password buffers it was given', async () => {
    const buffers = passwords('one password here', 'another password here');
    const before = buffers.map((v) => [...v.password]);
    await createContainerWithVaults({
      path: target(),
      vaults: buffers,
      containerBytes: SMALL,
      argon2id,
    });
    for (const [i, buffer] of buffers.entries()) {
      expect(before[i]!.some((b) => b !== 0)).toBe(true);
      expect([...buffer.password].every((b) => b === 0)).toBe(true);
    }
  }, 120_000);

  it('tells the caller nothing about slots', async () => {
    const summary = await createContainerWithVaults({
      path: target(),
      vaults: passwords('a password for the slot test'),
      containerBytes: SMALL,
      argon2id,
    });
    const json = JSON.stringify(summary);
    expect(Object.keys(summary).sort()).toEqual(['capacity', 'path', 'vaultCount']);
    expect(json).not.toMatch(/slot/i);
  }, 120_000);

  it('does not fill slots in order', async () => {
    const words = ['alpha vault password here', 'bravo vault password here'];
    const placements: number[][] = [];

    for (let run = 0; run < 8; run++) {
      const path = target();
      await createContainerWithVaults({
        path,
        vaults: passwords(...words),
        containerBytes: SMALL,
        argon2id,
      });
      const slots: number[] = [];
      for (const word of words) {
        const slot = await withOpenVault(path, word, (vault) => vault.session.slot);
        expect(slot).not.toBeNull();
        slots.push(slot!);
      }
      expect(new Set(slots).size).toBe(words.length);
      placements.push(slots);
    }

    const sequential = placements.every(
      (slots) => JSON.stringify(slots) === JSON.stringify([0, 1]),
    );
    expect(sequential).toBe(false);
  }, 600_000);

  it('jitters the size, so a preset is not a size class', async () => {
    const sizes: number[] = [];
    for (let run = 0; run < 3; run++) {
      const path = target();
      await createContainerWithVaults({
        path,
        vaults: passwords(`jitter run ${String(run)} password`),
        containerBytes: SMALL * 4,
        argon2id,
      });
      sizes.push(statSync(path).size);
    }
    expect(new Set(sizes).size).toBe(sizes.length);
    for (const size of sizes) expect(size).not.toBe(SMALL * 4);
  }, 300_000);

  it('reports capacity per vault and no container-wide total', async () => {
    const summary = await createContainerWithVaults({
      path: target(),
      vaults: passwords('capacity password for this run'),
      containerBytes: SMALL,
      argon2id,
    });
    expect(summary.capacity.perVaultBytes).toBeGreaterThan(0);
    expect(summary.capacity.perVaultBytes).toBeLessThan(summary.capacity.containerBytes / SLOT_COUNT);
    expect(Object.keys(summary.capacity)).not.toContain('totalBytes');
  }, 120_000);

  it('refuses more vaults than the format has slots, before writing anything', async () => {
    const path = target();
    await expect(
      createContainerWithVaults({
        path,
        vaults: passwords(...Array.from({ length: SLOT_COUNT + 1 }, (_, i) => `password ${String(i)} here`)),
        containerBytes: SMALL,
        argon2id,
      }),
    ).rejects.toThrow(new RegExp(`1\\.\\.${String(SLOT_COUNT)}`));
    expect(existsSync(path)).toBe(false);
  }, 120_000);

  it('refuses to overwrite an existing path', async () => {
    const path = target();
    await createContainerWithVaults({
      path,
      vaults: passwords('the first container at this path'),
      containerBytes: SMALL,
      argon2id,
    });
    const sizeBefore = statSync(path).size;
    await expect(
      createContainerWithVaults({
        path,
        vaults: passwords('a second container at the same path'),
        containerBytes: SMALL,
        argon2id,
      }),
    ).rejects.toThrow();
    expect(statSync(path).size).toBe(sizeBefore);
  }, 120_000);

  it('reports progress through both phases, ending with every vault sealed', async () => {
    const seen: CreationProgress[] = [];
    const count = 2;
    await createContainerWithVaults({
      path: target(),
      vaults: passwords('progress reporting password', 'the second journal'),
      containerBytes: SMALL,
      argon2id,
      onProgress: (progress) => seen.push(progress),
    });

    const writing = seen.filter((p) => p.phase === 'writing');
    const sealing = seen.filter((p) => p.phase === 'sealing');
    expect(writing.length).toBeGreaterThan(0);
    expect(sealing).toHaveLength(count + 1);

    expect(writing[writing.length - 1]!.fraction).toBe(1);
    for (const progress of writing) {
      expect(progress.fraction).toBeGreaterThan(0);
      expect(progress.fraction).toBeLessThanOrEqual(1);
      expect(progress.vaultsSealed).toBe(0);
    }

    expect(sealing.map((p) => p.vaultsSealed)).toEqual([0, 1, 2]);
    for (const progress of seen) expect(progress.vaultCount).toBe(count);
  }, 300_000);

  it('still produces a working vault at the 4.1 MB floor', async () => {
    const path = target();
    const word = 'a password for the smallest container';
    const summary = await createContainerWithVaults({
      path,
      vaults: passwords(word),
      containerBytes: FLOOR,
      argon2id,
    });
    expect(summary.vaultCount).toBe(1);
    const { EntryRepository, ensureVaultId, migrate } = await import('@wrenmi/db');
    const { HybridLogicalClock } = await import('@wrenmi/core');
    const held = await withOpenVault(path, word, (vault) => {
      migrate(vault.db);
      return new EntryRepository({
        db: vault.db,
        masterKey: vault.session.header.masterKey,
        vaultId: ensureVaultId(vault.db, randomBytes),
        clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      }).list({ limit: 50 }).length;
    });
    expect(held).toBe(SEED_ENTRY_COUNT);
  }, 120_000);

  it('seeds the same small number of opening entries into every vault', async () => {
    const path = target();
    const words = Array.from({ length: SLOT_COUNT }, (_, i) => `seeded vault ${String(i)} password`);
    await createContainerWithVaults({
      path,
      vaults: passwords(...words),
      containerBytes: SMALL,
      argon2id,
    });

    const { EntryRepository, ensureVaultId, migrate } = await import('@wrenmi/db');
    const { HybridLogicalClock } = await import('@wrenmi/core');
    const counts: number[] = [];
    for (const word of words) {
      const count = await withOpenVault(path, word, (vault) => {
        migrate(vault.db);
        const repo = new EntryRepository({
          db: vault.db,
          masterKey: vault.session.header.masterKey,
          vaultId: ensureVaultId(vault.db, randomBytes),
          clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
          randomBytes,
          nowMs: () => Date.now(),
        });
        return repo.list({ limit: 50 }).length;
      });
      expect(count).not.toBeNull();
      counts.push(count!);
    }

    expect(counts.length).toBe(words.length);
    for (const count of counts) expect(count).toBe(SEED_ENTRY_COUNT);
    expect(new Set(counts).size).toBe(1);
  }, 300_000);

  it('stamps every journal with the one instant the container was made, so none shows it came after another', async () => {
    const delay = 1500;
    const slow: Argon2idFn = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, delay));
      return argon2id(...args);
    };
    const path = target();
    const words = Array.from({ length: SLOT_COUNT }, (_, i) => `stamped journal ${String(i)} password`);
    const before = Date.now();
    await createContainerWithVaults({ path, vaults: passwords(...words), containerBytes: SMALL, argon2id: slow });

    const seen: { createdAt: number; times: number[] }[] = [];
    for (const word of words) {
      const got = await withOpenVault(path, word, (vault) => {
        const times: number[] = [];
        for (const [table] of vault.db.query("SELECT name FROM sqlite_master WHERE type = 'table'")) {
          for (const [column] of vault.db.query(`SELECT name FROM pragma_table_info('${String(table)}')`)) {
            if (!/(_at|^hlc_ts_ms)$/.test(String(column))) continue;
            for (const [value] of vault.db.query(`SELECT "${String(column)}" FROM "${String(table)}" WHERE "${String(column)}" IS NOT NULL`)) {
              times.push(Number(value));
            }
          }
        }
        return { createdAt: vault.session.header.createdAt, times };
      });
      expect(got).not.toBeNull();
      seen.push(got!);
    }

    const createdAt = seen[0]!.createdAt;
    expect(seen.map((journal) => journal.createdAt)).toEqual(seen.map(() => createdAt));
    expect(createdAt).toBeGreaterThanOrEqual(before);
    expect(createdAt).toBeLessThan(before + delay);
    for (const journal of seen) {
      expect(journal.times.length).toBeGreaterThan(0);
      for (const time of journal.times) {
        expect(time).toBeGreaterThanOrEqual(createdAt);
        expect(time).toBeLessThan(createdAt + delay);
      }
    }
  }, 300_000);

  it('writes the application\'s own three entries, the same in every journal, linked and with the picture', async () => {
    const path = target();
    const words = Array.from({ length: SLOT_COUNT }, (_, i) => `opening vault ${String(i)} password`);
    await createContainerWithVaults({ path, vaults: passwords(...words), containerBytes: SMALL, argon2id });

    const { BlobRepository, EntryRepository, ensureVaultId, migrate } = await import('@wrenmi/db');
    const { HybridLogicalClock, deriveFromMasterKey, hex, markdown } = await import('@wrenmi/core');
    const { OPENING_TAG, OPENING_TITLES } = await import('./opening-entries.js');
    const { OPENING_PICTURE_BASE64 } = await import('./opening-picture.js');
    const picture = Buffer.from(OPENING_PICTURE_BASE64, 'base64');

    const seen: string[] = [];
    for (const word of words) {
      const read = await withOpenVault(path, word, (vault) => {
        migrate(vault.db);
        const shared = {
          db: vault.db,
          vaultId: ensureVaultId(vault.db, randomBytes),
          randomBytes,
          nowMs: () => Date.now(),
        };
        const repo = new EntryRepository({ ...shared, masterKey: vault.session.header.masterKey, clock: new HybridLogicalClock(randomBytes(16), () => Date.now()) });
        const blobs = new BlobRepository({ ...shared, blobKey: deriveFromMasterKey(vault.session.header.masterKey, 'blob') });
        const listed = repo.list({ limit: 50 });
        const byTitle = new Map(listed.map((entry) => [entry.title, entry.docId]));
        const welcome = byTitle.get(OPENING_TITLES.welcome)!;
        const body = (id: Uint8Array): string => markdown.stateToMarkdown(repo.get(id)!.bodyState).markdown;
        const welcomeText = body(welcome);

        expect(listed.map((entry) => entry.title).sort()).toEqual(Object.values(OPENING_TITLES).sort());
        for (const entry of listed) expect(repo.get(entry.docId)!.tags).toEqual([OPENING_TAG]);
        expect(listed[0]!.title).toBe(OPENING_TITLES.welcome);
        expect(welcomeText).toContain(`wrenmi:entry/${hex(byTitle.get(OPENING_TITLES.password)!)}`);
        expect(welcomeText).toContain(`wrenmi:entry/${hex(byTitle.get(OPENING_TITLES.around)!)}`);
        const linked = blobs.linkedTo(welcome);
        expect(linked).toHaveLength(1);
        expect(Buffer.from(blobs.get(linked[0]!)!.bytes).equals(picture)).toBe(true);
        expect(welcomeText).toContain(`wrenmi:${hex(linked[0]!)}`);
        return [OPENING_TITLES.around, OPENING_TITLES.password].map((t) => body(byTitle.get(t)!)).join('\n');
      });
      expect(read).not.toBeNull();
      seen.push(read!);
    }
    expect(seen).toHaveLength(SLOT_COUNT);
    expect(new Set(seen).size).toBe(1);
  }, 300_000);

  const PICTURE_ROWS = "SELECT key, value FROM meta WHERE key IN ('attachment_metadata_policy', 'image_optimisation') ORDER BY key";

  it('writes neither picture setting at creation, and every journal of a small container reads them as saving room', async () => {
    const path = target();
    const words = ['small container one', 'small container two'];
    await createContainerWithVaults({ path, vaults: passwords(...words), containerBytes: SMALL, argon2id });
    for (const word of words) {
      expect(await withOpenVault(path, word, (vault) => vault.db.query(PICTURE_ROWS))).toEqual([]);

      const sessions = new VaultSessionManager(argon2id);
      const handle = await sessions.unlock(path, utf8(word));
      try {
        expect(sessions.attachmentMetadataPolicy(handle)).toBe('remove');
        expect(sessions.imageOptimisation(handle)).toEqual(ROOM_SAVING_DEFAULTS.imageOptimisation);
        expect((await sessions.usage(handle)).current).toMatchObject({ savesRoom: true, picturesFollowSize: true });
      } finally {
        await sessions.lock();
      }
      expect(await withOpenVault(path, word, (vault) => vault.db.query(PICTURE_ROWS))).toEqual([]);
    }
  }, 300_000);

  it('stores only what the person chose, and no longer follows the size once both are chosen', async () => {
    const path = target();
    const word = 'a choice made by hand';
    await createContainerWithVaults({ path, vaults: passwords(word), containerBytes: SMALL, argon2id });
    const sessions = new VaultSessionManager(argon2id);
    const handle = await sessions.unlock(path, utf8(word));
    try {
      expect(sessions.setImageOptimisation(handle, { policy: 'ask' })).toEqual({
        ...ROOM_SAVING_DEFAULTS.imageOptimisation,
        policy: 'ask',
      });
      expect((await sessions.usage(handle)).current.picturesFollowSize).toBe(true);

      sessions.setAttachmentMetadataPolicy(handle, 'remove');
      sessions.setImageOptimisation(handle, { preset: 'high', quality: 0.92, maxEdge: 3200 });
      expect((await sessions.usage(handle)).current.picturesFollowSize).toBe(false);
    } finally {
      await sessions.lock();
    }

    const rows = await withOpenVault(path, word, (vault) =>
      vault.db.query(PICTURE_ROWS).map((row) => [row[0], new TextDecoder().decode(row[1] as Uint8Array)]),
    );
    expect(rows).toEqual([
      ['attachment_metadata_policy', 'remove'],
      ['image_optimisation', JSON.stringify({ policy: 'ask', preset: 'high', quality: 0.92, maxEdge: 3200 })],
    ]);
  }, 300_000);
});

function changedBlocks(before: Uint8Array, after: Uint8Array, from: number, length: number): number[] {
  const changed: number[] = [];
  for (let at = 0; at < length; at += SLOT_META_BYTES) {
    const a = before.subarray(from + at, from + at + SLOT_META_BYTES);
    const b = after.subarray(from + at, from + at + SLOT_META_BYTES);
    if (!Buffer.from(a).equals(Buffer.from(b))) changed.push(at / SLOT_META_BYTES);
  }
  return changed;
}

/** Which 4 KiB blocks creation changed: in the file header, and in each slot by area. */
function creationFootprint(before: Uint8Array, after: Uint8Array): { header: number[]; slots: string[] } {
  const geometry = deriveGeometry(after.length);
  const header = changedBlocks(before, after, 0, FILE_HEADER_BYTES);
  const slots = geometry.slots.map((slot) => {
    const { metaBytes, mainBytes, walBytes, journalBytes } = slot.subRegions;
    const areas: [string, number, number][] = [
      ['meta', slot.offset, metaBytes],
      ['db', slot.offset + metaBytes, mainBytes],
      ['wal', slot.offset + metaBytes + mainBytes, walBytes],
      ['journal', slot.offset + metaBytes + mainBytes + walBytes, journalBytes],
    ];
    return areas.map(([name, from, length]) => `${name}:${changedBlocks(before, after, from, length).join(',')}`).join(' ');
  });
  return { header, slots };
}

describe.skipIf(!addonBuilt)('creating a container does the same work whatever it holds', () => {
  // Big enough that no checkpoint falls inside creation, whose place would follow the jittered size.
  const ROOMY = 32 * 1024 * 1024;
  const key = (): NonNullable<VaultToCreate['key']> => ({
    record: { credentialId: randomBytes(64), rpSeed: randomBytes(16), pinUsed: true },
    secret: randomBytes(32),
    name: 'Key on the ring',
  });
  const plans: Record<string, () => VaultToCreate[]> = {
    'one journal': () => passwords('the only journal here'),
    'three journals': () => passwords('first of three', 'second of three', 'third of three'),
    'two, one with recovery words and one with a key': () => [
      { password: utf8('with words to recover it'), recoveryKey: randomBytes(32) },
      { password: utf8('with a key to open it'), key: key() },
    ],
  };

  let traced: Record<string, { calls: number; header: number[]; slots: string[] }> = {};

  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'creation-uniform-'));
    argon2id = await loadArgon2id();
    traced = {};
    for (const [name, plan] of Object.entries(plans)) {
      const path = target();
      let calls = 0;
      const counting: Argon2idFn = async (...args) => {
        calls++;
        return argon2id(...args);
      };
      let before: Uint8Array | undefined;
      await createContainerWithVaults({
        path,
        vaults: plan(),
        containerBytes: ROOMY,
        argon2id: counting,
        onProgress: (progress) => {
          if (progress.phase === 'sealing' && before === undefined) before = new Uint8Array(readFileSync(path));
        },
      });
      traced[name] = { calls, ...creationFootprint(before!, new Uint8Array(readFileSync(path))) };
    }
  }, 600_000);

  afterAll(() => {
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('derives one password key per slot, whatever the count and whatever is added', () => {
    for (const [name, seen] of Object.entries(traced)) expect(seen.calls, name).toBe(SLOT_COUNT);
  });

  it('changes the same blocks in every slot, whatever the count and whatever is added', () => {
    const first = Object.values(traced)[0]!;
    expect(first.slots[0]).toMatch(/meta:0 db:0,1,/);
    for (const [name, seen] of Object.entries(traced)) {
      expect(new Set(seen.slots).size, `${name}: ${seen.slots.join(' | ')}`).toBe(1);
      expect(seen.slots[0], name).toBe(first.slots[0]);
      expect(seen.header, name).toEqual(first.header);
    }
  });
});

describe('which containers start saving room (2026-11-10)', () => {
  it('Simple and Everyday do, Archive does not, and a custom size up to 600 MB does', async () => {
    const { sizePreset } = await import('@wrenmi/container');
    expect(savesRoomByDefault(sizePreset('text-only')!.containerBytes)).toBe(true);
    expect(savesRoomByDefault(sizePreset('everyday')!.containerBytes)).toBe(true);
    expect(savesRoomByDefault(sizePreset('archive')!.containerBytes)).toBe(false);
    expect(savesRoomByDefault(600 * 1024 * 1024)).toBe(true);
    expect(savesRoomByDefault(600 * 1024 * 1024 + 1)).toBe(false);
    expect(ROOM_SAVING_DEFAULTS).toMatchObject({ attachmentMetadataPolicy: 'remove', imageOptimisation: { policy: 'optimise', preset: 'maximum' } });
  });
});

describe('the creation routes', () => {
  const router = buildRoutes(new VaultSessionManager((() => new Uint8Array(32)) as never));

  const hit = async (method: string, path: string, body?: unknown) => {
    const matched = router.match(method, path);
    expect(matched, `${method} ${path} is not routed`).not.toBeNull();
    return matched!.route.handler({
      method,
      path,
      params: matched!.params,
      query: new URLSearchParams(),
      headers: {},
      body,
    });
  };

  it('offers sizing options without a session', async () => {
    const reply = (await hit('GET', '/vault/creation-options')) as {
      status: number;
      body: { presets: { id: string; perVaultBytes: number }[]; defaultPresetId: string; maxVaults: number };
    };
    expect(reply.status).toBe(200);
    expect(reply.body.maxVaults).toBe(SLOT_COUNT);
    expect(reply.body.presets.length).toBeGreaterThan(0);
    expect(reply.body.presets.some((p) => p.id === reply.body.defaultPresetId)).toBe(true);
    for (const preset of reply.body.presets) expect(preset.perVaultBytes).toBeGreaterThan(0);
  });

  it('offers the slider its stops, each with what one journal holds there', async () => {
    const reply = (await hit('GET', '/vault/creation-options')) as {
      body: {
        presets: { containerBytes: number; perVaultBytes: number }[];
        customSizes: { containerBytes: number; perVaultBytes: number; textEntries: number }[];
      };
    };
    const stops = reply.body.customSizes;
    expect(stops.length).toBeGreaterThan(1);
    for (const stop of stops) {
      expect(stop.perVaultBytes).toBe(capacityFor(regionForContainerSize(stop.containerBytes)).perVaultBytes);
      expect(stop.perVaultBytes).toBeLessThan(stop.containerBytes / SLOT_COUNT);
    }
    for (const preset of reply.body.presets) {
      expect(stops.find((stop) => stop.containerBytes === preset.containerBytes)?.perVaultBytes).toBe(
        preset.perVaultBytes,
      );
    }
  });

  describe('whether a folder keeps earlier versions of its files', () => {
    let folder = '';

    beforeAll(() => {
      const scratch = join(here, '..', 'build', 'test-scratch');
      mkdirSync(scratch, { recursive: true });
      folder = mkdtempSync(join(scratch, 'kept-route-'));
      mkdirSync(join(folder, 'shared', '.stfolder'), { recursive: true });
      mkdirSync(join(folder, 'plain'));
    });

    afterAll(() => {
      if (folder !== '') rmSync(folder, { recursive: true, force: true });
    });

    const ask = async (body: unknown) =>
      (await hit('POST', '/vault/kept-copies', body)) as { status: number; body: { keptBy: string | null } };

    it('answers from the folder of the path it is given, with no session and whether or not the file is there', async () => {
      // On a Mac no folder is listed, so a marker is not seen; the folders above this one decide the rest.
      const plain = await keptCopiesAt(join(folder, 'plain', 'journal'));
      const shared = await keptCopiesAt(join(folder, 'shared', 'journal'));
      if (process.platform !== 'darwin' && plain === null) expect(shared).toBe('syncthing');

      expect(await ask({ path: join(folder, 'shared', 'journal') })).toEqual({ status: 200, body: { keptBy: shared } });
      writeFileSync(join(folder, 'shared', 'journal'), 'anything at all');
      expect(await ask({ path: join(folder, 'shared', 'journal') })).toEqual({ status: 200, body: { keptBy: shared } });
      expect(await ask({ path: join(folder, 'plain', 'journal') })).toEqual({ status: 200, body: { keptBy: plain } });
      expect(await ask({ path: join(folder, 'no', 'such', 'place', 'journal') })).toEqual({ status: 200, body: { keptBy: null } });
    });

    it('refuses a request that names no path', async () => {
      await expect(ask({})).rejects.toMatchObject({ status: 400 });
      await expect(ask({ path: '' })).rejects.toMatchObject({ status: 400 });
    });

    it('is answered while a journal is open read-only', () => {
      expect(READ_ONLY_ROUTES.has('POST /vault/kept-copies')).toBe(true);
    });
  });

  describe('the destination check', () => {
    let folder = '';

    beforeAll(() => {
      const scratch = join(here, '..', 'build', 'test-scratch');
      mkdirSync(scratch, { recursive: true });
      folder = mkdtempSync(join(scratch, 'destination-'));
    });

    afterAll(() => {
      if (folder !== '') rmSync(folder, { recursive: true, force: true });
    });

    const check = async (path: string, containerBytes: number) =>
      (await hit('POST', '/vault/destination-check', { path, containerBytes })) as {
        status: number;
        body: { verdict: string; freeBytes: number | null; neededBytes: number };
      };

    it('says a free name in a writable folder is fine', async () => {
      const reply = await check(join(folder, 'backup'), 1024);
      expect(reply.status).toBe(200);
      expect(reply.body.verdict).toBe('ok');
    });

    it('says a taken name is taken, and never what the file is', async () => {
      const taken = join(folder, 'already-here');
      writeFileSync(taken, 'not a container');
      const reply = await check(taken, 1024);
      expect(reply.body.verdict).toBe('exists');
      expect(JSON.stringify(reply.body)).not.toMatch(/container|vault|wrenmi/i);
    });

    it('refuses a folder that is not there', async () => {
      const reply = await check(join(folder, 'no', 'such', 'place', 'backup'), 1024);
      expect(reply.body.verdict).toBe('unwritable');
    });

    it('reports no room for a container larger than the disk', async () => {
      const reply = await check(join(folder, 'enormous'), 2 ** 52);
      expect(reply.body.verdict).toBe('no-room');
      expect(reply.body.freeBytes).toBeGreaterThanOrEqual(0);
    });

    it('budgets for the jitter rather than for the nominal size', async () => {
      const { body } = await check(join(folder, 'backup'), 1024);
      expect(body.freeBytes).not.toBeNull();
      expect(body.neededBytes).toBe(Math.ceil(1024 * (1 + SIZE_JITTER)));
      const free = body.freeBytes!;

      const snug = Math.floor(free / (1 + SIZE_JITTER / 2));
      expect(snug).toBeLessThan(free);
      const tight = await check(join(folder, 'backup'), snug);
      expect(tight.body.verdict).toBe('no-room');
      expect(tight.body.neededBytes).toBeGreaterThan(free);
    });

    describe('for a backup or an export', () => {
      const checkAs = async (path: string, containerBytes: number, kind: 'file' | 'folder') =>
        (await hit('POST', '/vault/destination-check', { path, containerBytes, kind })) as {
          status: number;
          body: { verdict: string; freeBytes: number | null; neededBytes: number };
        };

      it('budgets for a file exactly as given, with no jitter', async () => {
        const { body } = await checkAs(join(folder, 'copy'), 1024, 'file');
        expect(body.verdict).toBe('ok');
        expect(body.neededBytes).toBe(1024);
      });

      it('says a taken file name is taken, as for a container', async () => {
        const taken = join(folder, 'copy-taken');
        writeFileSync(taken, 'something');
        expect((await checkAs(taken, 1024, 'file')).body.verdict).toBe('exists');
      });

      it('takes an empty folder, and refuses one with anything in it', async () => {
        const empty = mkdtempSync(join(folder, 'empty-'));
        expect((await checkAs(empty, 1024, 'folder')).body.verdict).toBe('ok');

        writeFileSync(join(empty, 'entry.md'), 'already here');
        expect((await checkAs(empty, 1024, 'folder')).body.verdict).toBe('not-empty');
      });

      it('refuses a folder that is not there, or is a file', async () => {
        expect((await checkAs(join(folder, 'no', 'such'), 1024, 'folder')).body.verdict).toBe('unwritable');
        const file = join(folder, 'a-file');
        writeFileSync(file, 'x');
        expect((await checkAs(file, 1024, 'folder')).body.verdict).toBe('unwritable');
      });
    });
  });

  it('answers an idle progress report when nothing is being created', async () => {
    const reply = (await hit('GET', '/vault/create/progress')) as {
      status: number;
      body: { running: boolean; vaultCount: number; vaultsSealed: number; fraction: number };
    };
    expect(reply.status).toBe(200);
    expect(reply.body.running).toBe(false);
    expect(reply.body.vaultCount).toBe(0);
    expect(reply.body.vaultsSealed).toBe(0);
    expect(reply.body.fraction).toBe(0);
  });

  it('discloses no slot in the progress report', async () => {
    const reply = (await hit('GET', '/vault/create/progress')) as { body: unknown };
    expect(JSON.stringify(reply.body)).not.toMatch(/slot|path/i);
  });

  it('discloses no slot in the sizing options', async () => {
    const reply = (await hit('GET', '/vault/creation-options')) as { body: unknown };
    expect(JSON.stringify(reply.body)).not.toMatch(/slot/i);
  });

  it('advises on a name that claims a format', async () => {
    const reply = (await hit('POST', '/vault/name-advice', { name: 'holiday.jpg' })) as {
      status: number;
      body: { verdict: string; extension?: string };
    };
    expect(reply.status).toBe(200);
    expect(reply.body.verdict).toBe('claims-a-format');
    expect(reply.body.extension).toBe('jpg');
  });

  it('passes a name that claims nothing', async () => {
    const reply = (await hit('POST', '/vault/name-advice', { name: 'backup' })) as {
      body: { verdict: string };
    };
    expect(reply.body.verdict).toBe('ok');
  });

  it('rejects a create request that does not match the contract', async () => {
    await expect(hit('POST', '/vault/create', { path: '', passwords: [] })).rejects.toMatchObject({
      code: 'INVALID_REQUEST',
    });
    await expect(
      hit('POST', '/vault/create', {
        path: 'x',
        passwords: Array.from({ length: SLOT_COUNT + 1 }, () => 'p'),
      }),
    ).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
  });
});
