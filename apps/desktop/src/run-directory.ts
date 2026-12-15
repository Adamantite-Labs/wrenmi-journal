import { join } from 'node:path';

export const RUN_LOCK_FILE = 'run.lock';

export const UNCLAIMED_GRACE_MS = 5 * 60 * 1000;

const RUN_DIRECTORY = /^wrenmi-[A-Za-z0-9]{6}$/;

export interface HeldLock {
  release(): void;
}

export interface EntryFacts {
  readonly isDirectory: boolean;
  readonly isSymbolicLink: boolean;
  readonly uid: number | undefined;
  readonly modifiedMs: number;
}

export interface RunDirectoryIo {
  readonly createLockFile: (path: string) => void;
  readonly tryLock: (path: string) => HeldLock | null;
  readonly exists: (path: string) => boolean;
  readonly list: (dir: string) => readonly string[];
  readonly facts: (path: string) => EntryFacts | null;
  readonly remove: (path: string) => void;
  readonly uid: number | undefined;
  readonly now: () => number;
}

export function claimRunDirectory(dir: string, io: RunDirectoryIo): HeldLock {
  const file = join(dir, RUN_LOCK_FILE);
  io.createLockFile(file);
  const lock = io.tryLock(file);
  if (lock === null) throw new Error('the run directory could not be locked by the run that made it');
  return lock;
}

export type SweepOutcome =
  | 'removed'
  | 'alive'
  | 'too-young'
  | 'not-ours'
  | 'own'
  | 'failed';

export function sweepDeadRuns(
  root: string,
  own: string,
  io: RunDirectoryIo,
): ReadonlyMap<string, SweepOutcome> {
  const outcomes = new Map<string, SweepOutcome>();
  let names: readonly string[];
  try {
    names = io.list(root);
  } catch {
    return outcomes;
  }

  for (const name of names) {
    if (!RUN_DIRECTORY.test(name)) continue;
    const dir = join(root, name);
    if (dir === own) {
      outcomes.set(name, 'own');
      continue;
    }

    const facts = io.facts(dir);
    if (
      facts === null ||
      facts.isSymbolicLink ||
      !facts.isDirectory ||
      (io.uid !== undefined && facts.uid !== io.uid)
    ) {
      outcomes.set(name, 'not-ours');
      continue;
    }

    try {
      const file = join(dir, RUN_LOCK_FILE);
      if (io.exists(file)) {
        const lock = io.tryLock(file);
        if (lock === null) {
          outcomes.set(name, 'alive');
          continue;
        }
        lock.release();
      } else if (io.now() - facts.modifiedMs < UNCLAIMED_GRACE_MS) {
        outcomes.set(name, 'too-young');
        continue;
      }
      io.remove(dir);
      outcomes.set(name, 'removed');
    } catch {
      outcomes.set(name, 'failed');
    }
  }
  return outcomes;
}

// The second is package.json's name, which Electron gives the kept folder.
const REMOVABLE = /^(?:wrenmi-[A-Za-z0-9]{6}|wrenmi-journal)$/;

export const REMOVE_AFTER_EXIT_SCRIPT = `
const { existsSync, rmSync } = require('node:fs');
const { basename } = require('node:path');
const [dir, pidText] = process.argv.slice(1);
const pid = Number(pidText);
if (typeof dir !== 'string' || !${REMOVABLE.toString()}.test(basename(dir)) || !Number.isInteger(pid)) process.exit(2);
const alive = () => { try { process.kill(pid, 0); return true; } catch { return false; } };
const deadline = Date.now() + 60000;
const attempt = () => {
  if (!alive()) {
    try { rmSync(dir, { recursive: true, force: true }); } catch {}
    if (!existsSync(dir)) process.exit(0);
  }
  if (Date.now() > deadline) process.exit(1);
  setTimeout(attempt, 250);
};
attempt();
`;
