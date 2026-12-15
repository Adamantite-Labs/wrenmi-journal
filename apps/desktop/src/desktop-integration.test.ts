import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));

const FORBIDDEN: readonly { readonly api: string; readonly why: string }[] = [
  { api: 'addRecentDocument', why: 'writes the container path to the OS recent list' },
  { api: 'setAsDefaultProtocolClient', why: 'registers a scheme handler with the desktop' },
  { api: 'setUserTasks', why: 'writes a Windows jump list, which persists per user' },
  { api: 'setJumpList', why: 'the same list by the other API' },
  { api: 'setLoginItemSettings', why: 'an auto-start entry outlives the session entirely' },
  { api: 'autoUpdater', why: 'auto-update is disabled in portable mode and unbuilt anywhere' },
  { api: 'updateElectronApp', why: 'the same, by the packaged helper' },
  {
    api: 'safeStorage',
    why: 'writes a durable OS keystore record naming this application',
  },
  {
    api: 'isEncryptionAvailable',
    why: 'the call inside safeStorage that reaches OSCrypt and the keyring',
  },
  {
    api: 'setUsePlainTextEncryption',
    why: 'would turn a missing keyring into a silent success — never called, and now uncallable',
  },
];

function withoutComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/\/\/[^\n]*/g, ' ');
}

function mainProcessSources(): readonly { readonly name: string; readonly code: string }[] {
  return readdirSync(here)
    .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
    .map((name) => ({ name, code: withoutComments(readFileSync(join(here, name), 'utf8')) }));
}

function integrationsIn(code: string): readonly string[] {
  return FORBIDDEN.filter(({ api }) => new RegExp(`\\b${api}\\b`).test(code)).map((f) => f.api);
}

describe('the scanner detects (self-check)', () => {
  it('finds a planted call, so its silence below means something', () => {
    expect(integrationsIn('app.addRecentDocument(path);')).toEqual(['addRecentDocument']);
    expect(integrationsIn('autoUpdater.checkForUpdates();')).toEqual(['autoUpdater']);
  });

  it('finds one however it is written', () => {
    expect(integrationsIn('const { setAsDefaultProtocolClient } = app;')).toEqual([
      'setAsDefaultProtocolClient',
    ]);
  });

  it('finds the keystore, by the import and by the call', () => {
    expect(integrationsIn("import { safeStorage } from 'electron';")).toEqual(['safeStorage']);
    expect(integrationsIn('if (store.isEncryptionAvailable()) write(blob);')).toEqual([
      'isEncryptionAvailable',
    ]);
    expect(integrationsIn('safeStorage.setUsePlainTextEncryption(true);')).toEqual([
      'safeStorage',
      'setUsePlainTextEncryption',
    ]);
  });

  it('does not fire on a comment that merely names one', () => {
    const source = '// `app.addRecentDocument` is never called.\nconst x = 1;';
    expect(integrationsIn(withoutComments(source))).toEqual([]);
  });

  it('reads the real files rather than an empty list', () => {
    const names = mainProcessSources().map((f) => f.name);
    expect(names).toContain('main.ts');
    expect(names).toContain('portable.ts');
    expect(names.length).toBeGreaterThan(5);
  });
});

describe('desktop integration and auto-update', () => {
  it('the main process registers nothing, updates nothing, and asks no keystore', () => {
    const offenders = mainProcessSources()
      .map((file) => ({ file: file.name, found: integrationsIn(file.code) }))
      .filter((row) => row.found.length > 0);

    expect(
      offenders,
      offenders.length === 0
        ? ''
        : `The application must register nothing with the desktop. Found: ` +
            offenders.map((o) => `${o.file} → ${o.found.join(', ')}`).join('; '),
    ).toEqual([]);
  });

  const config = (): string => {
    const root = join(here, '..', '..', '..');
    return readFileSync(join(root, 'electron-builder.yml'), 'utf8').replace(/#[^\n]*/g, ' ');
  };

  it('declares no MIME association, so the desktop is given no rule for spotting a container', () => {
    expect(config()).toMatch(/MimeType:\s*''/);
  });

  it('suppresses the AppImageLauncher integration prompt', () => {
    expect(config()).toMatch(/X-AppImage-Integrate:\s*'false'/);
  });

  it('embeds no update feed', () => {
    expect(config()).toMatch(/publish:\s*null/);
  });

  it('gives the packaged application its own name, under both keys', () => {
    const text = config();
    expect(text).toMatch(/^productName:[ \t]*\S/m);
    expect(text).toMatch(/^ {2}executableName:[ \t]*\S/m);
  });

  it('builds an AppImage and claims no other target', () => {
    const text = config();
    expect(text).toMatch(/target:\s*\n\s*- AppImage/);
    expect(text).not.toMatch(/\bnsis\b|\bdmg\b|\bsquirrel\b/i);
  });
});
