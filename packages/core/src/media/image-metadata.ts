import { fromUtf8, utf8 } from '../crypto/bytes.js';

export type ImageDetailGroup = 'description' | 'when' | 'camera' | 'location' | 'other';

export type ImageDetailKind = 'text' | 'date' | 'integer' | 'number' | 'location' | 'fixed';

export interface ImageDetail {
  readonly id: string;
  readonly group: ImageDetailGroup;
  readonly label: string;
  readonly value: string;
  readonly kind: ImageDetailKind;
  readonly edit?: string;
}

export type ImageDetailChange =
  | { readonly id: string; readonly value: string }
  | { readonly id: string; readonly remove: true };

export type ImageDetailRefusal =
  | 'unreadable'
  | 'not-found'
  | 'not-editable'
  | 'invalid-value'
  | 'too-large';

export const IMAGE_DETAIL_TEXT_MAX = 2000;

const ascii = (b: Uint8Array, at: number, len: number): string => {
  let out = '';
  for (let i = at; i < at + len && i < b.length; i += 1) out += String.fromCharCode(b[i]!);
  return out;
};

const latin1 = (b: Uint8Array): string => ascii(b, 0, b.length);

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

const be16 = (b: Uint8Array, at: number): number => (b[at]! << 8) | b[at + 1]!;
const be32 = (b: Uint8Array, at: number): number =>
  ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const le32 = (b: Uint8Array, at: number): number =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

function putBe32(out: Uint8Array, at: number, value: number): void {
  out[at] = (value >>> 24) & 0xff;
  out[at + 1] = (value >>> 16) & 0xff;
  out[at + 2] = (value >>> 8) & 0xff;
  out[at + 3] = value & 0xff;
}

