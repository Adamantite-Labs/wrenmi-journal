import { execFileSync } from 'node:child_process';
import { setTimeout as wait } from 'node:timers/promises';

import { afterEach, describe, expect, it } from 'vitest';

import { closeSettings, close, FIXTURE_PASSWORD, launch, lock, openSettings, pick, ready, unlock, type Session } from './harness.js';

const asked = process.platform === 'darwin';
const IDLE_MS = 30_000;
const TICK_MS = 5_000;

interface Probe {
  readonly ticks: number[];
  readonly loads: number[];
  readonly events: [string, number][];
}

let s: Session | undefined;
afterEach(async () => {
  await close(s);
  s = undefined;
});

async function deadline(session: Session, label: string, value: string, unit: 'seconds' | 'minutes'): Promise<void> {
  await session.page.getByRole('combobox', { name: `${label}, unit` }).selectOption(unit);
  const field = session.page.getByRole('spinbutton', { name: label });
  await field.fill(value);
  await field.press('Enter');
}

async function armed(switchedAway?: number): Promise<{ session: Session; since: number }> {
  const session = await launch({ fixture: true });
  await unlock(session.page, FIXTURE_PASSWORD);
  await openSettings(session.page, 'Password & locking');
  if (switchedAway === undefined) {
    await deadline(session, 'Lock after inactivity', '30', 'seconds');
  } else {
    await deadline(session, 'Lock after inactivity', '10', 'minutes');
    await deadline(session, 'Lock after switching to another app', String(switchedAway), 'seconds');
  }
  await closeSettings(session.page);
  await session.app.evaluate(({ BrowserWindow, powerMonitor }) => {
    const probe: Probe = { ticks: [], loads: [], events: [] };
    (globalThis as { probe?: Probe }).probe = probe;
    setInterval(() => probe.ticks.push(Date.now()), 1000);
    BrowserWindow.getAllWindows()[0]?.webContents.on('did-start-loading', () => probe.loads.push(Date.now()));
    for (const name of ['lock-screen', 'unlock-screen', 'suspend', 'resume'] as const) {
      powerMonitor.on(name as 'lock-screen', () => probe.events.push([name, Date.now()]));
    }
  });
  return { session, since: Date.now() };
}

async function report(label: string, session: Session, since: number, displayOff?: [number, number], deadlineMs = IDLE_MS): Promise<number | null> {
  const probe = await session.app.evaluate(() => (globalThis as { probe?: Probe }).probe);
  const lockedAt = probe?.loads.find((t) => t >= since) ?? null;
  const ticks = probe?.ticks ?? [];
  const gaps = ticks.slice(1).map((t, i) => t - (ticks[i] ?? t));
  const inWindow = (from: number, to: number) => ticks.slice(1).filter((t, i) => (ticks[i] ?? 0) >= from && t <= to).map((t, i) => t - (ticks[i] ?? t));
  const offGaps = displayOff === undefined ? [] : inWindow(displayOff[0], displayOff[1]);
  console.log(
    `[${label}] locked ${lockedAt === null ? 'never' : `${String(Math.round((lockedAt - since) / 1000))} s`} after the clock started ` +
      `(deadline ${String(deadlineMs / 1000)} s, ticker every ${String(TICK_MS / 1000)} s); ` +
      `probe ticks ${String(ticks.length)}, longest gap ${String(Math.max(0, ...gaps))} ms` +
      (displayOff === undefined ? '' : `, longest gap in the measured span ${String(Math.max(0, ...offGaps))} ms`) +
      (displayOff === undefined ? '' : `; measured span ${String(Math.round((displayOff[0] - since) / 1000))} s to ${String(Math.round((displayOff[1] - since) / 1000))} s`) +
      `; events ${JSON.stringify(probe?.events.map(([n, t]) => [n, Math.round((t - since) / 1000)]) ?? [])}`,
  );
  return lockedAt === null ? null : lockedAt - since;
}

