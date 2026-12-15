#!/usr/bin/env node
import { Buffer } from 'node:buffer';
import { chmodSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const FIXTURE = join(ROOT, 'fixtures', 'attachments', 'yellow-coupe.png');

const ASCII = 2, SHORT = 3, LONG = 4, RATIONAL = 5, UNDEFINED = 7, SRATIONAL = 10, BYTE = 1;

const entry = (tag, type, values) => ({ tag, type, values });

const asciiValue = (s) => [...Buffer.from(`${s}\0`, 'latin1')];

const WIDTH = { [BYTE]: 1, [ASCII]: 1, [SHORT]: 2, [LONG]: 4, [RATIONAL]: 8, [UNDEFINED]: 1, [SRATIONAL]: 8 };

function ifd(entries, base, nextOffset = 0) {
  const sorted = [...entries].sort((a, b) => a.tag - b.tag);
  const headerBytes = 2 + sorted.length * 12 + 4;
  const out = [];
  const data = [];
  out.push((sorted.length >> 8) & 0xff, sorted.length & 0xff);

  for (const e of sorted) {
    const count = e.type === RATIONAL || e.type === SRATIONAL ? e.values.length / 2 : e.values.length;
    const size = count * WIDTH[e.type];
    out.push((e.tag >> 8) & 0xff, e.tag & 0xff, (e.type >> 8) & 0xff, e.type & 0xff);
    out.push((count >>> 24) & 0xff, (count >>> 16) & 0xff, (count >>> 8) & 0xff, count & 0xff);

    const encoded = [];
    for (const v of e.values) {
      if (e.type === BYTE || e.type === ASCII || e.type === UNDEFINED) encoded.push(v & 0xff);
      else if (e.type === SHORT) encoded.push((v >> 8) & 0xff, v & 0xff);
      else encoded.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
    }

    if (size <= 4) {
      while (encoded.length < 4) encoded.push(0);
      out.push(...encoded);
    } else {
      const at = base + headerBytes + data.length;
      out.push((at >>> 24) & 0xff, (at >>> 16) & 0xff, (at >>> 8) & 0xff, at & 0xff);
      data.push(...encoded);
      if (data.length % 2 === 1) data.push(0);
    }
  }

  out.push((nextOffset >>> 24) & 0xff, (nextOffset >>> 16) & 0xff, (nextOffset >>> 8) & 0xff, nextOffset & 0xff);
  return Uint8Array.from([...out, ...data]);
}

const rat = (n, d) => [n, d];

export const PLANTED = {
  make: 'NIKON CORPORATION',
  model: 'NIKON Z 6_2',
  software: 'Adobe Photoshop Lightroom Classic 13.2 (Windows)',
  artist: 'Bea Wolfram',
  copyright: 'Copyright 2024 Bea Wolfram. All rights reserved.',
  dateTime: '2024:06:18 14:23:51',
  bodySerial: '6002145',
  lensModel: 'NIKKOR Z 85mm f/1.8 S',
  lensSerial: '20051133',
  gps: { lat: [47, 27, 12.34], lon: [11, 5, 44.21], altitude: 812, datum: 'WGS-84', date: '2024:06:18' },
  comment: 'Roadside stop above the lake on the way to Walchensee',
};

function exifPayload() {
  const g = PLANTED.gps;
  const dms = ([d, m, s]) => [...rat(d, 1), ...rat(m, 1), ...rat(Math.round(s * 100), 100)];

  const exifEntries = [
    entry(0x829a, RATIONAL, rat(1, 500)),
    entry(0x829d, RATIONAL, rat(56, 10)),
    entry(0x8822, SHORT, [3]),
    entry(0x8827, SHORT, [100]),
    entry(0x9000, UNDEFINED, [...Buffer.from('0232', 'latin1')]),
    entry(0x9003, ASCII, asciiValue(PLANTED.dateTime)),
    entry(0x9004, ASCII, asciiValue(PLANTED.dateTime)),
    entry(0x9201, SRATIONAL, rat(8965, 1000)),
    entry(0x9202, RATIONAL, rat(4970, 1000)),
    entry(0x9207, SHORT, [5]),
    entry(0x9209, SHORT, [16]),
    entry(0x920a, RATIONAL, rat(85, 1)),
    entry(0x9291, ASCII, asciiValue('42')),
    entry(0xa001, SHORT, [1]),
    entry(0xa002, LONG, [1448]),
    entry(0xa003, LONG, [1086]),
    entry(0xa431, ASCII, asciiValue(PLANTED.bodySerial)),
    entry(0xa434, ASCII, asciiValue(PLANTED.lensModel)),
    entry(0xa435, ASCII, asciiValue(PLANTED.lensSerial)),
  ];

  const gpsEntries = [
    entry(0x0000, BYTE, [2, 3, 0, 0]),
    entry(0x0001, ASCII, asciiValue('N')),
    entry(0x0002, RATIONAL, dms(g.lat)),
    entry(0x0003, ASCII, asciiValue('E')),
    entry(0x0004, RATIONAL, dms(g.lon)),
    entry(0x0005, BYTE, [0]),
    entry(0x0006, RATIONAL, rat(g.altitude, 1)),
    entry(0x0007, RATIONAL, [...rat(12, 1), ...rat(23, 1), ...rat(51, 1)]),
    entry(0x0012, ASCII, asciiValue(g.datum)),
    entry(0x001d, ASCII, asciiValue(g.date)),
  ];

  const ifd0Of = (exifAt, gpsAt) =>
    ifd(
      [
        entry(0x010f, ASCII, asciiValue(PLANTED.make)),
        entry(0x0110, ASCII, asciiValue(PLANTED.model)),
        entry(0x0112, SHORT, [1]),
        entry(0x011a, RATIONAL, rat(300, 1)),
        entry(0x011b, RATIONAL, rat(300, 1)),
        entry(0x0128, SHORT, [2]),
        entry(0x0131, ASCII, asciiValue(PLANTED.software)),
        entry(0x0132, ASCII, asciiValue(PLANTED.dateTime)),
        entry(0x013b, ASCII, asciiValue(PLANTED.artist)),
        entry(0x8298, ASCII, asciiValue(PLANTED.copyright)),
        entry(0x8769, LONG, [exifAt]),
        entry(0x8825, LONG, [gpsAt]),
      ],
      8,
    );

  const measured = ifd0Of(0, 0);
  const exifAt = 8 + measured.length;
  const exifIfd = ifd(exifEntries, exifAt);
  const gpsAt = exifAt + exifIfd.length;
  const gpsIfd = ifd(gpsEntries, gpsAt);
  const ifd0 = ifd0Of(exifAt, gpsAt);
  if (ifd0.length !== measured.length) throw new Error('IFD0 changed length between passes');

  return Uint8Array.from([
    0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08,
    ...ifd0,
    ...exifIfd,
    ...gpsIfd,
  ]);
}

const be32 = (n) => Uint8Array.from([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);

function pngChunk(type, data) {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data)]);
  return Buffer.concat([Buffer.from(be32(data.length)), body, Buffer.from(be32(crc32(body)))]);
}

