import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  FIXTURE_PASSWORD,
  STEP,
  bodyText,
  close,
  keepScreenOnFailure,
  launch,
  lock,
  newEntry,
  newNotebook,
  openEntry,
  running,
  root,
  unlock,
  type Session,
} from './e2e/harness.js';

const out = join(root, 'build', 'package-check');
const mac = process.platform === 'darwin';
const win = process.platform === 'win32';
const linux = process.platform === 'linux';
const linuxFolder = process.arch === 'arm64' ? 'linux-arm64-unpacked' : 'linux-unpacked';
const names = JSON.parse(
  execFileSync(process.execPath, [join(root, 'scripts', 'package-names.mjs')], { encoding: 'utf8' }),
) as { productName: string; windowsProgram: string; macApp: string; macBinary: string; linuxBinary: string };
const bundle = join(out, 'mac-universal', names.macApp);
const folder = join(out, 'win-unpacked');
const program = join(folder, 'app', names.windowsProgram);
const binary = mac
  ? join(bundle, 'Contents', 'MacOS', names.macBinary)
  : win
    ? join(folder, names.windowsProgram)
    : join(out, linuxFolder, names.linuxBinary);
const resources = mac
  ? join(bundle, 'Contents', 'Resources')
  : win
    ? join(folder, 'app', 'resources')
    : join(out, linuxFolder, 'resources');
const built = existsSync(binary);
const suffix = mac ? '-universal-mac.zip' : win ? '-win.zip' : '.AppImage';

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : entry.isFile() ? [path] : [];
  });
}

let s: Session | undefined;

