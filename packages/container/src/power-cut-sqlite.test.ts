import { createHash, randomFillSync } from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ascii, hkdfSha512, type Argon2idFn } from '@wrenmi/core';

import { createContainer } from './create.js';
import { QUANTUM_BYTES } from './geometry.js';
import { acquireContainerLock, containerPath } from './lock.js';
import { openCreatedVault, openVault } from './session.js';
import { readerFor, unlockContainer } from './unlock.js';
import { createVault } from './vault.js';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..', '..');
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));
const compiler = ['/usr/bin/cc', '/usr/bin/gcc'].find((path) => existsSync(path));
const runnable = addonBuilt && process.platform === 'linux' && compiler !== undefined;

const TIMEOUT = 600_000;

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'the journal written to when the power went';
const SLOT = 2;
const COMMITS = 16;

const argon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(
      Uint8Array.from([...password, ...salt]),
      ascii(`stub/${String(params.m)}/${String(params.t)}/${String(params.p)}`),
      params.dkLen,
    ),
  );

const body = (i: number): string => ('entry ' + String(i) + ' ').repeat(150);

type Op =
  | { readonly kind: 'W'; readonly offset: number; readonly bytes: Buffer }
  | { readonly kind: 'S' }
  | { readonly kind: 'M'; readonly text: string };

function parseLog(log: Buffer): Op[] {
  const ops: Op[] = [];
  let at = 0;
  while (at < log.length) {
    const kind = String.fromCharCode(log[at]!);
    const offset = Number(log.readBigUInt64LE(at + 1));
    const length = log.readUInt32LE(at + 9);
    const bytes = log.subarray(at + 13, at + 13 + length);
    at += 13 + length;
    if (kind === 'W') ops.push({ kind, offset, bytes: Buffer.from(bytes) });
    else if (kind === 'S') ops.push({ kind });
    else if (kind === 'M') ops.push({ kind, text: bytes.toString('utf8') });
    else throw new Error(`unknown record ${kind} at ${String(at)}`);
  }
  return ops;
}

function seeded(seed: number): (n: number) => Buffer {
  let counter = 0;
  return (n) => {
    const out = Buffer.alloc(n);
    let filled = 0;
    while (filled < n) {
      const digest = createHash('sha256').update(`${String(seed)}/${String(counter++)}`).digest();
      digest.copy(out, filled, 0, Math.min(digest.length, n - filled));
      filled += digest.length;
    }
    return out;
  };
}

const SECTOR = 512;
const BLOCK = 4096;

function apply(image: Buffer, write: { offset: number; bytes: Buffer }): void {
  write.bytes.copy(image, write.offset);
}

function applyTorn(image: Buffer, write: { offset: number; bytes: Buffer }, pick: (n: number) => Buffer): void {
  const before = Buffer.from(image);
  apply(image, write);
  const start = Math.floor(write.offset / BLOCK) * BLOCK;
  const end = Math.min(image.length, Math.ceil((write.offset + write.bytes.length) / BLOCK) * BLOCK);
  const choices = pick((end - start) / SECTOR);
  for (let s = start, i = 0; s < end; s += SECTOR, i++) {
    const choice = choices[i]! % 3;
    if (choice === 0) before.copy(image, s, s, s + SECTOR);
    else if (choice === 2) pick(SECTOR).copy(image, s);
  }
}

interface State {
  readonly label: string;
  readonly image: Buffer;
  readonly atLeast: number;
  readonly atMost: number;
}

function epochsOf(ops: readonly Op[]): { syncs: number[]; markedBefore: number[] } {
  const syncs: number[] = [];
  const markedBefore: number[] = [];
  let marked = 0;
  ops.forEach((op, i) => {
    markedBefore.push(marked);
    if (op.kind === 'S') syncs.push(i);
    if (op.kind === 'M' && /^\d+$/.test(op.text.trim())) marked = Number(op.text.trim());
  });
  markedBefore.push(marked);
  return { syncs, markedBefore };
}

