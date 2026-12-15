import { createCipheriv, createDecipheriv, createHmac, pbkdf2Sync, randomBytes as nodeRandomBytes, randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  SLOT_COUNT,
  ascii,
  deriveFromMasterKey,
  deriveRegionKeys,
  documentWithText,
  encodeState,
  everydayJournalProvider,
  hkdfSha512,
  seededRng,
  utf8,
  type Argon2idFn,
} from '@wrenmi/core';
import {
  FILE_HEADER_BYTES,
  KEY_RECORD_BLOCKS,
  MAX_TAIL_BYTES,
  RotationHeadroomError,
  SIZE_JITTER,
  SLOT_META_BYTES,
  acquireContainerLock,
  containerSizeFor,
  deriveGeometry,
  keyRecordOffset,
  loadArgon2id,
  eraseVault,
  openVault,
  readerFor,
  regionForContainerSize,
  unlockContainer,
} from '@wrenmi/container';
import { EntryRepository, ensureVaultId, migrate } from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';
import { destroyEntry } from './empty-trash.js';
import { ApiFailure } from './router.js';
import { keyService, type KeyService } from './security-keys.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const keyBuilt = addonBuilt && existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_fido2_test.node'));

const MB = 1024 * 1024;
const DAY = 86_400_000;
const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const PER_COUNT = 12;
const SIZES_MB = [8, 12, 16];
const ORDINARY_ENTRIES = 40;
const HISTORY_DAYS = 300;
const LOADED_FILL = 0.7;
const ALPHA = 0.001;

function normalUpper(z: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const erfc = poly * Math.exp(-(z * z) / 2);
  return z >= 0 ? erfc / 2 : 1 - erfc / 2;
}

function ranks(values: readonly number[]): number[] {
  const order = values.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const out = new Array<number>(values.length);
  for (let i = 0; i < order.length; ) {
    let j = i;
    while (j + 1 < order.length && order[j + 1]![0] === order[i]![0]) j++;
    for (let k = i; k <= j; k++) out[order[k]![1]] = (i + j) / 2 + 1;
    i = j + 1;
  }
  return out;
}

function mannWhitney(a: readonly number[], b: readonly number[]): number {
  const r = ranks([...a, ...b]);
  const ra = r.slice(0, a.length).reduce((t, v) => t + v, 0);
  const u = ra - (a.length * (a.length + 1)) / 2;
  const mean = (a.length * b.length) / 2;
  const sd = Math.sqrt((a.length * b.length * (a.length + b.length + 1)) / 12);
  if (sd === 0) return 1;
  return Math.min(1, 2 * normalUpper(Math.abs(u - mean) / sd));
}

function spearmanP(xs: readonly number[], ys: readonly number[]): { rho: number; p: number } {
  const rx = ranks(xs);
  const ry = ranks(ys);
  const n = xs.length;
  const mean = (v: number[]) => v.reduce((t, x) => t + x, 0) / n;
  const mx = mean(rx);
  const my = mean(ry);
  let num = 0;
  let dx = 0;
  let dy = 0;
  for (let i = 0; i < n; i++) {
    num += (rx[i]! - mx) * (ry[i]! - my);
    dx += (rx[i]! - mx) ** 2;
    dy += (ry[i]! - my) ** 2;
  }
  const rho = dx === 0 || dy === 0 ? 0 : num / Math.sqrt(dx * dy);
  return { rho, p: Math.min(1, 2 * normalUpper(Math.abs(rho) * Math.sqrt(n - 1))) };
}

// Whether three groups differ at all, in any direction. Two degrees of freedom, where the tail is exp(-h / 2).
function kruskalWallisP(values: readonly number[], groups: readonly number[]): number {
  const r = ranks(values);
  const n = values.length;
  let h = 0;
  for (const g of new Set(groups)) {
    const members = r.filter((_, i) => groups[i] === g);
    h += members.reduce((t, x) => t + x, 0) ** 2 / members.length;
  }
  h = (12 / (n * (n + 1))) * h - 3 * (n + 1);
  const ties = new Map<number, number>();
  for (const v of values) ties.set(v, (ties.get(v) ?? 0) + 1);
  const correction = 1 - [...ties.values()].reduce((t, c) => t + (c ** 3 - c), 0) / (n ** 3 - n);
  return correction === 0 ? 1 : Math.min(1, Math.exp(-h / correction / 2));
}

function binomialAtLeast(n: number, p: number, k: number): number {
  const logFactorial = (m: number) => {
    let s = 0;
    for (let i = 2; i <= m; i++) s += Math.log(i);
    return s;
  };
  let total = 0;
  for (let i = k; i <= n; i++) {
    total += Math.exp(
      logFactorial(n) - logFactorial(i) - logFactorial(n - i) + i * Math.log(p) + (n - i) * Math.log(1 - p),
    );
  }
  return Math.min(1, total);
}

function classify(rows: readonly number[][], labels: readonly number[]): { accuracy: number; p: number } {
  const n = rows.length;
  const width = rows[0]!.length;
  let correct = 0;
  for (let held = 0; held < n; held++) {
    const train = rows.filter((_, i) => i !== held);
    const mean = Array.from({ length: width }, (_, f) => train.reduce((t, r) => t + r[f]!, 0) / train.length);
    const sd = Array.from({ length: width }, (_, f) => {
      const v = train.reduce((t, r) => t + (r[f]! - mean[f]!) ** 2, 0) / train.length;
      return Math.sqrt(v) || 1;
    });
    const z = (r: readonly number[]) => r.map((x, f) => (x - mean[f]!) / sd[f]!);
    const classes = [...new Set(labels)];
    let best = classes[0]!;
    let bestDistance = Infinity;
    for (const c of classes) {
      const members = train.filter((_, i) => (i < held ? labels[i] : labels[i + 1]) === c).map(z);
      if (members.length === 0) continue;
      const centroid = Array.from({ length: width }, (_, f) => members.reduce((t, r) => t + r[f]!, 0) / members.length);
      const target = z(rows[held]!);
      const d = target.reduce((t, x, f) => t + (x - centroid[f]!) ** 2, 0);
      if (d < bestDistance) {
        bestDistance = d;
        best = c;
      }
    }
    if (best === labels[held]) correct++;
  }
  const largest = Math.max(...[...new Set(labels)].map((c) => labels.filter((l) => l === c).length)) / n;
  return { accuracy: correct / n, p: binomialAtLeast(n, largest, correct) };
}

function chiZ(bytes: Uint8Array): number {
  const counts = new Float64Array(256);
  for (const b of bytes) counts[b]!++;
  const expected = bytes.length / 256;
  let chi = 0;
  for (const c of counts) chi += (c - expected) ** 2 / expected;
  return (chi - 255) / Math.sqrt(2 * 255);
}

function entropy(bytes: Uint8Array): number {
  const counts = new Float64Array(256);
  for (const b of bytes) counts[b]!++;
  let h = 0;
  for (const c of counts) if (c > 0) h -= (c / bytes.length) * Math.log2(c / bytes.length);
  return h;
}

