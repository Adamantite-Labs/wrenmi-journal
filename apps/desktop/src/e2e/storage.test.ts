import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import {
  FIXTURE_PASSWORD,
  STEP,
  close,
  keepScreenOnFailure,
  killApplication,
  launch,
  newEntry,
  newNotebook,
  notebookRow,
  ready,
  root,
  unlock,
  type Session,
} from './harness.js';

let s: Session | undefined;

async function launchToDoor(): Promise<{ session: Session; userData: string }> {
  const session = await launch({ profile: false });
  await session.page.getByRole('button', { name: /^Start a new journal/ }).waitFor({ timeout: 30_000 });
  const userData = await session.app.evaluate(({ app }) => app.getPath('userData'));
  return { session, userData };
}

async function endBySignal(session: Session, signal: NodeJS.Signals): Promise<void> {
  await killApplication(session, signal);
  rmSync(session.workspace, { recursive: true, force: true });
}

describe.skipIf(!ready)('where a launch keeps its own files', () => {
  afterAll(async () => {
    await close(s);
  });

  it(
    'opens on the door, keeps userData for this run only, and removes it at exit',
    async () => {
      keepScreenOnFailure(() => s);
      s = await launch({ profile: false });

      await s.page.getByRole('button', { name: /^Start a new journal/ }).waitFor({ timeout: 30_000 });
      expect(await s.page.getByText(/removable media/i).count()).toBe(0);

      const [userData, temp] = await s.app.evaluate(({ app }) => [app.getPath('userData'), app.getPath('temp')]);
      expect(basename(userData)).toMatch(/^wrenmi-/);
      expect(realpathSync(userData).startsWith(realpathSync(temp))).toBe(true);
      if (process.platform !== 'win32') {
        expect(statSync(userData).mode & 0o777).toBe(0o700);
      }

      await close(s);
      s = undefined;
      await expect
        .poll(() => existsSync(userData), { message: `${userData} should be gone once the application quit`, timeout: 20_000 })
        .toBe(false);
    },
    STEP,
  );

  it(
    'leaves its directory when killed, and the next launch removes it',
    async () => {
      keepScreenOnFailure(() => s);
      const first = await launchToDoor();
      s = first.session;
      await endBySignal(first.session, 'SIGKILL');
      s = undefined;
      expect(existsSync(first.userData), 'a killed run cannot remove its own directory').toBe(true);

      const second = await launchToDoor();
      s = second.session;
      expect(second.userData).not.toBe(first.userData);
      await expect
        .poll(() => existsSync(first.userData), { message: `${first.userData} should be swept by the next launch`, timeout: 20_000 })
        .toBe(false);
      expect(existsSync(second.userData)).toBe(true);

      await close(s);
      s = undefined;
      await expect.poll(() => existsSync(second.userData), { timeout: 20_000 }).toBe(false);
    },
    STEP,
  );

  it.skipIf(process.platform === 'win32')(
    'takes the ordinary quit on SIGTERM, which is what a logout or shutdown sends',
    async () => {
      keepScreenOnFailure(() => s);
      const run = await launchToDoor();
      s = run.session;
      await endBySignal(run.session, 'SIGTERM');
      s = undefined;
      expect(existsSync(run.userData), `${run.userData} should be gone after SIGTERM`).toBe(false);
    },
    STEP,
  );
});

// Where no desktop is named, Chromium on Linux takes its proxy from these.
const proxyFromEnvironment = (values: Record<string, string>): Record<string, string> =>
  process.platform === 'linux'
    ? {
        XDG_CURRENT_DESKTOP: 'none',
        DESKTOP_SESSION: 'none',
        ...values,
      }
    : {};

// An empty auto_proxy asks for a proxy to be searched for.
const SEARCHES = proxyFromEnvironment({ auto_proxy: '' });
const SYSTEM_PROXY = '127.0.0.1:18080';

const reachesOut = (events: readonly string[]): string[] =>
  events.filter((event) =>
    /^(HOST_RESOLVER|DNS_TRANSACTION|WPAD|PAC_FILE_DECIDER|TCP_CONNECT|UDP_CONNECT)|wpad|\.bdic/i.test(event),
  );

async function networkLog(
  switchOn: (session: Session) => Promise<void>,
  options: { env?: Record<string, string>; fixture?: boolean } = {},
): Promise<string[]> {
  const scratch = join(root, 'apps', 'desktop', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  const folder = mkdtempSync(join(scratch, 'net-log-'));
  const log = join(folder, 'net.json');
  try {
    // A repository name that is refused before anything is asked of GitHub.
    const session = await launch({
      fixture: options.fixture === true,
      switches: [`--log-net-log=${log}`],
      env: { WRENMI_TEST_RELEASES: 'not a repository', ...options.env },
    });
    try {
      await session.page.getByRole('button', { name: /^Start a new journal/ }).waitFor({ timeout: 30_000 });
      await switchOn(session);
    } finally {
      await close(session);
    }
    const { constants, events } = JSON.parse(readFileSync(log, 'utf8')) as {
      constants: { logEventTypes: Record<string, number> };
      events: { type: number; params?: unknown }[];
    };
    const named = new Map(Object.entries(constants.logEventTypes).map(([name, type]) => [type, name]));
    expect(events.length, 'the log holds what Chromium did').toBeGreaterThan(0);
    return events.map((event) => `${named.get(event.type) ?? '?'} ${JSON.stringify(event.params ?? {})}`);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

describe.skipIf(!ready || process.platform === 'darwin')('the network, before and after it is asked for', () => {
  it(
    'is not touched by an application left alone, not even to look for a proxy',
    async () => {
      const events = await networkLog(() => new Promise((settle) => setTimeout(settle, 12_000)), { env: SEARCHES });
      expect(reachesOut(events)).toEqual([]);
    },
    STEP,
  );

  it(
    'is not touched by opening a journal and writing in it, not even for a spelling dictionary',
    async () => {
      const events = await networkLog(
        async (session) => {
          await unlock(session.page, FIXTURE_PASSWORD);
          await newNotebook(session.page, 'Offline');
          await notebookRow(session.page, 'Offline').click();
          await newEntry(session.page, { title: 'Offline', body: 'A wrod spelled wrong.' });
          await new Promise((settle) => setTimeout(settle, 5_000));
        },
        { env: SEARCHES, fixture: true },
      );
      expect(reachesOut(events)).toEqual([]);
    },
    STEP,
  );

  it(
    "goes through the system's proxy once a person asks for something",
    async () => {
      let proxy = '';
      const events = await networkLog(
        async (session) => {
          await session.page.getByRole('button', { name: 'Check for updates' }).click();
          await session.page.getByText('Could not check.').waitFor({ timeout: 30_000 });
          proxy = await session.app.evaluate(({ session: sessions }) =>
            sessions.fromPartition('wrenmi-updates', { cache: false }).resolveProxy('https://api.github.com/'),
          );
        },
        { env: proxyFromEnvironment({ https_proxy: `http://${SYSTEM_PROXY}` }) },
      );
      if (process.platform === 'linux') expect(proxy).toBe(`PROXY ${SYSTEM_PROXY}`);
      else expect(events.filter((event) => event.startsWith('PROXY_CONFIG_CHANGED') && event.includes('"from_system":true'))).not.toEqual([]);
    },
    STEP,
  );
});
