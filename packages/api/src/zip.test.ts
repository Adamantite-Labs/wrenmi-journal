import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { utf8 } from '@wrenmi/core';

import { writeZip } from './zip.js';

function have7z(): boolean {
  try {
    execFileSync('7z', ['i'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const fakeRandom = (length: number): Uint8Array =>
  new Uint8Array(Array.from({ length }, (_unused, i) => (i * 31 + 7) % 256));

const PASSPHRASE = 'ritual sponsor mango velvet tribe olive';

const here = dirname(fileURLToPath(import.meta.url));
const scratch = join(here, '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'zip-'));

afterAll(() => rmSync(workspace, { recursive: true, force: true }));

function haveUnzip(): boolean {
  try {
    execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const files = [
  { path: 'entries/a-day.md', bytes: utf8('---\ntitle: "A day"\n---\n\nIt rained.\n') },
  { path: 'attachments/0011.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3]) },
  { path: 'entries/empty.md', bytes: new Uint8Array(0) },
];

describe('the zip writer', () => {
  it('starts with a local file header', () => {
    const zip = writeZip(files);
    expect([...zip.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x03, 0x04]);
  });

  it('is empty-but-valid for no files', () => {
    const zip = writeZip([]);
    expect([...zip.subarray(0, 4)]).toEqual([0x50, 0x4b, 0x05, 0x06]);
    expect(zip).toHaveLength(22);
  });

  it.skipIf(!haveUnzip())('passes unzip -t, which did not write it', () => {
    const at = join(workspace, 'ok.zip');
    writeFileSync(at, writeZip(files));
    const report = execFileSync('unzip', ['-t', at], { encoding: 'utf8' });
    expect(report).toContain('No errors detected');
  });

  it.skipIf(!haveUnzip())('round-trips every byte through a real extractor', () => {
    const at = join(workspace, 'roundtrip.zip');
    const out = join(workspace, 'out');
    writeFileSync(at, writeZip(files));
    mkdirSync(out, { recursive: true });
    execFileSync('unzip', ['-q', '-o', at, '-d', out]);

    for (const file of files) {
      const got = new Uint8Array(readFileSync(join(out, file.path)));
      expect(got).toEqual(file.bytes);
    }
  });

  it.skipIf(!haveUnzip())('stamps the DOS epoch rather than the time of export', () => {
    const at = join(workspace, 'dated.zip');
    writeFileSync(at, writeZip(files));
    const listing = execFileSync('zipinfo', ['-l', at], { encoding: 'utf8' });
    const dates = listing.match(/\d{2}-[A-Z][a-z]{2}-\d{2}/g) ?? [];
    expect(dates.length).toBeGreaterThan(0);
    expect([...new Set(dates)]).toEqual(['80-Jan-01']);
  });

  it.skipIf(!haveUnzip())('stamps a document with its entry’s own time, and everything else with the epoch', () => {
    const written = Date.UTC(2023, 4, 17, 9, 30, 0);
    const at = join(workspace, 'entry-dated.zip');
    writeFileSync(at, writeZip([{ path: 'Letter.pdf', bytes: utf8('%PDF'), entryTime: written }, files[1]!]));
    const out = join(workspace, 'entry-dated');
    mkdirSync(out, { recursive: true });
    execFileSync('unzip', ['-q', '-o', at, '-d', out]);
    expect(statSync(join(out, 'Letter.pdf')).mtimeMs).toBe(written);
    expect(statSync(join(out, 'attachments', '0011.jpg')).mtime.getFullYear()).toBe(1980);
    expect(execFileSync('unzip', ['-t', at], { encoding: 'utf8' })).toContain('No errors detected');
  });

  it('keeps an entry’s time in a locked ZIP too, beside the AE-2 field', () => {
    const written = Date.UTC(2023, 4, 17, 9, 30, 0);
    const zip = Buffer.from(writeZip([{ path: 'Letter.pdf', bytes: utf8('%PDF'), entryTime: written }], { passphrase: PASSPHRASE, randomBytes: fakeRandom }));
    const extraAt = 30 + 'Letter.pdf'.length;
    expect(zip.readUInt16LE(28)).toBe(20);
    expect(zip.readUInt16LE(extraAt)).toBe(0x9901);
    expect(zip.readUInt16LE(extraAt + 11)).toBe(0x5455);
    expect(zip.readUInt32LE(extraAt + 11 + 5)).toBe(written / 1000);
  });

  it('produces the same bytes for the same input', () => {
    expect(writeZip(files)).toEqual(writeZip(files));
  });

  it('stores rather than deflates when deflating would grow a member', () => {
    const noise = new Uint8Array(512);
    for (let i = 0; i < noise.length; i++) noise[i] = (i * 167 + 13) % 256;
    const zip = writeZip([{ path: 'a.bin', bytes: noise }]);
    expect(zip.length).toBeLessThan(noise.length + 200);
  });
});

describe('the AE-2 lock', () => {
  it('names method 99 and carries the AE extra field', () => {
    const zip = writeZip(files, { passphrase: PASSPHRASE, randomBytes: fakeRandom });
    const view = Buffer.from(zip);
    expect(view.readUInt16LE(8)).toBe(99);
    expect(view.readUInt16LE(6) & 1).toBe(1);
    const nameLength = view.readUInt16LE(26);
    const extraAt = 30 + nameLength;
    expect(view.readUInt16LE(extraAt)).toBe(0x9901);
    expect(view.readUInt16LE(extraAt + 4)).toBe(2);
    expect(view.subarray(extraAt + 6, extraAt + 8).toString('latin1')).toBe('AE');
    expect(view.readUInt8(extraAt + 8)).toBe(3);
  });

  it('zeroes the CRC, which is what separates AE-2 from AE-1', () => {
    const zip = writeZip(files, { passphrase: PASSPHRASE, randomBytes: fakeRandom });
    expect(Buffer.from(zip).readUInt32LE(14)).toBe(0);
  });

  it('gives every member its own salt', () => {
    let draws = 0;
    const varying = (length: number): Uint8Array => {
      draws++;
      return new Uint8Array(Array.from({ length }, (_unused, i) => (i + draws * 97) % 256));
    };
    const zip = Buffer.from(writeZip(files, { passphrase: PASSPHRASE, randomBytes: varying }));

    const salts = new Set<string>();
    let at = 0;
    for (let i = 0; i < files.length; i++) {
      const nameLength = zip.readUInt16LE(at + 26);
      const extraLength = zip.readUInt16LE(at + 28);
      const compressed = zip.readUInt32LE(at + 18);
      const bodyAt = at + 30 + nameLength + extraLength;
      salts.add(zip.subarray(bodyAt, bodyAt + 16).toString('hex'));
      at = bodyAt + compressed;
    }
    expect(salts.size).toBe(files.length);
  });

  it.skipIf(!have7z())('round-trips through 7-Zip, which did not write it', () => {
    const at = join(workspace, 'locked.zip');
    const out = join(workspace, 'locked-out');
    writeFileSync(at, writeZip(files, { passphrase: PASSPHRASE, randomBytes: fakeRandom }));
    mkdirSync(out, { recursive: true });
    execFileSync('7z', ['x', '-y', `-p${PASSPHRASE}`, `-o${out}`, at], { stdio: 'ignore' });

    for (const file of files) {
      const got = new Uint8Array(readFileSync(join(out, file.path)));
      expect(got).toEqual(file.bytes);
    }
  });

  it.skipIf(!have7z())('refuses the wrong passphrase', () => {
    const at = join(workspace, 'locked-wrong.zip');
    writeFileSync(at, writeZip(files, { passphrase: PASSPHRASE, randomBytes: fakeRandom }));
    expect(() =>
      execFileSync('7z', ['t', '-y', '-pnot-the-passphrase', at], { stdio: 'ignore' }),
    ).toThrow();
  });

  it.skipIf(!have7z())('leaves the member contents unreadable without it', () => {
    const at = join(workspace, 'opaque.zip');
    writeFileSync(at, writeZip(files, { passphrase: PASSPHRASE, randomBytes: fakeRandom }));
    const raw = readFileSync(at);
    expect(raw.includes(Buffer.from('It rained.'))).toBe(false);
    expect(raw.includes(Buffer.from('entries/a-day.md'))).toBe(true);
  });
});