function serialCorrelation(bytes: Uint8Array): number {
  let sx = 0;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < bytes.length - 1; i++) {
    const x = bytes[i]!;
    sx += x;
    sxx += x * x;
    sxy += x * bytes[i + 1]!;
  }
  const n = bytes.length - 1;
  const v = sxx / n - (sx / n) ** 2;
  return v === 0 ? 0 : (sxy / n - (sx / n) ** 2) / v;
}

function compressibility(bytes: Uint8Array): number {
  const pages = 48;
  const step = Math.max(4096, Math.floor(bytes.length / pages / 4096) * 4096);
  let raw = 0;
  let packed = 0;
  for (let at = 0; at + 4096 <= bytes.length && raw < pages * 4096; at += step) {
    const page = bytes.subarray(at, at + 4096);
    raw += page.length;
    packed += deflateSync(page, { level: 6 }).length;
  }
  return packed / raw;
}

function worstWindow(bytes: Uint8Array): number {
  let worst = -Infinity;
  for (let at = 0; at + 65536 <= bytes.length; at += 65536) worst = Math.max(worst, chiZ(bytes.subarray(at, at + 65536)));
  return worst;
}

function repeatedBlocks(bytes: Uint8Array): number {
  const seen = new Set<string>();
  let repeats = 0;
  let total = 0;
  const limit = Math.min(bytes.length, 2 * MB);
  for (let at = 0; at + 16 <= limit; at += 16) {
    const key = Buffer.from(bytes.buffer, bytes.byteOffset + at, 16).toString('latin1');
    if (seen.has(key)) repeats++;
    else seen.add(key);
    total++;
  }
  return repeats / total;
}

const SLOT_FEATURES = ['chi', 'entropy', 'serial', 'deflate', 'worst-window', 'repeats', 'meta-chi', 'mirror-chi', 'key-records-chi'];

function slotFeatures(file: Uint8Array, slot: number): number[] {
  const geometry = deriveGeometry(file.length);
  const g = geometry.slots[slot]!;
  const region = file.subarray(g.offset, g.offset + g.regionBytes);
  return [
    chiZ(region),
    entropy(region),
    serialCorrelation(region),
    compressibility(region),
    worstWindow(region),
    repeatedBlocks(region),
    chiZ(region.subarray(0, SLOT_META_BYTES)),
    chiZ(file.subarray(g.mirrorOffset, g.mirrorOffset + SLOT_META_BYTES)),
    chiZ(file.subarray(keyRecordOffset(slot, 0), keyRecordOffset(slot, 0) + KEY_RECORD_BLOCKS * SLOT_META_BYTES)),
  ];
}

const CONTROLS = {
  'zero tail': (file: Uint8Array, occupied: readonly number[]) => {
    const g = deriveGeometry(file.length);
    for (const s of occupied) {
      const slot = g.slots[s]!;
      const end = slot.offset + SLOT_META_BYTES + slot.subRegions.mainBytes;
      file.fill(0, end - Math.floor(slot.subRegions.mainBytes * 0.05), end);
    }
  },
  'one byte a page': (file: Uint8Array, occupied: readonly number[]) => {
    const g = deriveGeometry(file.length);
    for (const s of occupied) {
      const slot = g.slots[s]!;
      for (let at = slot.offset + SLOT_META_BYTES; at < slot.offset + slot.regionBytes; at += 4096) file[at] = 0x0d;
    }
  },
} as const;

interface Sample {
  readonly count: number;
  readonly length: number;
  readonly occupied: readonly number[];
  readonly loaded: boolean;
  readonly slots: { real: number[]; controls: Record<keyof typeof CONTROLS, number[]> }[];
  readonly surrendered: { slot: number; dbSize: number; entries: number; keyEpoch: number };
  readonly erased: number[];
}

let workspace = '';
let argon2id: Argon2idFn;
const samples: Sample[] = [];
let builtInMs = 0;

async function fillJournal(
  path: string,
  password: string,
  target: (regionBytes: number) => number,
  deviceId: Uint8Array,
): Promise<{ slot: number; dbSize: number; entries: number; keyEpoch: number }> {
  const vault = await openVault({ path, password: utf8(password), argon2id, randomBytes: random });
  if (vault === null) throw new Error('a journal did not open');
  try {
    migrate(vault.db);
    const count = target(vault.geometry.regionBytes);
    const from = Date.now() - HISTORY_DAYS * DAY;
    const step = (HISTORY_DAYS * DAY) / Math.max(1, count);
    let at = from;
    let written = 0;
    const repo = new EntryRepository({
      db: vault.db,
      masterKey: vault.session.header.masterKey,
      vaultId: ensureVaultId(vault.db, random),
      clock: new HybridLogicalClock(deviceId, () => at),
      randomBytes: random,
      nowMs: () => at,
    });
    for (const entry of everydayJournalProvider.generate(seededRng(random(32)), count)) {
      at = Math.round(from + step * written);
      try {
        repo.create({ title: entry.title, bodyState: encodeState(documentWithText(entry.body)), tags: [...entry.tags] });
        written++;
      } catch {
        break;
      }
    }
    const first = (sql: string) => Number(vault.db.query(sql)[0]?.[0] ?? 0);
    return {
      slot: vault.geometry.index,
      dbSize: first('PRAGMA page_count') * first('PRAGMA page_size'),
      entries: first('SELECT count(*) FROM entries'),
      keyEpoch: Number(vault.session.header.keyEpoch),
    };
  } finally {
    await vault.close();
  }
}

beforeAll(() => {
  if (!addonBuilt) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'adversary-'));
});

