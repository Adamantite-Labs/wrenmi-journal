import { describe, expect, it } from 'vitest';

import { join } from 'node:path';

import { INSTALLED_FLAG, PORTABLE_FLAG, deviceIdFile, storageKind } from './portable.js';

const EXE = '/opt/wrenmi/wrenmi';

describe('where a launch keeps userData', () => {
  it('is a per-run temporary directory when nothing says otherwise', () => {
    expect(storageKind([EXE])).toBe('temporary');
  });

  it('does not read a translocated or extracted path as a reason to persist', () => {
    const translocated =
      '/private/var/folders/3h/x/T/AppTranslocation/0A1B/d/Wrenmi Journal.app/Contents/MacOS/Wrenmi Journal';
    const insideZip = 'C:\\Users\\a\\AppData\\Local\\Temp\\Temp1_Wrenmi-Journal.zip\\Wrenmi Journal\\Wrenmi Journal.exe';
    expect(storageKind([translocated])).toBe('temporary');
    expect(storageKind([insideZip])).toBe('temporary');
  });

  it('is the platform directory when --installed is typed', () => {
    expect(storageKind([EXE, INSTALLED_FLAG])).toBe('installed');
  });

  it('accepts --portable, which asks for what every launch already does', () => {
    expect(storageKind([EXE, PORTABLE_FLAG])).toBe('temporary');
  });

  it('resolves a contradictory command line to temporary, not installed', () => {
    expect(storageKind([EXE, INSTALLED_FLAG, PORTABLE_FLAG])).toBe('temporary');
    expect(storageKind([EXE, PORTABLE_FLAG, INSTALLED_FLAG])).toBe('temporary');
  });

  it('leaves a directory named with --user-data-dir alone', () => {
    expect(storageKind([EXE, '--user-data-dir=/home/a/work/electron'])).toBe('given');
  });

  it('lets --portable win over --user-data-dir too, as the answer that writes less', () => {
    expect(storageKind([EXE, '--user-data-dir=/home/a/work/electron', PORTABLE_FLAG])).toBe(
      'temporary',
    );
  });

  it('does not take a flag-shaped path as the flag', () => {
    expect(storageKind([EXE, '/media/stick/--installed.txt'])).toBe('temporary');
  });
});

describe('where a launch keeps the id it stamps on what it writes', () => {
  it('keeps none on an ordinary launch, so each run draws its own', () => {
    expect(deviceIdFile(storageKind([EXE]), '/tmp/wrenmi-abc123')).toBeUndefined();
    expect(deviceIdFile(storageKind([EXE, PORTABLE_FLAG]), '/tmp/wrenmi-abc123')).toBeUndefined();
  });

  it('keeps one in userData when the launch was told where its state lives', () => {
    expect(deviceIdFile(storageKind([EXE, INSTALLED_FLAG]), '/home/u/.config/wrenmi')).toBe(join('/home/u/.config/wrenmi', 'device'));
    expect(deviceIdFile(storageKind([EXE, '--user-data-dir=/x']), '/x')).toBe(join('/x', 'device'));
  });
});
