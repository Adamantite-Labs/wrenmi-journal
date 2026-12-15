import { createHash, randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { ascii, deriveKek, hkdfSha512, type Argon2idFn } from '@wrenmi/core';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, deriveGeometry } from './geometry.js';
import { acquireContainerLock } from './lock.js';
import { judgeCopies, positionsOpening } from './metadata.js';
import { tape, type Write } from './power-cut.tape.js';
import { openCreatedVault, openVault } from './session.js';
import { encodeSlotHeader } from './slot-header.js';
import { readerFor, unlockContainer } from './unlock.js';
import { createVault } from './vault.js';

export const here = dirname(fileURLToPath(import.meta.url));
export const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));

export const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

export const CUT_TIMEOUT = 600_000;

export const OLD = ascii('the password before the operation');
export const NEW = ascii('the password it was going to have');
export const SLOT = 2;
export const ENTRIES = 40;

export const argon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(
      Uint8Array.from([...password, ...salt]),
      ascii(`stub/${String(params.m)}/${String(params.t)}/${String(params.p)}`),
      params.dkLen,
    ),
  );

export const SECTOR = 512;
export const BLOCK = 4096;

export function seeded(seed: number): (n: number) => Uint8Array {
  let counter = 0;
  return (n) => {
    const out = new Uint8Array(n);
    let filled = 0;
    while (filled < n) {
      const digest = createHash('sha256')
        .update(`${String(seed)}/${String(counter++)}`)
        .digest();
      out.set(digest.subarray(0, Math.min(digest.length, n - filled)), filled);
      filled += digest.length;
    }
    return out;
  };
}

export type SectorState = 'old' | 'new' | 'garbage';

export interface Torn {
  readonly sectors: readonly SectorState[];
  readonly label: string;
}

export const LIGHT_SAMPLES = 6;

export function* tornStates(
  write: Write,
  seed: number,
): Generator<{ bytes: Uint8Array; torn: Torn }> {
  const before = write.before;
  const after = Uint8Array.from(before);
  after.set(write.bytes, write.offset);

  const start = Math.floor(write.offset / BLOCK) * BLOCK;
  const end = Math.ceil((write.offset + write.bytes.length) / BLOCK) * BLOCK;
  const count = (end - start) / SECTOR;
  const changed: boolean[] = [];
  for (let s = 0; s < count; s++) {
    const from = start + s * SECTOR;
    let differs = false;
    for (let i = from; i < from + SECTOR && !differs; i++) differs = before[i] !== after[i];
    changed.push(differs);
  }

  const options = changed.map((c): readonly SectorState[] =>
    c ? ['old', 'new', 'garbage'] : ['old', 'garbage'],
  );
  const garbageOf = seeded(seed);
  const work = Uint8Array.from(before);

  const apply = (sectors: readonly SectorState[]): Uint8Array => {
    sectors.forEach((state, s) => {
      const from = start + s * SECTOR;
      const to = from + SECTOR;
      if (state === 'old') work.set(before.subarray(from, to), from);
      else if (state === 'new') work.set(after.subarray(from, to), from);
      else work.set(garbageOf(SECTOR), from);
    });
    return work;
  };

  const emit = function* (sectors: SectorState[], label: string) {
    yield { bytes: apply(sectors), torn: { sectors, label } };
  };

  const all = (state: SectorState): SectorState[] => changed.map(() => state);
  yield* emit(all('old'), 'all old');
  yield* emit(
    changed.map((c) => (c ? 'new' : 'old')),
    'all new',
  );
  for (let s = 0; s < count; s++) {
    for (const state of options[s]!) {
      if (state === 'old') continue;
      const sectors: SectorState[] = changed.map((c) => (c ? 'new' : 'old'));
      sectors[s] = state === 'new' ? 'old' : 'garbage';
      yield* emit(sectors, `all new but sector ${String(s)} ${sectors[s]!}`);
      const only: SectorState[] = all('old');
      only[s] = state;
      yield* emit(only, `only sector ${String(s)} ${state}`);
    }
  }
  const pick = seeded(seed + 1);
  for (let n = 0; n < LIGHT_SAMPLES; n++) {
    const draw = pick(count);
    yield* emit(
      options.map((o, i) => o[draw[i]! % o.length]!),
      `light sample #${String(n)}`,
    );
  }
}

