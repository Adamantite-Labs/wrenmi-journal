import { describe, expect, it } from 'vitest';

import { TEXT_LIMIT, entryFromMarkdown, findIn, folded, headOfBase64, isTextCandidate, prettyJson, readText } from './text-preview.js';

const bytes = (...b: number[]): Uint8Array => Uint8Array.from(b);
const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('which files are offered as text', () => {
  it.each([
    ['text/plain', 'notes.txt'],
    ['text/markdown', 'notes.md'],
    ['text/csv', 'budget.csv'],
    ['text/html', 'page.html'],
    ['image/svg+xml', 'logo.svg'],
    ['application/json', 'data.json'],
    ['application/geo+json', 'route'],
    ['application/octet-stream', 'config.yaml'],
    ['application/octet-stream', 'script.py'],
    ['', 'server.log'],
  ])('%s %s', (type, name) => expect(isTextCandidate(type, name)).toBe(true));

  it.each([
    ['application/rtf', 'letter.rtf'],
    ['text/rtf', 'letter.rtf'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'letter.docx'],
    ['application/zip', 'photos.zip'],
    ['application/octet-stream', 'unknown.bin'],
    ['application/octet-stream', null],
  ])('not %s %s', (type, name) => expect(isTextCandidate(type, name)).toBe(false));
});

describe('reading the bytes', () => {
  it('reads UTF-8, a broken character as �', () => {
    expect(readText(bytes(0x68, 0x69, 0xff, 0x21))).toEqual({ state: 'text', text: 'hi�!', cut: false });
  });

  it('honours a UTF-8 and a UTF-16 byte-order mark', () => {
    expect(readText(bytes(0xef, 0xbb, 0xbf, 0x61))).toMatchObject({ text: 'a' });
    expect(readText(bytes(0xff, 0xfe, 0x61, 0x00, 0xe9, 0x00))).toMatchObject({ text: 'aé' });
    expect(readText(bytes(0xfe, 0xff, 0x00, 0x61, 0x00, 0xe9))).toMatchObject({ text: 'aé' });
  });

  it('refuses a binary file under a text name', () => {
    expect(readText(bytes(0x89, 0x50, 0x4e, 0x47, 0x00, 0x1a))).toEqual({ state: 'binary' });
    expect(readText(Uint8Array.from({ length: 100 }, (_, i) => (i % 3 === 0 ? 1 : 0x41)))).toEqual({ state: 'binary' });
    expect(readText(utf8('a\tb\r\nc\f'))).toMatchObject({ state: 'text' });
  });

  it('shows the first megabyte, without a character cut in half', () => {
    const big = new Uint8Array(TEXT_LIMIT + 10).fill(0x61);
    big.set(utf8('é'), TEXT_LIMIT - 1);
    const read = readText(big);
    expect(read).toMatchObject({ state: 'text', cut: true });
    expect(read.state === 'text' && read.text.length).toBe(TEXT_LIMIT - 1);
  });

  it('decodes only the start of a large file', () => {
    const data = btoa('x'.repeat(5000));
    expect(headOfBase64(data, 30).length).toBe(30);
  });
});

describe('JSON pretty-printed', () => {
  it('changes only the spacing, numbers and strings exactly as written', () => {
    expect(prettyJson('{"a":12345678901234567890,"b":["x, y",{}],"c":"q\\"{"}')).toBe(
      '{\n  "a": 12345678901234567890,\n  "b": [\n    "x, y",\n    {}\n  ],\n  "c": "q\\"{"\n}',
    );
  });

  it('is nothing for what is not JSON', () => {
    expect(prettyJson('{"a":')).toBeNull();
  });
});

describe('finding in it', () => {
  it('ignores capitals and accents, and says where in the original', () => {
    const text = 'Café and CAFE';
    expect(findIn(folded(text), 'cafe')).toEqual([
      { from: 0, to: 4 },
      { from: 9, to: 13 },
    ]);
    expect(findIn(folded(text), '  ')).toEqual([]);
  });
});

describe('a Markdown file as an entry', () => {
  it('takes its title from its front matter, keeps the front matter, and its name otherwise', () => {
    expect(entryFromMarkdown('---\r\ntitle: Trip\r\ntags: [a]\r\n---\r\n\r\nWords.', 'x.md')).toEqual({
      title: 'Trip',
      markdown: '```yaml\ntitle: Trip\ntags: [a]\n```\n\nWords.',
    });
    expect(entryFromMarkdown('# Heading\n\nWords.', 'Plan.markdown')).toEqual({ title: 'Plan', markdown: '# Heading\n\nWords.' });
    expect(entryFromMarkdown('---\ndate: 2026\n---\nWords.', 'Diary.md').title).toBe('Diary');
  });
});
