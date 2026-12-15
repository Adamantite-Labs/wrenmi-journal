export type AudioScrubFormat = 'mp3' | 'mp4' | 'wav' | 'flac';

export interface AudioScrub {
  readonly bytes: Uint8Array;
  readonly format: AudioScrubFormat;
  readonly removedBytes: number;
}

const ascii = (b: Uint8Array, at: number, len: number): string =>
  at + len > b.length ? '' : String.fromCharCode(...b.subarray(at, at + len));
const be32 = (b: Uint8Array, at: number): number =>
  ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const le32 = (b: Uint8Array, at: number): number =>
  (b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16) | (b[at + 3]! << 24)) >>> 0;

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

function afterId3v2(b: Uint8Array): number | null {
  let at = 0;
  while (ascii(b, at, 3) === 'ID3') {
    if (at + 10 > b.length) return null;
    const flags = b[at + 5]!;
    const raw = [b[at + 6]!, b[at + 7]!, b[at + 8]!, b[at + 9]!];
    if (raw.some((byte) => byte >= 0x80)) return null;
    const size = (raw[0]! << 21) | (raw[1]! << 14) | (raw[2]! << 7) | raw[3]!;
    const next = at + 10 + size + (flags & 0x10 ? 10 : 0);
    if (next > b.length) return null;
    at = next;
  }
  return at;
}