function* statesOf(
  base: Buffer,
  ops: readonly Op[],
  expected: { readonly seed: number; readonly inFlight: number },
  subsets: number,
  tornVariants: number,
): Generator<State> {
  const { syncs, markedBefore } = epochsOf(ops);
  const bounds = [-1, ...syncs, ops.length];
  const durable = Buffer.from(base);
  for (let e = 0; e + 1 < bounds.length; e++) {
    const from = bounds[e]! + 1;
    const to = bounds[e + 1]!;
    const writes = ops
      .slice(from, to)
      .filter((op): op is Extract<Op, { kind: 'W' }> => op.kind === 'W');
    const atLeast = expected.seed + markedBefore[to]!;
    const state = (label: string, image: Buffer): State => ({
      label: `epoch ${String(e)}: ${label}`,
      image,
      atLeast,
      atMost: atLeast + expected.inFlight,
    });

    for (let j = 0; j <= writes.length; j++) {
      const image = Buffer.from(durable);
      for (const w of writes.slice(0, j)) apply(image, w);
      yield state(`first ${String(j)} of ${String(writes.length)} writes`, image);
      if (j < writes.length) {
        for (let v = 0; v < tornVariants; v++) {
          const torn = Buffer.from(image);
          applyTorn(torn, writes[j]!, seeded(e * 100_003 + j * 31 + v));
          yield state(`first ${String(j)}, then write ${String(j)} torn (#${String(v)})`, torn);
        }
      }
    }
    const pick = seeded(e * 7919 + 1);
    for (let n = 0; n < subsets && writes.length > 1; n++) {
      const mask = pick(writes.length);
      const image = Buffer.from(durable);
      writes.forEach((w, i) => {
        if (mask[i]! & 1) apply(image, w);
      });
      yield state(`subset #${String(n)}`, image);
    }
    for (const w of writes) apply(durable, w);
  }
}

let workspace = '';
let shim = '';

beforeAll(() => {
  if (!runnable) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'power-cut-sqlite-'));
  shim = join(workspace, 'writelog.so');
  execFileSync(compiler!, [
    '-shared',
    '-fPIC',
    '-O1',
    '-o',
    shim,
    join(here, '..', 'scripts', 'power-cut-writelog.c'),
    '-ldl',
    '-lpthread',
  ]);
  execFileSync(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-b', join(here, '..')], {
    cwd: root,
  });
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function withLock<T>(path: string, fn: () => Promise<T>): Promise<T> {
  const lock = acquireContainerLock(path);
  if (lock === null) throw new Error(`could not lock ${path}`);
  try {
    return await fn();
  } finally {
    lock.release();
  }
}

async function prepare(path: string, seed: number): Promise<void> {
  writeFileSync(path, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 313 }).bytes);
  await withLock(path, async () => {
    const created = await createVault({
      path,
      slot: SLOT,
      password: ascii(PASSWORD),
      argon2id,
      randomBytes: random,
    });
    const vault = await openCreatedVault({ path, created, randomBytes: random });
    try {
      vault.db.exec('CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
      for (let i = 1; i <= seed; i++) {
        vault.db.run('INSERT INTO entries(id, body) VALUES (?, ?)', [i, body(i)]);
      }
    } finally {
      await vault.close();
    }
  });
}

function childScript(work: string): string {
  const index = pathToFileURL(join(here, '..', 'dist', 'index.js')).href;
  return `
    import { randomFillSync } from 'node:crypto';
    import { openSync, writeSync } from 'node:fs';
    import { ascii, hkdfSha512 } from '@wrenmi/core';
    const c = await import(${JSON.stringify(index)});
    const [path, marker] = process.argv.slice(2);
    const password = ascii(${JSON.stringify(PASSWORD)});
    const argon2id = async (password, salt, params) =>
      hkdfSha512(Uint8Array.from([...password, ...salt]),
        ascii('stub/' + params.m + '/' + params.t + '/' + params.p), params.dkLen);
    const randomBytes = (n) => randomFillSync(new Uint8Array(n));
    const markFd = openSync(marker, 'w');
    const mark = (text) => writeSync(markFd, text + '\\n');
    const lock = c.acquireContainerLock(path);
    if (lock === null) process.exit(3);
    ${work}
    lock.release();
  `;
}

