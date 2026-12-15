import { createHash, randomFillSync } from 'node:crypto';
import { spawn } from 'node:child_process';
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
import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, deriveGeometry } from './geometry.js';
import {
  InsufficientSpaceError,
  growContainer,
  sizeAfterGrowth,
  sweepResizeLeftovers,
} from './grow.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));

const ROUNDS = Number(process.env.WJ_RESIZE_CRASH_ROUNDS ?? 8);

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const digest = (bytes: Uint8Array | Buffer): string =>
  createHash('sha256').update(bytes).digest('hex');

let workspace = '';
const made: string[] = [];

beforeEach(() => {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'resize-crash-'));
  made.push(workspace);
});

afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

function childScript(): string {
  return `
    const { growContainer } = require(${JSON.stringify(join(here, '..', 'dist', 'grow.js'))});
    const { randomFillSync } = require('node:crypto');
    const path = process.argv[1];
    const steps = Number(process.argv[2]);
    process.stdout.write('resizing\\n');
    growContainer(path, { steps, randomBytes: (n) => randomFillSync(new Uint8Array(n)) })
      .then(() => { process.stdout.write('done\\n'); })
      .catch((e) => { process.stderr.write(String(e && e.message) + '\\n'); process.exit(3); });
  `;
}

async function killDuringResize(file: string, steps: number): Promise<void> {
  await new Promise<void>((resolve) => {
    const child = spawn(process.execPath, ['-e', childScript(), file, String(steps)], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let killed = false;
    child.stdout.on('data', (chunk: Buffer) => {
      if (killed || !chunk.toString().includes('resizing')) return;
      killed = true;
      setTimeout(() => child.kill('SIGKILL'), 5 + Math.floor(Math.random() * 220));
    });
    child.stderr.on('data', () => {});
    child.on('exit', () => {
      resolve();
    });
    setTimeout(() => child.kill('SIGKILL'), 20_000);
  });
}

describe.skipIf(!addonBuilt)('a resize is either wholly done or wholly not', () => {
  it(
    `leaves the original or the grown container across ${String(ROUNDS)} kills, and never a third thing`,
    async () => {
      const file = join(workspace, 'container');
      writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES * 4, tailBytes: 777 }).bytes);

      const originalBytes = readFileSync(file);
      const originalDigest = digest(originalBytes);
      const originalSize = originalBytes.length;
      const grownSize = sizeAfterGrowth(originalSize, 1);

      let survivedAsOriginal = 0;
      let survivedAsGrown = 0;
      let leftoversSeen = 0;

      const zeroRun = (bytes: Buffer): number => {
        let longest = 0;
        let run = 0;
        for (const byte of bytes) {
          run = byte === 0 ? run + 1 : 0;
          if (run > longest) longest = run;
        }
        return longest;
      };

      for (let round = 0; round < ROUNDS; round++) {
        await killDuringResize(file, 1);

        const now = readFileSync(file);
        const size = now.length;

        if (size === originalSize) {
          expect(
            digest(now),
            `round ${String(round)}: the file is the original length but not the original bytes — ` +
              `something wrote to the container itself`,
          ).toBe(originalDigest);
          survivedAsOriginal += 1;
        } else {
          expect(
            size,
            `round ${String(round)}: the file is neither the original size nor the grown size, ` +
              `which is the third state this item forbids`,
          ).toBe(grownSize);
          expect(deriveGeometry(size).regionBytes).toBe(
            deriveGeometry(originalSize).regionBytes + QUANTUM_BYTES,
          );
          survivedAsGrown += 1;

          writeFileSync(file, originalBytes);
          expect(readFileSync(file).length).toBe(originalSize);
        }

        for (const stray of readdirSync(workspace).filter((n) => n !== 'container')) {
          leftoversSeen += 1;
          const bytes = readFileSync(join(workspace, stray));
          expect(
            zeroRun(bytes),
            `round ${String(round)}: leftover ${stray} holds a run of zeroes, which is an ` +
              `occupancy oracle`,
          ).toBeLessThan(4096);
          rmSync(join(workspace, stray));
        }
      }

      console.log(
        `resize kills: ${String(survivedAsOriginal)} left the original, ` +
          `${String(survivedAsGrown)} completed, 0 left anything else; ` +
          `${String(leftoversSeen)} half-built file(s) inspected, none holding a zero run`,
      );
      expect(survivedAsOriginal + survivedAsGrown).toBe(ROUNDS);
    },
    600_000,
  );

  it('leaves no half-built file behind when a resize throws', async () => {
    const file = join(workspace, 'container');
    writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 21 }).bytes);
    const before = digest(readFileSync(file));

    let calls = 0;
    await expect(
      growContainer(file, {
        steps: 2,
        randomBytes: (n: number) => {
          calls += 1;
          if (calls > 2) throw new Error('entropy source failed mid-resize');
          return randomFillSync(new Uint8Array(n));
        },
      }),
    ).rejects.toThrow(/entropy source failed/);

    expect(digest(readFileSync(file)), 'the original was modified by a failed resize').toBe(before);

    const strays = readdirSync(workspace).filter((name) => name !== 'container');
    expect(strays, `a failed resize left ${strays.join(', ')} behind`).toEqual([]);
  });

  it('sweeps what a killed resize left, and nothing else', async () => {
    const file = join(workspace, 'container');
    writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 3 }).bytes);
    const containerDigest = digest(readFileSync(file));

    const leftover = `container.${'a1b2c3d4e5f60718'}`;
    const keep = [
      'container',
      'container.a1b2c3d4e5f6071',
      'container.a1b2c3d4e5f607189',
      'container.a1b2c3d4e5f6071g',
      'container.backup',
      'notes.a1b2c3d4e5f60718',
    ];
    writeFileSync(join(workspace, leftover), Buffer.from(random(4096)));
    for (const name of keep.slice(1)) writeFileSync(join(workspace, name), Buffer.from('mine'));

    const removed = await sweepResizeLeftovers(file);

    expect(removed).toEqual([leftover]);
    expect(existsSync(join(workspace, leftover))).toBe(false);
    for (const name of keep) {
      expect(existsSync(join(workspace, name)), `the sweep deleted ${name}`).toBe(true);
    }
    expect(digest(readFileSync(file)), 'the sweep touched the container').toBe(containerDigest);
  });

  it('sweeps before measuring, so wreckage does not make the next resize impossible', async () => {
    const file = join(workspace, 'container');
    writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 8 }).bytes);
    const stale = join(workspace, `container.${'0011223344556677'}`);
    writeFileSync(stale, Buffer.from(random(65_536)));

    await growContainer(file, { steps: 1, randomBytes: random });

    expect(existsSync(stale), 'a stale leftover survived a completed resize').toBe(false);
    expect(statSync(file).size).toBe(sizeAfterGrowth(
      createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 8 }).bytes.length,
      1,
    ));
  });

  it('refuses before writing anything when the volume cannot hold both copies', async () => {
    const file = join(workspace, 'container');
    writeFileSync(file, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 5 }).bytes);
    const before = digest(readFileSync(file));
    const size = statSync(file).size;

    const steps = Math.ceil((1024 ** 5) / QUANTUM_BYTES);
    await expect(growContainer(file, { steps, randomBytes: random })).rejects.toBeInstanceOf(
      InsufficientSpaceError,
    );

    expect(digest(readFileSync(file)), 'a refused resize still touched the container').toBe(before);
    expect(statSync(file).size).toBe(size);
    expect(readdirSync(workspace).filter((n) => n !== 'container')).toEqual([]);
  });
});