async function buildFirstSet(): Promise<void> {
  const started = Date.now();
  argon2id = await loadArgon2id();
  const deviceId = random(16);

  const plan = [1, 2, 3].flatMap((count) => Array.from({ length: PER_COUNT }, () => count));
  const draw = (n: number) => nodeRandomBytes(4).readUInt32BE(0) % n;

  for (const [i, count] of plan.entries()) {
    const path = join(workspace, `c${String(i)}`);
    const words = Array.from({ length: count }, () => nodeRandomBytes(18).toString('base64url'));
    const sizeMb = SIZES_MB[draw(SIZES_MB.length)]!;
    await createContainerWithVaults({
      path,
      vaults: words.map((w) => ({ password: utf8(w) })),
      containerBytes: sizeMb * MB,
      argon2id,
      deviceId,
      seedNowMs: Date.now() - HISTORY_DAYS * DAY - draw(48) * 3_600_000,
    });

    const surrenderedIndex = draw(count);
    const loaded = count > 1 && draw(2) === 0;
    const loadedIndex = loaded ? [...Array(count).keys()].filter((v) => v !== surrenderedIndex)[draw(count - 1)]! : -1;

    const lock = acquireContainerLock(path);
    const occupied: number[] = [];
    let surrendered: Sample['surrendered'] | undefined;
    try {
      for (const [v, word] of words.entries()) {
        const shown = await fillJournal(
          path,
          word,
          (region) => (v === loadedIndex ? Math.round((region * LOADED_FILL) / 3200) : ORDINARY_ENTRIES),
          deviceId,
        );
        occupied.push(shown.slot);
        if (v === surrenderedIndex) surrendered = shown;
      }
    } finally {
      lock?.release();
    }

    const file = new Uint8Array(readFileSync(path));
    const erasedSlot = occupied[draw(occupied.length)]!;
    const erasedCopy = `${path}.erased`;
    writeFileSync(erasedCopy, file);
    await eraseVault({ path: erasedCopy, slot: erasedSlot, randomBytes: random });
    const erased = slotFeatures(new Uint8Array(readFileSync(erasedCopy)), erasedSlot);
    rmSync(erasedCopy);
    rmSync(path);
    const planted = Object.fromEntries(
      (Object.entries(CONTROLS) as [keyof typeof CONTROLS, (f: Uint8Array, o: readonly number[]) => void][]).map(
        ([name, plant]) => {
          const copy = Uint8Array.from(file);
          plant(copy, occupied);
          return [name, copy];
        },
      ),
    ) as Record<keyof typeof CONTROLS, Uint8Array>;
    const slots = Array.from({ length: SLOT_COUNT }, (_, s) => {
      const controls = {} as Record<keyof typeof CONTROLS, number[]>;
      for (const name of Object.keys(CONTROLS) as (keyof typeof CONTROLS)[]) controls[name] = slotFeatures(planted[name], s);
      return { real: slotFeatures(file, s), controls };
    });
    samples.push({ count, length: file.length, occupied, loaded, slots, surrendered: surrendered!, erased });
  }
  builtInMs = Date.now() - started;
}

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function slotRows(view: (s: Sample['slots'][number]) => number[], exclude?: (sample: Sample, slot: number) => boolean) {
  const rows: number[][] = [];
  const labels: number[] = [];
  for (const sample of samples) {
    for (let s = 0; s < SLOT_COUNT; s++) {
      if (exclude?.(sample, s) === true) continue;
      rows.push(view(sample.slots[s]!));
      labels.push(sample.occupied.includes(s) ? 1 : 0);
    }
  }
  return { rows, labels };
}

function worstFeature(rows: readonly number[][], labels: readonly number[], names: readonly string[]) {
  let worst = { name: 'none', p: 1, raw: Infinity };
  for (let f = 0; f < names.length; f++) {
    const a = rows.filter((_, i) => labels[i] === 1).map((r) => r[f]!);
    const b = rows.filter((_, i) => labels[i] === 0).map((r) => r[f]!);
    const raw = mannWhitney(a, b);
    if (raw < worst.raw) worst = { name: names[f]!, p: Math.min(1, raw * names.length), raw };
  }
  return worst;
}

describe.skipIf(!addonBuilt)('adversary battery: can the number of journals be told?', () => {
  beforeAll(buildFirstSet, 1_800_000);

  it('builds the set in minutes, balanced and with something to find', () => {
    console.log(`adversary set: ${String(samples.length)} containers built in ${(builtInMs / 1000).toFixed(0)} s`);
    expect(samples).toHaveLength(3 * PER_COUNT);
    expect(samples.filter((s) => s.loaded).length).toBeGreaterThan(0);
  });

  describe('the instruments see a planted leak (positive controls)', () => {
    for (const name of Object.keys(CONTROLS) as (keyof typeof CONTROLS)[]) {
      it(`catches "${name}" from the file alone`, () => {
        const { rows, labels } = slotRows((slot) => slot.controls[name]);
        const worst = worstFeature(rows, labels, SLOT_FEATURES);
        console.log(`control "${name}": strongest feature ${worst.name}, corrected p ${worst.p.toExponential(2)}`);
        expect(worst.p, `the battery did not see "${name}"`).toBeLessThan(ALPHA);
      });
    }
  });

  it('cannot tell an occupied slot from an empty one, holding only the file', () => {
    const { rows, labels } = slotRows((slot) => slot.real);
    const worst = worstFeature(rows, labels, SLOT_FEATURES);
    const learned = classify(rows, labels);
    console.log(
      `file alone: strongest feature ${worst.name} (corrected p ${worst.p.toFixed(3)}), ` +
        `classifier ${(learned.accuracy * 100).toFixed(1)} % (p ${learned.p.toFixed(3)})`,
    );
    expect(worst.p, `slot feature "${worst.name}" separates occupied from empty`).toBeGreaterThan(ALPHA);
    expect(learned.p, 'a classifier tells occupied slots from empty ones').toBeGreaterThan(ALPHA);
  });

  it('cannot tell whether a slot it cannot open is occupied, holding one password', () => {
    const { rows, labels } = slotRows(
      (slot) => slot.real,
      (sample, s) => s === sample.surrendered.slot,
    );
    const worst = worstFeature(rows, labels, SLOT_FEATURES);
    const learned = classify(rows, labels);
    console.log(
      `one password, other slots: strongest feature ${worst.name} (corrected p ${worst.p.toFixed(3)}), ` +
        `classifier ${(learned.accuracy * 100).toFixed(1)} % (p ${learned.p.toFixed(3)})`,
    );
    expect(worst.p).toBeGreaterThan(ALPHA);
    expect(learned.p).toBeGreaterThan(ALPHA);
  });

  it('cannot tell a slot erased completely from one never used, holding only the file', () => {
    const rows: number[][] = [];
    const labels: number[] = [];
    for (const sample of samples) {
      rows.push(sample.erased);
      labels.push(1);
      for (let s = 0; s < SLOT_COUNT; s++) {
        if (sample.occupied.includes(s)) continue;
        rows.push(sample.slots[s]!.real);
        labels.push(0);
      }
    }
    expect(labels.filter((l) => l === 0).length, 'no slot was never used, so this compares nothing').toBeGreaterThan(10);
    const worst = worstFeature(rows, labels, SLOT_FEATURES);
    const learned = classify(rows, labels);
    console.log(
      `erased against never used: strongest feature ${worst.name} (corrected p ${worst.p.toFixed(3)}), ` +
        `classifier ${(learned.accuracy * 100).toFixed(1)} % (p ${learned.p.toFixed(3)})`,
    );
    expect(worst.p, `slot feature "${worst.name}" separates erased from never used`).toBeGreaterThan(ALPHA);
    expect(learned.p, 'a classifier tells erased slots from never-used ones').toBeGreaterThan(ALPHA);
  });

  it('learns nothing about the count from what one password and the file show', () => {
    const counts = samples.map((s) => s.count);
    const views: [string, (s: Sample) => number][] = [
      ['file length', (s) => s.length],
      ['length mod 4096', (s) => s.length % 4096],
      ['length past the header, mod 3', (s) => (s.length - FILE_HEADER_BYTES) % 3],
      ['surrendered slot', (s) => s.surrendered.slot],
      ['surrendered db size', (s) => s.surrendered.dbSize],
      ['surrendered entries', (s) => s.surrendered.entries],
      ['surrendered key epoch', (s) => s.surrendered.keyEpoch],
      ['surrendered db size / region', (s) => s.surrendered.dbSize / deriveGeometry(s.length).regionBytes],
    ];
    for (const [name, view] of views) {
      const { rho, p } = spearmanP(samples.map(view), counts);
      const corrected = Math.min(1, p * views.length);
      console.log(`one password: ${name} rho ${rho.toFixed(3)}, corrected p ${corrected.toFixed(3)}`);
      expect(corrected, `"${name}" tracks the number of journals`).toBeGreaterThan(ALPHA);
    }

    const rows = samples.map((s) => {
      const others = [...Array(SLOT_COUNT).keys()].filter((i) => i !== s.surrendered.slot);
      const strongest = SLOT_FEATURES.map((_, f) => Math.max(...others.map((o) => s.slots[o]!.real[f]!)));
      return [...views.map(([, view]) => view(s)), ...strongest];
    });
    const learned = classify(rows, counts.map((c) => (c > 1 ? 1 : 0)));
    console.log(`one password, "one or more?": classifier ${(learned.accuracy * 100).toFixed(1)} % (p ${learned.p.toFixed(3)})`);
    expect(learned.p, 'a classifier tells a one-journal container from a multi-journal one').toBeGreaterThan(ALPHA);
  });
});

