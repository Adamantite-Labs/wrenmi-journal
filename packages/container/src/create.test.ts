import { hkdfSha512, ascii, type RandomBytesFn } from '@wrenmi/core';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  FILE_SALT_BYTES,
  MAX_TAIL_BYTES,
  SLOT_COUNT,
  containerSizeFor,
  deriveGeometry,
} from './geometry.js';
import { createContainer, createContainerFile } from './create.js';
import { CHUNK_BYTES } from './file.js';

const BLOCK = 8192;
function prf(label: string): RandomBytesFn {
  const seed = ascii(`wrenmi/test/${label}`);
  let counter = 0;
  return (len) => {
    const out = new Uint8Array(len);
    for (let off = 0; off < len; off += BLOCK) {
      const block = hkdfSha512(seed, ascii(`b/${String(counter++)}`), BLOCK);
      out.set(block.subarray(0, Math.min(BLOCK, len - off)), off);
    }
    return out;
  };
}

const SMALL_REGION = 8192;

describe('a new container is entirely random', () => {
  it('is the size its geometry says it is', () => {
    const c = createContainer(prf('a'), { regionBytes: SMALL_REGION, tailBytes: 0 });
    expect(c.bytes.length).toBe(containerSizeFor(SMALL_REGION));
    expect(c.geometry.regionBytes).toBe(SMALL_REGION);
  });

  it('reads back with the geometry it was written with', () => {
    for (const tail of [0, 1, 4095, MAX_TAIL_BYTES]) {
      const c = createContainer(prf('b'), { regionBytes: SMALL_REGION, tailBytes: tail });
      const g = deriveGeometry(c.bytes.length);
      expect(g.regionBytes).toBe(SMALL_REGION);
      expect(g.tailBytes).toBe(tail);
      expect(g.slots).toHaveLength(SLOT_COUNT);
    }
  });

  it('takes its file salt from the first 32 bytes and nowhere else', () => {
    const c = createContainer(prf('c'));
    expect(c.fileSalt).toHaveLength(FILE_SALT_BYTES);
    expect([...c.fileSalt]).toEqual([...c.bytes.slice(0, FILE_SALT_BYTES)]);
  });

  it('has no magic, version, or structure at any fixed offset', () => {
    const a = createContainer(prf('x'), { regionBytes: SMALL_REGION, tailBytes: 0 });
    const b = createContainer(prf('y'), { regionBytes: SMALL_REGION, tailBytes: 0 });
    expect(a.bytes.length).toBe(b.bytes.length);

    let matches = 0;
    for (let i = 0; i < a.bytes.length; i++) if (a.bytes[i] === b.bytes[i]) matches++;
    const rate = matches / a.bytes.length;
    expect(rate).toBeGreaterThan(1 / 256 / 2);
    expect(rate).toBeLessThan(1 / 256 * 2);
  });

  it('leaves no run of repeated bytes that a carver could anchor on', () => {
    const c = createContainer(prf('d'), { regionBytes: SMALL_REGION, tailBytes: 0 });
    let longest = 1;
    let run = 1;
    for (let i = 1; i < c.bytes.length; i++) {
      run = c.bytes[i] === c.bytes[i - 1] ? run + 1 : 1;
      if (run > longest) longest = run;
    }
    expect(longest).toBeLessThan(8);
  });

  it('writes nothing that distinguishes an unused slot from a used one', () => {
    const c = createContainer(prf('e'), { regionBytes: SMALL_REGION, tailBytes: 0 });
    const regions = c.geometry.slots.map((s) => c.bytes.slice(s.offset, s.offset + 4096));
    for (let i = 1; i < regions.length; i++) {
      expect([...regions[i]!]).not.toEqual([...regions[0]!]);
    }
  });
});

describe('the random tail', () => {
  it('defaults to a random length inside the permitted range', () => {
    const lengths = new Set<number>();
    for (let i = 0; i < 40; i++) {
      const c = createContainer(prf(`tail/${String(i)}`), { regionBytes: SMALL_REGION });
      const tail = deriveGeometry(c.bytes.length).tailBytes;
      expect(tail).toBeGreaterThanOrEqual(0);
      expect(tail).toBeLessThanOrEqual(MAX_TAIL_BYTES);
      lengths.add(tail);
    }
    expect(lengths.size).toBeGreaterThan(30);
  });

  it('reaches every part of the range, not just its size', () => {
    const thirds = [0, 0, 0];
    for (let i = 0; i < 300; i++) {
      const c = createContainer(prf(`tail-spread/${String(i)}`), { regionBytes: SMALL_REGION });
      thirds[Math.floor(deriveGeometry(c.bytes.length).tailBytes / 4096)]!++;
    }
    for (const [third, count] of thirds.entries()) {
      expect(count, `no tail fell in the third starting at ${String(third * 4096)}`).toBeGreaterThan(50);
    }
  });

  it('rejects a tail outside the range', () => {
    expect(() => createContainer(prf('f'), { tailBytes: MAX_TAIL_BYTES + 1 })).toThrow(/tail must be/);
    expect(() => createContainer(prf('f'), { tailBytes: -1 })).toThrow(/tail must be/);
  });
});

