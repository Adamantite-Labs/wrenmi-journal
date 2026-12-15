import { execFileSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  AUTH_WRAPS_PER_SLOT,
  KEY_RECORD_BYTES,
  SLOT_COUNT,
  WRAP_ENTRY_BYTES,
  deriveKeyRecordKey,
  sealKeyRecord,
} from '@wrenmi/core';

import { createContainer } from './create.js';
import {
  FILE_HEADER_BYTES,
  KEY_RECORD_BLOCKS,
  QUANTUM_BYTES,
  REGION_ALIGNMENT,
  SLOT_META_BYTES,
  deriveGeometry,
  keyRecordOffset,
  subRegionsFor,
} from './geometry.js';
import { DB_KEY_SALT_BYTES, newSlotHeader } from './slot-header.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const SMALL_REGION = SLOT_META_BYTES + REGION_ALIGNMENT;

const SAMPLE_CONTAINERS = 100;

let workspace = '';
let sample: Uint8Array[] = [];

beforeAll(() => {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'indist-'));
  sample = Array.from({ length: SAMPLE_CONTAINERS }, () =>
    createContainer(random, { regionBytes: SMALL_REGION }).bytes,
  );
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function entropy(bytes: Uint8Array): number {
  const counts = new Array<number>(256).fill(0);
  for (const b of bytes) counts[b]!++;
  let h = 0;
  for (const count of counts) {
    if (count === 0) continue;
    const p = count / bytes.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function chiSquared(bytes: Uint8Array): number {
  const counts = new Array<number>(256).fill(0);
  for (const b of bytes) counts[b]!++;
  const expected = bytes.length / 256;
  return counts.reduce((sum, observed) => sum + (observed - expected) ** 2 / expected, 0);
}

const CHI2_CRITICAL_255 = 330.5;

function normalQuantile(p: number): number {
  const a = [-3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2,
    1.38357751867269e2, -3.066479806614716e1, 2.506628277459239];
  const b = [-5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2,
    6.680131188771972e1, -1.328068155288572e1];
  const c = [-7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838,
    -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996,
    3.754408661907416];
  const pLow = 0.02425;
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0]! * q + c[1]!) * q + c[2]!) * q + c[3]!) * q + c[4]!) * q + c[5]!) /
      ((((d[0]! * q + d[1]!) * q + d[2]!) * q + d[3]!) * q + 1);
  }
  if (p > 1 - pLow) return -normalQuantile(1 - p);
  const q = p - 0.5;
  const r = q * q;
  return (((((a[0]! * r + a[1]!) * r + a[2]!) * r + a[3]!) * r + a[4]!) * r + a[5]!) * q /
    (((((b[0]! * r + b[1]!) * r + b[2]!) * r + b[3]!) * r + b[4]!) * r + 1);
}

function chi2Critical(df: number, alpha: number): number {
  const t = 2 / (9 * df);
  return df * (1 - t + normalQuantile(1 - alpha) * Math.sqrt(t)) ** 3;
}

function chi2CriticalFor(tests: number): number {
  return chi2Critical(255, 0.001 / tests);
}

function binomialAtLeast(n: number, p: number, k: number): number {
  let below = 0;
  for (let i = 0; i < k; i++) {
    let logC = 0;
    for (let j = 0; j < i; j++) logC += Math.log(n - j) - Math.log(j + 1);
    below += Math.exp(logC + i * Math.log(p) + (n - i) * Math.log1p(-p));
  }
  return Math.max(0, 1 - below);
}

function concentrationPeakFor(
  offsets: number,
  samples: number = SAMPLE_CONTAINERS,
  family = 0.001,
): number {
  for (let k = 2; k <= samples; k++) {
    if (offsets * 256 * binomialAtLeast(samples, 1 / 256, k) <= family) return k;
  }
  return samples;
}