const AGED_PER_COUNT = 30;
const FINAL_MB = [16, 32];
// A grown container starts one size down, so every final length is one a creation writes.
const START_MB = new Map([
  [16, 8],
  [32, 16],
]);
const GROWN_SHARE = 0.4;
const AGED_LOADED_FROM = 0.5;
const PAGE = 4096;

// Not Argon2id. This set opens journals hundreds of times and measures nothing about the KDF.
const quickKdf: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(
      Uint8Array.from([...password, ...salt]),
      ascii(`aged/${String(params.m)}/${String(params.t)}/${String(params.p)}`),
      params.dkLen,
    ),
  );

const below = (n: number): number => nodeRandomBytes(4).readUInt32BE(0) % n;
const some = <T>(list: readonly T[]): T | undefined => (list.length === 0 ? undefined : list[below(list.length)]);
const written = (n: number) => everydayJournalProvider.generate(seededRng(random(32)), n);

const OPERATIONS = [
  'write',
  'edit',
  'retitle',
  'bin',
  'restore',
  'delete for ever',
  'attach',
  'detach',
  'forget versions',
  'compact',
  'setting',
  'notebook',
  'pin',
  'recovery words',
  'security key',
  'password',
  'rotate',
] as const;

interface Life {
  password: string;
  words: boolean;
  runs: number;
}

async function virtualKey(): Promise<KeyService | undefined> {
  if (!keyBuilt) return undefined;
  const virtual = (await import('@wrenmi/container/testing')).loadVirtualKeys();
  return keyService(virtual.fido2, virtual.create('adversary', {}));
}

const done = new Map<string, number>();
const did = (what: string): void => void done.set(what, (done.get(what) ?? 0) + 1);

// One run of the application on one journal: unlock, up to four things at random, lock.
async function oneRun(path: string, life: Life, keys: KeyService | undefined): Promise<void> {
  const run = new VaultSessionManager(quickKdf, keys === undefined ? {} : { keys });
  const handle = await run.unlock(path, utf8(life.password));
  const entries = run.require(handle);
  const blobs = run.requireBlobs(handle);
  const live = (): Uint8Array | undefined => some(entries.list({ limit: 200 }))?.docId;
  life.runs += 1;

  for (let step = below(5); step > 0; step--) {
    const operation = OPERATIONS[below(OPERATIONS.length)]!;
    const docId = live();
    const password = utf8(life.password);
    if (operation === 'write') {
      for (const e of written(1 + below(5))) {
        entries.create({ title: e.title, bodyState: encodeState(documentWithText(e.body)), tags: [...e.tags] });
      }
    } else if (operation === 'edit' && docId !== undefined) {
      entries.update(docId, { bodyState: encodeState(documentWithText(written(1)[0]!.body)) }, { keepVersion: 'session' });
    } else if (operation === 'retitle' && docId !== undefined) {
      const e = written(1)[0]!;
      entries.update(docId, { title: e.title, tags: [...e.tags] });
    } else if (operation === 'bin' && docId !== undefined) {
      entries.softDelete(docId);
    } else if (operation === 'restore' && entries.trashedIds().length > 0) {
      entries.restore(some(entries.trashedIds())!);
    } else if (operation === 'delete for ever' && docId !== undefined) {
      const gone = some(entries.trashedIds()) ?? docId;
      entries.softDelete(gone);
      destroyEntry({ entries, blobs }, gone);
    } else if (operation === 'attach' && docId !== undefined) {
      blobs.link(docId, blobs.put(random(PAGE * (1 + below(24))), 'application/octet-stream', undefined, 'notes.bin').blobId);
    } else if (operation === 'detach' && blobs.list().length > 0) {
      blobs.removeMany([some(blobs.list())!.blobId]);
    } else if (operation === 'forget versions') {
      entries.forgetAllVersions();
    } else if (operation === 'compact') {
      try {
        run.compact(handle);
      } catch (error) {
        if (!(error instanceof ApiFailure)) throw error;
        continue;
      }
    } else if (operation === 'setting') {
      run.setWriting(handle, { spellcheck: below(2) === 0 });
    } else if (operation === 'notebook') {
      run.requireNotebooks(handle).create({ title: written(1)[0]!.title, parentId: null });
    } else if (operation === 'pin' && docId !== undefined) {
      run.requirePins(handle).pin(docId);
    } else if (operation === 'recovery words') {
      if (life.words) await run.removeRecoveryWords(handle, password);
      else await run.makeRecoveryWords(handle, password);
      life.words = !life.words;
    } else if (operation === 'security key' && keys !== undefined) {
      const added = await run.addKey(handle, password);
      await run.removeKey(handle, password, added[0]!.wrap);
    } else if (operation === 'password') {
      const next = nodeRandomBytes(18).toString('base64url');
      await run.changePassword(handle, password, utf8(next));
      life.password = next;
    } else if (operation === 'rotate') {
      try {
        await run.rotate(handle, password);
      } catch (error) {
        if (!(error instanceof RotationHeadroomError)) throw error;
        continue;
      }
      did(operation);
      return;
    } else {
      continue;
    }
    did(operation);
  }
  await run.lock();
}

async function grow(path: string, life: Life, toBytes: number): Promise<void> {
  const run = new VaultSessionManager(quickKdf);
  await run.resize(await run.unlock(path, utf8(life.password)), toBytes);
  life.runs += 1;
  did('grow');
}

