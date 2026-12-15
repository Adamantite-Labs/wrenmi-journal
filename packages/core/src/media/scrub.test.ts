import { describe, expect, it } from 'vitest';

import { metadataStateOf, scrubMetadata } from './scrub.js';

const GPS = 'GPS 51.5074N 0.1278W';
const SERIAL = 'BODYSERIAL-99887766';
const TAKEN = '2019:07:14 11:32:08';

const bytes = (...values: number[]): Uint8Array => Uint8Array.from(values);

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const utf8 = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

function segment(marker: number, payload: Uint8Array): Uint8Array {
  const length = payload.length + 2;
  return concat(bytes(0xff, marker, (length >> 8) & 0xff, length & 0xff), payload);
}

function exif(orientation: number): Uint8Array {
  const header = concat(
    utf8('Exif\0\0'),
    bytes(0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08),
    bytes(0x00, 0x01),
    bytes(0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01),
    bytes((orientation >> 8) & 0xff, orientation & 0xff, 0x00, 0x00),
    bytes(0x00, 0x00, 0x00, 0x00),
  );
  return concat(header, utf8(`${GPS}\0${SERIAL}\0${TAKEN}\0`));
}

function photograph(orientation = 6): Uint8Array {
  return concat(
    bytes(0xff, 0xd8),
    segment(0xe0, concat(utf8('JFIF\0'), bytes(1, 1, 0, 0, 1, 0, 1, 0, 0))),
    segment(0xe1, exif(orientation)),
    segment(0xe1, utf8(`<x:xmpmeta>${GPS}</x:xmpmeta>`)),
    segment(0xed, concat(utf8('Photoshop 3.0\0'), utf8(SERIAL))),
    segment(0xe2, concat(utf8('ICC_PROFILE\0'), bytes(1, 2, 3, 4))),
    segment(0xfe, utf8(`taken ${TAKEN}`)),
    segment(0xdb, bytes(0, ...new Array<number>(64).fill(16))),
    segment(0xc0, bytes(8, 0, 8, 0, 8, 1, 1, 0x11, 0)),
    segment(0xda, bytes(1, 1, 0, 0, 63, 0)),
    bytes(0x12, 0x34, 0x56, 0x78, 0xff, 0xd9),
  );
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const n = data.length;
  return concat(
    bytes((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff),
    utf8(type),
    data,
    bytes(0xde, 0xad, 0xbe, 0xef),
  );
}

function screenshot(): Uint8Array {
  return concat(
    bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
    chunk('IHDR', bytes(0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0)),
    chunk('tEXt', concat(utf8('Comment\0'), utf8(GPS))),
    chunk('iTXt', concat(utf8('XML:com.adobe.xmp\0\0\0\0\0'), utf8(SERIAL))),
    chunk('eXIf', utf8(TAKEN)),
    chunk('tIME', bytes(0x07, 0xe3, 7, 14, 11, 32, 8)),
    chunk('sRGB', bytes(0)),
    chunk('IDAT', bytes(0x78, 0x9c, 0x63, 0x00, 0x00, 0x00, 0x02, 0x00, 0x01)),
    chunk('IEND', new Uint8Array(0)),
  );
}

function webp(): Uint8Array {
  const body = concat(
    concat(utf8('VP8X'), bytes(10, 0, 0, 0), bytes(0b0000_1100, 0, 0, 0, 0, 0, 0, 0, 0, 0)),
    concat(utf8('VP8 '), bytes(4, 0, 0, 0), bytes(1, 2, 3, 4)),
    concat(utf8('EXIF'), bytes(20, 0, 0, 0), utf8(`${GPS}`.padEnd(20, '\0'))),
    concat(utf8('XMP '), bytes(20, 0, 0, 0), utf8(`${SERIAL}`.padEnd(20, '\0'))),
  );
  const size = 4 + body.length;
  return concat(
    utf8('RIFF'),
    bytes(size & 0xff, (size >> 8) & 0xff, (size >> 16) & 0xff, (size >> 24) & 0xff),
    utf8('WEBP'),
    body,
  );
}

function contains(haystack: Uint8Array, needle: string): boolean {
  return Buffer.from(haystack).includes(Buffer.from(needle, 'latin1'));
}

describe('a photograph with known GPS, serial and timestamp', () => {
  it('keeps none of the three in the stored bytes', () => {
    const before = photograph();
    expect(contains(before, GPS)).toBe(true);
    expect(contains(before, SERIAL)).toBe(true);
    expect(contains(before, TAKEN)).toBe(true);

    const after = scrubMetadata(before);
    expect(after.recognised).toBe(true);
    expect(after.format).toBe('jpeg');
    expect(contains(after.bytes, GPS)).toBe(false);
    expect(contains(after.bytes, SERIAL)).toBe(false);
    expect(contains(after.bytes, TAKEN)).toBe(false);
    expect(after.removedBytes).toBeGreaterThan(0);
  });

  it('leaves an image a decoder can still read', () => {
    const after = scrubMetadata(photograph()).bytes;
    expect([after[0], after[1]]).toEqual([0xff, 0xd8]);
    for (const marker of [0xdb, 0xc0, 0xda]) {
      expect(Buffer.from(after).includes(Buffer.from([0xff, marker])), `FF${marker.toString(16)}`).toBe(true);
    }
    expect(Buffer.from(after).includes(Buffer.from([0x12, 0x34, 0x56, 0x78, 0xff, 0xd9]))).toBe(true);
  });

  it('keeps the ICC colour profile', () => {
    expect(contains(scrubMetadata(photograph()).bytes, 'ICC_PROFILE')).toBe(true);
  });

  it('keeps the orientation, so a stripped photograph is not shown sideways', () => {
    const after = scrubMetadata(photograph(6));
    expect(contains(after.bytes, 'Exif')).toBe(true);
    const app1 = Buffer.from(after.bytes).indexOf(Buffer.from('Exif', 'latin1'));
    expect(app1).toBeGreaterThan(0);
    const length = (after.bytes[app1 - 2]! << 8) | after.bytes[app1 - 1]!;
    expect(length).toBe(34);
  });

  it('writes no EXIF at all when the orientation is the default', () => {
    expect(contains(scrubMetadata(photograph(1)).bytes, 'Exif')).toBe(false);
  });
});

describe('a PNG screenshot', () => {
  it('drops every text and EXIF chunk', () => {
    const before = screenshot();
    expect(contains(before, GPS)).toBe(true);

    const after = scrubMetadata(before);
    expect(after.format).toBe('png');
    expect(contains(after.bytes, GPS)).toBe(false);
    expect(contains(after.bytes, SERIAL)).toBe(false);
    expect(contains(after.bytes, TAKEN)).toBe(false);
    for (const type of ['tEXt', 'iTXt', 'eXIf', 'tIME']) {
      expect(contains(after.bytes, type), type).toBe(false);
    }
  });

  it('keeps the pixels, the header and the colour chunk', () => {
    const after = scrubMetadata(screenshot()).bytes;
    for (const type of ['IHDR', 'sRGB', 'IDAT', 'IEND']) {
      expect(contains(after, type), type).toBe(true);
    }
  });

  it('drops a chunk type it has never heard of', () => {
    const withPrivate = concat(
      bytes(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a),
      chunk('IHDR', bytes(0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0)),
      chunk('zzZz', utf8(SERIAL)),
      chunk('IEND', new Uint8Array(0)),
    );
    expect(contains(scrubMetadata(withPrivate).bytes, SERIAL)).toBe(false);
  });
});

describe('a WebP', () => {
  it('drops the EXIF and XMP chunks', () => {
    const after = scrubMetadata(webp());
    expect(after.format).toBe('webp');
    expect(contains(after.bytes, GPS)).toBe(false);
    expect(contains(after.bytes, SERIAL)).toBe(false);
    expect(contains(after.bytes, 'VP8 ')).toBe(true);
  });

  it('stops the file advertising chunks that are no longer in it', () => {
    const after = scrubMetadata(webp()).bytes;
    const vp8x = Buffer.from(after).indexOf(Buffer.from('VP8X', 'latin1'));
    expect(vp8x).toBeGreaterThan(0);
    expect(after[vp8x + 8]! & 0b0000_1100).toBe(0);
  });

  it('corrects the RIFF length, so the file is not longer than its contents', () => {
    const after = scrubMetadata(webp()).bytes;
    const declared =
      after[4]! | (after[5]! << 8) | (after[6]! << 16) | (after[7]! << 24);
    expect(declared).toBe(after.length - 8);
  });
});

describe('a format this cannot parse', () => {
  it('stores it unchanged and says it was not sanitised', () => {
    const pdf = concat(utf8('%PDF-1.7\n'), utf8(`/Author (${SERIAL}) /CreationDate (${TAKEN})`));
    const after = scrubMetadata(pdf);
    expect(after.recognised).toBe(false);
    expect(after.format).toBe('unrecognised');
    expect(after.removedBytes).toBe(0);
    expect(after.bytes).toEqual(pdf);
    expect(contains(after.bytes, SERIAL)).toBe(true);
  });

  it('leaves anything too short to identify alone', () => {
    for (const input of [new Uint8Array(0), bytes(0xff), bytes(0x89, 0x50)]) {
      const after = scrubMetadata(input);
      expect(after.recognised).toBe(false);
      expect(after.bytes).toEqual(input);
    }
  });

  it('leaves a truncated image alone rather than rewriting it wrongly', () => {
    const broken = concat(bytes(0xff, 0xd8), bytes(0xff, 0xe1, 0x7f, 0xff), utf8(GPS));
    const after = scrubMetadata(broken);
    expect(after.recognised).toBe(false);
    expect(after.bytes).toEqual(broken);
  });
});

describe('a second scrub finds nothing', () => {
  const files: [string, Uint8Array][] = [
    ['JPEG', photograph()],
    ['PNG', screenshot()],
    ['WebP', webp()],
  ];

  for (const [kind, before] of files) {
    it(`${kind}: removes something once, then nothing, and the bytes stay put`, () => {
      expect(metadataStateOf(before)).toBe('present');
      const once = scrubMetadata(before);
      expect(once.removedBytes).toBeGreaterThan(0);
      const twice = scrubMetadata(once.bytes);
      expect(twice.recognised).toBe(true);
      expect(twice.removedBytes).toBe(0);
      expect(Buffer.compare(Buffer.from(twice.bytes), Buffer.from(once.bytes))).toBe(0);
      expect(metadataStateOf(once.bytes)).toBe('clean');
    });
  }

  it('says a format it does not rewrite is unsupported, and a broken one unreadable', () => {
    expect(metadataStateOf(utf8('%PDF-1.7\n'))).toBe('unsupported');
    expect(metadataStateOf(concat(bytes(0xff, 0xd8), bytes(0xff, 0xe1, 0x7f, 0xff), utf8(GPS)))).toBe(
      'unreadable',
    );
  });
});
