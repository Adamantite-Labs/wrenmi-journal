import { randomFillSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, SLOT_COUNT, deriveGeometry, subRegionsFor } from './geometry.js';
import { newSlotHeader, openSlotHeader, type SlotHeader } from './slot-header.js';
import type { ContainerLock } from './lock.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const ROUNDS = Number(process.env.WJ_FUZZ_ROUNDS ?? 120);

let workspace = '';

beforeAll(() => {
  if (!addonBuilt) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'fuzz-'));
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function rng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state ^= state << 13;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
}

interface Victim {
  readonly path: string;
  readonly dir: string;
  readonly header: SlotHeader;
  readonly bytes: Buffer;
}

async function makeVictim(name: string): Promise<Victim> {
  const { withMountedSlot } = await import('./vfs.js');
  const { acquireContainerLock } = await import('./lock.js');

  const dir = join(workspace, name);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, 'container.bin');
  const created = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 512 });
  writeFileSync(path, created.bytes);

  const header = newSlotHeader(random, random(32), Date.now());
  const lock = acquireContainerLock(path);
  try {
    const { sizes } = await withMountedSlot(
      {
        path,
        slot: created.geometry.slots[1]!,
        header,
        sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
      },
      (db) => {
        db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
        db.exec('BEGIN');
        for (let i = 0; i < 80; i++) db.exec(`INSERT INTO entries(body) VALUES('row ${String(i)}')`);
        db.exec('COMMIT');
      },
    );
    return {
      path,
      dir,
      header: { ...header, dbSize: sizes.dbSize, walSize: sizes.walSize },
      bytes: readFileSync(path),
    };
  } finally {
    lock?.release();
  }
}

async function attempt(
  path: string,
  slotIndex: number,
  header: SlotHeader,
  sizes: { dbSize: number; walSize: number; journalSize: number },
): Promise<{ threw: boolean; strayOpens: number; lastStray: string }> {
  const { mountSlot } = await import('./vfs.js');
  const geometry = deriveGeometry(statSync(path).size);
  const slot = geometry.slots[slotIndex];
  if (slot === undefined) return { threw: true, strayOpens: 0, lastStray: '' };

  let mounted;
  try {
    mounted = mountSlot({ path, slot, header, sizes });
  } catch {
    return { threw: true, strayOpens: 0, lastStray: '' };
  }
  try {
    mounted.query('PRAGMA integrity_check');
    mounted.query('SELECT count(*) FROM sqlite_schema');
    mounted.query('SELECT count(*) FROM entries');
    mounted.exec("INSERT INTO entries(body) VALUES('after the damage')");
    const status = mounted.status();
    return { threw: false, strayOpens: status.strayOpens, lastStray: status.lastStray };
  } catch {
    let status = { strayOpens: 0, lastStray: '' };
    try {
      status = mounted.status();
    } catch { /* ignored */ }
    return { threw: true, ...status };
  } finally {
    try {
      mounted.close();
    } catch { /* ignored */ }
  }
}