describe.skipIf(!built)('the packaged application', () => {
  beforeAll(async () => {
    s = await launch({ fixture: true, executable: binary, profile: 'wrenmi-journal' });
  }, STEP);
  afterAll(() => close(s));
  beforeEach(() => keepScreenOnFailure(() => s));

  it(mac ? 'produced the universal ZIP' : win ? 'produced the ZIP' : 'produced an AppImage', () => {
    const image = readdirSync(out).find((name) => name.endsWith(suffix));
    expect(image, `no ${suffix} in build/package-check`).toBeDefined();
    expect(statSync(join(out, image!)).size).toBeGreaterThan(50 * 1024 * 1024);
  });

  it('carries its licence, the notices, and Electron’s', () => {
    const own = readdirSync(join(resources, 'licences'));
    expect(own).toEqual(expect.arrayContaining(['LICENSE.txt', 'LICENSE-EXCEPTION.txt', 'THIRD-PARTY-NOTICES.txt']));
    const beside = mac ? own : readdirSync(join(resources, '..'));
    expect(beside).toEqual(expect.arrayContaining(['LICENSE.electron.txt', 'LICENSES.chromium.html']));
  });

  it.runIf(mac)('is universal: every Mach-O file holds arm64 and x86_64', () => {
    const single = walk(bundle).flatMap((file) => {
      const result = spawnSync('lipo', ['-archs', file], { encoding: 'utf8' });
      if (result.status !== 0) return [];
      const arches = result.stdout.trim().split(/\s+/).sort().join(' ');
      return arches === 'arm64 x86_64' ? [] : [`${arches}: ${file.slice(bundle.length)}`];
    });
    expect(single).toEqual([]);
  });

  it.runIf(mac)('is ad-hoc signed, validly, and names no team', () => {
    expect(spawnSync('codesign', ['--verify', '--deep', '--strict', bundle], { encoding: 'utf8' }).stderr).toBe('');
    const details = spawnSync('codesign', ['-dv', bundle], { encoding: 'utf8' }).stderr;
    expect(details).toContain('Signature=adhoc');
    expect(details).toContain('TeamIdentifier=not set');
    expect(details).not.toMatch(/Authority=/);
  });

  it.runIf(win)('is one program and one folder, in the folder and in the ZIP', () => {
    const want = [names.windowsProgram, 'app'].sort();
    expect(readdirSync(folder).sort()).toEqual(want);
    const zip = join(out, readdirSync(out).find((name) => name.endsWith(suffix))!);
    const tar = join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'tar.exe');
    const entries = execFileSync(tar, ['-tf', zip], { encoding: 'utf8' }).split(/\r?\n/).filter(Boolean);
    expect([...new Set(entries.map((entry) => entry.split(/[/\\]/)[0]!))].sort()).toEqual(want);
    expect(existsSync(program)).toBe(true);
  });

  it.runIf(win)('has the key launcher beside the program it starts, naming that program', () => {
    const launcher = join(folder, 'app', `${names.productName} Security Key.exe`);
    expect(existsSync(launcher)).toBe(true);
    expect(readFileSync(launcher).includes(Buffer.from(names.windowsProgram, 'utf16le'))).toBe(true);
    expect(readdirSync(join(folder, 'app')).filter((name) => name.includes('key-access'))).toEqual([]);
    const details = (file: string): unknown =>
      JSON.parse(
        execFileSync(
          'powershell',
          ['-NoProfile', '-Command', '(Get-Item -LiteralPath $env:WJ_FILE).VersionInfo | Select-Object FileDescription, ProductName, CompanyName | ConvertTo-Json'],
          { encoding: 'utf8', env: { ...process.env, WJ_FILE: file } },
        ),
      );
    expect(details(launcher)).toMatchObject({ FileDescription: `${names.productName} Security Key`, ProductName: names.productName });
    expect((details(program) as { CompanyName: string | null }).CompanyName ?? '').toBe('');
  });

  it.runIf(win)('drives the real program in app\\, started by the starter', async () => {
    const started = await s!.app.evaluate(() => process.execPath);
    expect(started.toLowerCase()).toBe(program.toLowerCase());
  });

  it.runIf(linux)('ships add-ons that load on glibc 2.28', () => {
    const release = join(resources, 'app.asar.unpacked', 'node_modules', '@wrenmi', 'container', 'build', 'Release');
    const addons = readdirSync(release).map((name) => join(release, name));
    expect(addons).toHaveLength(3);
    const floor = spawnSync(process.execPath, [join(root, 'scripts', 'verify-glibc-floor.mjs'), ...addons], { encoding: 'utf8' });
    expect(floor.stderr).toBe('');
    expect(floor.status).toBe(0);
  });

  it.runIf(linux)('is an AppImage that needs no libfuse.so.2, and whose desktop entry keeps the sandbox', () => {
    const image = join(out, readdirSync(out).find((name) => name.endsWith(suffix))!);
    expect(readFileSync(image).subarray(0, 1024 * 1024).includes('libfuse.so.2')).toBe(false);
    const dir = mkdtempSync(join(out, 'extract-'));
    try {
      execFileSync(image, ['--appimage-extract', '*.desktop'], { cwd: dir });
      const inside = join(dir, 'squashfs-root');
      const entry = readFileSync(join(inside, readdirSync(inside).find((name) => name.endsWith('.desktop'))!), 'utf8');
      expect(entry).toMatch(/^Exec=AppRun %U$/m);
      expect(entry).toMatch(/^X-AppImage-Integrate=false$/m);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("has Electron's switches set: only app.asar is loaded, checked, and NODE_OPTIONS is ignored", () => {
    const fuses = execFileSync(
      process.execPath,
      [join(root, 'node_modules', '@electron', 'fuses', 'dist', 'bin.js'), 'read', '--app', mac ? bundle : win ? program : binary],
      { encoding: 'utf8' },
    );
    expect(fuses).toMatch(/OnlyLoadAppFromAsar is Enabled/);
    expect(fuses).toMatch(/EnableEmbeddedAsarIntegrityValidation is Enabled/);
    expect(fuses).toMatch(/EnableNodeOptionsEnvironmentVariable is Disabled/);
    if (linux) expect(fuses).toMatch(/RunAsNode is Disabled/);
  });

  it('carries the key addon and not its test build, which has a software key in it', () => {
    const release = join(
      resources, 'app.asar.unpacked',
      'node_modules', '@wrenmi', 'container', 'build', 'Release',
    );
    const addons = readdirSync(release);
    expect(addons).toContain('wrenmi_fido2.node');
    expect(addons.filter((name) => name.includes('_test'))).toEqual([]);
  });

  it('carries no test, and nothing that names the computer it was built on', () => {
    const asar = readFileSync(join(resources, 'app.asar'));
    type Dir = { files?: Record<string, Dir> };
    const header = JSON.parse(asar.subarray(16, 16 + asar.readUInt32LE(12)).toString('utf8')) as Dir;
    const paths = (dir: Dir, at = ''): string[] =>
      Object.entries(dir.files ?? {}).flatMap(([name, inner]) =>
        inner.files === undefined ? [`${at}/${name}`] : paths(inner, `${at}/${name}`),
      );
    const ours = paths(header).filter((path) => !path.startsWith('/node_modules/') || path.startsWith('/node_modules/@wrenmi/'));
    expect(ours.length).toBeGreaterThan(100);
    expect(ours.filter((path) => /\.(test|testing|harness|tape)\.|\.map$|\/(e2e|catalogue)\/|\/container\/dist\/cli\./.test(path))).toEqual([]);
    const home = homedir();
    const names = [home, home.replace(/\\/g, '/'), home.replace(/[\\/:]+/g, '-')];
    const named = (bytes: Buffer): boolean => names.some((name) => bytes.includes(name));
    expect(named(asar)).toBe(false);
    if (linux) expect(walk(join(resources, 'app.asar.unpacked')).filter((file) => named(readFileSync(file)))).toEqual([]);
  });

  it('carries only what the sources compile to today, nothing left from a file since deleted', () => {
    const asar = readFileSync(join(resources, 'app.asar'));
    type Dir = { files?: Record<string, Dir> };
    const header = JSON.parse(asar.subarray(16, 16 + asar.readUInt32LE(12)).toString('utf8')) as Dir;
    const paths = (dir: Dir, at = ''): string[] =>
      Object.entries(dir.files ?? {}).flatMap(([name, inner]) =>
        inner.files === undefined ? [`${at}/${name}`] : paths(inner, `${at}/${name}`),
      );
    const sourceOf = (path: string): string | null => {
      const packaged = /^\/node_modules\/@wrenmi\/([^/]+)\/dist\/(.+?)(\.d\.ts|\.js)$/.exec(path);
      if (packaged !== null) return join(root, 'packages', packaged[1]!, 'src', packaged[2]!);
      const desktop = /^\/apps\/desktop\/dist\/(?!pdf-viewer\/)(.+?)(\.d\.ts|\.js|\.cjs)$/.exec(path);
      if (desktop !== null) return join(root, 'apps', 'desktop', 'src', desktop[1]!);
      return null;
    };
    const compiled = paths(header).flatMap((path) => {
      const source = sourceOf(path);
      return source === null ? [] : [{ path, source }];
    });
    expect(compiled.length).toBeGreaterThan(300);
    expect(compiled.filter(({ source }) => !existsSync(`${source}.ts`) && !existsSync(`${source}.tsx`)).map(({ path }) => path)).toEqual([]);
  });

  it('carries every package the main process loads', () => {
    const asar = readFileSync(join(resources, 'app.asar'));
    type Dir = { files?: Record<string, Dir> };
    const header = JSON.parse(asar.subarray(16, 16 + asar.readUInt32LE(12)).toString('utf8')) as Dir;
    const has = (name: string): boolean =>
      ['node_modules', ...name.split('/')].reduce<Dir | undefined>((dir, part) => dir?.files?.[part], header)?.files?.[
        'package.json'
      ] !== undefined;
    const closure = JSON.parse(
      execFileSync(process.execPath, [join(root, 'scripts', 'verify-package-closure.mjs'), '--json'], { encoding: 'utf8' }),
    ) as { workspaces: string[]; external: string[] };
    const wanted = [...closure.workspaces.filter((name) => name !== '@wrenmi/desktop'), ...closure.external];
    expect(wanted.filter((name) => !has(name))).toEqual([]);
  });

  it('opens a journal, writes to it, and reads it back after a lock', async () => {
    const page = s!.page;
    await unlock(page, FIXTURE_PASSWORD);
    await newNotebook(page, 'Packaged');
    await newEntry(page, { title: 'Written in the package', body: 'The addon came along.' });
    await lock(page);
    await unlock(page, FIXTURE_PASSWORD);
    await openEntry(page, 'Written in the package');
    expect(await bodyText(page)).toContain('The addon came along.');
  }, STEP);

  it('removes its data folder for good when its traces are removed', async () => {
    const data = await s!.app.evaluate(({ app }) => app.getPath('userData'));
    expect(existsSync(data)).toBe(true);
    const { mainPid, workspace } = s!;
    await s!.page
      .evaluate(() => (globalThis as unknown as { wrenmi: { leave(request: object): Promise<unknown> } }).wrenmi.leave({ action: 'remove', paths: [] }))
      .catch(() => undefined);
    await expect.poll(() => running(mainPid), { timeout: 30_000 }).toBe(false);
    // On Windows a separate process removes it, once the application has gone.
    if (win) await expect.poll(() => existsSync(data), { timeout: 30_000 }).toBe(false);
    expect(existsSync(data) ? readdirSync(data) : []).toEqual([]);
    expect(existsSync(data)).toBe(false);
    s = undefined;
    rmSync(workspace, { recursive: true, force: true });
  }, STEP);
});