const SESSION_WORK = `
  const vault = await c.openVault({ path, password, argon2id, randomBytes });
  if (vault === null) process.exit(4);
  for (let i = 1; i <= ${String(COMMITS)}; i++) {
    vault.db.run('INSERT INTO entries(id, body) VALUES (?, ?)', [i, ('entry ' + String(i) + ' ').repeat(150)]);
    mark(String(i));
  }
  await vault.close();
  mark('closed');
`;

const ROTATION_WORK = `
  const rotated = await c.rotateMasterKey({
    path, password, argon2id, randomBytes, reencrypt: c.NO_MASTER_KEY_RECORDS,
  });
  if (rotated === null) process.exit(5);
  mark('rotated');
`;

function runLogged(path: string, work: string): Op[] {
  const script = `${path}.child.mjs`;
  const marker = `${path}.marker.txt`;
  const log = `${path}.writes.log`;
  writeFileSync(script, childScript(work));
  const result = spawnSync(process.execPath, [script, path, marker], {
    cwd: dirname(shim),
    env: {
      ...process.env,
      LD_PRELOAD: `./${basename(shim)}`,
      WJ_WL_TARGET: containerPath(path),
      WJ_WL_MARKER: marker,
      WJ_WL_LOG: log,
      UV_USE_IO_URING: '0',
    },
    encoding: 'utf8',
    timeout: 120_000,
  });
  if (result.status !== 0) {
    throw new Error(`child exited ${String(result.status)}: ${result.stderr}`);
  }
  return parseLog(readFileSync(log));
}

async function judge(state: State, at: string): Promise<string | null> {
  writeFileSync(at, state.image);
  try {
    return await withLock(at, async () => {
      const vault = await openVault({ path: at, password: ascii(PASSWORD), argon2id, randomBytes: random });
      if (vault === null) return 'the password no longer opens it';
      try {
        const check = vault.db.query('PRAGMA integrity_check')[0]?.[0];
        if (check !== 'ok') return `integrity_check: ${String(check)}`;
        const rows = vault.db.query('SELECT id, body FROM entries ORDER BY id');
        const count = rows.length;
        if (count < state.atLeast) {
          return `holds ${String(count)} entries; ${String(state.atLeast)} had been committed`;
        }
        if (count > state.atMost) return `holds ${String(count)} entries; at most ${String(state.atMost)} began`;
        for (const [index, row] of rows.entries()) {
          if (row[0] !== index + 1) return `entry ${String(index + 1)} is missing and a later one is present`;
          if (row[1] !== body(index + 1)) return `entry ${String(index + 1)} does not say what was written`;
        }
        return null;
      } finally {
        await vault.close();
      }
    });
  } catch (error) {
    return `fails to open: ${error instanceof Error ? error.message : String(error)}`;
  }
}

function summarise(problems: readonly { label: string; problem: string }[]): string[] {
  const groups = new Map<string, { count: number; example: string }>();
  for (const p of problems) {
    const group = groups.get(p.problem);
    if (group === undefined) groups.set(p.problem, { count: 1, example: p.label });
    else group.count++;
  }
  return [...groups].map(([problem, g]) => `${String(g.count)} × ${problem} (e.g. ${g.example})`);
}

async function replay(
  name: string,
  base: Buffer,
  ops: readonly Op[],
  expected: { readonly seed: number; readonly inFlight: number },
): Promise<string[]> {
  const problems: { label: string; problem: string }[] = [];
  let states = 0;
  const at = join(workspace, `${name}-state.bin`);
  for (const state of statesOf(base, ops, expected, 1, 1)) {
    states++;
    const problem = await judge(state, at);
    if (problem !== null) {
      if (process.env.WJ_PC_KEEP !== undefined && !problems.some((p) => p.problem === problem)) {
        writeFileSync(join(process.env.WJ_PC_KEEP, `${name}-${String(problems.length)}.bin`), state.image);
        writeFileSync(join(process.env.WJ_PC_KEEP, `${name}-${String(problems.length)}.txt`), `${state.label}\n${problem}\n`);
      }
      problems.push({ label: state.label, problem });
    }
  }
  const count = (kind: Op['kind']): number => ops.filter((op) => op.kind === kind).length;
  console.info(
    `${name}: replayed ${String(states)} states over ${String(count('W'))} writes and ` +
      `${String(count('S'))} flushes`,
  );
  expect(states).toBeGreaterThan(count('S'));
  return summarise(problems);
}

