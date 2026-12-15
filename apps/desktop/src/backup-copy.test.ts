import { createHash, randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { copyAndCheck, sameBytes } from './backup-copy.js';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
let scratch: string;

beforeEach(() => {
  const base = join(root, 'apps', 'desktop', 'build', 'test-scratch');
  mkdirSync(base, { recursive: true });
  scratch = mkdtempSync(join(base, 'backup-'));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

const container = (): Buffer => Buffer.from(randomFillSync(new Uint8Array(3 * 1024 * 1024 + 4097)));

describe('a backup copy', () => {
  it('copies the file and says it is the same', async () => {
    const source = join(scratch, 'container');
    const bytes = container();
    writeFileSync(source, bytes);
    const copy = join(scratch, 'copy');
    const said: { phase: string; done: number; total: number }[] = [];
    expect(await copyAndCheck(source, copy, undefined, (phase, done, total) => said.push({ phase, done, total }))).toBe(
      createHash('sha256').update(bytes).digest('hex'),
    );
    expect(readFileSync(copy).equals(bytes)).toBe(true);
    const last = (phase: string) => said.filter((s) => s.phase === phase).at(-1);
    expect(last('copying')).toEqual({ phase: 'copying', done: bytes.length, total: bytes.length });
    expect(last('checking')).toEqual({ phase: 'checking', done: bytes.length, total: bytes.length });
    const phases = said.map((s) => s.phase);
    expect(phases.indexOf('checking')).toBeGreaterThan(phases.lastIndexOf('copying'));
  });

  it('never writes over a file that was there, and leaves it as it was', async () => {
    const source = join(scratch, 'container');
    writeFileSync(source, container());
    const there = join(scratch, 'there');
    writeFileSync(there, 'somebody else’s');
    expect(await copyAndCheck(source, there)).toBeNull();
    expect(readFileSync(there, 'utf8')).toBe('somebody else’s');
  });

  it('leaves nothing where the copy could not be made', async () => {
    const copy = join(scratch, 'copy');
    expect(await copyAndCheck(join(scratch, 'missing'), copy)).toBeNull();
    expect(existsSync(copy)).toBe(false);
  });

  it('stops when a lock asks, and leaves nothing', async () => {
    const source = join(scratch, 'container');
    writeFileSync(source, Buffer.concat([container(), container(), container()]));
    const copy = join(scratch, 'copy');
    const stop = new AbortController();
    const running = copyAndCheck(source, copy, stop.signal);
    stop.abort();
    expect(await running).toBeNull();
    expect(existsSync(copy)).toBe(false);
  });

  it('tells a byte changed anywhere, or a length, from the same file', async () => {
    const bytes = container();
    const [a, b] = [join(scratch, 'a'), join(scratch, 'b')];
    writeFileSync(a, bytes);
    writeFileSync(b, bytes);
    expect(await sameBytes(a, b)).toBe(createHash('sha256').update(bytes).digest('hex'));
    const flipped = Buffer.from(bytes);
    flipped[flipped.length - 1]! ^= 1;
    writeFileSync(b, flipped);
    expect(await sameBytes(a, b)).toBeNull();
    writeFileSync(b, bytes.subarray(0, bytes.length - 1));
    expect(await sameBytes(a, b)).toBeNull();
  });
});
