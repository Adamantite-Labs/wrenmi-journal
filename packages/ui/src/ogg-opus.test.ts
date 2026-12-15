import { describe, expect, it } from 'vitest';

import { oggCrc, oggOpus, opusHead, opusTags, type OpusPacket } from './ogg-opus.js';

const ascii = (bytes: Uint8Array, from: number, length: number): string =>
  String.fromCharCode(...bytes.subarray(from, from + length));

function pages(file: Uint8Array) {
  const out: { flags: number; granule: bigint; sequence: number; serial: number; body: number; crcOk: boolean; segments: number[] }[] = [];
  let at = 0;
  while (at < file.length) {
    expect(ascii(file, at, 4)).toBe('OggS');
    const view = new DataView(file.buffer, file.byteOffset + at);
    const count = file[at + 26]!;
    const segments = [...file.subarray(at + 27, at + 27 + count)];
    const body = segments.reduce((n, s) => n + s, 0);
    const length = 27 + count + body;
    const copy = file.slice(at, at + length);
    copy.fill(0, 22, 26);
    out.push({
      flags: file[at + 5]!,
      granule: view.getBigUint64(6, true),
      serial: view.getUint32(14, true),
      sequence: view.getUint32(18, true),
      body,
      crcOk: oggCrc(copy) === view.getUint32(22, true),
      segments,
    });
    at += length;
  }
  return out;
}

const packet = (length: number, fill = 7): OpusPacket => ({ data: new Uint8Array(length).fill(fill), samples: 960 });

describe('the Ogg pages around Opus', () => {
  it("computes Ogg's CRC-32: 0x04C11DB7, unreflected, from zero", () => {
    expect(oggCrc(Uint8Array.from('123456789', (c) => c.charCodeAt(0)))).toBe(0x89a1_897f);
  });

  it('writes the identification header RFC 7845 asks for', () => {
    const head = opusHead(2, 312);
    expect(ascii(head, 0, 8)).toBe('OpusHead');
    expect(head[8]).toBe(1);
    expect(head[9]).toBe(2);
    expect(new DataView(head.buffer).getUint16(10, true)).toBe(312);
    expect(new DataView(head.buffer).getUint32(12, true)).toBe(48_000);
    expect(head[18]).toBe(0);
  });

  it('names its encoder and carries no tags at all', () => {
    const tags = opusTags();
    expect(ascii(tags, 0, 8)).toBe('OpusTags');
    expect(ascii(tags, 12, 6)).toBe('Wrenmi');
    expect(new DataView(tags.buffer).getUint32(18, true)).toBe(0);
  });

  it('begins with the two headers, numbers its pages, marks the first and last, and every checksum holds', () => {
    const packets = Array.from({ length: 120 }, () => packet(80));
    const file = oggOpus(packets, { channels: 1, preSkip: 312, totalSamples: 120 * 960 - 500, serial: 0x1234 });
    const all = pages(file);
    expect(all.every((p) => p.crcOk)).toBe(true);
    expect(all.map((p) => p.sequence)).toEqual(all.map((_, i) => i));
    expect(all.every((p) => p.serial === 0x1234)).toBe(true);
    expect(all[0]!.flags).toBe(0x02);
    expect(all.slice(1, -1).every((p) => p.flags === 0)).toBe(true);
    expect(all.at(-1)!.flags).toBe(0x04);
    expect(ascii(file, 28, 8)).toBe('OpusHead');
    expect(all.slice(2).reduce((n, p) => n + p.body, 0)).toBe(120 * 80);
  });

  it('gives each page the samples decoded by its end, and the last the real end, so the padding is trimmed', () => {
    const packets = Array.from({ length: 120 }, () => packet(80));
    const total = 120 * 960 - 500;
    const all = pages(oggOpus(packets, { channels: 1, preSkip: 312, totalSamples: total, serial: 1 }));
    expect(all[0]!.granule).toBe(0n);
    expect(all[1]!.granule).toBe(0n);
    expect(all[2]!.granule).toBe(BigInt(50 * 960));
    expect(all.at(-1)!.granule).toBe(BigInt(312 + total));
    const audio = all.slice(2).map((p) => p.granule);
    expect(audio.every((g, i) => i === 0 || g > audio[i - 1]!)).toBe(true);
  });

  it('laces a packet of 255 bytes or more as 255s and a remainder, and never puts more than 255 on a page', () => {
    const packets = Array.from({ length: 60 }, () => packet(1275));
    const all = pages(oggOpus(packets, { channels: 2, preSkip: 312, totalSamples: 60 * 960, serial: 9 }));
    expect(all.every((p) => p.segments.length <= 255)).toBe(true);
    expect(all[2]!.segments.slice(0, 6)).toEqual([255, 255, 255, 255, 255, 0]);
    expect(all.slice(2).reduce((n, p) => n + p.body, 0)).toBe(60 * 1275);
  });
});