// Files added until the journal fills half its room.
async function load(path: string, life: Life): Promise<number> {
  const run = new VaultSessionManager(quickKdf);
  const handle = await run.unlock(path, utf8(life.password));
  const blobs = run.requireBlobs(handle);
  const onto = run.require(handle).create({ title: 'Scans', bodyState: encodeState(documentWithText('Kept here.')), tags: [] });
  let fraction = (await run.usage(handle)).usage.fraction;
  while (fraction < AGED_LOADED_FROM) {
    try {
      blobs.link(onto, blobs.put(random(128 * 1024), 'application/octet-stream', undefined, 'scan.bin').blobId);
    } catch {
      break;
    }
    fraction = (await run.usage(handle)).usage.fraction;
  }
  await run.lock();
  life.runs += 1;
  return fraction;
}

function aes(key: Uint8Array, data: Uint8Array, decrypt: boolean): Buffer {
  const c = (decrypt ? createDecipheriv : createCipheriv)('aes-256-ecb', key, null).setAutoPadding(false);
  return Buffer.concat([c.update(data), c.final()]);
}

// The counters SQLite keeps in its header: plaintext bytes 24..103 of page 1.
function pageOneCounters(main: Buffer, kDb: Uint8Array) {
  const d = createDecipheriv('aes-256-cbc', kDb, main.subarray(PAGE - 80, PAGE - 64)).setAutoPadding(false);
  const plain = Buffer.concat([d.update(main.subarray(24, 104)), d.final()]);
  return {
    changeCounter: plain.readUInt32BE(0),
    pages: plain.readUInt32BE(4),
    freePages: plain.readUInt32BE(12),
    schemaCookie: plain.readUInt32BE(16),
    userVersion: plain.readUInt32BE(36),
    versionValidFor: plain.readUInt32BE(68),
  };
}

// Pages after the database's last that still carry the HMAC of a page of this database.
function pagesPastTheEnd(main: Buffer, kDb: Uint8Array, from: number): number {
  const hmacKey = pbkdf2Sync(kDb, Buffer.from(main.subarray(0, 16).map((b) => b ^ 0x3a)), 2, 32, 'sha512');
  const number = Buffer.alloc(4);
  let found = 0;
  for (let page = from; (page + 1) * PAGE <= main.length; page++) {
    number.writeUInt32LE(page + 1);
    const at = page * PAGE;
    const mac = createHmac('sha512', hmacKey).update(main.subarray(at, at + PAGE - 64)).update(number).digest();
    if (mac.equals(main.subarray(at + PAGE - 64, at + PAGE))) found++;
  }
  return found;
}

function openLogArea(area: Buffer, regionKeys: Uint8Array): Buffer {
  const tweaks = Buffer.alloc(area.length);
  for (let o = 0; o < area.length; o += PAGE) {
    const input = Buffer.alloc(16);
    input.writeBigUInt64LE(BigInt(o / PAGE), 0);
    input[8] = 1;
    const t = aes(regionKeys.subarray(32, 64), input, false);
    for (let index = 0; index < PAGE / 16 && o + index * 16 < area.length; index++) {
      t.copy(tweaks, o + index * 16);
      const top = t[15]! >> 7;
      for (let i = 15; i > 0; i--) t[i] = ((t[i]! << 1) | (t[i - 1]! >> 7)) & 0xff;
      t[0] = (t[0]! << 1) & 0xff;
      if (top === 1) t[0]! ^= 0x87;
    }
  }
  const masked = Buffer.alloc(area.length);
  for (let i = 0; i < area.length; i++) masked[i] = area[i]! ^ tweaks[i]!;
  const plain = aes(regionKeys.subarray(0, 32), masked, true);
  for (let i = 0; i < plain.length; i++) plain[i]! ^= tweaks[i]!;
  return plain;
}

// The log area read as SQLite's write-ahead log: is its header whole, how often it restarted, how many frames follow.
function logState(area: Buffer, regionKeys: Uint8Array): { valid: number; restarts: number; frames: number } {
  const none = { valid: 0, restarts: 0, frames: 0 };
  const magic = openLogArea(area.subarray(0, PAGE), regionKeys).readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return none;
  const log = openLogArea(area, regionKeys);
  const word = (b: Buffer, at: number): number => (magic === 0x377f0683 ? b.readUInt32BE(at) : b.readUInt32LE(at));
  const sum = (bytes: Buffer, from: readonly [number, number]): [number, number] => {
    let [s0, s1] = from;
    for (let i = 0; i < bytes.length; i += 8) {
      s0 = (s0 + word(bytes, i) + s1) >>> 0;
      s1 = (s1 + word(bytes, i + 4) + s0) >>> 0;
    }
    return [s0, s1];
  };
  let check = sum(log.subarray(0, 24), [0, 0]);
  if (check[0] !== log.readUInt32BE(24) || check[1] !== log.readUInt32BE(28)) return none;
  let frames = 0;
  for (let at = 32; at + 24 + PAGE <= log.length; at += 24 + PAGE) {
    const head = log.subarray(at, at + 24);
    if (!head.subarray(8, 16).equals(log.subarray(16, 24))) break;
    check = sum(Buffer.concat([head.subarray(0, 8), log.subarray(at + 24, at + 24 + PAGE)]), check);
    if (check[0] !== head.readUInt32BE(16) || check[1] !== head.readUInt32BE(20)) break;
    frames++;
  }
  return { valid: 1, restarts: log.readUInt32BE(12), frames };
}

// The shortest and longest files a creation at this size writes.
function creationRange(mb: number): [number, number] {
  const lowest = Math.round(mb * MB * (1 - SIZE_JITTER));
  const highest = Math.round(mb * MB * (1 - SIZE_JITTER + (0xffff / 0x10000) * 2 * SIZE_JITTER));
  return [
    containerSizeFor(regionForContainerSize(lowest)),
    containerSizeFor(regionForContainerSize(highest)) + MAX_TAIL_BYTES,
  ];
}