describe.skipIf(!asked || !ready)('the idle lock with the display off', () => {
  it('the control: with the display on, it locks at its deadline', async () => {
    const { session, since } = await armed();
    s = session;
    await wait(IDLE_MS + 30_000);
    const after = await report('display on', session, since);
    expect(after).not.toBeNull();
    expect(after!).toBeLessThan(IDLE_MS + 2 * TICK_MS + 5_000);
  }, 180_000);

  it('with the display off, it still locks at its deadline, not when the display wakes', async () => {
    const { session, since } = await armed();
    s = session;
    const off = Date.now();
    execFileSync('/usr/bin/pmset', ['displaysleepnow']);
    await wait(180_000);
    const woken = Date.now();
    execFileSync('/usr/bin/caffeinate', ['-u', '-t', '2']);
    await wait(5_000);
    const after = await report('display off', session, since, [off, woken]);
    expect(after).not.toBeNull();
    expect(after!).toBeLessThan(IDLE_MS + 2 * TICK_MS + 5_000);
  }, 300_000);

  it('hidden behind other apps, where App Nap applies, the switched-away lock keeps its deadline', async () => {
    const AWAY_MS = 60_000;
    const { session, since } = await armed(AWAY_MS / 1000);
    s = session;
    await session.app.evaluate(({ app }) => app.hide());
    const hidden = Date.now();
    await wait(AWAY_MS + 60_000);
    const after = await report('hidden', session, since, [hidden, Date.now()], AWAY_MS);
    expect(after).not.toBeNull();
    expect(after!).toBeLessThan(AWAY_MS + 2 * TICK_MS + 5_000);
  }, 300_000);

  async function hiddenInTheDark(session: Session): Promise<[number, number]> {
    await session.app.evaluate(({ app }) => app.hide());
    const off = Date.now();
    execFileSync('/usr/bin/pmset', ['displaysleepnow']);
    await wait(180_000);
    const woken = Date.now();
    execFileSync('/usr/bin/caffeinate', ['-u', '-t', '2']);
    await wait(5_000);
    return [off, woken];
  }

  it('hidden, with the display off, an open journal still locks at once', async () => {
    const AWAY_MS = 60_000;
    const { session, since } = await armed(AWAY_MS / 1000);
    s = session;
    const span = await hiddenInTheDark(session);
    const after = await report('hidden, display off', session, since, span, AWAY_MS);
    expect(after).not.toBeNull();
    expect(after!).toBeLessThan(AWAY_MS + 2 * TICK_MS + 5_000);
  }, 300_000);

  it('hidden, with the display off, a soft lock forgets the file on time', async () => {
    const FORGET_MS = 60_000;
    const { session } = await armed(600);
    s = session;
    await openSettings(session.page, 'Password & locking');
    await pick(session.page.getByRole('radio', { name: /^Remember for a limited time/ }));
    await session.page.getByRole('combobox', { name: /^Forget after/ }).selectOption('minutes');
    const forget = session.page.getByRole('spinbutton', { name: /^Forget after/ });
    await forget.fill('1');
    await forget.press('Enter');
    await closeSettings(session.page);
    await lock(session.page);
    const locked = Date.now();
    const span = await hiddenInTheDark(session);
    const probe = await session.app.evaluate(() => (globalThis as { probe?: Probe }).probe);
    const forgotAt = probe?.loads.filter((t) => t > locked + 2_000)[0] ?? null;
    console.log(
      `[soft lock, hidden, display off] forgot the file ${forgotAt === null ? 'never' : `${String(Math.round((forgotAt - locked) / 1000))} s`} ` +
        `after the lock (deadline ${String(FORGET_MS / 1000)} s); display off ${String(Math.round((span[0] - locked) / 1000))} s to ${String(Math.round((span[1] - locked) / 1000))} s; ` +
        `events ${JSON.stringify(probe?.events.map(([n, t]) => [n, Math.round((t - locked) / 1000)]) ?? [])}`,
    );
    expect(forgotAt).not.toBeNull();
    expect(forgotAt! - locked).toBeLessThan(FORGET_MS + 15_000);
  }, 360_000);
});
