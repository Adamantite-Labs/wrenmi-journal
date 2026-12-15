import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { audioMediaTypeOf, metadataStateOf, mpegFrameLength, recogniseFormat, scrubMetadata } from '@wrenmi/core';

const DIR = fileURLToPath(new URL('../../../fixtures/audio/', import.meta.url));
const read = (name: string): Uint8Array => new Uint8Array(readFileSync(DIR + name));

const CANARIES = ['CANARY-TITLE-F682', 'CANARY-ARTIST', 'CANARY-COMMENT', '2026-01-02', '51.4779'];
const text = (b: Uint8Array): string => Buffer.from(b).toString('latin1');
const found = (b: Uint8Array): string[] => CANARIES.filter((c) => text(b).includes(c));
const ascii = (b: Uint8Array, at: number, len: number): string => text(b.subarray(at, at + len));
const le32 = (b: Uint8Array, at: number): number =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

describe('audio recognised by its bytes', () => {
  it.each([
    ['tone.mp3', 'audio/mpeg', 'mp3'],
    ['tone.m4a', 'audio/mp4', 'mp4'],
    ['tone.wav', 'audio/wav', 'wav'],
    ['tone.flac', 'audio/flac', 'flac'],
    ['tone.opus', 'audio/ogg', 'unrecognised'],
    ['tone.webm', 'audio/webm', 'unrecognised'],
  ])('%s is %s, and rewritable as %s', (name, type, format) => {
    const bytes = read(name);
    expect(audioMediaTypeOf(bytes)).toBe(type);
    expect(recogniseFormat(bytes)).toBe(format);
  });

  it('is not fooled by a picture, text, or a lone 0xFF', () => {
    const png = new Uint8Array(readFileSync(fileURLToPath(new URL('../../../fixtures/attachments/yellow-coupe.png', import.meta.url))));
    expect(audioMediaTypeOf(png)).toBeNull();
    expect(audioMediaTypeOf(new TextEncoder().encode('hello, this is not audio'))).toBeNull();
    expect(audioMediaTypeOf(Uint8Array.from([0xff, 0xfb, 0x90, 0x64, 0, 0, 0, 0]))).toBeNull();
  });

  it('reads a frame length the way the MPEG tables give it', () => {
    expect(mpegFrameLength(Uint8Array.from([0xff, 0xfb, 0x90, 0x64]), 0)).toBe(417);
    expect(mpegFrameLength(Uint8Array.from([0xff, 0xfb, 0x92, 0x64]), 0)).toBe(418);
    expect(mpegFrameLength(Uint8Array.from([0xff, 0xfb, 0x00, 0x64]), 0)).toBeNull();
  });
});

describe('tags removed, and what playing needs kept', () => {
  it.each(['tone.mp3', 'tone.m4a', 'tone.wav', 'tone.flac'])('%s carries the planted tags before', (name) => {
    expect(found(read(name)).length).toBeGreaterThanOrEqual(3);
  });

  it('MP3: only the frames are left', () => {
    const result = scrubMetadata(read('tone.mp3'));
    expect(result).toMatchObject({ recognised: true, format: 'mp3' });
    expect(result.removedBytes).toBeGreaterThan(0);
    expect(found(result.bytes)).toEqual([]);
    let at = 0;
    while (at < result.bytes.length) {
      const length = mpegFrameLength(result.bytes, at);
      expect(length).not.toBeNull();
      at += length!;
    }
    expect(at).toBe(result.bytes.length);
  });

  it('M4A: the location and the recording time go, and nothing moves', () => {
    const before = read('tone.m4a');
    const result = scrubMetadata(before);
    expect(result).toMatchObject({ recognised: true, format: 'mp4' });
    expect(found(result.bytes)).toEqual([]);
    expect(result.bytes.length).toBe(before.length);
    const mdat = text(before).indexOf('mdat') - 4;
    const size = ((before[mdat]! << 24) | (before[mdat + 1]! << 16) | (before[mdat + 2]! << 8) | before[mdat + 3]!) >>> 0;
    expect(text(result.bytes).indexOf('mdat') - 4).toBe(mdat);
    expect(result.bytes.subarray(mdat, mdat + size)).toEqual(before.subarray(mdat, mdat + size));
  });

  it('WAV: fmt and data, and a RIFF size that adds up', () => {
    const result = scrubMetadata(read('tone.wav'));
    expect(result).toMatchObject({ recognised: true, format: 'wav' });
    expect(found(result.bytes)).toEqual([]);
    expect(le32(result.bytes, 4)).toBe(result.bytes.length - 8);
    expect(ascii(result.bytes, 12, 4)).toBe('fmt ');
    expect(text(result.bytes)).not.toContain('LIST');
  });

  it('FLAC: STREAMINFO first and marked last when it is the only block kept', () => {
    const result = scrubMetadata(read('tone.flac'));
    expect(result).toMatchObject({ recognised: true, format: 'flac' });
    expect(found(result.bytes)).toEqual([]);
    expect(ascii(result.bytes, 0, 4)).toBe('fLaC');
    expect(result.bytes[4]! & 0x7f).toBe(0);
    let at = 4;
    for (;;) {
      const header = result.bytes[at]!;
      const length = (result.bytes[at + 1]! << 16) | (result.bytes[at + 2]! << 8) | result.bytes[at + 3]!;
      expect([0, 3]).toContain(header & 0x7f);
      at += 4 + length;
      if (header & 0x80) break;
    }
    expect(result.bytes[at]).toBe(0xff);
    expect(result.bytes[at + 1]! & 0xfe).toBe(0xf8);
  });

  it.each(['tone.opus', 'tone.webm'])('%s is stored as it came, and said to be', (name) => {
    const before = read(name);
    const result = scrubMetadata(before);
    expect(result).toEqual({ bytes: before, recognised: false, format: 'unrecognised', removedBytes: 0 });
  });
});