// Everything the file and one password give: the file's length, the slot's header, page 1, the rows, the three areas.
async function shownByOnePassword(path: string, password: string, finalMb: number) {
  const file = readFileSync(path);
  const opened = await unlockContainer({ read: readerFor(file), fileSize: file.length, password: utf8(password), argon2id: quickKdf });
  if (opened === null) throw new Error('the surrendered password did not open');
  const geometry = deriveGeometry(file.length);
  const g = geometry.slots[opened.slot]!;
  const mainAt = g.offset + g.subRegions.metaBytes;
  const main = file.subarray(mainAt, mainAt + g.subRegions.mainBytes);
  const log = file.subarray(mainAt + main.length, mainAt + main.length + g.subRegions.walBytes);
  const rollback = file.subarray(mainAt + main.length + log.length, g.offset + g.regionBytes);
  const kDb = deriveFromMasterKey(opened.header.masterKey, 'db');
  const page1 = pageOneCounters(main, kDb);
  const wal = logState(log, deriveRegionKeys(opened.header.masterKey));

  const rows: Record<string, number> = {};
  const lock = acquireContainerLock(path);
  try {
    const vault = await openVault({ path, password: utf8(password), argon2id: quickKdf, randomBytes: random });
    if (vault === null) throw new Error('the surrendered journal did not open');
    try {
      const first = (sql: string) => Number(vault.db.query(sql)[0]?.[0] ?? 0);
      rows['entries'] = first('SELECT count(*) FROM entries');
      rows['entries in the bin'] = first('SELECT count(*) FROM entries WHERE deleted_at IS NOT NULL');
      rows['versions'] = first('SELECT count(*) FROM entry_versions');
      rows['files'] = first('SELECT count(*) FROM blobs');
      rows['notebooks'] = first('SELECT count(*) FROM notebooks');
      rows['settings rows'] = first('SELECT count(*) FROM meta');
      rows['runs that wrote'] = first(
        `SELECT count(*) FROM (SELECT hlc_device_id FROM entries UNION SELECT hlc_device_id FROM notebooks
           UNION SELECT hlc_device_id FROM fields UNION SELECT hlc_device_id FROM pins)`,
      );
    } finally {
      await vault.close();
    }
  } finally {
    lock?.release();
  }

  const [lowest, highest] = creationRange(finalMb);
  return {
    file,
    slot: opened.slot,
    values: {
      'file length': file.length,
      'tail bytes': geometry.tailBytes,
      'place in the size range': (file.length - lowest) / (highest - lowest),
      slot: opened.slot,
      wrap: opened.wrap,
      'header generation': opened.header.generation,
      'key epoch': opened.header.keyEpoch,
      'header flags': opened.header.flags,
      'header log size': opened.header.walSize,
      'header database size': opened.header.dbSize,
      'database size / region': opened.header.dbSize / g.regionBytes,
      pages: page1.pages,
      'free pages': page1.freePages,
      'change counter': page1.changeCounter,
      'version-valid-for': page1.versionValidFor,
      'schema cookie': page1.schemaCookie,
      'user version': page1.userVersion,
      'pages past the end': pagesPastTheEnd(main, kDb, page1.pages),
      'main area past the end, chi': chiZ(main.subarray(page1.pages * PAGE)),
      'log area, chi': chiZ(log),
      'log header whole': wal.valid,
      'log restarts': wal.restarts,
      'log frames': wal.frames,
      'rollback area, chi': chiZ(rollback),
      ...rows,
    } as Record<string, number>,
  };
}

interface AgedSample {
  readonly count: number;
  readonly grown: boolean;
  readonly loaded: boolean;
  readonly loadedFraction: number;
  readonly otherRuns: number;
  readonly occupied: readonly number[];
  readonly loadedSlot: number;
  readonly surrenderedSlot: number;
  readonly inRange: boolean;
  readonly slots: number[][];
  readonly shown: Record<string, number>;
}

const aged: AgedSample[] = [];
let agedInMs = 0;