describe('the detectors detect (self-check)', () => {
  it('the corrected chi-squared threshold reproduces the known one', () => {
    expect(chi2Critical(255, 0.001)).toBeCloseTo(CHI2_CRITICAL_255, 0);
    expect(chi2CriticalFor(1)).toBeCloseTo(CHI2_CRITICAL_255, 0);
    expect(chi2CriticalFor(8)).toBeGreaterThan(CHI2_CRITICAL_255);
    expect(chi2CriticalFor(8)).toBeCloseTo(346.2, 0);
  });

  it('chi-squared rejects data that is not uniform', () => {
    const skewed = random(1 << 16).map((b) => b & 0x7f);
    expect(chiSquared(skewed)).toBeGreaterThan(CHI2_CRITICAL_255);
    expect(entropy(skewed)).toBeGreaterThan(6.9);
  });

  it('the fixed-offset sweep finds a planted magic', () => {
    const planted = sample.map((bytes) => {
      const copy = new Uint8Array(bytes);
      copy.set(Buffer.from('WRENMI01'), 0);
      return copy;
    });
    const length = Math.min(...planted.map((bytes) => bytes.length));
    const constant: number[] = [];
    for (let offset = 0; offset < length; offset++) {
      const first = planted[0]![offset]!;
      if (planted.every((bytes) => bytes[offset] === first)) constant.push(offset);
    }
    expect(constant).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('the concentration sweep finds a field that is merely biased', () => {
    const planted = sample.map((bytes, index) => {
      const copy = new Uint8Array(bytes);
      copy[9] = index % 10 === 0 ? 2 : 1;
      return copy;
    });
    const counts = new Array<number>(256).fill(0);
    for (const bytes of planted) counts[bytes[9]!]!++;
    const length = Math.min(...sample.map((bytes) => bytes.length));
    expect(Math.max(...counts)).toBeGreaterThanOrEqual(concentrationPeakFor(length));
  });

  it('the corrected concentration threshold holds the family-wise rate', () => {
    const length = Math.min(...sample.map((bytes) => bytes.length));
    const limit = concentrationPeakFor(length);

    expect(length * 256 * binomialAtLeast(SAMPLE_CONTAINERS, 1 / 256, limit)).toBeLessThanOrEqual(0.001);
    expect(length * 256 * binomialAtLeast(SAMPLE_CONTAINERS, 1 / 256, limit - 1)).toBeGreaterThan(0.001);

    expect(concentrationPeakFor(length * 1000)).toBeGreaterThanOrEqual(limit);
    expect(concentrationPeakFor(1)).toBeLessThan(limit);

    expect(limit).toBeLessThan(SAMPLE_CONTAINERS / 2);
  });
});

describe('a container is arbitrary data', () => {
  it('gives file(1) nothing it does not also give random bytes of the same length', () => {
    const paths = sample.map((bytes, index) => {
      const path = join(workspace, `magic-${String(index)}.bin`);
      writeFileSync(path, bytes);
      return path;
    });

    const described = execFileSync('file', ['--brief', ...paths], { encoding: 'utf8' })
      .trim()
      .split('\n')
      .map((line) => line.split(',')[0]!.trim());

    expect(described.length).toBe(SAMPLE_CONTAINERS);

    const counts = new Map<string, number>();
    for (const label of described) counts.set(label, (counts.get(label) ?? 0) + 1);
    const ranked = [...counts].sort((a, b) => b[1] - a[1]);
    console.log(
      `  file(1) over ${String(SAMPLE_CONTAINERS)} containers: ` +
        ranked.map(([label, n]) => `${String(n)}× ${label}`).join(', '),
    );

    const referencePaths = sample.map((bytes, index) => {
      const path = join(workspace, `reference-${String(index)}.bin`);
      writeFileSync(path, random(bytes.length));
      return path;
    });
    const referenceLabels = execFileSync('file', ['--brief', ...referencePaths], {
      encoding: 'utf8',
    })
      .trim()
      .split('\n')
      .map((line) => line.split(',')[0]!.trim());

    expect(referenceLabels.length).toBe(SAMPLE_CONTAINERS);
    const referenceData = referenceLabels.filter((label) => label === 'data').length;
    const containerData = counts.get('data') ?? 0;
    console.log(
      `  file(1) over ${String(SAMPLE_CONTAINERS)} random files of the same length: ` +
        `${String(referenceData)}× data`,
    );

    expect(referenceData).toBeGreaterThan(SAMPLE_CONTAINERS / 2);

    expect(containerData).toBeGreaterThanOrEqual(referenceData - 12);
  });

  it('contains no carver signature a tool like binwalk scans for', () => {
    const signatures: readonly [string, readonly number[]][] = [
      ['zip', [0x50, 0x4b, 0x03, 0x04]],
      ['gzip', [0x1f, 0x8b, 0x08, 0x00]],
      ['xz', [0xfd, 0x37, 0x7a, 0x58, 0x5a]],
      ['bzip2', [0x42, 0x5a, 0x68, 0x39]],
      ['7z', [0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]],
      ['rar', [0x52, 0x61, 0x72, 0x21]],
      ['elf', [0x7f, 0x45, 0x4c, 0x46]],
      ['png', [0x89, 0x50, 0x4e, 0x47]],
      ['pdf', [0x25, 0x50, 0x44, 0x46]],
      ['sqlite', [...Buffer.from('SQLite format 3')]],
      ['luks', [0x4c, 0x55, 0x4b, 0x53, 0xba, 0xbe]],
      ['cryptsetup-luks2', [...Buffer.from('LUKS\xbb\xbe')]],
      ['wrenmi-slot', [...Buffer.from('WJSLOT02')]],
      ['wrenmi-slot-format-1', [...Buffer.from('WJSLOT01')]],
    ];

    const bytes = Buffer.from(createContainer(random, { regionBytes: QUANTUM_BYTES }).bytes);
    for (const [name, signature] of signatures) {
      expect(bytes.includes(Buffer.from(signature)), `${name} signature present`).toBe(false);
    }
  });
});

describe(`no fixed offset gives it away, across ${String(SAMPLE_CONTAINERS)} containers`, () => {
  it('has no offset where every container agrees', () => {
    const length = Math.min(...sample.map((bytes) => bytes.length));
    const constant: number[] = [];
    for (let offset = 0; offset < length; offset++) {
      const first = sample[0]![offset]!;
      if (sample.every((bytes) => bytes[offset] === first)) constant.push(offset);
    }
    expect(constant, `constant bytes at offsets ${constant.slice(0, 16).join(', ')}`).toEqual([]);
  });

  it('has no offset where the values are even mildly concentrated', () => {
    const length = Math.min(...sample.map((bytes) => bytes.length));
    const peakLimit = concentrationPeakFor(length);
    const suspicious: string[] = [];
    for (let offset = 0; offset < length; offset++) {
      const counts = new Array<number>(256).fill(0);
      for (const bytes of sample) counts[bytes[offset]!]!++;
      const peak = Math.max(...counts);
      if (peak >= peakLimit) {
        suspicious.push(`${String(offset)} (${String(peak)}/${String(SAMPLE_CONTAINERS)})`);
      }
    }
    expect(suspicious.slice(0, 8), `peak limit ${String(peakLimit)}`).toEqual([]);
  });

  it('varies its length, so size alone is not a fingerprint', () => {
    const lengths = new Set(sample.map((bytes) => bytes.length));
    expect(lengths.size).toBeGreaterThan(SAMPLE_CONTAINERS / 2);
    for (const bytes of sample) {
      expect(deriveGeometry(bytes.length).regionBytes).toBe(SMALL_REGION);
    }
  });
});

describe('the bytes are uniform', () => {
  it('passes chi-squared over a whole container', () => {
    const bytes = createContainer(random, { regionBytes: QUANTUM_BYTES }).bytes;
    expect(chiSquared(bytes)).toBeLessThan(CHI2_CRITICAL_255);
    expect(entropy(bytes)).toBeGreaterThan(7.999);
  });

  it('passes chi-squared over the file header, where a magic would live', () => {
    const scores = sample
      .slice(0, 20)
      .map((bytes) => chiSquared(bytes.subarray(0, FILE_HEADER_BYTES)));
    const exceeded = scores.filter((score) => score > CHI2_CRITICAL_255);
    expect(exceeded.length, `chi2 scores: ${scores.map((s) => s.toFixed(0)).join(', ')}`).toBeLessThanOrEqual(2);
    const median = [...scores].sort((a, b) => a - b)[10]!;
    expect(median).toBeLessThan(CHI2_CRITICAL_255);
  });

  it('passes chi-squared over each slot region independently', () => {
    const made = createContainer(random, { regionBytes: QUANTUM_BYTES });
    const limit = chi2CriticalFor(made.geometry.slots.length);
    for (const slot of made.geometry.slots) {
      const region = made.bytes.subarray(slot.offset, slot.offset + slot.regionBytes);
      expect(chiSquared(region), `slot ${String(slot.index)}`).toBeLessThan(limit);
    }
  });
});

describe('every slot draws its own SQLCipher salt', () => {
  it('cannot be given the same salt twice, because it is not an argument', () => {
    const headers = Array.from({ length: SLOT_COUNT }, () =>
      newSlotHeader(random, random(32), Date.now()),
    );
    const salts = new Set(headers.map((header) => Buffer.from(header.dbKeySalt).toString('hex')));
    expect(salts.size).toBe(SLOT_COUNT);
    for (const header of headers) expect(header.dbKeySalt).toHaveLength(DB_KEY_SALT_BYTES);
  });

  it('draws distinct salts across many containers, not merely within one', () => {
    const salts = new Set<string>();
    for (let i = 0; i < 200; i++) {
      for (let slot = 0; slot < SLOT_COUNT; slot++) {
        salts.add(
          Buffer.from(newSlotHeader(random, random(32), Date.now()).dbKeySalt).toString('hex'),
        );
      }
    }
    expect(salts.size).toBe(200 * SLOT_COUNT);
  });
});

describe.skipIf(!addonBuilt)('an occupied slot looks like an empty one', () => {
  it('gives every occupied slot its own salt on disk', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const { withMountedSlot } = await import('./vfs.js');

    const path = join(workspace, 'full.bin');
    const created = createContainer(random, { regionBytes: QUANTUM_BYTES });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    expect(lock).not.toBeNull();

    try {
      for (const slot of created.geometry.slots) {
        await withMountedSlot(
          {
            path,
            slot,
            header: newSlotHeader(random, random(32), Date.now()),
            sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
          },
          (db) => {
            db.exec('CREATE TABLE t(x TEXT)');
            db.exec(`INSERT INTO t VALUES('slot ${String(slot.index)}')`);
          },
        );
      }
    } finally {
      lock?.release();
    }

    const bytes = readFileSync(path);
    const prefixes = created.geometry.slots.map((slot) =>
      bytes
        .subarray(
          slot.offset + slot.subRegions.metaBytes,
          slot.offset + slot.subRegions.metaBytes + DB_KEY_SALT_BYTES,
        )
        .toString('hex'),
    );
    expect(new Set(prefixes).size).toBe(SLOT_COUNT);
  });

  it('cannot be told apart from random fill by chi-squared or entropy', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const { withMountedSlot } = await import('./vfs.js');

    const stats: { index: number; occupied: boolean; chi2: number; entropy: number }[] = [];
    for (let occupied = 0; occupied < SLOT_COUNT; occupied++) {
      const path = join(workspace, `half-${String(occupied)}.bin`);
      const created = createContainer(random, { regionBytes: QUANTUM_BYTES });
      writeFileSync(path, created.bytes);
      const lock = acquireContainerLock(path);
      try {
        await withMountedSlot(
          {
            path,
            slot: created.geometry.slots[occupied]!,
            header: newSlotHeader(random, random(32), Date.now()),
            sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
          },
          (db) => {
            db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
            db.exec('BEGIN');
            for (let i = 0; i < 400; i++) {
              db.exec(`INSERT INTO entries(body) VALUES('${'x'.repeat(60)} ${String(i)}')`);
            }
            db.exec('COMMIT');
          },
        );
      } finally {
        lock?.release();
      }

      const bytes = readFileSync(path);
      const sub = subRegionsFor(created.geometry.regionBytes);
      for (const slot of created.geometry.slots) {
        const from = slot.offset + sub.metaBytes;
        const region = bytes.subarray(from, from + 64 * 1024);
        stats.push({
          index: stats.length,
          occupied: slot.index === occupied,
          chi2: chiSquared(region),
          entropy: entropy(region),
        });
      }
    }

    const limit = chi2CriticalFor(stats.length);
    console.log(
      `  chi2 over ${String(stats.length)} slots, limit ${limit.toFixed(1)}: ` +
        stats.map((s) => `${String(s.index)}${s.occupied ? '*' : ''}=${s.chi2.toFixed(0)}`).join(' '),
    );
    for (const stat of stats) {
      expect(stat.chi2, `slot ${String(stat.index)} chi2`).toBeLessThan(limit);
      expect(stat.entropy, `slot ${String(stat.index)} entropy`).toBeGreaterThan(7.99);
    }

    const used = stats.filter((s) => s.occupied);
    const free = stats.filter((s) => !s.occupied);
    expect(used).toHaveLength(SLOT_COUNT);
    const freeMax = Math.max(...free.map((s) => s.chi2));
    const freeMin = Math.min(...free.map((s) => s.chi2));
    for (const stat of used) {
      expect(stat.chi2).toBeGreaterThan(freeMin - 100);
      expect(stat.chi2).toBeLessThan(freeMax + 100);
    }
  });

  it('leaves the auth-wrap array of an occupied slot uniform', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const { createVault } = await import('./vault.js');
    const { ascii, hkdfSha512 } = await import('@wrenmi/core');

    const argon2id = async (password: Uint8Array, salt: Uint8Array, params: { dkLen: number }) =>
      Promise.resolve(hkdfSha512(Uint8Array.from([...password, ...salt]), ascii('stub'), params.dkLen));

    const path = join(workspace, 'wraps.bin');
    const created = createContainer(random, { regionBytes: QUANTUM_BYTES });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    try {
      for (const index of [0, 2]) {
        await createVault({
          path,
          slot: index,
          password: random(16),
          argon2id,
          randomBytes: random,
        });
      }
    } finally {
      lock?.release();
    }

    const bytes = readFileSync(path);
    const arrays = created.geometry.slots.map((slot) =>
      bytes.subarray(slot.offset, slot.offset + WRAP_ENTRY_BYTES * AUTH_WRAPS_PER_SLOT),
    );
    for (const [index, array] of arrays.entries()) {
      expect(entropy(array), `slot ${String(index)} wrap array`).toBeGreaterThan(7.5);
    }
    const entries = new Set<string>();
    for (const array of arrays) {
      for (let wrap = 0; wrap < AUTH_WRAPS_PER_SLOT; wrap++) {
        entries.add(
          array.subarray(wrap * WRAP_ENTRY_BYTES, (wrap + 1) * WRAP_ENTRY_BYTES).toString('hex'),
        );
      }
    }
    expect(entries.size).toBe(SLOT_COUNT * AUTH_WRAPS_PER_SLOT);
  });

  it('gives the two copies of an occupied slot no byte sequence in common', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const { createVault } = await import('./vault.js');
    const { changePassword } = await import('./password.js');
    const { openVault } = await import('./session.js');
    const { ascii, hkdfSha512 } = await import('@wrenmi/core');
    const argon2id = async (password: Uint8Array, salt: Uint8Array, params: { dkLen: number }) =>
      Promise.resolve(hkdfSha512(Uint8Array.from([...password, ...salt]), ascii('stub'), params.dkLen));

    const path = join(workspace, 'copies.bin');
    const created = createContainer(random, { regionBytes: QUANTUM_BYTES * 2 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    const first = ascii('first password');
    try {
      for (const index of [0, 2]) {
        await createVault({
          path,
          slot: index,
          password: index === 2 ? first : random(16),
          argon2id,
          randomBytes: random,
        });
      }
      await changePassword({
        path,
        oldPassword: first,
        newPassword: ascii('second password'),
        argon2id,
        randomBytes: random,
      });
      const vault = await openVault({
        path,
        password: ascii('second password'),
        argon2id,
        randomBytes: random,
      });
      await vault?.close();
    } finally {
      lock?.release();
    }

    const bytes = readFileSync(path);
    const windows = (block: Uint8Array): Set<string> => {
      const out = new Set<string>();
      for (let i = 0; i + 8 <= block.length; i++) {
        out.add(Buffer.from(block.subarray(i, i + 8)).toString('hex'));
      }
      return out;
    };
    for (const slot of created.geometry.slots) {
      const primary = bytes.subarray(slot.offset, slot.offset + SLOT_META_BYTES);
      const mirror = bytes.subarray(slot.mirrorOffset, slot.mirrorOffset + SLOT_META_BYTES);
      const seen = windows(primary);
      const shared = [...windows(mirror)].filter((w) => seen.has(w));
      expect(shared, `slot ${String(slot.index)} shares runs between its copies`).toEqual([]);
      expect(entropy(mirror), `slot ${String(slot.index)} second copy`).toBeGreaterThan(7.9);
    }
  });
});

