import { spawnSync } from 'node:child_process';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, onTestFailed } from 'vitest';
import {
  _electron as electron,
  type ElectronApplication,
  type Locator,
  type Page,
} from 'playwright-core';

const here = dirname(fileURLToPath(import.meta.url));
export const root = join(here, '..', '..', '..', '..');

export const FIXTURE_PASSWORD = 'wrenmi-test-vault-do-not-use-for-real-data';

const mainScript = join(root, 'apps', 'desktop', 'dist', 'main.js');

export const ready =
  existsSync(join(root, 'packages', 'container', 'build', 'Release', 'wrenmi_vfs.node')) &&
  existsSync(join(root, 'node_modules', 'electron', 'path.txt')) &&
  existsSync(join(root, 'node_modules', 'electron', 'dist', readFileSync(join(root, 'node_modules', 'electron', 'path.txt'), 'utf8').trim())) &&
  existsSync(mainScript) &&
  existsSync(join(root, 'packages', 'ui', 'dist-web', 'index.html')) &&
  existsSync(join(root, 'fixtures', 'test-vault'));

export const STEP = 120_000;

export interface Session {
  readonly app: ElectronApplication;
  readonly page: Page;
  readonly workspace: string;
  readonly home: string;
  readonly container: string;
  readonly errors: string[];
  readonly mainPid: number;
  readonly diagnosis: string[];
}

export async function launch(
  options: {
    fixture?: boolean;
    executable?: string;
    ownDataHome?: boolean;
    env?: Record<string, string>;
    profile?: boolean | string;
    sandbox?: boolean;
    switches?: readonly string[];
  } = {},
): Promise<Session> {
  const scratch = join(root, 'apps', 'desktop', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  const workspace = mkdtempSync(join(scratch, 'e2e-'));
  const home = join(workspace, 'home');
  mkdirSync(home);
  const container = join(home, 'vault');
  if (options.fixture === true) cpSync(join(root, 'fixtures', 'test-vault'), container);

  const profile = options.profile === false ? [] : [`--user-data-dir=${join(workspace, typeof options.profile === 'string' ? options.profile : 'electron')}`];
  const dataHome = join(workspace, 'data');
  if (options.ownDataHome === true) mkdirSync(dataHome);
  const env = {
    ...(process.env as Record<string, string>),
    WRENMI_E2E_DIAGNOSE: '1',
    ...(options.ownDataHome === true
      ? { XDG_DATA_HOME: dataHome, ...(process.platform === 'win32' ? { APPDATA: dataHome } : {}) }
      : {}),
    ...options.env,
  };
  const switches = [...(options.sandbox === false ? ['--no-sandbox'] : []), ...(options.switches ?? [])];
  const app = await electron.launch(
    options.executable === undefined
      ? { args: [...switches, mainScript, ...profile], chromiumSandbox: true, env }
      : { executablePath: options.executable, args: [...switches, ...profile], chromiumSandbox: true, env },
  );
  const diagnosis: string[] = [];
  app.process().stderr?.on('data', (chunk: Buffer) => {
    for (const line of chunk.toString('utf8').split('\n')) if (line.startsWith('[diagnose]')) diagnosis.push(line);
  });
  const page = await app.firstWindow();
  const errors: string[] = [];
  const during = (): string => expect.getState().currentTestName ?? 'between journeys';
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`${during()}: ${message.text()} AT ${JSON.stringify(message.location())}`);
  });
  page.on('pageerror', (error) => errors.push(`${during()}: ${String(error)} STACK ${error.stack ?? ''}`));
  await page.waitForLoadState('domcontentloaded');
  await page.addLocatorHandler(
    recoveryOffer(page),
    async (offer) => {
      if (!lookingAtOffer.has(page)) await offer.getByRole('button', { name: 'Not now' }).click();
    },
    { noWaitAfter: true },
  );

  const mainPid = await app.evaluate(() => process.pid);
  const session = { app, page, workspace, home, container, errors, mainPid, diagnosis };
  if (options.fixture === true) await chooseOnOpen(session, container);
  return session;
}

export function sandboxed(pid: number): boolean {
  if (process.platform !== 'linux') return true;
  const status = readFileSync(`/proc/${String(pid)}/status`, 'utf8');
  const cmdline = readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8');
  return /^Seccomp:\s*2$/m.test(status) && /^NoNewPrivs:\s*1$/m.test(status) && !cmdline.includes('--no-sandbox');
}