function expectCompleteLog(base: Buffer, ops: readonly Op[], path: string): void {
  const replayed = Buffer.from(base);
  for (const op of ops) if (op.kind === 'W') apply(replayed, op);
  expect(replayed.equals(readFileSync(path)), 'a write reached the file without passing the shim').toBe(true);
}

describe.skipIf(!runnable)('SQLite\'s own writes survive a power cut: a writing session', () => {
  let path = '';
  let base: Buffer;
  let ops: Op[] = [];

  beforeAll(async () => {
    path = join(workspace, 'session.bin');
    await prepare(path, 0);
    base = readFileSync(path);
    ops = runLogged(path, SESSION_WORK);
  }, 300_000);

  it('logs every write the session made: replaying the log rebuilds the file exactly', () => {
    expect(ops.filter((op) => op.kind === 'W').length, 'the shim saw no writes').toBeGreaterThan(COMMITS);
    expect(ops.filter((op) => op.kind === 'S').length, 'the shim saw no flushes').toBeGreaterThan(COMMITS);
    expect(ops.filter((op) => op.kind === 'M').length).toBe(COMMITS + 1);
    expectCompleteLog(base, ops, path);
  });

  it(
    'finds damage when the flushes are ignored, so it is able to',
    async () => {
      const writes = ops.filter((op): op is Extract<Op, { kind: 'W' }> => op.kind === 'W');
      const pick = seeded(424242);
      const problems: { label: string; problem: string }[] = [];
      for (let n = 0; n < 24; n++) {
        const mask = pick(writes.length);
        const image = Buffer.from(base);
        writes.forEach((w, i) => {
          if (i > writes.length / 2 || (mask[i]! & 7) !== 0) apply(image, w);
        });
        const problem = await judge(
          { label: `flushes ignored #${String(n)}`, image, atLeast: COMMITS, atMost: COMMITS },
          join(workspace, 'lying.bin'),
        );
        if (problem !== null) problems.push({ label: `#${String(n)}`, problem });
      }
      console.info(
        `flushes ignored: ${String(problems.length)} of 24 states damaged — ${summarise(problems).join('; ')}`,
      );
      expect(problems.length, 'ignoring every flush damaged nothing; the checker is blind').toBeGreaterThan(0);
    },
    TIMEOUT,
  );

  it(
    'every state a power cut can leave opens, passes integrity_check, and holds every committed entry',
    async () => {
      expect(await replay('session', base, ops, { seed: 0, inFlight: 1 })).toEqual([]);
    },
    TIMEOUT,
  );
});

describe.skipIf(!runnable)('SQLite\'s own writes survive a power cut: a master-key rotation', () => {
  const SEED = 25;
  let path = '';
  let base: Buffer;
  let ops: Op[] = [];

  beforeAll(async () => {
    path = join(workspace, 'rotation.bin');
    await prepare(path, SEED);
    base = readFileSync(path);
    ops = runLogged(path, ROTATION_WORK);
  }, 300_000);

  it('keeps the database salt across the re-key, which recovery relies on', async () => {
    const before = await unlockContainer({ read: readerFor(base), fileSize: base.length, password: ascii(PASSWORD), argon2id });
    const final = readFileSync(path);
    const after = await unlockContainer({ read: readerFor(final), fileSize: final.length, password: ascii(PASSWORD), argon2id });
    expect(after!.header.keyEpoch).toBe(before!.header.keyEpoch + 1);
    expect(Buffer.from(after!.header.dbKeySalt).equals(Buffer.from(before!.header.dbKeySalt))).toBe(true);
  });

  it('logs every write the rotation made', () => {
    expect(ops.filter((op) => op.kind === 'M').map((op) => (op.kind === 'M' ? op.text.trim() : ''))).toEqual([
      'rotated',
    ]);
    expectCompleteLog(base, ops, path);
  });

  it(
    'every state a power cut can leave opens, settles the rotation, and holds every entry',
    async () => {
      expect(await replay('rotation', base, ops, { seed: SEED, inFlight: 0 })).toEqual([]);
    },
    TIMEOUT,
  );
});
