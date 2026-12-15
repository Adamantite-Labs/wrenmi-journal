import { randomFillSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, deriveGeometry } from './geometry.js';
import { newSlotHeader, type SlotHeader } from './slot-header.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonPath = join(here, '..', 'build', 'Release', 'wrenmi_vfs.node');
const addonBuilt = existsSync(addonPath);

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const ROUNDS = Number(process.env.WJ_CRASH_ROUNDS ?? 25);

const SLOT = 1;
const NEIGHBOUR = 2;

let workspace = '';
let containerFile = '';
let header: SlotHeader;

interface Sizes {
  dbSize: number;
  walSize: number;
  journalSize: number;
}
let sizes: Sizes = { dbSize: 0, walSize: 0, journalSize: 0 };

function childScript(geometry: {
  offset: number;
  metaBytes: number;
  mainBytes: number;
  walBytes: number;
  journalBytes: number;
}): string {
  return `
    const addon = require(${JSON.stringify(addonPath)});
    addon.register();
    const lock = addon.lockAcquire(${JSON.stringify('%PATH%')});
    if (lock === undefined) { process.stdout.write('busy'); process.exit(3); }
    const key = Buffer.from(process.argv[1], 'hex');
    const salt = Buffer.from(process.argv[2], 'hex');
    const regionKey = Buffer.from(process.argv[5], 'hex');
    const h = addon.mount({
      path: ${JSON.stringify('%PATH%')}, slot: ${String(SLOT)},
      regionOffset: ${String(geometry.offset)}, metaBytes: ${String(geometry.metaBytes)},
      mainBytes: ${String(geometry.mainBytes)}, walBytes: ${String(geometry.walBytes)},
      journalBytes: ${String(geometry.journalBytes)},
      dbSize: Number(process.argv[3]), walSize: Number(process.argv[4]), journalSize: 0,
      key: new Uint8Array(key), cipherSalt: new Uint8Array(salt),
      regionKey: new Uint8Array(regionKey),
    });
    addon.exec(h, 'PRAGMA locking_mode=EXCLUSIVE');
    addon.exec(h, 'PRAGMA journal_mode=WAL');
    addon.exec(h, 'PRAGMA wal_autocheckpoint=' + ${String(Math.max(1, Math.floor(geometry.walBytes / 4096 / 2)))});
    addon.exec(h, 'CREATE TABLE IF NOT EXISTS entries(id INTEGER PRIMARY KEY, body TEXT)');
    process.stdout.write('writing\\n');
    // A long stream of committed transactions. Whenever the kill lands, it
    // lands inside one of them.
    for (let i = 0; i < 100000; i++) {
      addon.exec(h, "INSERT INTO entries(body) VALUES('" + 'y'.repeat(200) + " " + i + "')");
    }
  `;
}

async function crashRound(
  script: string,
  key: Buffer,
  salt: Buffer,
  at: Sizes,
  regionKey: Buffer,
): Promise<void> {
  await new Promise<void>((resolve) => {
    const child = spawn(
      process.execPath,
      [
        '-e',
        script,
        key.toString('hex'),
        salt.toString('hex'),
        String(at.dbSize),
        String(at.walSize),
        regionKey.toString('hex'),
      ],
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let killed = false;
    const killAfterWriting = (): void => {
      if (killed) return;
      killed = true;
      setTimeout(() => child.kill('SIGKILL'), 40 + Math.floor(Math.random() * 260));
    };
    child.stdout.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('writing')) killAfterWriting();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (process.env.WJ_CRASH_DEBUG !== undefined) process.stderr.write(chunk);
    });
    child.once('exit', () => {
      resolve();
    });
    setTimeout(() => child.kill('SIGKILL'), 15_000);
  });
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'crash-'));
  containerFile = join(workspace, 'container.bin');
  writeFileSync(
    containerFile,
    createContainer(random, { regionBytes: QUANTUM_BYTES * 8, tailBytes: 64 }).bytes,
  );
  header = newSlotHeader(random, random(32), Date.now());
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('a vault survives the power going out', () => {
  it(
    `stays intact across ${String(ROUNDS)} kill-during-write cycles`,
    async () => {
      const { acquireContainerLock } = await import('./lock.js');
      const { deriveFromMasterKey, deriveRegionKeys } = await import('@wrenmi/core');
      const { mountSlot } = await import('./vfs.js');

      const geometry = deriveGeometry(readFileSync(containerFile).length);
      const slot = geometry.slots[SLOT]!;
      const neighbour = geometry.slots[NEIGHBOUR]!;
      const pristine = readFileSync(containerFile).subarray(
        neighbour.offset,
        neighbour.offset + neighbour.regionBytes,
      );
      const length = readFileSync(containerFile).length;

      const key = Buffer.from(deriveFromMasterKey(header.masterKey, 'db'));
      const salt = Buffer.from(header.dbKeySalt);
      const regionKey = Buffer.from(deriveRegionKeys(header.masterKey));
      const script = childScript({
        offset: slot.offset,
        metaBytes: slot.subRegions.metaBytes,
        mainBytes: slot.subRegions.mainBytes,
        walBytes: slot.subRegions.walBytes,
        journalBytes: slot.subRegions.journalBytes,
      }).replaceAll('%PATH%', JSON.stringify(containerFile).slice(1, -1));

      {
        const lock = acquireContainerLock(containerFile);
        try {
          const mounted = mountSlot({ path: containerFile, slot, header, sizes });
          mounted.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
          mounted.exec("INSERT INTO entries(body) VALUES('seed')");
          sizes = mounted.close();
        } finally {
          lock?.release();
        }
      }

      let committed = 1;
      let recovered = 0;
      for (let round = 0; round < ROUNDS; round++) {
        await crashRound(script, key, salt, sizes, regionKey);

        const lock = acquireContainerLock(containerFile);
        expect(lock, `round ${String(round)}: lock not released by a killed process`).not.toBeNull();
        try {
          const mounted = mountSlot({ path: containerFile, slot, header, sizes });
          try {
            expect(
              mounted.query('PRAGMA integrity_check')[0]?.[0],
              `round ${String(round)}`,
            ).toBe('ok');
            const rows = Number(mounted.query('SELECT count(*) FROM entries')[0]?.[0] ?? 0);
            expect(rows, `round ${String(round)} lost committed rows`).toBeGreaterThanOrEqual(
              committed,
            );
            if (rows > committed) recovered++;
            committed = rows;
          } finally {
            sizes = mounted.close();
          }
        } finally {
          lock?.release();
        }

        expect(readdirSync(workspace), `round ${String(round)}`).toEqual(['container.bin']);
        const after = readFileSync(containerFile);
        expect(after.length, `round ${String(round)}`).toBe(length);
        expect(
          Buffer.compare(
            after.subarray(neighbour.offset, neighbour.offset + neighbour.regionBytes),
            pristine,
          ),
          `round ${String(round)} wrote into slot ${String(NEIGHBOUR)}`,
        ).toBe(0);
      }

      console.log(
        `${String(ROUNDS)} kill-during-write cycles: integrity ok every time, ` +
          `${String(committed)} rows committed, ${String(recovered)} rounds made progress`,
      );
      expect(recovered).toBeGreaterThan(0);
      expect(committed).toBeGreaterThan(0);
    },
    3_600_000,
  );
});
