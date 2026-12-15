import { spawn as spawnProcess } from 'node:child_process';

export function saysLocked(line: string): boolean {
  if (/\.Session\.Lock \(\)/.test(line)) return true;
  if (/PropertiesChanged \('org\.freedesktop\.login1\.Session',/.test(line) && /'LockedHint': <true>/.test(line)) return true;
  return /ScreenSaver\.ActiveChanged \(true,?\)/.test(line);
}

export interface Monitor {
  readonly stdout: NodeJS.ReadableStream | null;
  on(event: 'error', listener: (error: Error) => void): unknown;
  kill(): boolean;
}

export type Spawn = (command: string, args: readonly string[]) => Monitor;

const MONITORS: readonly (readonly string[])[] = [
  ['monitor', '--system', '--dest', 'org.freedesktop.login1'],
  ['monitor', '--session', '--dest', 'org.gnome.ScreenSaver'],
  ['monitor', '--session', '--dest', 'org.freedesktop.ScreenSaver'],
];

export const TIED_TO_PARENT = '"$@" & p=$!; trap \'kill "$p" 2>/dev/null; exit\' INT TERM HUP; read _; kill "$p" 2>/dev/null';

export function spawnTied(command: string, args: readonly string[]): Monitor {
  const child = spawnProcess('sh', ['-c', TIED_TO_PARENT, 'sh', command, ...args], { stdio: ['pipe', 'pipe', 'ignore'] });
  child.stdin.on('error', () => undefined);
  return {
    stdout: child.stdout,
    on: (event, listener) => child.on(event, listener),
    kill: () => {
      child.stdin.end();
      return true;
    },
  };
}

const spawnDefault: Spawn = spawnTied;

export function watchScreenLock(onLock: () => void, spawn: Spawn = spawnDefault): () => void {
  const running: Monitor[] = [];
  for (const args of MONITORS) {
    let child: Monitor;
    try {
      child = spawn('gdbus', args);
    } catch {
      continue;
    }
    child.on('error', () => undefined);
    let pending = '';
    child.stdout?.on('data', (chunk: Buffer | string) => {
      pending += chunk.toString();
      const lines = pending.split('\n');
      pending = lines.pop() ?? '';
      if (lines.some(saysLocked)) onLock();
    });
    running.push(child);
  }
  return () => {
    for (const child of running) child.kill();
  };
}