export async function whatOpens(
  bytes: Uint8Array,
  passwords: readonly Uint8Array[],
): Promise<{ password: Uint8Array; fingerprint: string } | null> {
  for (const password of passwords) {
    const opened = await unlockContainer({
      read: readerFor(bytes),
      fileSize: bytes.length,
      password,
      argon2id,
    });
    if (opened !== null) {
      const slot = deriveGeometry(bytes.length).slots[opened.slot]!;
      const primary = bytes.subarray(slot.offset, slot.offset + BLOCK);
      const mirror = bytes.subarray(slot.mirrorOffset, slot.mirrorOffset + BLOCK);
      const judged = judgeCopies(opened.headerKey, primary, mirror);
      const kek = deriveKek(opened.factors);
      const copy = (state: typeof judged.primary, block: Uint8Array): string =>
        [
          state.header === null ? 'torn' : `g${String(state.header.generation)}`,
          state.header === null ? '' : createHash('sha256').update(encodeSlotHeader(state.header)).digest('hex'),
          positionsOpening(kek, opened.slot, opened.headerKey, block).join(','),
        ].join('/');
      const fingerprint = createHash('sha256')
        .update(password)
        .update(String(opened.slot))
        .update(copy(judged.primary, primary))
        .update(copy(judged.mirror, mirror))
        .digest('hex');
      return { password, fingerprint };
    }
  }
  return null;
}

let workspace = '';

export function scratchFile(name: string, bytes?: Uint8Array): string {
  if (workspace === '') throw new Error('the power-cut workspace is closed');
  const path = join(workspace, name);
  if (bytes !== undefined) writeFileSync(path, bytes);
  return path;
}

export function freshContainer(name: string): string {
  return scratchFile(name, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 777 }).bytes);
}

export async function withLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const lock = acquireContainerLock(path);
  if (lock === null) throw new Error(`could not lock ${path}`);
  try {
    return await fn();
  } finally {
    lock.release();
  }
}

export async function vaultWithEntries(name: string, password: Uint8Array): Promise<string> {
  const path = freshContainer(name);
  await withLock(path, async () => {
    const created = await createVault({
      path,
      slot: SLOT,
      password,
      argon2id,
      randomBytes: random,
    });
    const vault = await openCreatedVault({ path, created, randomBytes: random });
    try {
      vault.db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)');
      for (let i = 0; i < ENTRIES; i++) {
        vault.db.run('INSERT INTO entries(body) VALUES (?)', [`entry ${String(i)} `.repeat(40)]);
      }
    } finally {
      await vault.close();
    }
  });
  return path;
}

export async function entriesIn(path: string, password: Uint8Array): Promise<number | null> {
  return withLock(path, async () => {
    const vault = await openVault({ path, password, argon2id, randomBytes: random });
    if (vault === null) return null;
    try {
      const tables = vault.db.query(
        "SELECT count(*) FROM sqlite_master WHERE type = 'table' AND name = 'entries'",
      );
      if (tables[0]?.[0] === 0) return 0;
      const rows = vault.db.query('SELECT count(*) FROM entries');
      return Number(rows[0]?.[0]);
    } finally {
      await vault.close();
    }
  });
}

export async function record(operation: () => Promise<unknown>): Promise<Write[]> {
  tape.writes = [];
  tape.on = true;
  try {
    await operation();
  } finally {
    tape.on = false;
  }
  return tape.writes;
}

export interface Expectation {
  readonly passwords: readonly Uint8Array[];
  readonly entries: (password: Uint8Array) => number;
  readonly nothingIsAcceptable?: boolean;
}

export interface Violation {
  readonly at: string;
  readonly label: string;
  readonly problem: string;
}

