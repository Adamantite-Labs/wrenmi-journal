import { describe, expect, it } from 'vitest';

import { changeImageMetadata, readImageMetadata, type ImageDetail } from './image-metadata.js';

const text = (s: string): number[] => Array.from(s, (c) => c.charCodeAt(0));
const u16 = (v: number): number[] => [v & 0xff, v >> 8];
const u32 = (v: number): number[] => [v & 0xff, (v >> 8) & 0xff, (v >> 16) & 0xff, (v >>> 24) & 0xff];

type Field = { tag: number; type: number; count: number; value: number[] };
const ascii = (tag: number, s: string): Field => ({ tag, type: 2, count: s.length + 1, value: [...text(s), 0] });
const short = (tag: number, v: number): Field => ({ tag, type: 3, count: 1, value: [...u16(v), 0, 0] });
const rationals = (tag: number, ...pairs: [number, number][]): Field => ({
  tag,
  type: 5,
  count: pairs.length,
  value: pairs.flatMap(([n, d]) => [...u32(n), ...u32(d)]),
});

function tiff(ifd0: Field[], exif: Field[] = [], gps: Field[] = []): Uint8Array {
  const out: number[] = [...text('II'), ...u16(42), ...u32(8)];
  const blocks: Field[][] = [ifd0, exif, gps].filter((b, i) => i === 0 || b.length > 0);
  const size = (b: Field[]): number => 2 + (b.length + (b === ifd0 ? blocks.length - 1 : 0)) * 12 + 4 + b.reduce((n, f) => n + (f.value.length > 4 ? f.value.length + (f.value.length % 2) : 0), 0);
  const starts: number[] = [];
  let at = 8;
  for (const b of blocks) {
    starts.push(at);
    at += size(b);
  }
  blocks.forEach((b, i) => {
    const fields = [...b];
    if (i === 0) {
      if (exif.length > 0) fields.push({ tag: 0x8769, type: 4, count: 1, value: u32(starts[1]!) });
      if (gps.length > 0) fields.push({ tag: 0x8825, type: 4, count: 1, value: u32(starts[blocks.length - 1]!) });
    }
    fields.sort((x, y) => x.tag - y.tag);
    let data = starts[i]! + 2 + fields.length * 12 + 4;
    const tail: number[] = [];
    out.push(...u16(fields.length));
    for (const f of fields) {
      out.push(...u16(f.tag), ...u16(f.type), ...u32(f.count));
      if (f.value.length <= 4) out.push(...f.value, ...new Array<number>(4 - f.value.length).fill(0));
      else {
        out.push(...u32(data));
        tail.push(...f.value, ...(f.value.length % 2 ? [0] : []));
        data += f.value.length + (f.value.length % 2);
      }
    }
    out.push(...u32(0), ...tail);
  });
  return Uint8Array.from(out);
}

const PIXELS = [0xff, 0xda, 0x00, 0x04, 0x01, 0x02, 0x11, 0x22, 0x33, 0xff, 0xd9];