export function keepScreenOnFailure(session: () => Session | undefined): void {
  onTestFailed(async ({ task }) => {
    const s = session();
    if (s === undefined) return;
    // CI keeps none of the files below, so the log is where these lines survive.
    console.error(`${task.name}: the application's last diagnose lines\n${s.diagnosis.slice(-30).join('\n')}`);
    const out = join(root, 'build', 'e2e-failures');
    mkdirSync(out, { recursive: true });
    const name = task.name.replace(/[^\w]+/g, '-').slice(0, 80);
    try {
      writeFileSync(join(out, `${name}.diagnose.log`), `${s.diagnosis.join('\n')}\n`);
      writeFileSync(join(out, `${name}.yml`), await s.page.locator('body').ariaSnapshot());
      await s.page.screenshot({ path: join(out, `${name}.png`) });
    } catch { /* ignored */ }
  });
}

export async function close(session: Session | undefined): Promise<void> {
  if (session === undefined) return;
  mkdirSync(join(root, 'build'), { recursive: true });
  appendFileSync(join(root, 'build', 'e2e-diagnose.log'), `== ${session.mainPid}\n${session.diagnosis.join('\n')}\n`);
  try {
    await session.app.close();
  } finally {
    if (running(session.mainPid)) endTree(session.mainPid);
    rmSync(session.workspace, { recursive: true, force: true });
  }
  expect(session.errors, 'the renderer logged errors during this session').toEqual([]);
}

export async function chooseOnOpen(session: Session, path: string): Promise<void> {
  await session.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [chosen as string] });
  }, path);
}

export async function chooseManyOnOpen(session: Session, paths: readonly string[]): Promise<void> {
  await session.app.evaluate(({ dialog }, chosen) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: chosen as string[] });
  }, [...paths]);
}

export async function chooseOnSave(session: Session, path: string): Promise<void> {
  await session.app.evaluate(({ dialog }, chosen) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: chosen as string });
  }, path);
}

export async function windowTitle(session: Session): Promise<string | undefined> {
  return session.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getTitle());
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export const visible = (locator: Locator, timeout = 30_000): Promise<void> =>
  locator.waitFor({ state: 'visible', timeout });