const textChunk = (keyword, value) =>
  pngChunk('tEXt', Buffer.from(`${keyword}\0${value}`, 'latin1'));

function xmpChunk() {
  const g = PLANTED.gps;
  const xmp = `<?xpacket begin="\uFEFF" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description rdf:about=""
    xmlns:dc="http://purl.org/dc/elements/1.1/"
    xmlns:exif="http://ns.adobe.com/exif/1.0/"
    xmlns:aux="http://ns.adobe.com/exif/1.0/aux/"
    xmlns:xmp="http://ns.adobe.com/xap/1.0/">
   <dc:creator><rdf:Seq><rdf:li>${PLANTED.artist}</rdf:li></rdf:Seq></dc:creator>
   <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${PLANTED.comment}</rdf:li></rdf:Alt></dc:description>
   <xmp:CreateDate>2024-06-18T14:23:51+02:00</xmp:CreateDate>
   <xmp:CreatorTool>${PLANTED.software}</xmp:CreatorTool>
   <aux:SerialNumber>${PLANTED.bodySerial}</aux:SerialNumber>
   <aux:LensSerialNumber>${PLANTED.lensSerial}</aux:LensSerialNumber>
   <aux:Lens>${PLANTED.lensModel}</aux:Lens>
   <exif:GPSLatitude>${g.lat[0]},${g.lat[1]}.${String(g.lat[2]).split('.')[1]}N</exif:GPSLatitude>
   <exif:GPSLongitude>${g.lon[0]},${g.lon[1]}.${String(g.lon[2]).split('.')[1]}E</exif:GPSLongitude>
   <exif:GPSAltitude>${g.altitude}/1</exif:GPSAltitude>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
  return pngChunk(
    'iTXt',
    Buffer.concat([Buffer.from('XML:com.adobe.xmp\0\0\0\0\0', 'latin1'), Buffer.from(xmp, 'utf8')]),
  );
}

const OWNED = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt', 'tIME']);

function rewrite(png) {
  if (png.length < 8 || png.readUInt32BE(0) !== 0x89504e47) throw new Error('not a PNG');

  const before = [];
  const after = [];
  let seenIhdr = false;
  let at = 8;

  while (at + 8 <= png.length) {
    const length = png.readUInt32BE(at);
    const type = png.toString('latin1', at + 4, at + 8);
    const chunk = png.subarray(at, at + 12 + length);
    at += 12 + length;

    if (OWNED.has(type)) continue;
    if (!seenIhdr) {
      before.push(chunk);
      if (type === 'IHDR') seenIhdr = true;
    } else {
      after.push(chunk);
    }
    if (type === 'IEND') break;
  }

  const injected = [
    pngChunk('eXIf', Buffer.from(exifPayload())),
    xmpChunk(),
    textChunk('Author', PLANTED.artist),
    textChunk('Copyright', PLANTED.copyright),
    textChunk('Software', PLANTED.software),
    textChunk('Comment', PLANTED.comment),
    textChunk('Source', `${PLANTED.make} ${PLANTED.model}`),
    textChunk('Creation Time', '2024:06:18 14:23:51'),
    pngChunk('tIME', Buffer.from([0x07, 0xe8, 6, 18, 12, 23, 51])),
  ];

  return Buffer.concat([png.subarray(0, 8), ...before, ...injected, ...after]);
}

const check = process.argv.includes('--check');
const current = readFileSync(FIXTURE);
const next = rewrite(current);
const digest = (b) => createHash('sha256').update(b).digest('hex');

if (check) {
  if (!current.equals(next)) {
    console.error(
      'fixtures/attachments/yellow-coupe.png is not what this script would write.\n' +
        `  committed: ${digest(current)} (${current.length} bytes)\n` +
        `  expected:  ${digest(next)} (${next.length} bytes)\n` +
        'Run: node scripts/make-attachment-fixture.mjs',
    );
    process.exit(1);
  }
  console.log(`fixture is reproducible: ${digest(current)}`);

  const writable = (statSync(FIXTURE).mode & 0o222) !== 0;
  if (writable) {
    try {
      chmodSync(FIXTURE, 0o444);
      console.log('restored read-only mode (git does not carry it)');
    } catch { /* ignored */ }
  }
  process.exit(0);
}

try {
  chmodSync(FIXTURE, 0o644);
} catch { /* ignored */ }
writeFileSync(FIXTURE, next);
chmodSync(FIXTURE, 0o444);
console.log(`wrote ${FIXTURE}`);
console.log(`  ${next.length} bytes, sha256 ${digest(next)}`);
console.log(`  mode ${(statSync(FIXTURE).mode & 0o777).toString(8)}`);
