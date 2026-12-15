import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, describe, expect, it } from 'vitest';

import { acquireContainerLock } from '@wrenmi/container/lock';

import {
  REMOVE_AFTER_EXIT_SCRIPT,
  RUN_LOCK_FILE,
  UNCLAIMED_GRACE_MS,
  claimRunDirectory,
  sweepDeadRuns,
  type EntryFacts,
  type HeldLock,
  type RunDirectoryIo,
} from './run-directory.js';

const ROOT = '/tmp';
const OWN = join(ROOT, 'wrenmi-OwnRun');
const NOW = 1_800_000_000_000;

interface FakeDir {
  readonly facts?: Partial<EntryFacts>;
  readonly lock?: 'held' | 'free';
}

function fake(entries: Record<string, FakeDir>): { io: RunDirectoryIo; removed: string[] } {
  const removed: string[] = [];
  const io: RunDirectoryIo = {
    createLockFile: () => undefined,
    tryLock: (path) => {
      const name = path.split(/[\\/]/).at(-2) ?? '';
      if (entries[name]?.lock === 'held') return null;
      return { release: () => undefined };
    },
    exists: (path) => {
      const name = path.split(/[\\/]/).at(-2) ?? '';
      return entries[name]?.lock !== undefined;
    },
    list: () => Object.keys(entries),
    facts: (path) => {
      const entry = entries[path.split(/[\\/]/).at(-1) ?? ''];
      if (entry === undefined) return null;
      return {
        isDirectory: true,
        isSymbolicLink: false,
        uid: 501,
        modifiedMs: NOW - 2 * UNCLAIMED_GRACE_MS,
        ...entry.facts,
      };
    },
    remove: (path) => removed.push(path.split(/[\\/]/).at(-1) ?? ''),
    uid: 501,
    now: () => NOW,
  };
  return { io, removed };
}

describe('the sweep, by its rules', () => {
  it('removes a directory whose lock nobody holds: a run that died', () => {
    const { io, removed } = fake({ 'wrenmi-Dead01': { lock: 'free' } });
    expect(sweepDeadRuns(ROOT, OWN, io).get('wrenmi-Dead01')).toBe('removed');
    expect(removed).toEqual(['wrenmi-Dead01']);
  });

  it('leaves a directory whose lock is held: a copy still running', () => {
    const { io, removed } = fake({ 'wrenmi-Live01': { lock: 'held' } });
    expect(sweepDeadRuns(ROOT, OWN, io).get('wrenmi-Live01')).toBe('alive');
    expect(removed).toEqual([]);
  });

  it('never touches its own directory', () => {
    const { io, removed } = fake({ 'wrenmi-OwnRun': { lock: 'free' } });
    expect(sweepDeadRuns(ROOT, OWN, io).get('wrenmi-OwnRun')).toBe('own');
    expect(removed).toEqual([]);
  });

  it('never follows or removes a symbolic link, which another account could plant', () => {
    const { io, removed } = fake({
      'wrenmi-Plant1': { lock: 'free', facts: { isSymbolicLink: true, isDirectory: false } },
    });
    expect(sweepDeadRuns(ROOT, OWN, io).get('wrenmi-Plant1')).toBe('not-ours');
    expect(removed).toEqual([]);
  });

  it('never removes another account’s directory from a shared /tmp', () => {
    const { io, removed } = fake({ 'wrenmi-Theirs': { lock: 'free', facts: { uid: 1000 } } });
    expect(sweepDeadRuns(ROOT, OWN, io).get('wrenmi-Theirs')).toBe('not-ours');
    expect(removed).toEqual([]);
  });

  it('compares no owners where the platform has none (Windows’ per-account %TEMP%)', () => {
    const { io, removed } = fake({ 'wrenmi-WinRun': { lock: 'free', facts: { uid: undefined } } });
    expect(sweepDeadRuns(ROOT, OWN, { ...io, uid: undefined }).get('wrenmi-WinRun')).toBe('removed');
    expect(removed).toEqual(['wrenmi-WinRun']);
  });

  it('ignores a file and any name mkdtemp would not have made from our prefix', () => {
    const { io, removed } = fake({
      'wrenmi-File01': { lock: 'free', facts: { isDirectory: false } },
      'wrenmi-data': { lock: 'free' },
      'wrenmi-toolong1': { lock: 'free' },
      'Wrenmi-Dead01': { lock: 'free' },
      'other-Dead01': { lock: 'free' },
    });
    const outcomes = sweepDeadRuns(ROOT, OWN, io);
    expect(removed).toEqual([]);
    expect(outcomes.get('wrenmi-File01')).toBe('not-ours');
    expect([...outcomes.keys()]).toEqual(['wrenmi-File01']);
  });

  it('leaves a young directory with no lock file: a copy starting at this moment', () => {
    const { io, removed } = fake({ 'wrenmi-Starts': { facts: { modifiedMs: NOW - 1000 } } });
    expect(sweepDeadRuns(ROOT, OWN, io).get('wrenmi-Starts')).toBe('too-young');
    expect(removed).toEqual([]);
  });

  it('removes an old directory with no lock file: an older build’s, or a run that died starting', () => {
    const { io, removed } = fake({ 'wrenmi-OldOne': {} });
    expect(sweepDeadRuns(ROOT, OWN, io).get('wrenmi-OldOne')).toBe('removed');
    expect(removed).toEqual(['wrenmi-OldOne']);
  });

  it('carries on past a directory it cannot remove', () => {
    const { io, removed } = fake({ 'wrenmi-Stuck1': { lock: 'free' }, 'wrenmi-Dead02': { lock: 'free' } });
    const stuck: RunDirectoryIo = {
      ...io,
      remove: (path) => {
        if (path.endsWith('wrenmi-Stuck1')) throw new Error('EBUSY');
        io.remove(path);
      },
    };
    const outcomes = sweepDeadRuns(ROOT, OWN, stuck);
    expect(outcomes.get('wrenmi-Stuck1')).toBe('failed');
    expect(removed).toEqual(['wrenmi-Dead02']);
  });

  it('releases the lock it took before removing, which Windows needs', () => {
    const order: string[] = [];
    const { io } = fake({ 'wrenmi-Dead03': { lock: 'free' } });
    sweepDeadRuns(ROOT, OWN, {
      ...io,
      tryLock: () => ({ release: () => order.push('release') }),
      remove: () => order.push('remove'),
    });
    expect(order).toEqual(['release', 'remove']);
  });

  it('reports nothing rather than throwing when the temporary location cannot be read', () => {
    const { io } = fake({});
    expect(sweepDeadRuns(ROOT, OWN, { ...io, list: () => { throw new Error('EACCES'); } }).size).toBe(0);
  });
});

