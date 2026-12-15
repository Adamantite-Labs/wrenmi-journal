import { execFileSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, type ContainerGeometry } from './geometry.js';
import { newSlotHeader } from './slot-header.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonPath = join(here, '..', 'build', 'Release', 'wrenmi_vfs.node');
const addonBuilt = existsSync(addonPath);

const random = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

let workspace = '';
let containerFile = '';
let geometry: ContainerGeometry;

beforeAll(() => {
  if (!addonBuilt) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'lock-'));
  containerFile = join(workspace, 'container.bin');
  const created = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 77 });
  geometry = created.geometry;
  writeFileSync(containerFile, created.bytes);
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function lockFromAnotherProcess(path: string): 'acquired' | 'busy' {
  const script = `
    const addon = require(${JSON.stringify(addonPath)});
    const handle = addon.lockAcquire(${JSON.stringify(path)});
    if (handle === undefined) { process.stdout.write('busy'); }
    else { process.stdout.write('acquired'); addon.lockRelease(handle); }
  `;
  const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  return out === 'busy' ? 'busy' : 'acquired';
}

async function collect(): Promise<void> {
  setFlagsFromString('--expose_gc');
  try {
    (runInNewContext('gc') as () => void)();
  } finally {
    setFlagsFromString('--no-expose_gc');
  }
  await new Promise((done) => setImmediate(done));
}

describe.skipIf(!addonBuilt)('one instance at a time', () => {
  it('refuses a second instance while the first holds the container', async () => {
    const { acquireContainerLock } = await import('./lock.js');

    expect(lockFromAnotherProcess(containerFile)).toBe('acquired');

    const lock = acquireContainerLock(containerFile);
    expect(lock).not.toBeNull();
    expect(lockFromAnotherProcess(containerFile)).toBe('busy');

    lock?.release();
    expect(lockFromAnotherProcess(containerFile)).toBe('acquired');
  });

  it('reports a busy container as an outcome, not as a thrown error', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const lock = acquireContainerLock(containerFile);
    try {
      expect(lock).not.toBeNull();
      expect(lock?.held).toBe(true);
      expect(acquireContainerLock(containerFile)).toBeNull();
    } finally {
      lock?.release();
    }
    expect(lock?.held).toBe(false);
    expect(() => lock?.release()).not.toThrow();
  });

  it('does not let a collected handle release a lock that was re-issued', async () => {
    const { acquireContainerLock } = await import('./lock.js');

    acquireContainerLock(containerFile)?.release();

    const second = acquireContainerLock(containerFile);
    expect(second).not.toBeNull();
    await collect();

    expect(lockFromAnotherProcess(containerFile)).toBe('busy');
    expect(second?.held).toBe(true);
    second?.release();
  });

  it('releases the lock even when the body throws', async () => {
    const { withContainerLock } = await import('./lock.js');
    await expect(
      withContainerLock(containerFile, () => {
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    expect(lockFromAnotherProcess(containerFile)).toBe('acquired');
  });

  it('surfaces a busy container as ContainerBusyError from withContainerLock', async () => {
    const { ContainerBusyError, withContainerLock } = await import('./lock.js');
    const script = `
      const addon = require(${JSON.stringify(addonPath)});
      const handle = addon.lockAcquire(${JSON.stringify(containerFile)});
      process.stdout.write(handle === undefined ? 'busy' : 'held');
      setTimeout(() => { addon.lockRelease(handle); }, 5000);
    `;
    const child = (await import('node:child_process')).spawn(process.execPath, ['-e', script], {
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        child.stdout.once('data', (chunk: Buffer) => {
          if (chunk.toString() === 'held') resolve();
          else reject(new Error('child did not get the lock'));
        });
        child.once('error', reject);
      });

      await expect(withContainerLock(containerFile, () => undefined)).rejects.toBeInstanceOf(
        ContainerBusyError,
      );
    } finally {
      const exited = new Promise<void>((resolve) => child.once('exit', () => {
        resolve();
      }));
      child.kill('SIGKILL');
      await exited;
    }
  });

  it('refuses to mount a slot in a container this process has not locked', async () => {
    const { mountSlot } = await import('./vfs.js');
    expect(() =>
      mountSlot({
        path: containerFile,
        slot: geometry.slots[0]!,
        header: newSlotHeader(random, random(32), Date.now()),
        sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
      }),
    ).toThrow(/not locked by this process/);
  });

  it('matches the lock to the mount through a non-normalised path', async () => {
    const { withContainerLock } = await import('./lock.js');
    const { withMountedSlot } = await import('./vfs.js');
    const awkward = join(dirname(containerFile), '.', 'container.bin');
    await withContainerLock(awkward, async () => {
      await withMountedSlot(
        {
          path: containerFile,
          slot: geometry.slots[2]!,
          header: newSlotHeader(random, random(32), Date.now()),
          sizes: { dbSize: 0, walSize: 0, journalSize: 0 },
        },
        (slot) => {
          slot.exec('CREATE TABLE t(x)');
        },
      );
    });
  });
});