describe('never rewritten on a guess', () => {
  it('an M4A whose box runs past the end is left alone', () => {
    const before = read('tone.m4a');
    const cut = before.slice(0, before.length - 100);
    expect(scrubMetadata(cut)).toMatchObject({ recognised: false, bytes: cut, removedBytes: 0 });
  });

  it('a WAV chunk longer than the file is left alone', () => {
    const broken = read('tone.wav').slice();
    const list = text(broken).indexOf('LIST');
    broken[list + 7] = 0x7f;
    expect(scrubMetadata(broken)).toMatchObject({ recognised: false, bytes: broken });
  });

  it('an MP3 with a long stretch of something else in it is not cut short', () => {
    const mp3 = read('tone.mp3');
    const result = scrubMetadata(mp3);
    const joined = new Uint8Array(result.bytes.length * 2 + 100 * 1024);
    joined.set(result.bytes, 0);
    joined.fill(0x55, result.bytes.length, result.bytes.length + 100 * 1024);
    joined.set(result.bytes, result.bytes.length + 100 * 1024);
    expect(scrubMetadata(joined)).toMatchObject({ recognised: false, bytes: joined });
  });

  it('two MP3s joined end to end keep both halves, and lose both tags', () => {
    const mp3 = read('tone.mp3');
    const joined = new Uint8Array(mp3.length * 2);
    joined.set(mp3, 0);
    joined.set(mp3, mp3.length);
    const single = scrubMetadata(mp3).bytes.length;
    const result = scrubMetadata(joined);
    expect(found(result.bytes)).toEqual([]);
    expect(result.bytes.length).toBe(single * 2);
  });
});

describe('a second scrub of a real file finds nothing', () => {
  const photo = (): Uint8Array =>
    new Uint8Array(readFileSync(fileURLToPath(new URL('../../../fixtures/attachments/yellow-coupe.png', import.meta.url))));
  const files: [string, () => Uint8Array][] = [
    ['a photograph (PNG)', photo],
    ['MP3', () => read('tone.mp3')],
    ['M4A', () => read('tone.m4a')],
    ['WAV', () => read('tone.wav')],
    ['FLAC', () => read('tone.flac')],
  ];
  for (const [kind, load] of files) {
    it(`${kind}: removes something once, then nothing, and the bytes stay put`, () => {
      const before = load();
      expect(metadataStateOf(before)).toBe('present');
      const once = scrubMetadata(before);
      expect(once.removedBytes).toBeGreaterThan(0);
      const twice = scrubMetadata(once.bytes);
      expect(twice.removedBytes).toBe(0);
      expect(Buffer.compare(Buffer.from(twice.bytes), Buffer.from(once.bytes))).toBe(0);
      expect(metadataStateOf(once.bytes)).toBe('clean');
    });
  }
});