describe.skipIf(!addonBuilt)('the VFS survives a damaged container', () => {
  it(
    `holds its invariants across ${String(ROUNDS)} random mutations`,
    async () => {
      const victim = await makeVictim('mutate');
      const { acquireContainerLock } = await import('./lock.js');
      const neighbour = deriveGeometry(victim.bytes.length).slots[2]!;
      const pristineNeighbour = victim.bytes.subarray(
        neighbour.offset,
        neighbour.offset + neighbour.regionBytes,
      );

      let opened = 0;
      let refused = 0;
      for (let round = 0; round < ROUNDS; round++) {
        const seed = 0x9e37_79b9 ^ round;
        const next = rng(seed);
        const damaged = Buffer.from(victim.bytes);

        const slot = deriveGeometry(damaged.length).slots[1]!;
        const flips = 1 + Math.floor(next() * 64);
        for (let i = 0; i < flips; i++) {
          const at = slot.offset + Math.floor(next() * slot.regionBytes);
          damaged[at] = Math.floor(next() * 256);
        }
        writeFileSync(victim.path, damaged);

        let lock: ContainerLock | null = null;
        try {
          lock = acquireContainerLock(victim.path);
          const outcome = await attempt(victim.path, 1, victim.header, {
            dbSize: victim.header.dbSize,
            walSize: victim.header.walSize,
            journalSize: 0,
          });
          if (outcome.threw) refused++;
          else opened++;

          expect(outcome.strayOpens, `round ${String(round)}: ${outcome.lastStray}`).toBe(0);
          expect(readdirSync(victim.dir), `round ${String(round)}`).toEqual(['container.bin']);
        } finally {
          lock?.release();
        }

        const after = readFileSync(victim.path);
        expect(after.length, `round ${String(round)} changed the file length`).toBe(
          victim.bytes.length,
        );
        expect(
          Buffer.compare(
            after.subarray(neighbour.offset, neighbour.offset + neighbour.regionBytes),
            pristineNeighbour,
          ),
          `round ${String(round)} wrote into slot 2`,
        ).toBe(0);
      }

      console.log(
        `${String(ROUNDS)} mutations: ${String(opened)} still opened, ${String(refused)} refused`,
      );
      expect(opened + refused).toBe(ROUNDS);
      expect(refused).toBeGreaterThan(0);
      expect(opened).toBeGreaterThan(0);
    },
    600_000,
  );

  it('survives every truncation point of a real container', async () => {
    const victim = await makeVictim('truncate');
    const { acquireContainerLock } = await import('./lock.js');
    const dir = join(workspace, 'truncate');

    const geometry = deriveGeometry(victim.bytes.length);
    const slot = geometry.slots[1]!;
    const sub = subRegionsFor(geometry.regionBytes);
    const cuts = [
      0,
      1,
      16,
      31,
      32,
      33,
      65_535,
      65_536,
      slot.offset - 1,
      slot.offset,
      slot.offset + 1,
      slot.offset + 575,
      slot.offset + 600,
      slot.offset + 4095,
      slot.offset + sub.metaBytes,
      slot.offset + sub.metaBytes + 1,
      slot.offset + sub.metaBytes + 4096,
      slot.offset + sub.metaBytes + sub.mainBytes,
      slot.offset + sub.metaBytes + sub.mainBytes + 1,
      victim.bytes.length - 1,
    ];

    for (const cut of cuts) {
      writeFileSync(victim.path, victim.bytes.subarray(0, cut));
      let lock: ContainerLock | null = null;
      try {
        lock = acquireContainerLock(victim.path);
        const outcome = await attempt(victim.path, 1, victim.header, {
          dbSize: victim.header.dbSize,
          walSize: victim.header.walSize,
          journalSize: 0,
        });
        expect(outcome.strayOpens, `cut at ${String(cut)}: ${outcome.lastStray}`).toBe(0);
      } finally {
        lock?.release();
      }
      expect(readdirSync(dir), `cut at ${String(cut)}`).toEqual(['container.bin']);
    }
  }, 300_000);

  it('refuses a mount whose sizes exceed the region rather than reading past it', async () => {
    const victim = await makeVictim('oversize');
    const { acquireContainerLock } = await import('./lock.js');
    const geometry = deriveGeometry(victim.bytes.length);
    const sub = subRegionsFor(geometry.regionBytes);

    const lock = acquireContainerLock(victim.path);
    try {
      const { mountSlot } = await import('./vfs.js');
      expect(() =>
        mountSlot({
          path: victim.path,
          slot: geometry.slots[1]!,
          header: victim.header,
          sizes: { dbSize: sub.mainBytes + 4096, walSize: 0, journalSize: 0 },
        }),
      ).toThrow(/invalid mount geometry or sizes/);
    } finally {
      lock?.release();
    }
  });

  it('gives a garbage file a geometry and a failed unlock, never an exception', async () => {
    const { readerFor, unlockContainer } = await import('./unlock.js');
    const { ascii, hkdfSha512 } = await import('@wrenmi/core');
    const argon2id = async (password: Uint8Array, salt: Uint8Array, params: { dkLen: number }) =>
      Promise.resolve(
        hkdfSha512(Uint8Array.from([...password, ...salt]), ascii('fuzz'), params.dkLen),
      );

    const inputs = [
      new Uint8Array(0),
      new Uint8Array(1),
      random(40),
      random(65_535),
      random(65_536),
      random(65_537),
      Buffer.from('ffd8ffe000104a464946', 'hex'),
      new Uint8Array(1 << 20).fill(0),
      new Uint8Array(1 << 20).fill(0xff),
    ];

    for (const bytes of inputs) {
      const geometry = deriveGeometry(bytes.length);
      expect(geometry.slots).toHaveLength(SLOT_COUNT);
      const opened = await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password: ascii('anything'),
        argon2id,
      });
      expect(opened, `${String(bytes.length)} bytes`).toBeNull();
    }
  });

  it('rejects a header whose ciphertext has been altered, rather than decoding it', async () => {
    const headerKey = random(32);
    const { sealSlotHeader } = await import('./slot-header.js');
    const sealed = sealSlotHeader(headerKey, newSlotHeader(random, random(32), Date.now()), random);

    for (let i = 0; i < 200; i++) {
      const damaged = new Uint8Array(sealed);
      const at = Math.floor((i / 200) * damaged.length);
      damaged[at] = (damaged[at]! ^ (1 << i % 8)) & 0xff;
      expect(openSlotHeader(headerKey, damaged), `flip at ${String(at)}`).toBeNull();
    }
  });
});