describe('an occupied slot leaks nothing through its WAL or journal', () => {
  const JOURNAL_MAGIC = Buffer.from('d9d505f920a163d7', 'hex');
  const WAL_MAGICS = [0x377f0682, 0x377f0683];

  const countZeros = (bytes: Uint8Array): number => {
    let n = 0;
    for (const b of bytes) if (b === 0) n += 1;
    return n;
  };

  const longestZeroRun = (bytes: Uint8Array): number => {
    let run = 0;
    let best = 0;
    for (const b of bytes) {
      if (b === 0) {
        run += 1;
        if (run > best) best = run;
      } else {
        run = 0;
      }
    }
    return best;
  };

  const zeroSigma = (bytes: Uint8Array): number => {
    const expected = bytes.length / 256;
    return (countZeros(bytes) - expected) / Math.sqrt(expected * (255 / 256));
  };

  const SIGMA_LIMIT = 6;
  const RUN_LIMIT = 12;

  interface SubRegionView {
    readonly slot: number;
    readonly kind: 'main' | 'wal' | 'journal';
    readonly bytes: Uint8Array;
  }

  const viewsOf = (file: Uint8Array, geometry: ReturnType<typeof deriveGeometry>): SubRegionView[] => {
    const sub = subRegionsFor(geometry.regionBytes);
    const views: SubRegionView[] = [];
    for (const slot of geometry.slots) {
      const main = slot.offset + sub.metaBytes;
      const wal = main + sub.mainBytes;
      const journal = wal + sub.walBytes;
      views.push({ slot: slot.index, kind: 'main', bytes: file.subarray(main, main + sub.mainBytes) });
      views.push({ slot: slot.index, kind: 'wal', bytes: file.subarray(wal, wal + sub.walBytes) });
      views.push({
        slot: slot.index,
        kind: 'journal',
        bytes: file.subarray(journal, journal + sub.journalBytes),
      });
    }
    return views;
  };

  const assertUniform = (views: readonly SubRegionView[]): void => {
    for (const view of views) {
      const where = `slot ${String(view.slot)} ${view.kind}`;
      expect(Buffer.from(view.bytes).indexOf(JOURNAL_MAGIC), `${where}: journal magic`).toBe(-1);
      expect(longestZeroRun(view.bytes), `${where}: longest zero run`).toBeLessThan(RUN_LIMIT);
      expect(Math.abs(zeroSigma(view.bytes)), `${where}: zero-count sigma`).toBeLessThan(SIGMA_LIMIT);
      for (const magic of WAL_MAGICS) {
        const head = new DataView(view.bytes.buffer, view.bytes.byteOffset, 4).getUint32(0, false);
        expect(head, `${where}: WAL magic at offset 0`).not.toBe(magic);
      }
    }
  };

  const writeEntries = (db: { exec: (sql: string) => void }, count: number): void => {
    db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
    db.exec('BEGIN');
    for (let i = 0; i < count; i++) {
      db.exec(`INSERT INTO entries(body) VALUES('${'x'.repeat(60)} ${String(i)}')`);
    }
    db.exec('COMMIT');
  };

  const occupied = [0, 2];

  it.runIf(addonBuilt)(
    'is indistinguishable while the WAL still holds committed frames',
    async () => {
      const { acquireContainerLock } = await import('./lock.js');
      const { mountSlot } = await import('./vfs.js');

      const path = join(workspace, 'live-wal.bin');
      const created = createContainer(random, { regionBytes: QUANTUM_BYTES });
      writeFileSync(path, created.bytes);
      const lock = acquireContainerLock(path);
      const mounts = [];

      try {
        for (const index of occupied) {
          const mounted = mountSlot({
            path,
            slot: created.geometry.slots[index]!,
            header: newSlotHeader(random, random(32), Date.now()),
            sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
          });
          writeEntries(mounted, 300);
          mounts.push(mounted);
        }

        for (const mounted of mounts) {
          expect(mounted.status().walSize, 'the WAL must hold frames to be worth measuring').toBeGreaterThan(0);
        }

        assertUniform(viewsOf(readFileSync(path), created.geometry));
      } finally {
        for (const mounted of mounts) {
          try {
            mounted.close();
          } catch { /* ignored */ }
        }
        lock?.release();
      }
    },
  );

  it.runIf(addonBuilt)('is indistinguishable after a clean close', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const { withMountedSlot } = await import('./vfs.js');

    const path = join(workspace, 'closed-wal.bin');
    const created = createContainer(random, { regionBytes: QUANTUM_BYTES });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);

    try {
      for (const index of occupied) {
        await withMountedSlot(
          {
            path,
            slot: created.geometry.slots[index]!,
            header: newSlotHeader(random, random(32), Date.now()),
            sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
          },
          (db) => {
            writeEntries(db, 300);
          },
        );
      }
    } finally {
      lock?.release();
    }

    assertUniform(viewsOf(readFileSync(path), created.geometry));
  });

  it.runIf(addonBuilt)('gives an occupied slot no separable statistic in any sub-region', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const { withMountedSlot } = await import('./vfs.js');

    const path = join(workspace, 'separable.bin');
    const created = createContainer(random, { regionBytes: QUANTUM_BYTES });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);

    try {
      for (const index of occupied) {
        await withMountedSlot(
          {
            path,
            slot: created.geometry.slots[index]!,
            header: newSlotHeader(random, random(32), Date.now()),
            sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
          },
          (db) => {
            writeEntries(db, 300);
          },
        );
      }
    } finally {
      lock?.release();
    }

    const views = viewsOf(readFileSync(path), created.geometry);
    for (const kind of ['main', 'wal', 'journal'] as const) {
      const here = views.filter((v) => v.kind === kind);
      const used = here.filter((v) => occupied.includes(v.slot)).map((v) => zeroSigma(v.bytes));
      const free = here.filter((v) => !occupied.includes(v.slot)).map((v) => zeroSigma(v.bytes));
      const gap = Math.min(...used.map(Math.abs)) - Math.max(...free.map(Math.abs));
      expect(gap, `${kind}: occupied slots sort away from empty ones by ${String(gap)} sigma`).toBeLessThan(
        SIGMA_LIMIT,
      );
    }
  });
});

