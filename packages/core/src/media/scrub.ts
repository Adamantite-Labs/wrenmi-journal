import { recogniseAudio, scrubAudio, type AudioScrubFormat } from './audio.js';

export type ScrubbedFormat = 'jpeg' | 'png' | 'webp' | AudioScrubFormat | 'unrecognised';

export interface ScrubResult {
  readonly bytes: Uint8Array;
  readonly recognised: boolean;
  readonly format: ScrubbedFormat;
  readonly removedBytes: number;
}

const unchanged = (bytes: Uint8Array): ScrubResult => ({
  bytes,
  recognised: false,
  format: 'unrecognised',
  removedBytes: 0,
});

const be16 = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;
const le32 = (b: Uint8Array, at: number): number =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

const ascii = (b: Uint8Array, at: number, len: number): string =>
  String.fromCharCode(...b.subarray(at, at + len));

function concat(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const JPEG_APP0 = 0xe0;
const JPEG_APP1 = 0xe1;
const JPEG_APP2 = 0xe2;
const JPEG_APP14 = 0xee;
const JPEG_COM = 0xfe;
const JPEG_SOS = 0xda;

function orientationOf(app1: Uint8Array): number | undefined {
  if (app1.length < 14 || ascii(app1, 0, 4) !== 'Exif') return undefined;
  const tiff = 6;
  const order = ascii(app1, tiff, 2);
  if (order !== 'II' && order !== 'MM') return undefined;
  const big = order === 'MM';
  const u16 = (at: number): number =>
    big ? be16(app1, at) : app1[at]! | (app1[at + 1]! << 8);
  const u32 = (at: number): number =>
    big
      ? ((app1[at]! << 24) | (app1[at + 1]! << 16) | (app1[at + 2]! << 8) | app1[at + 3]!) >>> 0
      : le32(app1, at);

  const ifd0 = tiff + u32(tiff + 4);
  if (ifd0 + 2 > app1.length) return undefined;
  const count = u16(ifd0);
  for (let i = 0; i < count; i++) {
    const entry = ifd0 + 2 + i * 12;
    if (entry + 12 > app1.length) break;
    if (u16(entry) !== 0x0112) continue;
    const value = u16(entry + 8);
    return value >= 1 && value <= 8 ? value : undefined;
  }
  return undefined;
}

function orientationApp1(orientation: number): Uint8Array {
  const body = new Uint8Array(32);
  body.set([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
  body.set([0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08], 6);
  body.set([0x00, 0x01], 14);
  body.set([0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01], 16);
  body.set([(orientation >> 8) & 0xff, orientation & 0xff, 0x00, 0x00], 24);
  body.set([0x00, 0x00, 0x00, 0x00], 28);
  const length = body.length + 2;
  return concat([
    Uint8Array.from([0xff, JPEG_APP1, (length >> 8) & 0xff, length & 0xff]),
    body,
  ]);
}

function scrubJpeg(bytes: Uint8Array): ScrubResult {
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let orientation: number | undefined;
  let at = 2;

  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return unchanged(bytes);
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    const length = be16(bytes, at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return unchanged(bytes);
    const payload = bytes.subarray(at + 4, at + 2 + length);

    let keep: boolean;
    if (marker === JPEG_APP0 || marker === JPEG_APP14) {
      keep = true;
    } else if (marker === JPEG_APP2) {
      keep = ascii(payload, 0, 11) === 'ICC_PROFILE';
    } else if (marker === JPEG_APP1) {
      orientation ??= orientationOf(payload);
      keep = false;
    } else if (marker === JPEG_COM || (marker >= 0xe0 && marker <= 0xef)) {
      keep = false;
    } else {
      keep = true;
    }

    if (keep) kept.push(bytes.subarray(at, at + 2 + length));
    at += 2 + length;

    if (marker === JPEG_SOS) {
      kept.push(bytes.subarray(at));
      break;
    }
  }

  const out =
    orientation === undefined || orientation === 1
      ? concat(kept)
      : concat([kept[0]!, orientationApp1(orientation), ...kept.slice(1)]);

  return {
    bytes: out,
    recognised: true,
    format: 'jpeg',
    removedBytes: Math.max(0, bytes.length - out.length),
  };
}

const PNG_KEEP = new Set([
  'IHDR', 'PLTE', 'IDAT', 'IEND',
  'tRNS', 'gAMA', 'cHRM', 'sRGB', 'iCCP', 'sBIT', 'bKGD', 'hIST', 'sPLT',
  'acTL', 'fcTL', 'fdAT',
]);

function scrubPng(bytes: Uint8Array): ScrubResult {
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;

  while (at + 8 <= bytes.length) {
    const length = ((bytes[at]! << 24) | (bytes[at + 1]! << 16) | (bytes[at + 2]! << 8) | bytes[at + 3]!) >>> 0;
    const type = ascii(bytes, at + 4, 4);
    const end = at + 12 + length;
    if (end > bytes.length) return unchanged(bytes);
    if (PNG_KEEP.has(type)) kept.push(bytes.subarray(at, end));
    at = end;
    if (type === 'IEND') break;
  }

  const out = concat(kept);
  return {
    bytes: out,
    recognised: true,
    format: 'png',
    removedBytes: Math.max(0, bytes.length - out.length),
  };
}

function scrubWebp(bytes: Uint8Array): ScrubResult {
  const chunks: Uint8Array[] = [];
  let vp8x: Uint8Array | undefined;
  let at = 12;

  while (at + 8 <= bytes.length) {
    const fourcc = ascii(bytes, at, 4);
    const size = le32(bytes, at + 4);
    const end = at + 8 + size + (size % 2);
    if (end > bytes.length) return unchanged(bytes);
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      const chunk = bytes.slice(at, end);
      if (fourcc === 'VP8X') vp8x = chunk;
      chunks.push(chunk);
    }
    at = end;
  }

  if (vp8x !== undefined && vp8x.length >= 9) vp8x[8] = vp8x[8]! & ~0b0000_1100;

  const body = concat(chunks);
  const out = new Uint8Array(12 + body.length);
  out.set(bytes.subarray(0, 12));
  out.set(body, 12);
  const riffSize = 4 + body.length;
  out[4] = riffSize & 0xff;
  out[5] = (riffSize >> 8) & 0xff;
  out[6] = (riffSize >> 16) & 0xff;
  out[7] = (riffSize >> 24) & 0xff;

  return {
    bytes: out,
    recognised: true,
    format: 'webp',
    removedBytes: Math.max(0, bytes.length - out.length),
  };
}

export function recogniseFormat(bytes: Uint8Array): ScrubbedFormat {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'jpeg';
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    ascii(bytes, 1, 3) === 'PNG' &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a
  ) {
    return 'png';
  }
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') {
    return 'webp';
  }
  return recogniseAudio(bytes) ?? 'unrecognised';
}

export function scrubMetadata(bytes: Uint8Array): ScrubResult {
  const format = recogniseFormat(bytes);
  switch (format) {
    case 'jpeg':
      return scrubJpeg(bytes);
    case 'png':
      return scrubPng(bytes);
    case 'webp':
      return scrubWebp(bytes);
    case 'mp3':
    case 'mp4':
    case 'wav':
    case 'flac': {
      const done = scrubAudio(bytes, format);
      return done === null ? unchanged(bytes) : { ...done, recognised: true };
    }
    case 'unrecognised':
      return unchanged(bytes);
  }
}

export type MetadataState = 'present' | 'clean' | 'unreadable' | 'unsupported';

export function metadataStateOf(bytes: Uint8Array): MetadataState {
  if (recogniseFormat(bytes) === 'unrecognised') return 'unsupported';
  const scrubbed = scrubMetadata(bytes);
  if (!scrubbed.recognised) return 'unreadable';
  if (scrubbed.removedBytes > 0) return 'present';
  if (scrubbed.bytes.length !== bytes.length) return 'present';
  for (let i = 0; i < bytes.length; i += 1) if (scrubbed.bytes[i] !== bytes[i]) return 'present';
  return 'clean';
}