describe('claiming a run’s directory', () => {
  it('creates the lock file and holds its lock', () => {
    const created: string[] = [];
    const held: HeldLock = { release: () => undefined };
    const { io } = fake({});
    const lock = claimRunDirectory(OWN, { ...io, createLockFile: (p) => created.push(p), tryLock: () => held });
    expect(created).toEqual([join(OWN, RUN_LOCK_FILE)]);
    expect(lock).toBe(held);
  });

  it('refuses to run unclaimed, which the next sweep would read as dead', () => {
    const { io } = fake({});
    expect(() => claimRunDirectory(OWN, { ...io, tryLock: () => null })).toThrow(/could not be locked/);
  });
});

const here = dirname(fileURLToPath(import.meta.url));
const addonPath = join(here, '..', '..', '..', 'packages', 'container', 'build', 'Release', 'wrenmi_vfs.node');
const scratchRoot = join(here, '..', 'build', 'test-scratch');

const children: ChildProcess[] = [];
const scratches: string[] = [];
afterEach(async () => {
  await Promise.all(
    children.splice(0).map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          child.once('exit', () => resolve());
          child.kill('SIGKILL');
        }),
    ),
  );
  for (const dir of scratches.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const realIo = (now = Date.now): RunDirectoryIo => ({
  createLockFile: (path) => writeFileSync(path, '', { mode: 0o600, flag: 'wx' }),
  tryLock: (path) => acquireContainerLock(path),
  exists: existsSync,
  list: (dir) => readdirSync(dir),
  facts: (path) => {
    try {
      const entry = lstatSync(path);
      return {
        isDirectory: entry.isDirectory(),
        isSymbolicLink: entry.isSymbolicLink(),
        uid: process.platform === 'win32' ? undefined : entry.uid,
        modifiedMs: entry.mtimeMs,
      };
    } catch {
      return null;
    }
  },
  remove: (path) => rmSync(path, { recursive: true, force: true }),
  uid: process.getuid?.(),
  now,
});

async function holdInAnotherProcess(file: string): Promise<void> {
  const script =
    `globalThis.held = require(${JSON.stringify(addonPath)}).lockAcquire(${JSON.stringify(file)});` +
    `process.stdout.write(globalThis.held ? 'held' : 'busy'); setInterval(() => {}, 1000);`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  children.push(child);
  const said = await new Promise<string>((resolve) => child.stdout.once('data', (data: Buffer) => resolve(data.toString())));
  expect(said).toBe('held');
}

describe.skipIf(!existsSync(addonPath))('the sweep against the real lock', () => {
  it('removes a dead run’s directory, keeps a live one’s, and keeps its own', async () => {
    mkdirSync(scratchRoot, { recursive: true });
    const root = mkdtempSync(join(scratchRoot, 'sweep-'));
    scratches.push(root);
    const io = realIo();

    const own = mkdtempSync(join(root, 'wrenmi-'));
    const ownLock = claimRunDirectory(own, io);

    const dead = mkdtempSync(join(root, 'wrenmi-'));
    writeFileSync(join(dead, RUN_LOCK_FILE), '');
    writeFileSync(join(dead, 'window.json'), '{}');

    const live = mkdtempSync(join(root, 'wrenmi-'));
    writeFileSync(join(live, RUN_LOCK_FILE), '');
    await holdInAnotherProcess(join(live, RUN_LOCK_FILE));

    const target = mkdtempSync(join(root, 'not-ours-'));
    writeFileSync(join(target, 'keep'), 'x');
    const link = join(root, 'wrenmi-Linked');
    if (process.platform !== 'win32') symlinkSync(target, link);

    sweepDeadRuns(root, own, io);

    expect(existsSync(dead)).toBe(false);
    expect(existsSync(live)).toBe(true);
    expect(existsSync(own)).toBe(true);
    if (process.platform !== 'win32') {
      expect(lstatSync(link).isSymbolicLink()).toBe(true);
      expect(existsSync(join(target, 'keep'))).toBe(true);
    }
    ownLock.release();
  });

  it('removes the live run’s directory once that process is gone, however it went', async () => {
    mkdirSync(scratchRoot, { recursive: true });
    const root = mkdtempSync(join(scratchRoot, 'sweep-'));
    scratches.push(root);
    const live = mkdtempSync(join(root, 'wrenmi-'));
    writeFileSync(join(live, RUN_LOCK_FILE), '');
    await holdInAnotherProcess(join(live, RUN_LOCK_FILE));

    const own = mkdtempSync(join(root, 'wrenmi-'));
    expect(sweepDeadRuns(root, own, realIo()).get(live.split(/[\\/]/).at(-1) ?? '')).toBe('alive');

    const child = children.pop();
    const exited = new Promise((resolve) => child?.once('exit', resolve));
    child?.kill('SIGKILL');
    await exited;

    sweepDeadRuns(root, own, realIo());
    expect(existsSync(live)).toBe(false);
  });
});

describe('the clean-up a quitting run hands its directory to', () => {
  function standIn(): ChildProcess {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    children.push(child);
    return child;
  }

  function cleanUp(dir: string, pid: number): Promise<number | null> {
    const child = spawn(process.execPath, ['-e', REMOVE_AFTER_EXIT_SCRIPT, dir, String(pid)], { stdio: 'ignore' });
    children.push(child);
    return new Promise((resolve) => child.once('exit', (code) => resolve(code)));
  }

  function runDirectory(): string {
    mkdirSync(scratchRoot, { recursive: true });
    const root = mkdtempSync(join(scratchRoot, 'cleanup-'));
    scratches.push(root);
    const dir = mkdtempSync(join(root, 'wrenmi-'));
    writeFileSync(join(dir, 'Local State'), '{}');
    return dir;
  }

  it('waits for the application to be gone, then removes its directory', async () => {
    const dir = runDirectory();
    const app = standIn();
    const done = cleanUp(dir, app.pid ?? -1);
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(existsSync(dir), 'removed while the application was still running').toBe(true);
    app.kill('SIGKILL');
    expect(await done).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  it('removes the installed application’s own data folder when it is told to', async () => {
    const { name, productName } = JSON.parse(
      readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'package.json'), 'utf8'),
    ) as { name: string; productName?: string };
    const dir = join(dirname(runDirectory()), productName ?? name);
    mkdirSync(dir);
    writeFileSync(join(dir, 'Preferences'), '{}');
    expect(await cleanUp(dir, 2 ** 22 + 1)).toBe(0);
    expect(existsSync(dir)).toBe(false);
  });

  it('refuses a directory that is neither, whatever it is told', async () => {
    mkdirSync(scratchRoot, { recursive: true });
    const root = mkdtempSync(join(scratchRoot, 'cleanup-'));
    scratches.push(root);
    const other = join(root, 'Documents');
    mkdirSync(other);
    writeFileSync(join(other, 'keep'), 'x');
    expect(await cleanUp(other, 2 ** 22 + 1)).toBe(2);
    expect(existsSync(join(other, 'keep'))).toBe(true);
  });
});
