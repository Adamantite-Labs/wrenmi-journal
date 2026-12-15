import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { TIED_TO_PARENT, saysLocked, spawnTied, watchScreenLock, type Monitor, type Spawn } from './screen-lock.js';

describe('the screen lock on Linux', () => {
  it('reads a lock from logind and from the screensaver, and nothing else', () => {
    expect(saysLocked('/org/freedesktop/login1/session/_32: org.freedesktop.login1.Session.Lock ()')).toBe(true);
    expect(
      saysLocked("/org/freedesktop/login1/session/_32: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', {'LockedHint': <true>}, @as [])"),
    ).toBe(true);
    expect(saysLocked('/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (true,)')).toBe(true);
    expect(saysLocked('/ScreenSaver: org.freedesktop.ScreenSaver.ActiveChanged (true,)')).toBe(true);

    expect(
      saysLocked("/org/freedesktop/login1/session/_32: org.freedesktop.DBus.Properties.PropertiesChanged ('org.freedesktop.login1.Session', {'LockedHint': <false>}, @as [])"),
    ).toBe(false);
    expect(saysLocked('/org/gnome/ScreenSaver: org.gnome.ScreenSaver.ActiveChanged (false,)')).toBe(false);
    expect(saysLocked('/org/freedesktop/login1/session/_32: org.freedesktop.login1.Session.Unlock ()')).toBe(false);
    expect(saysLocked('The name org.freedesktop.login1 is owned by :1.14')).toBe(false);
  });

  it('watches every source, hears a line split across reads, and stops them all', () => {
    const started: { args: readonly string[]; out: PassThrough; killed: boolean }[] = [];
    const spawn: Spawn = (command, args) => {
      expect(command).toBe('gdbus');
      const out = new PassThrough();
      const child = Object.assign(new EventEmitter(), {
        stdout: out,
        kill: () => {
          one.killed = true;
          return true;
        },
      });
      const one = { args, out, killed: false };
      started.push(one);
      return child as unknown as Monitor;
    };
    let locks = 0;
    const stop = watchScreenLock(() => (locks += 1), spawn);
    expect(started.map((one) => one.args.join(' '))).toEqual([
      'monitor --system --dest org.freedesktop.login1',
      'monitor --session --dest org.gnome.ScreenSaver',
      'monitor --session --dest org.freedesktop.ScreenSaver',
    ]);

    started[1]!.out.write('/org/gnome/ScreenSaver: org.gnome.ScreenSaver.Active');
    expect(locks).toBe(0);
    started[1]!.out.write('Changed (true,)\n');
    expect(locks).toBe(1);
    started[0]!.out.write('/org/freedesktop/login1/session/_32: org.freedesktop.login1.Session.Unlock ()\n');
    expect(locks).toBe(1);

    stop();
    expect(started.every((one) => one.killed)).toBe(true);
  });

  it('leaves out a source that cannot start, and a monitor that fails later', () => {
    let tries = 0;
    const spawn: Spawn = () => {
      tries += 1;
      if (tries === 1) throw new Error('ENOENT');
      const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), kill: () => true });
      return child as unknown as Monitor;
    };
    const stop = watchScreenLock(() => undefined, spawn);
    expect(tries).toBe(3);
    stop();
  });
});

describe.skipIf(process.platform === 'win32')('a monitor ends with the application', () => {
  const running = (marker: string): boolean =>
    spawnSync('pgrep', ['-f', `^sleep ${marker}$`], { encoding: 'utf8' }).stdout.trim() !== '';
  const gone = async (marker: string): Promise<boolean> => {
    for (let i = 0; i < 50; i += 1) {
      if (!running(marker)) return true;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return false;
  };
  const started = async (marker: string): Promise<void> => {
    for (let i = 0; i < 50 && !running(marker); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(running(marker)).toBe(true);
  };

  it('stops when told to', async () => {
    const marker = `${String(process.pid)}1.5`;
    const monitor = spawnTied('sleep', [marker]);
    await started(marker);
    monitor.kill();
    expect(await gone(marker)).toBe(true);
  });

  it('stops when the process that started it is killed', async () => {
    const marker = `${String(process.pid)}2.5`;
    const parent = spawn(
      process.execPath,
      ['-e', `require('node:child_process').spawn('sh', ['-c', ${JSON.stringify(TIED_TO_PARENT)}, 'sh', 'sleep', '${marker}'], { stdio: ['pipe', 'ignore', 'ignore'] }); setInterval(() => {}, 1000);`],
      { stdio: 'ignore' },
    );
    await started(marker);
    parent.kill('SIGKILL');
    expect(await gone(marker)).toBe(true);
  });

  it('stops on a Ctrl+C or a closed terminal, which reach every process the application started', async () => {
    for (const [n, signal] of [['3', 'SIGINT'], ['4', 'SIGHUP']] as const) {
      const marker = `${String(process.pid)}${n}.5`;
      const parent = spawn(
        process.execPath,
        ['-e', `require('node:child_process').spawn('sh', ['-c', ${JSON.stringify(TIED_TO_PARENT)}, 'sh', 'sleep', '${marker}'], { stdio: ['pipe', 'ignore', 'ignore'] }); setInterval(() => {}, 1000);`],
        { stdio: 'ignore', detached: true },
      );
      await started(marker);
      process.kill(-parent.pid!, signal);
      expect(await gone(marker), signal).toBe(true);
    }
  });
});

