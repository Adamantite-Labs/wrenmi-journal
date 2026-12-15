import { type ChildProcess, spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type Hit, needlesFor, scanTree } from './host-scan.js';

const here = dirname(fileURLToPath(import.meta.url));
let workspace = '';
const holders: ChildProcess[] = [];

beforeEach(() => {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'host-scan-'));
});

afterEach(async () => {
  await Promise.all(
    holders.splice(0).map(
      (child) =>
        new Promise<void>((resolve) => {
          if (child.exitCode !== null || child.signalCode !== null) return resolve();
          child.once('exit', () => resolve());
          child.kill();
        }),
    ),
  );
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function holdExclusively(path: string): Promise<void> {
  const script =
    `$f = [System.IO.File]::Open('${path.replaceAll("'", "''")}', 'Open', 'ReadWrite', 'None'); ` +
    `[Console]::Out.WriteLine('held'); [Console]::Out.Flush(); Start-Sleep -Seconds 120`;
  const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  holders.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout.on('data', (data: Buffer) => {
      if (data.toString().includes('held')) resolve();
    });
    child.once('exit', () => reject(new Error('the holder exited before holding the file')));
  });
}

const scan = (): { hits: Hit[]; unreadable: string[] } => {
  const hits: Hit[] = [];
  const unreadable: string[] = [];
  scanTree(workspace, needlesFor({ body: 'canary-7f3e' }), hits, unreadable);
  return { hits, unreadable };
};

describe('what a scan counts as read', () => {
  it('finds a canary in a file it can read', () => {
    writeFileSync(join(workspace, 'entry.txt'), 'before canary-7f3e after');
    expect(scan().hits.map((hit) => hit.label)).toEqual(['body']);
  });

  describe.skipIf(process.platform !== 'win32')('a file another process holds locked, on Windows', () => {
    it('counts one of no bytes as read, since its length shows it holds nothing', async () => {
      const lock = join(workspace, 'LOCK');
      writeFileSync(lock, '');
      await holdExclusively(lock);
      expect(scan()).toEqual({ hits: [], unreadable: [] });
    });

    it('reports one with anything in it as unreadable, rather than as clean', async () => {
      const held = join(workspace, 'held.log');
      writeFileSync(held, 'canary-7f3e');
      await holdExclusively(held);
      expect(scan()).toEqual({ hits: [], unreadable: [held] });
    });
  });
});