export async function until(
  check: () => Promise<boolean>,
  what: string,
  timeout = 30_000,
): Promise<void> {
  const deadline = Date.now() + timeout;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out after ${String(timeout)} ms waiting for ${what}`);
    await new Promise((settle) => setTimeout(settle, 100));
  }
}

export const gone = (locator: Locator, timeout = 30_000): Promise<void> =>
  locator.waitFor({ state: 'detached', timeout });

export const covered = (locator: Locator): Promise<boolean> =>
  locator.evaluate((node) => {
    interface Drawn {
      getBoundingClientRect(): { left: number; top: number; width: number; height: number };
      contains(other: unknown): boolean;
    }
    const element = node as unknown as Drawn;
    const { document } = globalThis as unknown as {
      document: { elementFromPoint(x: number, y: number): unknown };
    };
    const box = element.getBoundingClientRect();
    const at = [
      [0.5, 0.5],
      [0.1, 0.1],
      [0.9, 0.1],
      [0.1, 0.9],
      [0.9, 0.9],
    ];
    return at.some(([x, y]) => {
      const top = document.elementFromPoint(box.left + box.width * x!, box.top + box.height * y!);
      return top === null || !element.contains(top);
    });
  });

export async function unlock(page: Page, password: string, options: { offer?: 'decline' | 'leave' } = {}): Promise<void> {
  const choose = page.getByRole('button', { name: /^Open an existing Journal Vault/ });
  const field = page.getByRole('textbox', { name: /^Password/ });
  await choose.or(field).first().waitFor({ state: 'visible', timeout: 30_000 });
  if (await choose.isVisible()) await choose.click();
  await field.fill(password);
  if (options.offer === 'leave') lookingAtOffer.add(page);
  await page.getByRole('button', { name: 'Open', exact: true }).click();
  await visible(page.getByRole('button', { name: 'Lock', exact: true }), 60_000);
  await page.locator('[data-opening-checked]').waitFor({ state: 'attached', timeout: 30_000 });
  if (options.offer !== 'leave' && (await recoveryOffer(page).isVisible())) {
    const already = lookingAtOffer.has(page);
    lookingAtOffer.add(page);
    try {
      await recoveryOffer(page).getByRole('button', { name: 'Not now' }).click({ timeout: 5_000 }).catch(() => undefined);
      await recoveryOffer(page).waitFor({ state: 'detached' });
    } finally {
      if (!already) lookingAtOffer.delete(page);
    }
  }
}

export const recoveryOffer = (page: Page): Locator => page.getByRole('dialog', { name: 'Make recovery words?' });

const lookingAtOffer = new WeakSet<Page>();

export function lookAtOffer(page: Page): void {
  lookingAtOffer.add(page);
}

export function stopLookingAtOffer(page: Page): void {
  lookingAtOffer.delete(page);
}

export async function lock(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await visible(page.getByRole('heading', { name: 'Open your journal' }));
}

export const tree = (page: Page): Locator =>
  page.getByRole('list', { name: /^(Notebooks and entries|Entries)$/ });

export const entryRow = (page: Page, title: string): Locator =>
  tree(page).getByRole('button', { name: new RegExp(`^${escape(title)}(\\s|$)`) }).first();

export async function trashEntry(page: Page, title: string): Promise<void> {
  await entryRow(page, title).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Move to trash' }).click();
}

export const notebookRow = (page: Page, name: string): Locator =>
  tree(page).getByRole('button', { name: new RegExp(`^${escape(name)}( \\d+ entr(y|ies))?$`) });

export const END_OF_TEXT = process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End';

export const END_OF_LINE = process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End';

export const shownKey = (binding: string): string =>
  process.platform === 'darwin'
    ? binding.split('+').map((part) => ({ Mod: '⌘', Alt: '⌥', Shift: '⇧' })[part] ?? part).join('')
    : binding.replace(/\bMod\b/g, 'Ctrl');

export const MOD_INPUT: 'control' | 'meta' = process.platform === 'darwin' ? 'meta' : 'control';

export async function paste(session: Pick<Session, 'app' | 'page'>): Promise<void> {
  if (process.platform !== 'darwin') {
    await session.page.keyboard.press('Control+v');
    return;
  }
  const done = await session.app.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows().find((w) => w.isVisible() && !w.isDestroyed());
    window?.webContents.paste();
    return window !== undefined;
  });
  expect(done, 'no window to paste into').toBe(true);
}

export const titleField = (page: Page): Locator => page.getByRole('textbox', { name: 'Title', exact: true });
export const bodyField = (page: Page): Locator => page.getByRole('textbox', { name: 'Entry text', exact: true });

export const bodyText = async (page: Page): Promise<string> => (await bodyField(page).textContent()) ?? '';

export async function saved(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Save', exact: true, disabled: true }).waitFor({ state: 'visible', timeout: 30_000 });
}

export async function newNotebook(page: Page, name: string): Promise<void> {
  await page.getByRole('button', { name: 'Add New Notebook', exact: true }).click();
  await page.getByRole('textbox', { name: 'Name for the new notebook' }).fill(name);
  await page.keyboard.press('Enter');
  await visible(notebookRow(page, name));
}

export async function newEntry(
  page: Page,
  entry: { title: string; body: string; tags?: readonly string[] },
): Promise<void> {
  await page.getByRole('button', { name: 'Add New Journal Entry', exact: true }).click();
  await until(async () => (await titleField(page).inputValue()) === 'Untitled', 'a new entry');
  await titleField(page).fill(entry.title);
  await bodyField(page).click();
  await page.keyboard.type(entry.body);
  for (const tag of entry.tags ?? []) {
    await page.getByRole('textbox', { name: 'Tags', exact: true }).fill(tag);
    await page.keyboard.press('Enter');
  }
  await saved(page);
  await visible(entryRow(page, entry.title));
}

export async function openEntry(page: Page, title: string): Promise<void> {
  await entryRow(page, title).click();
  await until(async () => (await titleField(page).inputValue()) === title, `the entry "${title}"`);
}

export type Section =
  | 'Writing'
  | 'Journal Fields'
  | 'Tags'
  | 'Look & feel'
  | 'Pictures'
  | 'Password & locking'
  | 'Keys & recovery'
  | 'Privacy'
  | 'Storage'
  | 'Files'
  | 'Versions'
  | 'Trash'
  | 'Backup'
  | 'Import'
  | 'Export'
  | 'Maintenance';

export const SECTIONS: readonly Section[] = [
  'Writing',
  'Journal Fields',
  'Tags',
  'Look & feel',
  'Password & locking',
  'Keys & recovery',
  'Privacy',
  'Storage',
  'Files',
  'Pictures',
  'Versions',
  'Trash',
  'Backup',
  'Import',
  'Export',
  'Maintenance',
];

const CATEGORY: Readonly<Record<Section, string>> = {
  Writing: 'Editor',
  'Journal Fields': 'Editor',
  Tags: 'Editor',
  'Look & feel': 'Appearance',
  Pictures: 'Storage & Data',
  'Password & locking': 'Security & Privacy',
  'Keys & recovery': 'Security & Privacy',
  Privacy: 'Security & Privacy',
  Storage: 'Storage & Data',
  Files: 'Storage & Data',
  Versions: 'Storage & Data',
  Trash: 'Storage & Data',
  Backup: 'Storage & Data',
  Import: 'Storage & Data',
  Export: 'Storage & Data',
  Maintenance: 'Advanced',
};

export async function openSettings(page: Page, section: Section = 'Writing'): Promise<void> {
  const heading = page.getByRole('heading', { name: 'Settings', level: 1 });
  if (!(await heading.isVisible())) {
    await page.getByRole('button', { name: 'Settings', exact: true }).click();
    await visible(heading);
  }
  const rail = page.getByRole('navigation', { name: 'Settings sections' });
  const category = rail.getByRole('button', { name: CATEGORY[section], exact: true });
  if ((await category.getAttribute('aria-expanded')) !== 'true') await category.click();
  await rail.getByRole('button', { name: section, exact: true }).click();
  await visible(page.getByRole('region', { name: section, exact: true }).first().getByRole('heading', { name: section, level: 2 }));
}

export async function throughReview(review: Locator): Promise<void> {
  const next = review.getByRole('button', { name: /^Next/ });
  for (let step = 0; step < 3 && (await next.count()) > 0; step += 1) await next.click();
  await review.getByRole('button', { name: /^Import/ }).click();
}

export async function searchByTag(page: Page, tag: string, entry: string): Promise<Locator> {
  await openEntry(page, entry);
  await page.getByRole('list', { name: 'Tags on this entry' }).getByText(tag, { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Show entries with this tag' }).click();
  const search = page.getByRole('dialog', { name: 'Search' });
  await visible(search);
  return search;
}

export async function closeSettings(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Back to the journal' }).click();
  await gone(page.getByRole('heading', { name: 'Settings', level: 1 }));
}

export async function pick(control: Locator): Promise<void> {
  if (await control.isChecked()) return;
  await control.dispatchEvent('click');
  await until(() => control.isChecked(), 'the control to be chosen');
}

export async function confirmWithPassword(page: Page, password: string): Promise<void> {
  const dialog = page.getByRole('dialog');
  await visible(dialog);
  await dialog.getByRole('textbox', { name: /password/i }).fill(password);
  await dialog.getByRole('button').filter({ hasNotText: /^(Cancel|Show password)$/ }).last().click();
}

export async function saysNothingAboutWhichJournal(page: Page): Promise<void> {
  const forbidden = /\b(decoy|real journal|real vault|fake|dummy|primary|main journal|hidden journal)\b/i;
  const text = (await page.locator('body').textContent()) ?? '';
  expect(text.length, 'the page was empty, so this asserted nothing').toBeGreaterThan(100);
  expect(text).not.toMatch(forbidden);
  const attributes = (await page.evaluate(
    "Array.from(document.querySelectorAll('*'))" +
      ".flatMap((e) => Array.from(e.attributes).map((a) => a.name + '=' + a.value)).join(' ')",
  )) as string;
  expect(attributes).not.toMatch(forbidden);
  expect(await page.title()).not.toMatch(forbidden);
}

export async function fromMenu(page: Page, branch: string, item: string): Promise<void> {
  await page.getByRole('menuitem', { name: new RegExp(`^${escape(branch)}`) }).click();
  await page.getByRole('menu', { name: branch }).getByRole('menuitem', { name: item, exact: true }).click();
}

export function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function endTree(pid: number): void {
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else {
    try {
      process.kill(pid, 'SIGKILL');
    } catch { /* ignored */ }
  }
}

export async function killApplication(session: Session, signal: NodeJS.Signals): Promise<void> {
  process.kill(session.mainPid, signal);
  const deadline = Date.now() + 30_000;
  while (running(session.mainPid)) {
    if (Date.now() > deadline) throw new Error(`the application's main process ${String(session.mainPid)} outlived ${signal}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