const BITRATES: Readonly<Record<string, readonly number[]>> = {
  '1-1': [0, 32, 64, 96, 128, 160, 192, 224, 256, 288, 320, 352, 384, 416, 448],
  '1-2': [0, 32, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 384],
  '1-3': [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  '2-1': [0, 32, 48, 56, 64, 80, 96, 112, 128, 144, 160, 176, 192, 224, 256],
  '2-2': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
  '2-3': [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
};
const SAMPLE_RATES: Readonly<Record<number, readonly number[]>> = {
  3: [44100, 48000, 32000],
  2: [22050, 24000, 16000],
  0: [11025, 12000, 8000],
};

export function mpegFrameLength(b: Uint8Array, at: number): number | null {
  if (at + 4 > b.length) return null;
  if (b[at] !== 0xff || (b[at + 1]! & 0xe0) !== 0xe0) return null;
  const version = (b[at + 1]! >> 3) & 3;
  const layer = (b[at + 1]! >> 1) & 3;
  const bitrateIndex = b[at + 2]! >> 4;
  const rateIndex = (b[at + 2]! >> 2) & 3;
  const padding = (b[at + 2]! >> 1) & 1;
  if (version === 1 || layer === 0 || bitrateIndex === 0 || bitrateIndex === 15 || rateIndex === 3) {
    return null;
  }
  const layerNumber = 4 - layer;
  const table = BITRATES[`${version === 3 ? 1 : 2}-${layerNumber}`]!;
  const bitrate = table[bitrateIndex]! * 1000;
  const sampleRate = SAMPLE_RATES[version]![rateIndex]!;
  if (layerNumber === 1) return Math.floor((12 * bitrate) / sampleRate + padding) * 4;
  const perSample = layerNumber === 3 && version !== 3 ? 72 : 144;
  return Math.floor((perSample * bitrate) / sampleRate) + padding;
}

function skipZeros(b: Uint8Array, at: number): number {
  let i = at;
  while (i < b.length && i - at < 65_536 && b[i] === 0) i += 1;
  return i;
}

function mp3Start(b: Uint8Array): number | null {
  const tagged = afterId3v2(b);
  if (tagged === null) return null;
  const at = skipZeros(b, tagged);
  const first = mpegFrameLength(b, at);
  if (first === null) return null;
  const second = mpegFrameLength(b, at + first);
  if (second === null) return null;
  return at;
}

function afterTags(b: Uint8Array, at: number): number | null {
  let i = at;
  for (;;) {
    if (ascii(b, i, 4) === 'TAG+' && i + 227 <= b.length) i += 227;
    else if (ascii(b, i, 3) === 'TAG' && i + 128 <= b.length) i += 128;
    else if (ascii(b, i, 8) === 'APETAGEX' && i + 32 <= b.length) {
      const end = i + 32 + le32(b, i + 12);
      if (end > b.length) return null;
      i = end;
    } else if (ascii(b, i, 3) === 'ID3') {
      const rest = afterId3v2(b.subarray(i));
      if (rest === null) return null;
      i += rest;
    } else break;
  }
  return i === at ? null : i;
}

function scrubMp3(b: Uint8Array): AudioScrub | null {
  const start = mp3Start(b);
  if (start === null) return null;
  const runs: Uint8Array[] = [];
  let at = start;
  for (;;) {
    const from = at;
    for (;;) {
      const length = mpegFrameLength(b, at);
      if (length === null) break;
      if (at + length > b.length) {
        at = b.length;
        break;
      }
      at += length;
    }
    runs.push(b.subarray(from, at));
    const resume = skipZeros(b, afterTags(b, at) ?? at);
    if (resume === at || mpegFrameLength(b, resume) === null) break;
    at = resume;
  }
  if (b.length - at > 64 * 1024) return null;
  const kept = concat(runs);
  return { bytes: kept, format: 'mp3', removedBytes: b.length - kept.length };
}

const WAV_KEEP = new Set(['fmt ', 'fact', 'data']);

function scrubWav(b: Uint8Array): AudioScrub | null {
  const chunks: Uint8Array[] = [];
  let at = 12;
  let sawFormat = false;
  let sawData = false;
  while (at + 8 <= b.length) {
    const id = ascii(b, at, 4);
    const size = le32(b, at + 4);
    const end = at + 8 + size + (size % 2);
    const fits = end <= b.length || (id === 'data' && at + 8 + size === b.length);
    if (!fits) return null;
    if (WAV_KEEP.has(id)) {
      chunks.push(b.slice(at, Math.min(end, b.length)));
      if (id === 'fmt ') sawFormat = true;
      if (id === 'data') sawData = true;
    }
    at = end;
  }
  if (!sawFormat || !sawData) return null;
  const body = concat(chunks);
  const out = new Uint8Array(12 + body.length);
  out.set(b.subarray(0, 12));
  out.set(body, 12);
  const riff = 4 + body.length;
  out[4] = riff & 0xff;
  out[5] = (riff >> 8) & 0xff;
  out[6] = (riff >> 16) & 0xff;
  out[7] = (riff >>> 24) & 0xff;
  return { bytes: out, format: 'wav', removedBytes: Math.max(0, b.length - out.length) };
}

const FLAC_KEEP = new Set([0, 3]);

function scrubFlac(b: Uint8Array): AudioScrub | null {
  const start = afterId3v2(b);
  if (start === null || ascii(b, start, 4) !== 'fLaC') return null;
  const blocks: Uint8Array[] = [];
  let at = start + 4;
  let last = false;
  while (!last) {
    if (at + 4 > b.length) return null;
    const header = b[at]!;
    last = (header & 0x80) !== 0;
    const type = header & 0x7f;
    const length = (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!;
    const end = at + 4 + length;
    if (end > b.length || type === 127) return null;
    if (FLAC_KEEP.has(type)) blocks.push(b.slice(at, end));
    at = end;
  }
  if (blocks.length === 0 || (blocks[0]![0]! & 0x7f) !== 0) return null;
  blocks.forEach((block, i) => {
    block[0] = (block[0]! & 0x7f) | (i === blocks.length - 1 ? 0x80 : 0);
  });
  let end = b.length;
  if (end - at >= 128 && ascii(b, end - 128, 3) === 'TAG') end -= 128;
  const out = concat([b.subarray(start, start + 4), ...blocks, b.subarray(at, end)]);
  return { bytes: out, format: 'flac', removedBytes: b.length - out.length };
}

const MP4_KEEP: Readonly<Record<string, ReadonlySet<string>>> = {
  '': new Set(['ftyp', 'moov', 'mdat', 'free', 'skip', 'wide', 'moof', 'mfra', 'styp', 'sidx']),
  moov: new Set(['mvhd', 'trak', 'mvex', 'iods']),
  trak: new Set(['tkhd', 'mdia', 'edts', 'tref']),
  mdia: new Set(['mdhd', 'hdlr', 'minf']),
};

const MP4_TIMES = new Set(['mvhd', 'tkhd', 'mdhd']);

function scrubMp4(b: Uint8Array): AudioScrub | null {
  const out = b.slice();
  let removed = 0;

  const walk = (from: number, to: number, level: string): boolean => {
    let at = from;
    while (at < to) {
      if (at + 8 > to) return false;
      let size = be32(out, at);
      let header = 8;
      if (size === 1) {
        if (at + 16 > to) return false;
        const high = be32(out, at + 8);
        const low = be32(out, at + 12);
        size = high * 0x1_0000_0000 + low;
        header = 16;
      } else if (size === 0) {
        size = to - at;
      }
      if (size < header || at + size > to) return false;
      const type = ascii(out, at + 4, 4);
      const keep = MP4_KEEP[level];
      if (keep !== undefined && !keep.has(type)) {
        const blank = [0x66, 0x72, 0x65, 0x65];
        for (let i = 0; i < 4; i += 1) {
          if (out[at + 4 + i] !== blank[i]) removed += 1;
          out[at + 4 + i] = blank[i]!;
        }
        for (let i = at + header; i < at + size; i += 1) {
          if (out[i] !== 0) removed += 1;
        }
        out.fill(0, at + header, at + size);
      } else {
        if (MP4_TIMES.has(type) && at + header + 4 <= at + size) {
          const width = out[at + header] === 1 ? 8 : 4;
          const times = at + header + 4;
          if (times + width * 2 <= at + size) {
            for (let i = times; i < times + width * 2; i += 1) {
              if (out[i] !== 0) removed += 1;
              out[i] = 0;
            }
          }
        }
        if (type in MP4_KEEP && type !== '') {
          if (!walk(at + header, at + size, type)) return false;
        }
      }
      at += size;
    }
    return true;
  };

  if (!walk(0, out.length, '')) return null;
  return { bytes: out, format: 'mp4', removedBytes: removed };
}

export function audioMediaTypeOf(b: Uint8Array): string | null {
  if (ascii(b, 0, 4) === 'OggS') return 'audio/ogg';
  if (b.length >= 4 && b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return 'audio/webm';
  if (ascii(b, 0, 4) === 'RIFF' && ascii(b, 8, 4) === 'WAVE') return 'audio/wav';
  if (ascii(b, 4, 4) === 'ftyp') return 'audio/mp4';
  const tagged = afterId3v2(b);
  if (tagged !== null && ascii(b, tagged, 4) === 'fLaC') return 'audio/flac';
  if (mp3Start(b) !== null) return 'audio/mpeg';
  return null;
}

export function recogniseAudio(b: Uint8Array): AudioScrubFormat | null {
  switch (audioMediaTypeOf(b)) {
    case 'audio/mpeg':
      return 'mp3';
    case 'audio/mp4':
      return 'mp4';
    case 'audio/wav':
      return 'wav';
    case 'audio/flac':
      return 'flac';
    default:
      return null;
  }
}

export function scrubAudio(b: Uint8Array, format: AudioScrubFormat): AudioScrub | null {
  switch (format) {
    case 'mp3':
      return scrubMp3(b);
    case 'mp4':
      return scrubMp4(b);
    case 'wav':
      return scrubWav(b);
    case 'flac':
      return scrubFlac(b);
  }
}