describe.skipIf(!addonBuilt)('adversary battery: containers that have been lived in', () => {
  beforeAll(async () => {
    const started = Date.now();
    const keys = await virtualKey();
    const plan = [1, 2, 3].flatMap((count) => Array.from({ length: AGED_PER_COUNT }, () => count));

    for (const [i, count] of plan.entries()) {
      const path = join(workspace, `a${String(i)}`);
      const finalMb = FINAL_MB[below(FINAL_MB.length)]!;
      const grown = below(100) < GROWN_SHARE * 100;
      const lives: Life[] = Array.from({ length: count }, () => ({
        password: nodeRandomBytes(18).toString('base64url'),
        words: false,
        runs: 0,
      }));
      await createContainerWithVaults({
        path,
        vaults: lives.map((life) => ({ password: utf8(life.password) })),
        containerBytes: (grown ? START_MB.get(finalMb)! : finalMb) * MB,
        argon2id: quickKdf,
        deviceId: new VaultSessionManager(quickKdf).device.bytes,
      });

      const surrendered = below(count);
      const loaded = count > 1 && below(2) === 0;
      const loadedIndex = loaded ? [...Array(count).keys()].filter((v) => v !== surrendered)[below(count - 1)]! : -1;

      // Every journal's runs in one shuffled order, with the growth somewhere among them.
      const turns: (number | 'grow')[] = lives.flatMap((_, v) => Array.from({ length: 1 + below(4) }, () => v));
      if (grown) turns.push('grow');
      for (let at = turns.length - 1; at > 0; at--) {
        const other = below(at + 1);
        [turns[at], turns[other]] = [turns[other]!, turns[at]!];
      }
      for (const turn of turns) {
        if (turn === 'grow') await grow(path, lives[below(count)]!, finalMb * MB);
        else await oneRun(path, lives[turn]!, keys);
      }
      const loadedFraction = loaded ? await load(path, lives[loadedIndex]!) : 0;

      const shown = await shownByOnePassword(path, lives[surrendered]!.password, finalMb);
      const slotOf = async (life: Life): Promise<number> => {
        const opened = await unlockContainer({
          read: readerFor(shown.file),
          fileSize: shown.file.length,
          password: utf8(life.password),
          argon2id: quickKdf,
        });
        if (opened === null) throw new Error('a journal did not open at the end of its life');
        return opened.slot;
      };
      const occupied: number[] = [];
      for (const life of lives) occupied.push(await slotOf(life));
      const [lowest, highest] = creationRange(finalMb);
      aged.push({
        count,
        grown,
        loaded,
        loadedFraction,
        otherRuns: lives.reduce((total, life, v) => total + (v === surrendered ? 0 : life.runs), 0),
        occupied,
        loadedSlot: loaded ? occupied[loadedIndex]! : -1,
        surrenderedSlot: shown.slot,
        inRange: shown.file.length >= lowest && shown.file.length <= highest,
        slots: Array.from({ length: SLOT_COUNT }, (_, s) => slotFeatures(shown.file, s)),
        shown: shown.values,
      });
      rmSync(path);
    }
    agedInMs = Date.now() - started;
  }, 1_800_000);

  const VIEWS = (): string[] => Object.keys(aged[0]!.shown);

  type Shown = (s: AgedSample) => Record<string, number>;

  // The view that follows a label most closely, corrected for the number of views.
  function strongest(set: readonly AgedSample[], label: (s: AgedSample) => number, shown: Shown = (s) => s.shown) {
    const names = VIEWS();
    let worst = { name: 'none', rho: 0, p: 1, raw: Infinity };
    for (const name of names) {
      const { rho, p } = spearmanP(set.map((s) => shown(s)[name]!), set.map(label));
      if (p < worst.raw) worst = { name, rho, p: Math.min(1, p * names.length), raw: p };
    }
    return worst;
  }

  // The view that differs most between one, two and three journals, whichever way.
  function mostUneven(set: readonly AgedSample[], shown: Shown = (s) => s.shown) {
    const names = VIEWS();
    let worst = { name: 'none', p: 1, raw: Infinity };
    for (const name of names) {
      const raw = kruskalWallisP(set.map((s) => shown(s)[name]!), set.map((s) => s.count));
      if (raw < worst.raw) worst = { name, p: Math.min(1, raw * names.length), raw };
    }
    return worst;
  }

  it('builds a set in which every operation happened, some containers grew and some hold a loaded journal', () => {
    console.log(
      `aged set: ${String(aged.length)} containers lived in ${(agedInMs / 1000).toFixed(0)} s; ` +
        `${String(aged.filter((s) => s.grown).length)} grown, ${String(aged.filter((s) => s.loaded).length)} with a loaded journal; ` +
        [...done].map(([what, times]) => `${what} ${String(times)}`).join(', '),
    );
    expect(aged).toHaveLength(3 * AGED_PER_COUNT);
    for (const operation of [...OPERATIONS, 'grow']) {
      if (operation === 'security key' && !keyBuilt) continue;
      expect(done.get(operation) ?? 0, `"${operation}" never happened`).toBeGreaterThan(0);
    }
    expect(aged.every((s) => s.inRange), 'a container ended at a length no creation writes').toBe(true);
    expect(Math.min(...aged.filter((s) => s.loaded).map((s) => s.loadedFraction))).toBeGreaterThan(0.4);
  });

  // Planted in what was read, not in the files: the numbers the product would show if it did this.
  describe('the instruments see a planted leak (positive controls)', () => {
    const planted: Record<string, (s: AgedSample, i: number) => Record<string, number>> = {
      'slots filled in the order journals are made': (s, i) => ({ ...s.shown, slot: i % s.count }),
      'a settings row for every other journal': (s) => ({ ...s.shown, 'settings rows': s.shown['settings rows']! + s.count - 1 }),
    };
    for (const [name, show] of Object.entries(planted)) {
      it(`catches "${name}"`, () => {
        const worst = strongest(aged, (s) => s.count, (s) => show(s, aged.indexOf(s)));
        console.log(`control "${name}": strongest view "${worst.name}" rho ${worst.rho.toFixed(3)}, corrected p ${worst.p.toExponential(2)}`);
        expect(worst.p).toBeLessThan(ALPHA);
      });
    }

    it('catches "something only two journals do", which no ranking by the count sees', () => {
      const show: Shown = (s) => ({ ...s.shown, 'pages past the end': s.count === 2 ? 1 : 0 });
      expect(spearmanP(aged.map((s) => show(s)['pages past the end']!), aged.map((s) => s.count)).p).toBeGreaterThan(ALPHA);
      const worst = mostUneven(aged, show);
      console.log(`control "something only two journals do": most uneven view "${worst.name}", corrected p ${worst.p.toExponential(2)}`);
      expect(worst.name).toBe('pages past the end');
      expect(worst.p).toBeLessThan(ALPHA);
    });
  });

  it('cannot tell a journal somebody uses from one nobody has, holding only the file', () => {
    const rows: number[][] = [];
    const labels: number[] = [];
    for (const sample of aged) {
      for (let s = 0; s < SLOT_COUNT; s++) {
        rows.push(sample.slots[s]!);
        labels.push(sample.occupied.includes(s) ? 1 : 0);
      }
    }
    const worst = worstFeature(rows, labels, SLOT_FEATURES);
    const learned = classify(rows, labels);
    console.log(
      `aged, file alone: strongest feature ${worst.name} (corrected p ${worst.p.toFixed(3)}), ` +
        `classifier ${(learned.accuracy * 100).toFixed(1)} % (p ${learned.p.toFixed(3)})`,
    );
    expect(worst.p, `slot feature "${worst.name}" separates used from unused`).toBeGreaterThan(ALPHA);
    expect(learned.p, 'a classifier tells used slots from unused ones').toBeGreaterThan(ALPHA);
  });

  it('cannot tell which slot holds the loaded journal, holding one password', () => {
    const rows: number[][] = [];
    const labels: number[] = [];
    for (const sample of aged) {
      for (let s = 0; s < SLOT_COUNT; s++) {
        if (s === sample.surrenderedSlot) continue;
        rows.push(sample.slots[s]!);
        labels.push(s === sample.loadedSlot ? 1 : 0);
      }
    }
    const worst = worstFeature(rows, labels, SLOT_FEATURES);
    const learned = classify(rows, labels);
    console.log(
      `aged, one password, loaded slot: strongest feature ${worst.name} (corrected p ${worst.p.toFixed(3)}), ` +
        `classifier ${(learned.accuracy * 100).toFixed(1)} % (p ${learned.p.toFixed(3)})`,
    );
    expect(worst.p, `slot feature "${worst.name}" finds the loaded journal`).toBeGreaterThan(ALPHA);
    expect(learned.p, 'a classifier finds the loaded journal').toBeGreaterThan(ALPHA);
  });

  it('learns nothing about the other journals from anything one password and the file show', () => {
    const multi = aged.filter((s) => s.count > 1);
    const questions: [string, readonly AgedSample[], (s: AgedSample) => number][] = [
      ['how many journals', aged, (s) => s.count],
      ['how much the other journals were used', aged, (s) => s.otherRuns],
      ['whether another journal is loaded', multi, (s) => (s.loaded ? 1 : 0)],
    ];
    for (const [question, set, label] of questions) {
      const worst = strongest(set, label);
      console.log(`aged, one password, ${question}: strongest view "${worst.name}" rho ${worst.rho.toFixed(3)}, corrected p ${worst.p.toFixed(3)}`);
      expect(worst.p, `"${worst.name}" tracks ${question}`).toBeGreaterThan(ALPHA);
    }
    const uneven = mostUneven(aged);
    console.log(`aged, one password, any difference between the counts: most uneven view "${uneven.name}", corrected p ${uneven.p.toFixed(3)}`);
    expect(uneven.p, `"${uneven.name}" differs between one, two and three journals`).toBeGreaterThan(ALPHA);

    const names = VIEWS();
    const rows = aged.map((s) => {
      const others = [...Array(SLOT_COUNT).keys()].filter((i) => i !== s.surrenderedSlot);
      return [
        ...names.map((name) => s.shown[name]!),
        ...SLOT_FEATURES.map((_, f) => Math.max(...others.map((o) => s.slots[o]![f]!))),
      ];
    });
    const learned = classify(rows, aged.map((s) => (s.count > 1 ? 1 : 0)));
    console.log(`aged, one password, "one or more?": classifier ${(learned.accuracy * 100).toFixed(1)} % (p ${learned.p.toFixed(3)})`);
    expect(learned.p, 'a classifier tells a one-journal container from a multi-journal one').toBeGreaterThan(ALPHA);
  });

  it('learns nothing about growth from anything one password and the file show', () => {
    const worst = strongest(aged, (s) => (s.grown ? 1 : 0));
    console.log(`aged, one password, grown: strongest view "${worst.name}" rho ${worst.rho.toFixed(3)}, corrected p ${worst.p.toFixed(3)}`);
    expect(worst.p, `"${worst.name}" tracks growth`).toBeGreaterThan(ALPHA);
  });

  it('writes page 1 the same way in every journal, so it says nothing', () => {
    expect(new Set(aged.map((s) => s.shown['change counter']))).toEqual(new Set([1]));
  });
});