function putLe32(out: Uint8Array, at: number, value: number): void {
  out[at] = value & 0xff;
  out[at + 1] = (value >>> 8) & 0xff;
  out[at + 2] = (value >>> 16) & 0xff;
  out[at + 3] = (value >>> 24) & 0xff;
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(parts: readonly Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (const byte of p) c = CRC_TABLE[(c ^ byte) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const EXIF_PREFIX = Uint8Array.from([0x45, 0x78, 0x69, 0x66, 0x00, 0x00]);
const startsWith = (b: Uint8Array, text: string): boolean => ascii(b, 0, text.length) === text;

type IfdName = '0' | 'exif' | 'gps' | 'interop' | '1';
const IFD_ORDER: readonly IfdName[] = ['0', 'exif', 'gps', 'interop', '1'];

interface Entry {
  readonly tag: number;
  readonly type: number;
  readonly count: number;
  readonly data: Uint8Array;
}

interface Tiff {
  readonly big: boolean;
  readonly ifds: Map<IfdName, Entry[]>;
  thumbnail: Uint8Array | null;
  readonly movable: boolean;
}

const TYPE_SIZE = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8] as const;
const MAX_ENTRIES = 1000;

const POINTER_EXIF = 0x8769;
const POINTER_GPS = 0x8825;
const POINTER_INTEROP = 0xa005;
const THUMB_OFFSET = 0x0201;
const THUMB_LENGTH = 0x0202;
const OFFSET_TAGS = new Set([0x0111, 0x0117, 0x0144, 0x0145, 0x014a]);

function readers(t: Uint8Array, big: boolean) {
  const u16 = (at: number): number => (big ? be16(t, at) : t[at]! | (t[at + 1]! << 8));
  const u32 = (at: number): number => (big ? be32(t, at) : le32(t, at));
  return { u16, u32 };
}

function parseTiff(t: Uint8Array): Tiff | null {
  if (t.length < 8) return null;
  const order = ascii(t, 0, 2);
  if (order !== 'II' && order !== 'MM') return null;
  const big = order === 'MM';
  const { u16, u32 } = readers(t, big);
  if (u16(2) !== 42) return null;

  const ifds = new Map<IfdName, Entry[]>();
  const seen = new Set<number>();
  let movable = true;
  let thumbnail: Uint8Array | null = null;

  const readIfd = (offset: number): { entries: Entry[]; next: number } | null => {
    if (seen.has(offset) || offset < 8 || offset + 2 > t.length) return null;
    seen.add(offset);
    const n = u16(offset);
    if (n > MAX_ENTRIES || offset + 2 + n * 12 + 4 > t.length) return null;
    const entries: Entry[] = [];
    for (let i = 0; i < n; i += 1) {
      const at = offset + 2 + i * 12;
      const tag = u16(at);
      const type = u16(at + 2);
      const count = u32(at + 4);
      const unit = type >= 1 && type <= 12 ? TYPE_SIZE[type]! : 0;
      if (unit === 0) return null;
      const size = unit * count;
      if (!Number.isSafeInteger(size) || size > t.length) return null;
      let data: Uint8Array;
      if (size <= 4) {
        data = t.slice(at + 8, at + 8 + size);
      } else {
        const from = u32(at + 8);
        if (from + size > t.length) return null;
        data = t.slice(from, from + size);
      }
      entries.push({ tag, type, count, data });
    }
    return { entries, next: u32(offset + 2 + n * 12) };
  };

  const pointerOf = (e: Entry): number | null => {
    if ((e.type !== 4 && e.type !== 13) || e.count !== 1 || e.data.length !== 4) return null;
    return big ? be32(e.data, 0) : le32(e.data, 0);
  };

  const ifd0 = readIfd(u32(4));
  if (ifd0 === null) return null;

  const take = (name: IfdName, entries: Entry[]): Entry[] => {
    const kept: Entry[] = [];
    for (const e of entries) {
      if (name === '0' && (e.tag === POINTER_EXIF || e.tag === POINTER_GPS)) {
        const at = pointerOf(e);
        const sub = at === null ? null : readIfd(at);
        if (sub === null) continue;
        ifds.set(e.tag === POINTER_EXIF ? 'exif' : 'gps', take(e.tag === POINTER_EXIF ? 'exif' : 'gps', sub.entries));
        continue;
      }
      if (name === 'exif' && e.tag === POINTER_INTEROP) {
        const at = pointerOf(e);
        const sub = at === null ? null : readIfd(at);
        if (sub !== null) ifds.set('interop', take('interop', sub.entries));
        continue;
      }
      if (name === '1' && (e.tag === THUMB_OFFSET || e.tag === THUMB_LENGTH)) continue;
      if (OFFSET_TAGS.has(e.tag)) movable = false;
      kept.push(e);
    }
    return kept;
  };

  ifds.set('0', take('0', ifd0.entries));

  if (ifd0.next !== 0) {
    const ifd1 = readIfd(ifd0.next);
    if (ifd1 !== null) {
      const offset = ifd1.entries.find((e) => e.tag === THUMB_OFFSET);
      const length = ifd1.entries.find((e) => e.tag === THUMB_LENGTH);
      const from = offset === undefined ? null : numbersOf(offset, big)[0];
      const len = length === undefined ? null : numbersOf(length, big)[0];
      if (from != null && len != null && from + len <= t.length) thumbnail = t.slice(from, from + len);
      ifds.set('1', take('1', ifd1.entries));
    }
  }

  return { big, ifds, thumbnail, movable };
}

function writeTiff(tiff: Tiff): Uint8Array {
  const { big } = tiff;
  const u16 = (v: number): Uint8Array => (big ? Uint8Array.from([v >> 8, v & 0xff]) : Uint8Array.from([v & 0xff, v >> 8]));
  const u32 = (v: number): Uint8Array => {
    const out = new Uint8Array(4);
    if (big) putBe32(out, 0, v);
    else putLe32(out, 0, v);
    return out;
  };

  const has = (name: IfdName): boolean => (tiff.ifds.get(name)?.length ?? 0) > 0;
  const present: IfdName[] = IFD_ORDER.filter((name) => {
    if (name === '0') return true;
    if (name === 'exif') return has('exif') || has('interop');
    if (name === '1') return has('1') && tiff.thumbnail !== null;
    return has(name);
  });

  const pointers = new Set<Entry>();
  const POINTER = (tag: number): Entry => {
    const e: Entry = { tag, type: 4, count: 1, data: new Uint8Array(4) };
    pointers.add(e);
    return e;
  };
  const lists = new Map<IfdName, Entry[]>();
  for (const name of present) {
    const own = [...(tiff.ifds.get(name) ?? [])];
    if (name === '0') {
      if (present.includes('exif')) own.push(POINTER(POINTER_EXIF));
      if (present.includes('gps')) own.push(POINTER(POINTER_GPS));
    }
    if (name === 'exif' && present.includes('interop')) own.push(POINTER(POINTER_INTEROP));
    if (name === '1') own.push(POINTER(THUMB_OFFSET), { tag: THUMB_LENGTH, type: 4, count: 1, data: u32(tiff.thumbnail!.length) });
    own.sort((a, b) => a.tag - b.tag);
    lists.set(name, own);
  }

  const start = new Map<IfdName, number>();
  let at = 8;
  for (const name of present) {
    start.set(name, at);
    const entries = lists.get(name)!;
    at += 2 + entries.length * 12 + 4;
    for (const e of entries) if (e.data.length > 4) at += e.data.length + (e.data.length % 2);
  }
  const thumbAt = at;
  const total = at + (present.includes('1') ? tiff.thumbnail!.length : 0);

  const pointerValue = (tag: number): number => {
    if (tag === POINTER_EXIF) return start.get('exif')!;
    if (tag === POINTER_GPS) return start.get('gps')!;
    if (tag === POINTER_INTEROP) return start.get('interop')!;
    return thumbAt;
  };

  const out = new Uint8Array(total);
  out.set(big ? [0x4d, 0x4d, 0x00, 0x2a] : [0x49, 0x49, 0x2a, 0x00], 0);
  out.set(u32(8), 4);
  for (const name of present) {
    const entries = lists.get(name)!;
    let w = start.get(name)!;
    let data = w + 2 + entries.length * 12 + 4;
    out.set(u16(entries.length), w);
    w += 2;
    for (const e of entries) {
      out.set(u16(e.tag), w);
      out.set(u16(e.type), w + 2);
      out.set(u32(e.count), w + 4);
      if (pointers.has(e)) {
        out.set(u32(pointerValue(e.tag)), w + 8);
      } else if (e.data.length <= 4) {
        out.set(e.data, w + 8);
      } else {
        out.set(u32(data), w + 8);
        out.set(e.data, data);
        data += e.data.length + (e.data.length % 2);
      }
      w += 12;
    }
    const next = name === '0' && present.includes('1') ? start.get('1')! : 0;
    out.set(u32(next), w);
  }
  if (present.includes('1')) out.set(tiff.thumbnail!, thumbAt);
  return out;
}

function tiffIsEmpty(tiff: Tiff): boolean {
  for (const name of IFD_ORDER) if ((tiff.ifds.get(name)?.length ?? 0) > 0 && name !== 'interop') return false;
  return true;
}

function numbersOf(e: Entry, big: boolean): number[] {
  const d = e.data;
  const view = new DataView(d.buffer, d.byteOffset, d.byteLength);
  const le = !big;
  const out: number[] = [];
  for (let i = 0; i < e.count; i += 1) {
    switch (e.type) {
      case 1:
      case 7:
        out.push(d[i]!);
        break;
      case 6:
        out.push(view.getInt8(i));
        break;
      case 3:
        out.push(view.getUint16(i * 2, le));
        break;
      case 8:
        out.push(view.getInt16(i * 2, le));
        break;
      case 4:
        out.push(view.getUint32(i * 4, le));
        break;
      case 9:
        out.push(view.getInt32(i * 4, le));
        break;
      case 5: {
        const den = view.getUint32(i * 8 + 4, le);
        out.push(den === 0 ? 0 : view.getUint32(i * 8, le) / den);
        break;
      }
      case 10: {
        const den = view.getInt32(i * 8 + 4, le);
        out.push(den === 0 ? 0 : view.getInt32(i * 8, le) / den);
        break;
      }
      case 11:
        out.push(view.getFloat32(i * 4, le));
        break;
      case 12:
        out.push(view.getFloat64(i * 8, le));
        break;
      default:
        return out;
    }
  }
  return out;
}

function fractionOf(e: Entry, big: boolean): [number, number] | null {
  if ((e.type !== 5 && e.type !== 10) || e.data.length < 8) return null;
  const view = new DataView(e.data.buffer, e.data.byteOffset, e.data.byteLength);
  return e.type === 5
    ? [view.getUint32(0, !big), view.getUint32(4, !big)]
    : [view.getInt32(0, !big), view.getInt32(4, !big)];
}

function textOf(e: Entry): string {
  let end = e.data.length;
  while (end > 0 && e.data[end - 1] === 0) end -= 1;
  return fromUtf8(e.data.subarray(0, end)).trim();
}

function ucs2Of(data: Uint8Array): string {
  let out = '';
  for (let i = 0; i + 1 < data.length; i += 2) {
    const code = data[i]! | (data[i + 1]! << 8);
    if (code === 0) break;
    out += String.fromCharCode(code);
  }
  return out.trim();
}

function userCommentOf(e: Entry, big: boolean): string {
  const head = ascii(e.data, 0, 8);
  const body = e.data.subarray(8);
  if (head.startsWith('UNICODE')) {
    let out = '';
    for (let i = 0; i + 1 < body.length; i += 2) {
      const code = big ? (body[i]! << 8) | body[i + 1]! : body[i]! | (body[i + 1]! << 8);
      if (code === 0) break;
      out += String.fromCharCode(code);
    }
    return out.trim();
  }
  let end = body.length;
  while (end > 0 && (body[end - 1] === 0 || body[end - 1] === 0x20)) end -= 1;
  return fromUtf8(body.subarray(0, end)).trim();
}

const trimNumber = (n: number, places = 4): string => {
  const fixed = n.toFixed(places);
  return fixed.includes('.') ? fixed.replace(/0+$/, '').replace(/\.$/, '') : fixed;
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DATE = /^(\d{4})[:-](\d{2})[:-](\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/;

function dateShown(raw: string): string {
  const m = DATE.exec(raw.trim());
  if (m === null) return raw;
  const month = MONTHS[Number(m[2]) - 1];
  if (month === undefined) return raw;
  const day = `${String(Number(m[3]))} ${month} ${m[1]!}`;
  return m[4] === undefined ? day : `${day}, ${m[4]}:${m[5]!}${m[6] === undefined ? '' : `:${m[6]}`}`;
}

const dateEdit = (raw: string): string => {
  const m = DATE.exec(raw.trim());
  return m === null ? raw : `${m[1]!}-${m[2]!}-${m[3]!}${m[4] === undefined ? '' : ` ${m[4]}:${m[5]!}:${m[6] ?? '00'}`}`;
};

type Format = 'exposure' | 'aperture' | 'mm' | 'ev' | 'm' | 'degrees' | 'speed';
type Encoding = 'ucs2' | 'comment';

interface Known {
  readonly label: string;
  readonly group: ImageDetailGroup;
  readonly date?: true;
  readonly format?: Format;
  readonly encoding?: Encoding;
  readonly names?: Readonly<Record<number, string>>;
  readonly fixed?: true;
}

const EXPOSURE_PROGRAM = { 0: 'Not stated', 1: 'Manual', 2: 'Automatic', 3: 'Aperture priority', 4: 'Shutter priority', 5: 'Creative', 6: 'Action', 7: 'Portrait', 8: 'Landscape' };
const METERING = { 0: 'Unknown', 1: 'Average', 2: 'Centre-weighted', 3: 'Spot', 4: 'Multi-spot', 5: 'Pattern', 6: 'Partial', 255: 'Other' };
const WHITE_BALANCE = { 0: 'Automatic', 1: 'Manual' };
const EXPOSURE_MODE = { 0: 'Automatic', 1: 'Manual', 2: 'Bracketed' };
const SCENE = { 0: 'Standard', 1: 'Landscape', 2: 'Portrait', 3: 'Night' };

const KNOWN: ReadonlyMap<string, Known> = new Map<string, Known>([
  ['0:270', { label: 'Description', group: 'description' }],
  ['0:315', { label: 'Author', group: 'description' }],
  ['0:33432', { label: 'Copyright', group: 'description' }],
  ['0:40091', { label: 'Title', group: 'description', encoding: 'ucs2' }],
  ['0:40092', { label: 'Comment', group: 'description', encoding: 'ucs2' }],
  ['0:40093', { label: 'Author (Windows)', group: 'description', encoding: 'ucs2' }],
  ['0:40094', { label: 'Keywords', group: 'description', encoding: 'ucs2' }],
  ['0:40095', { label: 'Subject', group: 'description', encoding: 'ucs2' }],
  ['exif:37510', { label: 'User comment', group: 'description', encoding: 'comment' }],
  ['0:306', { label: 'Date modified', group: 'when', date: true }],
  ['exif:36867', { label: 'Date taken', group: 'when', date: true }],
  ['exif:36868', { label: 'Date digitised', group: 'when', date: true }],
  ['exif:36880', { label: 'Time zone (modified)', group: 'when' }],
  ['exif:36881', { label: 'Time zone (taken)', group: 'when' }],
  ['exif:36882', { label: 'Time zone (digitised)', group: 'when' }],
  ['0:271', { label: 'Camera maker', group: 'camera' }],
  ['0:272', { label: 'Camera model', group: 'camera' }],
  ['0:305', { label: 'Software', group: 'camera' }],
  ['exif:42032', { label: 'Camera owner', group: 'camera' }],
  ['exif:42033', { label: 'Camera serial number', group: 'camera' }],
  ['exif:42035', { label: 'Lens maker', group: 'camera' }],
  ['exif:42036', { label: 'Lens model', group: 'camera' }],
  ['exif:42037', { label: 'Lens serial number', group: 'camera' }],
  ['exif:37500', { label: 'Maker notes', group: 'camera', fixed: true }],
  ['exif:33434', { label: 'Exposure time', group: 'camera', format: 'exposure' }],
  ['exif:33437', { label: 'Aperture', group: 'camera', format: 'aperture' }],
  ['exif:34855', { label: 'ISO', group: 'camera' }],
  ['exif:37380', { label: 'Exposure compensation', group: 'camera', format: 'ev' }],
  ['exif:37386', { label: 'Focal length', group: 'camera', format: 'mm' }],
  ['exif:41989', { label: 'Focal length (35 mm equivalent)', group: 'camera', format: 'mm' }],
  ['exif:34850', { label: 'Exposure program', group: 'camera', names: EXPOSURE_PROGRAM, fixed: true }],
  ['exif:37383', { label: 'Metering', group: 'camera', names: METERING, fixed: true }],
  ['exif:37385', { label: 'Flash', group: 'camera', fixed: true }],
  ['exif:41987', { label: 'White balance', group: 'camera', names: WHITE_BALANCE, fixed: true }],
  ['exif:41986', { label: 'Exposure mode', group: 'camera', names: EXPOSURE_MODE, fixed: true }],
  ['exif:41990', { label: 'Scene type', group: 'camera', names: SCENE, fixed: true }],
  ['exif:42016', { label: 'Unique image ID', group: 'other' }],
  ['gps:29', { label: 'GPS date', group: 'location', fixed: true }],
  ['gps:7', { label: 'GPS time', group: 'location', fixed: true }],
  ['gps:18', { label: 'Map datum', group: 'location' }],
]);

const STRUCTURAL: ReadonlySet<string> = new Set([
  ...[256, 257, 258, 259, 262, 274, 277, 282, 283, 284, 296, 513, 514, 529, 530, 531, 532, 318, 319].map((t) => `0:${String(t)}`),
  ...[36864, 40960, 40961, 37121, 37122, 40962, 40963].map((t) => `exif:${String(t)}`),
  'gps:0',
]);

const GPS_REF: ReadonlyMap<number, number> = new Map([
  [6, 5], [13, 12], [15, 14], [17, 16], [20, 19], [22, 21], [24, 23], [26, 25],
]);
const GPS_LABEL: ReadonlyMap<number, [string, Format]> = new Map([
  [6, ['Altitude', 'm']],
  [13, ['Speed', 'speed']],
  [15, ['Direction of travel', 'degrees']],
  [17, ['Direction faced', 'degrees']],
  [24, ['Bearing to destination', 'degrees']],
]);
const GPS_REF_TAGS = new Set([...GPS_REF.values(), 1, 2, 3, 4]);

const tagHex = (tag: number): string => `0x${tag.toString(16).padStart(4, '0')}`;

function formatted(format: Format, n: number, frac: [number, number] | null): string {
  switch (format) {
    case 'exposure':
      if (n >= 1 || n === 0) return `${trimNumber(n, 1)} s`;
      if (frac !== null && frac[0] === 1) return `1/${String(frac[1])} s`;
      return `1/${String(Math.round(1 / n))} s`;
    case 'aperture':
      return `f/${trimNumber(n, 1)}`;
    case 'mm':
      return `${trimNumber(n, 1)} mm`;
    case 'ev':
      return `${n > 0 ? '+' : ''}${trimNumber(n, 2)} EV`;
    case 'm':
      return `${trimNumber(n, 1)} m`;
    case 'degrees':
      return `${trimNumber(n, 1)}°`;
    case 'speed':
      return trimNumber(n, 1);
  }
}

function editOfNumber(format: Format | undefined, n: number, frac: [number, number] | null): string {
  if (format === 'exposure' && frac !== null && n < 1 && n > 0) return frac[0] === 1 ? `1/${String(frac[1])}` : `1/${String(Math.round(1 / n))}`;
  return trimNumber(n, 6);
}

function genericValue(e: Entry, big: boolean): string {
  if (e.type === 2) return textOf(e);
  if ((e.type === 1 || e.type === 7) && e.count > 16) return `${String(e.count)} bytes of data`;
  const numbers = numbersOf(e, big);
  if (numbers.length > 8) return `${String(numbers.length)} values`;
  return numbers.map((n) => trimNumber(n)).join(', ');
}

function sizeSaid(bytes: number): string {
  return bytes < 1024 ? `${String(bytes)} bytes` : `${trimNumber(bytes / 1024, 1)} KB`;
}

function coordinate(gps: readonly Entry[], value: number, ref: number, big: boolean): number | null {
  const entry = gps.find((e) => e.tag === value);
  if (entry === undefined) return null;
  const [d = 0, m = 0, s = 0] = numbersOf(entry, big);
  const sign = gps.find((e) => e.tag === ref);
  const negative = sign !== undefined && /^[SW]/i.test(textOf(sign));
  const degrees = d + m / 60 + s / 3600;
  return Number.isFinite(degrees) ? (negative ? -degrees : degrees) : null;
}

function exifDetails(tiff: Tiff): ImageDetail[] {
  const { big } = tiff;
  const out: ImageDetail[] = [];

  for (const name of ['0', 'exif', 'gps'] as const) {
    const entries = tiff.ifds.get(name) ?? [];
    if (name === 'gps') {
      const lat = coordinate(entries, 2, 1, big);
      const lon = coordinate(entries, 4, 3, big);
      if (lat !== null || lon !== null) {
        const said = (n: number | null, pos: string, neg: string): string =>
          n === null ? '—' : `${Math.abs(n).toFixed(5)}° ${n < 0 ? neg : pos}`;
        out.push({
          id: 'gps:location',
          group: 'location',
          label: 'Location',
          value: `${said(lat, 'N', 'S')}, ${said(lon, 'E', 'W')}`,
          kind: 'location',
          edit: `${lat === null ? '' : trimNumber(lat, 6)}, ${lon === null ? '' : trimNumber(lon, 6)}`,
        });
      }
    }

    for (const e of entries) {
      const key = `${name}:${String(e.tag)}`;
      if (STRUCTURAL.has(key)) continue;
      if (name === 'gps' && GPS_REF_TAGS.has(e.tag)) continue;
      const id = `exif:${name}:${String(e.tag)}`;
      const known = KNOWN.get(key);
      const gpsLabel = name === 'gps' ? GPS_LABEL.get(e.tag) : undefined;
      const label = known?.label ?? gpsLabel?.[0] ?? (name === 'gps' ? `Location data (${tagHex(e.tag)})` : `Unnamed detail (${tagHex(e.tag)})`);
      const group = known?.group ?? (name === 'gps' ? 'location' : 'other');
      const push = (value: string, kind: ImageDetailKind, edit?: string): void => {
        out.push(edit === undefined || kind === 'fixed' ? { id, group, label, value, kind: 'fixed' } : { id, group, label, value, kind, edit });
      };

      if (known?.encoding === 'ucs2') {
        push(ucs2Of(e.data), 'text', ucs2Of(e.data));
        continue;
      }
      if (known?.encoding === 'comment') {
        const said = userCommentOf(e, big);
        push(said, 'text', said);
        continue;
      }
      if (e.tag === 37500 && name === 'exif') {
        push(`The camera maker's own data (${sizeSaid(e.data.length)})`, 'fixed');
        continue;
      }
      if (e.tag === 37385 && name === 'exif') {
        const n = numbersOf(e, big)[0] ?? 0;
        push(n & 1 ? 'Fired' : 'Did not fire', 'fixed');
        continue;
      }
      if (name === 'gps' && e.tag === 7) {
        const [h = 0, m = 0, s = 0] = numbersOf(e, big);
        const two = (n: number): string => String(Math.floor(n)).padStart(2, '0');
        push(`${two(h)}:${two(m)}:${two(s)} UTC`, 'fixed');
        continue;
      }
      if (e.type === 2) {
        const said = textOf(e);
        if (known?.date === true) push(dateShown(said), known.fixed === true ? 'fixed' : 'date', dateEdit(said));
        else push(name === 'gps' && e.tag === 29 ? dateShown(said) : said, known?.fixed === true ? 'fixed' : 'text', said);
        continue;
      }
      if (e.count === 1 && known?.names !== undefined) {
        const n = numbersOf(e, big)[0] ?? 0;
        push(known.names[n] ?? String(n), 'fixed');
        continue;
      }
      const format = known?.format ?? gpsLabel?.[1];
      if (e.count === 1 && (e.type === 5 || e.type === 10)) {
        let n = numbersOf(e, big)[0] ?? 0;
        if (name === 'gps' && e.tag === 6) {
          const ref = entries.find((r) => r.tag === 5);
          if (ref !== undefined && ref.data[0] === 1) n = -n;
        }
        const frac = fractionOf(e, big);
        push(format === undefined ? trimNumber(n) : formatted(format, n, frac), 'number', editOfNumber(format, n, frac));
        continue;
      }
      if (e.count === 1 && (e.type === 3 || e.type === 4)) {
        const n = numbersOf(e, big)[0] ?? 0;
        push(format === undefined ? String(n) : formatted(format, n, null), known?.fixed === true ? 'fixed' : 'integer', String(n));
        continue;
      }
      push(genericValue(e, big), 'fixed');
    }
  }

  if (tiff.ifds.has('1') && tiff.thumbnail !== null) {
    out.push({
      id: 'exif:thumbnail',
      group: 'other',
      label: 'Small preview picture',
      value: `A small copy the camera saved inside the file (${sizeSaid(tiff.thumbnail.length)})`,
      kind: 'fixed',
    });
  }
  return out;
}

function encodeText(text: string, big: boolean, encoding: Encoding | undefined): { type: number; data: Uint8Array } {
  if (encoding === 'ucs2') {
    const data = new Uint8Array(text.length * 2 + 2);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      data[i * 2] = code & 0xff;
      data[i * 2 + 1] = code >> 8;
    }
    return { type: 1, data };
  }
  if (encoding === 'comment') {
    if (Array.from(text).every((c) => c.charCodeAt(0) <= 0x7f)) return { type: 7, data: concat([Uint8Array.from('ASCII\0\0\0', (c) => c.charCodeAt(0)), utf8(text)]) };
    const body = new Uint8Array(text.length * 2);
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      body[i * 2] = big ? code >> 8 : code & 0xff;
      body[i * 2 + 1] = big ? code & 0xff : code >> 8;
    }
    return { type: 7, data: concat([Uint8Array.from('UNICODE\0', (c) => c.charCodeAt(0)), body]) };
  }
  return { type: 2, data: concat([utf8(text), Uint8Array.of(0)]) };
}

function rational(n: number, signed: boolean, big: boolean, fraction?: [number, number]): Uint8Array {
  let [num, den] = fraction ?? [0, 1];
  if (fraction === undefined) {
    den = Number.isInteger(n) ? 1 : 10000;
    num = Math.round(n * den);
  }
  const out = new Uint8Array(8);
  const view = new DataView(out.buffer);
  if (signed) {
    view.setInt32(0, num, !big);
    view.setInt32(4, den, !big);
  } else {
    view.setUint32(0, num, !big);
    view.setUint32(4, den, !big);
  }
  return out;
}

function parseNumber(raw: string): { n: number; fraction?: [number, number] } | null {
  const text = raw.trim().replace(',', '.');
  const frac = /^(-?\d+)\s*\/\s*(\d+)$/.exec(text);
  if (frac !== null) {
    const num = Number(frac[1]);
    const den = Number(frac[2]);
    return den === 0 ? null : { n: num / den, fraction: [num, den] };
  }
  if (!/^-?\d+(\.\d+)?$/.test(text)) return null;
  const n = Number(text);
  return Number.isFinite(n) ? { n } : null;
}

function exifDate(raw: string): string | null {
  const m = DATE.exec(raw.trim());
  if (m === null) return null;
  const [, y = '', mo = '', d = '', h = '00', mi = '00', s = '00'] = m;
  const ok = Number(mo) >= 1 && Number(mo) <= 12 && Number(d) >= 1 && Number(d) <= 31 && Number(h) <= 23 && Number(mi) <= 59 && Number(s) <= 59;
  return ok ? `${y}:${mo}:${d} ${h}:${mi}:${s}` : null;
}

function degreesEntry(value: number, big: boolean): Entry {
  const a = Math.abs(value);
  const d = Math.floor(a);
  const m = Math.floor((a - d) * 60);
  const s = (a - d - m / 60) * 3600;
  const data = concat([rational(d, false, big), rational(m, false, big), rational(0, false, big, [Math.round(s * 1000), 1000])]);
  return { tag: 0, type: 5, count: 3, data };
}

const asciiEntry = (tag: number, text: string): Entry => ({ tag, type: 2, count: text.length + 1, data: concat([utf8(text), Uint8Array.of(0)]) });

function setEntry(list: Entry[], entry: Entry): void {
  const at = list.findIndex((e) => e.tag === entry.tag);
  if (at === -1) list.push(entry);
  else list[at] = entry;
}

function changeExif(tiff: Tiff, change: ImageDetailChange): ImageDetailRefusal | null {
  const { big } = tiff;
  const removing = 'remove' in change;

  if (change.id === 'exif:thumbnail') {
    if (!removing) return 'not-editable';
    if (!tiff.ifds.has('1')) return 'not-found';
    tiff.ifds.delete('1');
    tiff.thumbnail = null;
    return null;
  }

  if (change.id === 'gps:location') {
    const gps = tiff.ifds.get('gps');
    if (gps === undefined || !gps.some((e) => e.tag === 2 || e.tag === 4)) return 'not-found';
    const rest = gps.filter((e) => e.tag < 1 || e.tag > 4);
    if (!removing) {
      const parts = change.value.split(',').map((p) => p.trim());
      const lat = parts.length === 2 ? parseNumber(parts[0]!) : null;
      const lon = parts.length === 2 ? parseNumber(parts[1]!) : null;
      if (lat === null || lon === null || Math.abs(lat.n) > 90 || Math.abs(lon.n) > 180) return 'invalid-value';
      rest.push(asciiEntry(1, lat.n < 0 ? 'S' : 'N'), { ...degreesEntry(lat.n, big), tag: 2 });
      rest.push(asciiEntry(3, lon.n < 0 ? 'W' : 'E'), { ...degreesEntry(lon.n, big), tag: 4 });
      if (!rest.some((e) => e.tag === 0)) rest.push({ tag: 0, type: 1, count: 4, data: Uint8Array.of(2, 3, 0, 0) });
    }
    if (rest.every((e) => e.tag === 0)) tiff.ifds.delete('gps');
    else tiff.ifds.set('gps', rest);
    return null;
  }

  const m = /^exif:(0|exif|gps):(\d+)$/.exec(change.id);
  if (m === null) return 'not-found';
  const name = m[1] as IfdName;
  const tag = Number(m[2]);
  const list = tiff.ifds.get(name);
  const entry = list?.find((e) => e.tag === tag);
  if (list === undefined || entry === undefined) return 'not-found';
  const key = `${name}:${String(tag)}`;
  if (STRUCTURAL.has(key) || (name === 'gps' && GPS_REF_TAGS.has(tag))) return 'not-found';

  if (removing) {
    const ref = name === 'gps' ? GPS_REF.get(tag) : undefined;
    const kept = list.filter((e) => e.tag !== tag && e.tag !== ref);
    if (name === 'gps' && kept.every((e) => e.tag === 0)) tiff.ifds.delete('gps');
    else tiff.ifds.set(name, kept);
    return null;
  }

  const detail = exifDetails(tiff).find((d) => d.id === change.id);
  if (detail === undefined || detail.kind === 'fixed') return 'not-editable';
  const known = KNOWN.get(key);
  const value = change.value.trim();
  if (value === '' || value.length > IMAGE_DETAIL_TEXT_MAX) return 'invalid-value';

  switch (detail.kind) {
    case 'text': {
      const { type, data } = encodeText(value, big, known?.encoding);
      setEntry(list, { tag, type, count: data.length, data });
      return null;
    }
    case 'date': {
      const date = exifDate(value);
      if (date === null) return 'invalid-value';
      setEntry(list, asciiEntry(tag, date));
      return null;
    }
    case 'integer': {
      if (!/^\d+$/.test(value)) return 'invalid-value';
      const n = Number(value);
      const max = entry.type === 3 ? 0xffff : 0xffffffff;
      if (n > max) return 'invalid-value';
      const data = new Uint8Array(entry.type === 3 ? 2 : 4);
      const view = new DataView(data.buffer);
      if (entry.type === 3) view.setUint16(0, n, !big);
      else view.setUint32(0, n, !big);
      setEntry(list, { tag, type: entry.type, count: 1, data });
      return null;
    }
    case 'number': {
      const parsed = parseNumber(value);
      if (parsed === null) return 'invalid-value';
      const signed = entry.type === 10;
      let n = parsed.n;
      if (name === 'gps' && tag === 6) {
        setEntry(list, { tag: 5, type: 1, count: 1, data: Uint8Array.of(n < 0 ? 1 : 0) });
        n = Math.abs(n);
      } else if (!signed && n < 0) {
        return 'invalid-value';
      }
      if (Math.abs(n) > 1e7) return 'invalid-value';
      const fraction = parsed.fraction !== undefined && (signed || parsed.fraction[0] >= 0) && n === parsed.n ? parsed.fraction : undefined;
      setEntry(list, { tag, type: entry.type, count: 1, data: rational(n, signed, big, fraction) });
      return null;
    }
    default:
      return 'not-editable';
  }
}

type BlockKind = 'exif' | 'xmp' | 'iptc' | 'comment' | 'text' | 'packed-text' | 'time';

interface Block {
  readonly kind: BlockKind;
  readonly start: number;
  readonly end: number;
  readonly payload: Uint8Array;
  readonly keyword?: string;
  readonly itxtHead?: Uint8Array;
  readonly prefixed?: boolean;
}

type ImageFormat = 'jpeg' | 'png' | 'webp';

function formatOf(bytes: Uint8Array): ImageFormat | null {
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg';
  if (bytes.length >= 8 && bytes[0] === 0x89 && ascii(bytes, 1, 3) === 'PNG') return 'png';
  if (bytes.length >= 12 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return 'webp';
  return null;
}

const XMP_ID = 'http://ns.adobe.com/xap/1.0/\0';
const XMP_EXT_ID = 'http://ns.adobe.com/xmp/extension/\0';

function jpegBlocks(bytes: Uint8Array): Block[] | null {
  const out: Block[] = [];
  let at = 2;
  while (at + 4 <= bytes.length) {
    if (bytes[at] !== 0xff) return null;
    const marker = bytes[at + 1]!;
    if (marker === 0xff) {
      at += 1;
      continue;
    }
    if (marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      at += 2;
      continue;
    }
    const length = be16(bytes, at + 2);
    if (length < 2 || at + 2 + length > bytes.length) return null;
    const payload = bytes.subarray(at + 4, at + 2 + length);
    const end = at + 2 + length;
    if (marker === 0xe1 && startsWith(payload, 'Exif\0\0') && !out.some((b) => b.kind === 'exif')) {
      out.push({ kind: 'exif', start: at, end, payload: payload.subarray(6), prefixed: true });
    } else if (marker === 0xe1 && (startsWith(payload, XMP_ID) || startsWith(payload, XMP_EXT_ID))) {
      out.push({ kind: 'xmp', start: at, end, payload });
    } else if (marker === 0xed && startsWith(payload, 'Photoshop 3.0')) {
      out.push({ kind: 'iptc', start: at, end, payload });
    } else if (marker === 0xfe) {
      out.push({ kind: 'comment', start: at, end, payload });
    }
    if (marker === 0xda) break;
    at = end;
  }
  return out;
}

function pngBlocks(bytes: Uint8Array): Block[] | null {
  const out: Block[] = [];
  let at = 8;
  while (at + 12 <= bytes.length) {
    const length = be32(bytes, at);
    const type = ascii(bytes, at + 4, 4);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    const data = bytes.subarray(at + 8, at + 8 + length);
    if (type === 'eXIf') {
      out.push({ kind: 'exif', start: at, end, payload: data });
    } else if (type === 'tEXt' || type === 'zTXt' || type === 'iTXt') {
      const zero = data.indexOf(0);
      const keyword = zero === -1 ? latin1(data) : latin1(data.subarray(0, zero));
      if (type === 'tEXt' && zero !== -1) {
        out.push({ kind: 'text', start: at, end, payload: data.subarray(zero + 1), keyword });
      } else if (type === 'iTXt' && zero !== -1 && data[zero + 1] === 0) {
        const lang = data.indexOf(0, zero + 3);
        const translated = lang === -1 ? -1 : data.indexOf(0, lang + 1);
        if (translated === -1) out.push({ kind: 'packed-text', start: at, end, payload: data, keyword });
        else
          out.push({
            kind: keyword === 'XML:com.adobe.xmp' ? 'xmp' : 'text',
            start: at,
            end,
            payload: data.subarray(translated + 1),
            keyword,
            itxtHead: data.slice(zero + 1, translated + 1),
          });
      } else {
        out.push({ kind: keyword === 'XML:com.adobe.xmp' ? 'xmp' : 'packed-text', start: at, end, payload: data, keyword });
      }
    } else if (type === 'tIME' && length === 7) {
      out.push({ kind: 'time', start: at, end, payload: data });
    }
    at = end;
    if (type === 'IEND') break;
  }
  return out;
}

function webpBlocks(bytes: Uint8Array): Block[] | null {
  const out: Block[] = [];
  let at = 12;
  while (at + 8 <= bytes.length) {
    const fourcc = ascii(bytes, at, 4);
    const size = le32(bytes, at + 4);
    const end = at + 8 + size + (size % 2);
    if (end > bytes.length) return null;
    const data = bytes.subarray(at + 8, at + 8 + size);
    if (fourcc === 'EXIF') {
      const prefixed = startsWith(data, 'Exif\0\0');
      out.push({ kind: 'exif', start: at, end, payload: prefixed ? data.subarray(6) : data, prefixed });
    } else if (fourcc === 'XMP ') {
      out.push({ kind: 'xmp', start: at, end, payload: data });
    }
    at = end;
  }
  return out;
}

function blocksOf(bytes: Uint8Array, format: ImageFormat): Block[] | null {
  return format === 'jpeg' ? jpegBlocks(bytes) : format === 'png' ? pngBlocks(bytes) : webpBlocks(bytes);
}

const PNG_TEXT_LABELS: Readonly<Record<string, string>> = {
  Title: 'Title',
  Author: 'Author',
  Description: 'Description',
  Copyright: 'Copyright',
  'Creation Time': 'Date created',
  Software: 'Software',
  Disclaimer: 'Disclaimer',
  Warning: 'Warning',
  Source: 'Source device',
  Comment: 'Comment',
};

const PNG_TEXT_GROUP: Readonly<Record<string, ImageDetailGroup>> = {
  'Creation Time': 'when',
  Software: 'camera',
  Source: 'camera',
};

function blockDetail(block: Block, index: number): ImageDetail | null {
  const id = `block:${String(index)}`;
  switch (block.kind) {
    case 'exif':
      return null;
    case 'xmp':
      return { id, group: 'other', label: 'XMP data', value: `Details written by editing software (${sizeSaid(block.payload.length)})`, kind: 'fixed' };
    case 'iptc':
      return { id, group: 'other', label: 'IPTC data', value: `Captions, credits and keywords in Photoshop's format (${sizeSaid(block.payload.length)})`, kind: 'fixed' };
    case 'comment': {
      const said = fromUtf8(block.payload).replace(/\0+$/, '').trim();
      return { id, group: 'description', label: 'Comment', value: said, kind: 'text', edit: said };
    }
    case 'text': {
      const said = (block.itxtHead === undefined ? latin1(block.payload) : fromUtf8(block.payload)).trim();
      const keyword = block.keyword ?? '';
      return { id, group: PNG_TEXT_GROUP[keyword] ?? 'description', label: PNG_TEXT_LABELS[keyword] ?? keyword, value: said, kind: 'text', edit: said };
    }
    case 'packed-text':
      return { id, group: 'other', label: block.keyword ?? 'Text', value: `Compressed text (${sizeSaid(block.payload.length)})`, kind: 'fixed' };
    case 'time': {
      const p = block.payload;
      const two = (n: number): string => String(n).padStart(2, '0');
      const raw = `${String(be16(p, 0))}:${two(p[2]!)}:${two(p[3]!)} ${two(p[4]!)}:${two(p[5]!)}:${two(p[6]!)}`;
      return { id, group: 'when', label: 'Date modified', value: dateShown(raw), kind: 'fixed' };
    }
  }
}

function wrap(format: ImageFormat, block: Block, payload: Uint8Array): Uint8Array | 'too-large' {
  if (format === 'jpeg') {
    const marker = block.kind === 'comment' ? 0xfe : 0xe1;
    const body = block.kind === 'exif' ? concat([EXIF_PREFIX, payload]) : payload;
    if (body.length + 2 > 0xffff) return 'too-large';
    return concat([Uint8Array.of(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 0xff), body]);
  }
  if (format === 'png') {
    let type: string;
    let data: Uint8Array;
    if (block.kind === 'exif') {
      type = 'eXIf';
      data = payload;
    } else {
      type = block.itxtHead === undefined ? 'tEXt' : 'iTXt';
      data = concat([Uint8Array.from(block.keyword ?? '', (c) => c.charCodeAt(0)), Uint8Array.of(0), block.itxtHead ?? new Uint8Array(0), payload]);
    }
    const typeBytes = Uint8Array.from(type, (c) => c.charCodeAt(0));
    const head = new Uint8Array(4);
    putBe32(head, 0, data.length);
    const crc = new Uint8Array(4);
    putBe32(crc, 0, crc32([typeBytes, data]));
    return concat([head, typeBytes, data, crc]);
  }
  const body = block.prefixed === true ? concat([EXIF_PREFIX, payload]) : payload;
  const head = concat([Uint8Array.from('EXIF', (c) => c.charCodeAt(0)), new Uint8Array(4)]);
  putLe32(head, 4, body.length);
  return concat([head, body, body.length % 2 === 1 ? Uint8Array.of(0) : new Uint8Array(0)]);
}

function splice(bytes: Uint8Array, format: ImageFormat, block: Block, next: Uint8Array | null): Uint8Array {
  const out = concat([bytes.subarray(0, block.start), next ?? new Uint8Array(0), bytes.subarray(block.end)]);
  if (format !== 'webp') return out;
  putLe32(out, 4, out.length - 8);
  if (next === null && ascii(out, 12, 4) === 'VP8X' && out.length >= 21) {
    const still = webpBlocks(out) ?? [];
    let flags = out[20]!;
    if (!still.some((b) => b.kind === 'exif')) flags &= ~0b0000_1000;
    if (!still.some((b) => b.kind === 'xmp')) flags &= ~0b0000_0100;
    out[20] = flags;
  }
  return out;
}

export function readImageMetadata(bytes: Uint8Array): ImageDetail[] | null {
  const format = formatOf(bytes);
  if (format === null) return null;
  const blocks = blocksOf(bytes, format);
  if (blocks === null) return null;
  const out: ImageDetail[] = [];
  for (const [index, block] of blocks.entries()) {
    if (block.kind === 'exif') {
      const tiff = parseTiff(block.payload);
      if (tiff !== null) out.push(...exifDetails(tiff));
      else out.push({ id: `block:${String(index)}`, group: 'other', label: 'EXIF data', value: `Camera details this cannot read (${sizeSaid(block.payload.length)})`, kind: 'fixed' });
      continue;
    }
    const detail = blockDetail(block, index);
    if (detail !== null) out.push(detail);
  }
  return out;
}

export function changeImageMetadata(bytes: Uint8Array, change: ImageDetailChange): Uint8Array | ImageDetailRefusal {
  const format = formatOf(bytes);
  if (format === null) return 'unreadable';
  const blocks = blocksOf(bytes, format);
  if (blocks === null) return 'unreadable';
  const removing = 'remove' in change;

  const numbered = /^block:(\d+)$/.exec(change.id);
  if (numbered !== null) {
    const block = blocks[Number(numbered[1])];
    if (block === undefined) return 'not-found';
    if (removing) return splice(bytes, format, block, null);
    if (block.kind !== 'comment' && block.kind !== 'text') return 'not-editable';
    const value = change.value.trim();
    if (value === '' || value.length > IMAGE_DETAIL_TEXT_MAX) return 'invalid-value';
    let payload: Uint8Array;
    let target = block;
    if (block.kind === 'text' && block.itxtHead === undefined) {
      if (Array.from(value).every((c) => c.charCodeAt(0) <= 0xff)) payload = Uint8Array.from(value, (c) => c.charCodeAt(0));
      else {
        payload = utf8(value);
        target = { ...block, itxtHead: Uint8Array.of(0, 0, 0, 0) };
      }
    } else {
      payload = utf8(value);
    }
    const wrapped = wrap(format, target, payload);
    return wrapped === 'too-large' ? wrapped : splice(bytes, format, block, wrapped);
  }

  const block = blocks.find((b) => b.kind === 'exif');
  if (block === undefined) return 'not-found';
  const tiff = parseTiff(block.payload);
  if (tiff === null) return 'unreadable';
  if (!tiff.movable) return 'unreadable';
  const refused = changeExif(tiff, change);
  if (refused !== null) return refused;
  if (tiffIsEmpty(tiff)) return splice(bytes, format, block, null);
  const wrapped = wrap(format, block, writeTiff(tiff));
  return wrapped === 'too-large' ? wrapped : splice(bytes, format, block, wrapped);
}
