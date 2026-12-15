import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { fromUtf8, utf8 } from '@wrenmi/core';

import { writeZip } from './zip.js';
import { LockedZipError, NotAZipError, WrongZipPassphraseError, readZip } from './zip-read.js';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'zip-read-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

function have(tool: string, probe: string): boolean {
  try {
    execFileSync(tool, [probe], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}
const haveZipTool = (): boolean => have('zip', '-v');
const have7z = (): boolean => have('7z', 'i');

const files = [
  { path: 'journal.json', bytes: utf8('{"format":"wrenmi-export"}') },
  { path: 'attachments/0011.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) },
  { path: 'entries/long.md', bytes: utf8('the same sentence over and over. '.repeat(80)) },
];

describe('the zip reader', () => {
  it('round-trips what this repository wrote', () => {
    const back = readZip(writeZip(files));
    expect(back).toHaveLength(files.length);
    for (const original of files) {
      const found = back.find((f) => f.path === original.path);
      expect(found?.bytes, original.path).toEqual(original.bytes);
    }
  });

  it('reads an empty zip as no members', () => {
    expect(readZip(writeZip([]))).toEqual([]);
  });

  it.skipIf(!haveZipTool())('reads a zip this repository did not write', () => {
    const dir = join(workspace, 'src');
    mkdirSync(join(dir, 'entries'), { recursive: true });
    writeFileSync(join(dir, 'journal.json'), '{"format":"wrenmi-export"}');
    writeFileSync(join(dir, 'entries', 'a.md'), 'it rained '.repeat(200));
    const at = join(workspace, 'foreign.zip');
    execFileSync('zip', ['-r', '-q', at, '.'], { cwd: dir });

    const back = readZip(new Uint8Array(readFileSync(at)));
    const journal = back.find((f) => f.path === 'journal.json');
    expect(fromUtf8(journal!.bytes)).toBe('{"format":"wrenmi-export"}');
    const entry = back.find((f) => f.path === 'entries/a.md');
    expect(fromUtf8(entry!.bytes)).toBe('it rained '.repeat(200));
  });

  it('opens a locked zip when the passphrase is given', () => {
    const passphrase = 'ritual sponsor mango velvet tribe olive';
    const locked = writeZip(files, {
      passphrase,
      randomBytes: (n: number) => new Uint8Array(n).fill(4),
    });
    const back = readZip(locked, passphrase);
    expect(back).toHaveLength(files.length);
    for (const original of files) {
      expect(back.find((f) => f.path === original.path)?.bytes, original.path).toEqual(
        original.bytes,
      );
    }
  });

  it('refuses a wrong passphrase rather than returning rubbish', () => {
    const locked = writeZip(files, {
      passphrase: 'ritual sponsor mango velvet tribe olive',
      randomBytes: (n: number) => new Uint8Array(n).fill(4),
    });
    expect(() => readZip(locked, 'not the passphrase')).toThrow(WrongZipPassphraseError);
  });

  it.skipIf(!have7z())('opens one 7-Zip locked, which this repository did not write', () => {
    const dir = join(workspace, 'src7zopen');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'journal.json'), '{"format":"wrenmi-export"}');
    const at = join(workspace, 'foreign-locked.zip');
    execFileSync(
      '7z',
      ['a', '-tzip', '-psecret', '-mem=AES256', at, join(dir, 'journal.json')],
      { stdio: 'ignore' },
    );

    const back = readZip(new Uint8Array(readFileSync(at)), 'secret');
    expect(fromUtf8(back[0]!.bytes)).toBe('{"format":"wrenmi-export"}');
  });

  it('says a locked zip is locked rather than damaged, when no passphrase is given', () => {
    const locked = writeZip(files, {
      passphrase: 'ritual sponsor mango velvet tribe olive',
      randomBytes: (n: number) => new Uint8Array(n).fill(4),
    });
    expect(() => readZip(locked)).toThrow(LockedZipError);
  });

  it.skipIf(!have7z())('says so for a zip locked by another tool too', () => {
    const dir = join(workspace, 'src7z');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'journal.json'), '{}');
    const at = join(workspace, 'locked7z.zip');
    execFileSync('7z', ['a', '-tzip', '-psecret', '-mem=AES256', at, join(dir, 'journal.json')], {
      stdio: 'ignore',
    });
    expect(() => readZip(new Uint8Array(readFileSync(at)))).toThrow(LockedZipError);
  });

  it('refuses what is not a zip', () => {
    expect(() => readZip(utf8('just some text'))).toThrow(NotAZipError);
    expect(() => readZip(new Uint8Array(4))).toThrow(NotAZipError);
  });

  it('refuses a truncated zip rather than returning what it managed', () => {
    const whole = writeZip(files);
    const cut = new Uint8Array(whole.length);
    cut.set(whole);
    cut.fill(0, 40, 120);
    expect(() => readZip(cut)).toThrow();
  });
});
