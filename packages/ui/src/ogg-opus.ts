export interface OpusPacket {
  readonly data: Uint8Array;
  readonly samples: number;
}

export interface OggOpusOptions {
  readonly channels: number;
  readonly preSkip: number;
  readonly totalSamples: number;
  readonly serial: number;
}

const PACKETS_PER_PAGE = 50;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let r = i << 24;
    for (let bit = 0; bit < 8; bit++) r = r & 0x8000_0000 ? (r << 1) ^ 0x04c1_1db7 : r << 1;
    table[i] = r >>> 0;
  }
  return table;
})();

export function oggCrc(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]!) >>> 0;
  return crc >>> 0;
}

function lacing(length: number): number[] {
  const out = new Array<number>(Math.floor(length / 255)).fill(255);
  out.push(length % 255);
  return out;
}

function page(
  packets: readonly Uint8Array[],
  granule: bigint,
  serial: number,
  sequence: number,
  flags: number,
): Uint8Array {
  const segments = packets.flatMap((p) => lacing(p.length));
  if (segments.length > 255) throw new Error('too many segments for one Ogg page');
  const bodyLength = packets.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(27 + segments.length + bodyLength);
  const view = new DataView(out.buffer);
  out.set([0x4f, 0x67, 0x67, 0x53], 0);
  out[4] = 0;
  out[5] = flags;
  view.setBigUint64(6, granule, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, sequence, true);
  out[26] = segments.length;
  out.set(segments, 27);
  let at = 27 + segments.length;
  for (const p of packets) {
    out.set(p, at);
    at += p.length;
  }
  view.setUint32(22, oggCrc(out), true);
  return out;
}

const ascii = (s: string): Uint8Array => Uint8Array.from(s, (c) => c.charCodeAt(0));

export function opusHead(channels: number, preSkip: number): Uint8Array {
  const out = new Uint8Array(19);
  const view = new DataView(out.buffer);
  out.set(ascii('OpusHead'), 0);
  out[8] = 1;
  out[9] = channels;
  view.setUint16(10, preSkip, true);
  view.setUint32(12, 48_000, true);
  view.setInt16(16, 0, true);
  out[18] = 0;
  return out;
}

export function opusTags(): Uint8Array {
  const vendor = ascii('Wrenmi');
  const out = new Uint8Array(8 + 4 + vendor.length + 4);
  const view = new DataView(out.buffer);
  out.set(ascii('OpusTags'), 0);
  view.setUint32(8, vendor.length, true);
  out.set(vendor, 12);
  view.setUint32(12 + vendor.length, 0, true);
  return out;
}

export function oggOpus(packets: readonly OpusPacket[], options: OggOpusOptions): Uint8Array {
  const pages: Uint8Array[] = [];
  let sequence = 0;
  pages.push(page([opusHead(options.channels, options.preSkip)], 0n, options.serial, sequence++, 0x02));
  pages.push(page([opusTags()], 0n, options.serial, sequence++, 0x00));

  const end = BigInt(options.preSkip + options.totalSamples);
  const groups: OpusPacket[][] = [];
  let group: OpusPacket[] = [];
  let segments = 0;
  for (const p of packets) {
    const needs = lacing(p.data.length).length;
    if (group.length > 0 && (group.length >= PACKETS_PER_PAGE || segments + needs > 255)) {
      groups.push(group);
      group = [];
      segments = 0;
    }
    group.push(p);
    segments += needs;
  }
  if (group.length > 0) groups.push(group);

  let decoded = 0;
  groups.forEach((g, i) => {
    for (const p of g) decoded += p.samples;
    const last = i === groups.length - 1;
    let granule = BigInt(decoded);
    if (last || granule > end) granule = end;
    pages.push(page(g.map((p) => p.data), granule, options.serial, sequence++, last ? 0x04 : 0x00));
  });
  if (packets.length === 0) pages.push(page([], end, options.serial, sequence++, 0x04));

  const out = new Uint8Array(pages.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pages) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