describe('a security-key record is indistinguishable from fill', () => {
  const TAIL = new Uint8Array([0x4f, 0x0d, 0x03, 0xe8, 0xce, 0x51, 0x3e, 0xfc]);
  const structuredRecord = (): Uint8Array => {
    const credentialId = new Uint8Array(96);
    credentialId.set(random(88), 0);
    credentialId.set(TAIL, 88);
    return sealKeyRecord(
      { credentialId, rpSeed: new Uint8Array(16), pinUsed: true },
      deriveKeyRecordKey(random(32), 1, 2),
      random,
    );
  };

  it('has no byte of a record where every record agrees, or where they even lean', () => {
    const records = Array.from({ length: SAMPLE_CONTAINERS }, structuredRecord);
    const peakLimit = concentrationPeakFor(KEY_RECORD_BYTES);
    const constant: number[] = [];
    const leaning: number[] = [];
    for (let offset = 0; offset < KEY_RECORD_BYTES; offset++) {
      const counts = new Array<number>(256).fill(0);
      for (const record of records) counts[record[offset]!]!++;
      if (counts.some((c) => c === SAMPLE_CONTAINERS)) constant.push(offset);
      if (Math.max(...counts) >= peakLimit) leaning.push(offset);
    }
    expect(constant).toEqual([]);
    expect(leaning).toEqual([]);

    const plain = records.map(() => {
      const body = new Uint8Array(KEY_RECORD_BYTES);
      body.set(random(KEY_RECORD_BYTES));
      body[24] = 0x80 | 96;
      body.set(TAIL, 24 + 1 + 16 + 88);
      return body;
    });
    const caught: number[] = [];
    for (let offset = 0; offset < KEY_RECORD_BYTES; offset++) {
      if (plain.every((body) => body[offset] === plain[0]![offset])) caught.push(offset);
    }
    expect(caught).toHaveLength(1 + TAIL.length);
  });

  it('passes chi-squared over many records together', () => {
    const records = Array.from({ length: 400 }, structuredRecord);
    const joined = new Uint8Array(records.length * KEY_RECORD_BYTES);
    records.forEach((record, i) => joined.set(record, i * KEY_RECORD_BYTES));
    expect(chiSquared(joined)).toBeLessThan(CHI2_CRITICAL_255);
  });

  it('leaves no offset in a container that holds one standing out from containers that hold none', () => {
    const withKeys = Array.from({ length: SAMPLE_CONTAINERS }, () => {
      const bytes = new Uint8Array(createContainer(random, { regionBytes: SMALL_REGION }).bytes);
      const slot = Math.floor(Math.random() * SLOT_COUNT);
      const block = Math.floor(Math.random() * KEY_RECORD_BLOCKS);
      bytes.set(structuredRecord(), keyRecordOffset(slot, block));
      return bytes;
    });
    const length = Math.min(...withKeys.map((bytes) => bytes.length));
    const peakLimit = concentrationPeakFor(length);
    const suspicious: number[] = [];
    for (let offset = 0; offset < FILE_HEADER_BYTES; offset++) {
      const counts = new Array<number>(256).fill(0);
      for (const bytes of withKeys) counts[bytes[offset]!]!++;
      if (Math.max(...counts) >= peakLimit) suspicious.push(offset);
    }
    expect(suspicious.slice(0, 8)).toEqual([]);
    expect(chiSquared(withKeys[0]!.subarray(0, FILE_HEADER_BYTES))).toBeLessThan(CHI2_CRITICAL_255);
  });
});
