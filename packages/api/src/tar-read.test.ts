import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { ImportOutOfBoundsError } from './import-rules.js';
import { NotATarError, looksLikeTar, readTarTree } from './tar-read.js';

const here = dirname(fileURLToPath(import.meta.url));
const jex = (): Uint8Array =>
  new Uint8Array(readFileSync(join(here, '..', '..', '..', 'fixtures', 'markdown', 'joplin', 'e2ee-on', 'export.jex')));

const encode = (text: string): Uint8Array => new TextEncoder().encode(text);

function member(name: string, content: Uint8Array | string, type = '0', badSum = false, claimed?: number): Uint8Array {
  const body = typeof content === 'string' ? encode(content) : content;
  const header = new Uint8Array(512);
  const put = (at: number, text: string): void => header.set(encode(text), at);
  put(0, name);
  put(100, '0000644\0');
  put(108, '0000000\0');
  put(116, '0000000\0');
  put(124, `${(claimed ?? body.length).toString(8).padStart(11, '0')}\0`);
  put(136, `${(1_700_000_000).toString(8).padStart(11, '0')}\0`);
  put(156, type);
  put(257, 'ustar\0');
  put(263, '00');
  header.fill(0x20, 148, 156);
  let sum = header.reduce((a, b) => a + b, 0);
  if (badSum) sum += 1;
  put(148, `${sum.toString(8).padStart(6, '0')}\0 `);
  const padded = new Uint8Array(Math.ceil(body.length / 512) * 512);
  padded.set(body);
  return concat([header, padded]);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

const tar = (...members: Uint8Array[]): Uint8Array => concat([...members, new Uint8Array(1024)]);

function pax(path: string): Uint8Array {
  const body = (length: number): string => `${String(length)} path=${path}\n`;
  let length = encode(body(0)).length;
  while (encode(body(length)).length !== length) length = encode(body(length)).length;
  return member('PaxHeader', body(length), 'x');
}

describe('a tar, read', () => {
  it('reads Joplin’s export file: every item and the picture, with the time each header gives', () => {
    const { files } = readTarTree(jex());
    expect(files).toHaveLength(11);
    const picture = files.find((f) => f.path === 'resources/6efc79c452c2498fb18daa99b1fcf988.png')!;
    expect(picture.bytes.length).toBe(1_452_426);
    expect(picture.bytes.subarray(1, 4)).toEqual(encode('PNG'));
    expect(files.every((f) => f.modifiedAt !== null)).toBe(true);
    expect(looksLikeTar(jex())).toBe(true);
  });

  it('reads a long name from a POSIX extended header, and folders as folders', () => {
    const long = `${'deep/'.repeat(30)}note.md`;
    const tree = readTarTree(tar(member('notes/', '', '5'), pax(long), member('short-name', 'body')));
    expect(tree.folders).toEqual(['notes']);
    expect(tree.files.map((f) => f.path)).toEqual([long]);
  });

  it('does not follow a link: it is skipped, not read under a name inside the archive', () => {
    const tree = readTarTree(tar(member('photo.png', '', '2'), member('hard.png', '', '1'), member('real.md', 'hello')));
    expect(tree.files.map((f) => f.path)).toEqual(['real.md']);
  });
});

describe('damaged and hostile tars are refused whole', () => {
  it('refuses what is not a tar', () => {
    expect(() => readTarTree(encode('x'.repeat(2048)))).toThrow(NotATarError);
    expect(looksLikeTar(encode('x'.repeat(2048)))).toBe(false);
  });

  it('refuses a header whose checksum does not add up', () => {
    expect(() => readTarTree(tar(member('a.md', 'a'), member('b.md', 'b', '0', true)))).toThrow(/does not add up/);
  });

  it('refuses a member that claims more bytes than the file holds', () => {
    expect(() => readTarTree(concat([member('a.md', 'a', '0', false, 10_000)]))).toThrow(/runs past its end/);
  });

  it('refuses more files than its source reads, and more bytes than it unpacks to', () => {
    const three = tar(member('a', 'a'), member('b', 'b'), member('c', 'c'));
    expect(() => readTarTree(three, { maxFiles: 2, maxUnpackedBytes: 1_000 })).toThrow(ImportOutOfBoundsError);
    expect(() => readTarTree(three, { maxFiles: 10, maxUnpackedBytes: 2 })).toThrow(ImportOutOfBoundsError);
  });
});