export async function healthAfterOpening(
  path: string,
  password: Uint8Array,
  others: readonly Uint8Array[],
): Promise<string | null> {
  const bytes = new Uint8Array(readFileSync(path));
  const opened = await unlockContainer({
    read: readerFor(bytes),
    fileSize: bytes.length,
    password,
    argon2id,
  });
  if (opened === null) return 'the password that opened it no longer does';
  const slot = deriveGeometry(bytes.length).slots[opened.slot]!;
  const primary = bytes.subarray(slot.offset, slot.offset + BLOCK);
  const mirror = bytes.subarray(slot.mirrorOffset, slot.mirrorOffset + BLOCK);
  const judged = judgeCopies(opened.headerKey, primary, mirror);
  if (judged.primary.header === null) return 'the first copy of the header is not whole';
  if (judged.mirror.header === null) return 'the second copy of the header is not whole';
  const strip = (h: typeof opened.header) => encodeSlotHeader({ ...h, generation: 0 });
  if (!same(strip(judged.primary.header), strip(judged.mirror.header))) {
    return 'the two copies of the header disagree';
  }
  const kek = deriveKek(opened.factors);
  const a = positionsOpening(kek, opened.slot, opened.headerKey, primary);
  const b = positionsOpening(kek, opened.slot, opened.headerKey, mirror);
  if (a.length === 0 || a.join() !== b.join()) {
    return `the password opens positions [${a.join()}] in one copy and [${b.join()}] in the other`;
  }
  for (const other of others) {
    if (same(other, password)) continue;
    if ((await whatOpens(bytes, [other])) !== null) {
      return 'a password other than the one used still opens it';
    }
  }
  return null;
}

export const TOP_DEPTH = 1;

export async function cutEverywhere(
  writes: readonly Write[],
  expect_: Expectation,
  depth = TOP_DEPTH,
  where = '',
): Promise<Violation[]> {
  const violations: Violation[] = [];
  for (const [index, write] of writes.entries()) {
    const at = `${where}write ${String(index)}`;
    const mounted = new Set<string>();
    for (const { bytes, torn } of tornStates(write, index * 7919 + where.length + 1)) {
      const opened = await whatOpens(bytes, expect_.passwords);
      if (opened === null) {
        if (!expect_.nothingIsAcceptable) {
          violations.push({ at, label: torn.label, problem: 'nothing opens' });
        }
        continue;
      }
      if (mounted.has(opened.fingerprint)) continue;
      mounted.add(opened.fingerprint);

      const path = scratchFile(`state-${String(depth)}-${String(index)}.bin`, bytes);
      let held: number | null = null;
      let nested: Write[];
      try {
        nested = await record(async () => {
          held = await entriesIn(path, opened.password);
        });
      } catch (error) {
        violations.push({
          at,
          label: torn.label,
          problem: `opens, then fails: ${error instanceof Error ? error.message : String(error)}`,
        });
        continue;
      }
      const wanted = expect_.entries(opened.password);
      if (held !== wanted) {
        violations.push({
          at,
          label: torn.label,
          problem: `holds ${String(held)} entries, expected ${String(wanted)}`,
        });
        continue;
      }
      const unhealthy = await healthAfterOpening(path, opened.password, expect_.passwords);
      if (unhealthy !== null) violations.push({ at, label: torn.label, problem: unhealthy });

      if (depth > 0 && nested.length > 0) {
        violations.push(
          ...(await cutEverywhere(nested, expect_, depth - 1, `${at} (${torn.label}) → repair `)),
        );
      }
      rmSync(path, { force: true });
    }
  }
  return violations;
}

export function summarise(violations: readonly Violation[]): string[] {
  const groups = new Map<string, { count: number; example: string }>();
  for (const v of violations) {
    const key = `${v.at}: ${v.problem}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { count: 1, example: v.label });
    else group.count++;
  }
  return [...groups].map(([key, g]) => `${String(g.count)} × ${key} (e.g. ${g.example})`);
}

export const same = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

export function openWorkspace(): void {
  if (!addonBuilt) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'power-cut-'));
}

export function closeWorkspace(): void {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  workspace = '';
}

