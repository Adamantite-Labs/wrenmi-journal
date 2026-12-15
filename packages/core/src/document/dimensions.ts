export interface PixelSize {
  readonly width: number;
  readonly height: number;
}

function u16be(b: Uint8Array, at: number): number {
  return ((b[at] ?? 0) << 8) | (b[at + 1] ?? 0);
}
function u16le(b: Uint8Array, at: number): number {
  return (b[at] ?? 0) | ((b[at + 1] ?? 0) << 8);
}
function u24le(b: Uint8Array, at: number): number {
  return u16le(b, at) | ((b[at + 2] ?? 0) << 16);
}
function u32be(b: Uint8Array, at: number): number {
  return ((u16be(b, at) << 16) >>> 0) + u16be(b, at + 2);
}

function sane(width: number, height: number): PixelSize | null {
  return width > 0 && height > 0 && width <= 65535 && height <= 65535 ? { width, height } : null;
}

export function pixelSize(mediaType: string, b: Uint8Array): PixelSize | null {
  switch (mediaType) {
    case 'image/png':
      return b.length >= 24 ? sane(u32be(b, 16), u32be(b, 20)) : null;
    case 'image/gif':
      return b.length >= 10 ? sane(u16le(b, 6), u16le(b, 8)) : null;
    case 'image/jpeg':
      return jpegSize(b);
    case 'image/webp':
      return webpSize(b);
    default:
      return null;
  }
}

function jpegSize(b: Uint8Array): PixelSize | null {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let at = 2;
  while (at + 9 < b.length) {
    if (b[at] !== 0xff) return null;
    const marker = b[at + 1] as number;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      return sane(u16be(b, at + 7), u16be(b, at + 5));
    }
    if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    at += 2 + u16be(b, at + 2);
  }
  return null;
}

function webpSize(b: Uint8Array): PixelSize | null {
  if (b.length < 30) return null;
  const tag = String.fromCharCode(b[12] ?? 0, b[13] ?? 0, b[14] ?? 0, b[15] ?? 0);
  if (tag === 'VP8 ') return sane(u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
  if (tag === 'VP8L') {
    const bits = (b[21] ?? 0) | ((b[22] ?? 0) << 8) | ((b[23] ?? 0) << 16) | ((b[24] ?? 0) << 24);
    return sane((bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1);
  }
  if (tag === 'VP8X') return sane(u24le(b, 24) + 1, u24le(b, 27) + 1);
  return null;
}

export const PAGE_WIDTH_CM = 16;

export function placedSize(size: PixelSize | null, widthPx: number | null): { readonly widthCm: number; readonly heightCm: number } {
  if (size === null) return { widthCm: 12, heightCm: 9 };
  const wantPx = widthPx !== null && widthPx > 0 ? widthPx : size.width;
  const widthCm = Math.min(PAGE_WIDTH_CM, (wantPx * 2.54) / 96);
  return { widthCm, heightCm: (widthCm * size.height) / size.width };
}