const TWIN_MB = 16;
const TWIN_REPEATS = 3;
const COMPANY = [
  { name: 'alone', others: 0, grower: 'nobody' },
  { name: 'alone, and growing the container itself', others: 0, grower: 'itself' },
  { name: 'one other journal', others: 1, grower: 'nobody' },
  { name: 'two other journals', others: 2, grower: 'nobody' },
  { name: 'two others, one of which grows the container', others: 2, grower: 'another' },
] as const;

// What a history fixes exactly. Everything else one password shows is drawn, or follows the file's length.
const FIXED_BY_HISTORY = [
  'wrap',
  'header generation',
  'key epoch',
  'header flags',
  'header log size',
  'header database size',
  'pages',
  'free pages',
  'change counter',
  'version-valid-for',
  'schema cookie',
  'user version',
  'pages past the end',
  'log header whole',
  'log restarts',
  'log frames',
  'entries',
  'entries in the bin',
  'versions',
  'files',
  'notebooks',
  'settings rows',
  'runs that wrote',
];

// One history, the same every time: five runs that write, delete, change the password and the key, and compact.
async function fixedLife(
  path: string,
  life: Life,
  keys: KeyService | undefined,
  between: (after: number) => Promise<void>,
  oneChangeMore = false,
): Promise<void> {
  const text = (words: string) => encodeState(documentWithText(words));
  let runs = 0;
  const session = async (act: (run: VaultSessionManager, handle: string) => Promise<void> | void, locks = true) => {
    const run = new VaultSessionManager(quickKdf, keys === undefined ? {} : { keys });
    await act(run, await run.unlock(path, utf8(life.password)));
    if (locks) await run.lock();
    await between(runs++);
  };

  let first: Uint8Array = new Uint8Array();
  let second: Uint8Array = new Uint8Array();
  let third: Uint8Array = new Uint8Array();
  await session((run, handle) => {
    const entries = run.require(handle);
    const blobs = run.requireBlobs(handle);
    first = entries.create({ title: 'Monday', bodyState: text('Rain all day.'), tags: ['weather'] });
    second = entries.create({ title: 'Tuesday', bodyState: text('Dry.'), tags: [] });
    third = entries.create({ title: 'Wednesday', bodyState: text('Wind from the north.'), tags: [] });
    blobs.link(first, blobs.put(new Uint8Array(8 * PAGE).fill(0x5a), 'application/octet-stream', undefined, 'map.bin').blobId);
    run.setWriting(handle, { spellcheck: false });
  });
  await session((run, handle) => {
    const entries = run.require(handle);
    entries.update(first, { bodyState: text('Rain until four.') }, { keepVersion: 'session' });
    entries.softDelete(second);
    destroyEntry({ entries, blobs: run.requireBlobs(handle) }, second);
    entries.softDelete(third);
    run.requireNotebooks(handle).create({ title: 'Trips', parentId: null });
    run.requirePins(handle).pin(first);
  });
  await session(async (run, handle) => {
    const password = utf8(life.password);
    await run.makeRecoveryWords(handle, password);
    if (keys !== undefined) await run.removeKey(handle, password, (await run.addKey(handle, password))[0]!.wrap);
    const next = `${life.password}, changed`;
    await run.changePassword(handle, password, utf8(next));
    life.password = next;
  });
  await session(async (run, handle) => {
    await run.rotate(handle, utf8(life.password));
  }, false);
  await session((run, handle) => {
    run.require(handle).forgetAllVersions();
    run.compact(handle);
  });
  if (!oneChangeMore) return;
  await session(async (run, handle) => {
    const next = `${life.password}, and again`;
    await run.changePassword(handle, utf8(life.password), utf8(next));
    life.password = next;
  });
}

describe.skipIf(!addonBuilt)('adversary battery: one history, alone and in company', () => {
  const twins: { company: string; shown: Record<string, number> }[] = [];
  let changedOnceMore: Record<string, number> = {};

  // The fixed history in that company. A container that grows starts one size down and grows after the second run.
  async function lived(name: string, company: (typeof COMPANY)[number], keys: KeyService | undefined, oneChangeMore = false) {
    const path = join(workspace, name);
    const lives: Life[] = Array.from({ length: company.others + 1 }, () => ({
      password: nodeRandomBytes(18).toString('base64url'),
      words: false,
      runs: 0,
    }));
    await createContainerWithVaults({
      path,
      vaults: lives.map((life) => ({ password: utf8(life.password) })),
      containerBytes: (company.grower === 'nobody' ? TWIN_MB : START_MB.get(TWIN_MB)!) * MB,
      argon2id: quickKdf,
      deviceId: new VaultSessionManager(quickKdf).device.bytes,
    });
    const mine = lives[below(lives.length)]!;
    const rest = lives.filter((life) => life !== mine);
    // After each of its runs every other journal has one of its own.
    const between = async (after: number): Promise<void> => {
      for (const other of rest) await oneRun(path, other, keys);
      if (after === 1 && company.grower !== 'nobody') await grow(path, company.grower === 'itself' ? mine : rest[0]!, TWIN_MB * MB);
    };
    await fixedLife(path, mine, keys, between, oneChangeMore);
    if (rest.length > 0) await load(path, rest[0]!);
    const shown = (await shownByOnePassword(path, mine.password, TWIN_MB)).values;
    rmSync(path);
    return shown;
  }

  beforeAll(async () => {
    const keys = await virtualKey();
    for (let round = 0; round < TWIN_REPEATS; round++) {
      for (const [arm, company] of COMPANY.entries()) {
        twins.push({ company: company.name, shown: await lived(`t${String(round)}-${String(arm)}`, company, keys) });
      }
    }
    changedOnceMore = await lived('t-control', COMPANY[0], keys, true);
  }, 600_000);

  it('sees one password change more in that history (positive control)', () => {
    const differing = FIXED_BY_HISTORY.filter((name) => changedOnceMore[name] !== twins[0]!.shown[name]);
    console.log(`control "one password change more": ${differing.join(', ')} read differently`);
    expect(differing).toContain('header generation');
  });

  it('reads the same whoever else is in the container, whatever they did and whoever grew it', () => {
    expect(twins).toHaveLength(TWIN_REPEATS * COMPANY.length);
    const arms = COMPANY.map((company) => company.name);
    for (const name of FIXED_BY_HISTORY) {
      const seen = arms.map((arm) => [...new Set(twins.filter((t) => t.company === arm).map((t) => t.shown[name]))].join(' or '));
      expect(new Set(twins.map((t) => t.shown[name])).size, `"${name}" reads ${seen.join(' / ')} (${arms.join(' / ')})`).toBe(1);
    }
    console.log(
      `one history in ${String(twins.length)} containers: ${String(FIXED_BY_HISTORY.length)} values, the same in every one: ` +
        FIXED_BY_HISTORY.map((name) => `${name} ${String(twins[0]!.shown[name])}`).join(', '),
    );
  });
});