describe('guards', () => {
  it('rejects a misaligned or zero region', () => {
    expect(() => createContainer(prf('g'), { regionBytes: 5000 })).toThrow(/multiple of 4096/);
    expect(() => createContainer(prf('g'), { regionBytes: 0 })).toThrow(/positive multiple/);
  });

  it('refuses an RNG that returns short', () => {
    expect(() => createContainer(() => new Uint8Array(4))).toThrow(/RandomBytesFn returned/);
  });
});

describe('streaming creation', () => {
  const here = dirname(fileURLToPath(import.meta.url));
  let workspace: string;

  beforeAll(() => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'create-'));
  });
  afterAll(() => {
    rmSync(workspace, { recursive: true, force: true });
  });

  function metered(inner: RandomBytesFn): { fn: RandomBytesFn; largest: () => number } {
    let largest = 0;
    return {
      fn: (len) => {
        largest = Math.max(largest, len);
        return inner(len);
      },
      largest: () => largest,
    };
  }

  it('never draws, or holds, more than one chunk at a time', async () => {
    const regionBytes = CHUNK_BYTES * 2;
    const rng = metered(prf('stream'));
    const created = await createContainerFile(join(workspace, 'metered'), rng.fn, {
      regionBytes,
      tailBytes: 100,
    });

    expect(created.size).toBeGreaterThan(CHUNK_BYTES * 4);
    expect(rng.largest()).toBeLessThanOrEqual(CHUNK_BYTES);
  });

  it('produces the same length and geometry as the in-memory path', async () => {
    const options = { regionBytes: SMALL_REGION * 4, tailBytes: 777 };
    const inMemory = createContainer(prf('parity'), options);
    const onDisk = await createContainerFile(join(workspace, 'parity'), prf('parity'), options);

    expect(onDisk.size).toBe(inMemory.bytes.length);
    expect(onDisk.geometry).toEqual(inMemory.geometry);
    expect(readFileSync(onDisk.path).length).toBe(onDisk.size);
  });

  it('reports the salt that is actually at offset 0', async () => {
    const created = await createContainerFile(join(workspace, 'salt'), prf('salt'), {
      regionBytes: SMALL_REGION,
      tailBytes: 0,
    });
    const onDisk = readFileSync(created.path);
    expect(Uint8Array.from(onDisk.subarray(0, FILE_SALT_BYTES))).toEqual(created.fileSalt);
  });

  it('leaves no zero run anywhere, including the final partial chunk', async () => {
    const created = await createContainerFile(join(workspace, 'nozeros'), prf('nozeros'), {
      regionBytes: CHUNK_BYTES + 4096,
      tailBytes: 12_281,
    });
    const bytes = readFileSync(created.path);

    let run = 0;
    let longest = 0;
    for (const b of bytes) {
      run = b === 0 ? run + 1 : 0;
      if (run > longest) longest = run;
    }
    expect(longest).toBeLessThan(32);
  });

  it('refuses to overwrite a file that is already there', async () => {
    const path = join(workspace, 'occupied');
    await createContainerFile(path, prf('first'), { regionBytes: SMALL_REGION, tailBytes: 0 });
    await expect(
      createContainerFile(path, prf('second'), { regionBytes: SMALL_REGION, tailBytes: 0 }),
    ).rejects.toThrow(/EEXIST|exists/);
  });

  it('leaves nothing behind when creation fails part-way', async () => {
    const path = join(workspace, 'aborted');
    const good = prf('aborted');
    let draws = 0;
    const failing: RandomBytesFn = (len) => {
      if (++draws > 2) throw new Error('entropy source went away');
      return good(len);
    };

    await expect(
      createContainerFile(path, failing, { regionBytes: CHUNK_BYTES * 2, tailBytes: 0 }),
    ).rejects.toThrow(/entropy source/);
    expect(existsSync(path)).toBe(false);
  });

  it('rejects a bad region or tail before touching the filesystem', async () => {
    const path = join(workspace, 'never-made');
    await expect(
      createContainerFile(path, prf('bad'), { regionBytes: 5000 }),
    ).rejects.toThrow(/multiple of 4096/);
    await expect(
      createContainerFile(path, prf('bad'), { tailBytes: MAX_TAIL_BYTES + 1 }),
    ).rejects.toThrow(/tail must be/);
    expect(existsSync(path)).toBe(false);
  });

  it('reports progress that ends at the total', async () => {
    const seen: Array<[number, number]> = [];
    const created = await createContainerFile(join(workspace, 'progress'), prf('progress'), {
      regionBytes: CHUNK_BYTES,
      tailBytes: 0,
      onProgress: (written, total) => seen.push([written, total]),
    });

    expect(seen.length).toBeGreaterThan(1);
    expect(seen.at(-1)).toEqual([created.size, created.size]);
    for (const [written, total] of seen) {
      expect(written).toBeLessThanOrEqual(total);
    }
  });
});