function jpeg(exifTiff: Uint8Array, comment?: string): Uint8Array {
  const app1 = [...text('Exif\0\0'), ...exifTiff];
  const parts = [0xff, 0xd8, 0xff, 0xe1, (app1.length + 2) >> 8, (app1.length + 2) & 0xff, ...app1];
  if (comment !== undefined) parts.push(0xff, 0xfe, 0, comment.length + 2, ...text(comment));
  return Uint8Array.from([...parts, ...PIXELS]);
}

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc = (bytes: number[]): number => {
  let c = 0xffffffff;
  for (const b of bytes) c = crcTable[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const be32 = (v: number): number[] => [(v >>> 24) & 0xff, (v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const chunk = (type: string, data: number[]): number[] => [...be32(data.length), ...text(type), ...data, ...be32(crc([...text(type), ...data]))];

function png(chunks: number[][]): Uint8Array {
  return Uint8Array.from([0x89, ...text('PNG\r\n\x1a\n'), ...chunk('IHDR', new Array<number>(13).fill(1)), ...chunks.flat(), ...chunk('IDAT', [1, 2, 3]), ...chunk('IEND', [])]);
}

function webp(exifTiff: Uint8Array): Uint8Array {
  const vp8x = [...text('VP8X'), ...u32(10), 0b0000_1000, ...new Array<number>(9).fill(0)];
  const exif = [...text('EXIF'), ...u32(exifTiff.length), ...exifTiff, ...(exifTiff.length % 2 ? [0] : [])];
  const vp8 = [...text('VP8 '), ...u32(4), 1, 2, 3, 4];
  const body = [...text('WEBP'), ...vp8x, ...vp8, ...exif];
  return Uint8Array.from([...text('RIFF'), ...u32(body.length), ...body]);
}

const PHOTO = tiff(
  [ascii(0x010f, 'TestCam'), short(0x0112, 6)],
  [ascii(0x9003, '2019:07:14 11:32:08'), ascii(0xa431, 'SERIAL-998877'), rationals(0x829a, [1, 250])],
  [ascii(1, 'N'), rationals(2, [51, 1], [28, 1], [4068, 100]), ascii(3, 'W'), rationals(4, [0, 1], [0, 1], [529, 100])],
);

const byId = (details: readonly ImageDetail[] | null, id: string): ImageDetail | undefined => details?.find((d) => d.id === id);

function changed(bytes: Uint8Array, change: Parameters<typeof changeImageMetadata>[1]): Uint8Array {
  const out = changeImageMetadata(bytes, change);
  if (typeof out === 'string') throw new Error(out);
  return out;
}

const contains = (bytes: Uint8Array, s: string): boolean => Buffer.from(bytes).includes(Buffer.from(s, 'latin1'));

describe('reading a picture’s details', () => {
  it('names and formats what a camera writes', () => {
    const details = readImageMetadata(jpeg(PHOTO, 'a note'));
    expect(byId(details, 'exif:0:271')).toMatchObject({ label: 'Camera maker', value: 'TestCam', kind: 'text' });
    expect(byId(details, 'exif:exif:36867')).toMatchObject({ label: 'Date taken', value: '14 Jul 2019, 11:32:08', edit: '2019-07-14 11:32:08' });
    expect(byId(details, 'exif:exif:33434')).toMatchObject({ value: '1/250 s', edit: '1/250' });
    expect(byId(details, 'gps:location')?.value).toBe('51.47797° N, 0.00147° W');
    expect(byId(details, 'block:1')).toMatchObject({ label: 'Comment', value: 'a note' });
  });

  it('does not list what drawing the picture needs', () => {
    const details = readImageMetadata(jpeg(tiff([short(0x0112, 6)])));
    expect(details).toEqual([]);
  });

  it('answers null for a file it does not read', () => {
    expect(readImageMetadata(Uint8Array.from(text('%PDF-1.7')))).toBeNull();
  });
});

describe('changing one detail', () => {
  it('rewrites the value and leaves the rest and the pixels alone', () => {
    const before = jpeg(PHOTO);
    const after = changed(before, { id: 'exif:0:271', value: 'Other Cam' });
    const details = readImageMetadata(after);
    expect(byId(details, 'exif:0:271')?.value).toBe('Other Cam');
    expect(byId(details, 'exif:exif:42033')?.value).toBe('SERIAL-998877');
    expect(byId(details, 'gps:location')?.value).toBe('51.47797° N, 0.00147° W');
    expect(Array.from(after.subarray(after.length - PIXELS.length))).toEqual(PIXELS);
  });

  it('takes a date, a location and a fraction in the forms people type', () => {
    let bytes = changed(jpeg(PHOTO), { id: 'exif:exif:36867', value: '2021-03-04 05:06' });
    bytes = changed(bytes, { id: 'gps:location', value: '-33.8688, 151.2093' });
    bytes = changed(bytes, { id: 'exif:exif:33434', value: '1/1000' });
    const details = readImageMetadata(bytes);
    expect(byId(details, 'exif:exif:36867')?.value).toBe('4 Mar 2021, 05:06:00');
    expect(byId(details, 'gps:location')?.value).toBe('33.86880° S, 151.20930° E');
    expect(byId(details, 'exif:exif:33434')?.value).toBe('1/1000 s');
  });

  it('refuses a value that is not one', () => {
    const bytes = jpeg(PHOTO);
    expect(changeImageMetadata(bytes, { id: 'exif:exif:36867', value: 'tomorrow' })).toBe('invalid-value');
    expect(changeImageMetadata(bytes, { id: 'gps:location', value: '100, 0' })).toBe('invalid-value');
    expect(changeImageMetadata(bytes, { id: 'exif:0:271', value: '   ' })).toBe('invalid-value');
    expect(changeImageMetadata(bytes, { id: 'exif:0:274', value: '1' })).toBe('not-found');
    expect(changeImageMetadata(bytes, { id: 'exif:0:9999', remove: true })).toBe('not-found');
  });
});

describe('removing one detail', () => {
  it('takes a serial number and a location out of the bytes, not just the list', () => {
    let bytes = changed(jpeg(PHOTO), { id: 'exif:exif:42033', remove: true });
    bytes = changed(bytes, { id: 'gps:location', remove: true });
    expect(contains(bytes, 'SERIAL-998877')).toBe(false);
    expect(byId(readImageMetadata(bytes), 'gps:location')).toBeUndefined();
    expect(byId(readImageMetadata(bytes), 'exif:0:271')?.value).toBe('TestCam');
  });

  it('keeps the orientation when everything shown is gone', () => {
    let bytes = jpeg(PHOTO);
    for (let left = readImageMetadata(bytes)!; left.length > 0; left = readImageMetadata(bytes)!) {
      bytes = changed(bytes, { id: left[0]!.id, remove: true });
    }
    expect(contains(bytes, 'TestCam')).toBe(false);
    expect(Buffer.from(bytes).includes(Buffer.from([0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06]))).toBe(true);
  });
});

describe('PNG and WebP', () => {
  it('rewrites PNG text with a correct checksum, and EXIF in eXIf', () => {
    const before = png([chunk('tEXt', [...text('Title'), 0, ...text('Old')]), chunk('eXIf', Array.from(tiff([ascii(0x010f, 'PngCam')])))]);
    const title = readImageMetadata(before)!.find((d) => d.label === 'Title')!;
    let after = changed(before, { id: title.id, value: 'Été ✓' });
    after = changed(after, { id: 'exif:0:271', value: 'NewCam' });
    const details = readImageMetadata(after)!;
    expect(details.find((d) => d.label === 'Title')?.value).toBe('Été ✓');
    expect(byId(details, 'exif:0:271')?.value).toBe('NewCam');
    for (let at = 8; at < after.length; ) {
      const length = (after[at]! << 24) | (after[at + 1]! << 16) | (after[at + 2]! << 8) | after[at + 3]!;
      const body = Array.from(after.subarray(at + 4, at + 8 + length));
      const stated = Array.from(after.subarray(at + 8 + length, at + 12 + length));
      expect(stated).toEqual(be32(crc(body)));
      at += 12 + length;
    }
  });

  it('keeps WebP’s sizes and flags true to what is left', () => {
    const before = webp(tiff([ascii(0x010f, 'WebpCam')]));
    const edited = changed(before, { id: 'exif:0:271', value: 'A longer camera name' });
    const riff = (b: Uint8Array): number => b[4]! | (b[5]! << 8) | (b[6]! << 16) | (b[7]! << 24);
    expect(riff(edited)).toBe(edited.length - 8);
    expect(byId(readImageMetadata(edited), 'exif:0:271')?.value).toBe('A longer camera name');
    const removed = changed(edited, { id: 'exif:0:271', remove: true });
    expect(riff(removed)).toBe(removed.length - 8);
    expect(removed[20]! & 0b0000_1000).toBe(0);
    expect(readImageMetadata(removed)).toEqual([]);
  });
});

describe('a file built to break it', () => {
  it('never throws on corrupted bytes', () => {
    const seed = jpeg(PHOTO, 'note');
    let state = 7;
    const random = (): number => (state = (state * 1103515245 + 12345) >>> 0) / 2 ** 32;
    for (let round = 0; round < 2000; round += 1) {
      const bytes = seed.slice(0, Math.max(4, Math.floor(seed.length * (0.5 + random() / 2))));
      for (let n = 0; n < 4; n += 1) bytes[Math.floor(random() * bytes.length)] = Math.floor(random() * 256);
      expect(() => {
        const details = readImageMetadata(bytes);
        for (const d of details ?? []) changeImageMetadata(bytes, { id: d.id, remove: true });
      }).not.toThrow();
    }
  });

  it('does not follow an IFD that points at itself', () => {
    const looping = Uint8Array.from([...text('II'), ...u16(42), ...u32(8), ...u16(1), ...u16(0x8769), ...u16(4), ...u32(1), ...u32(8), ...u32(8)]);
    expect(() => readImageMetadata(jpeg(looping))).not.toThrow();
  });
});
