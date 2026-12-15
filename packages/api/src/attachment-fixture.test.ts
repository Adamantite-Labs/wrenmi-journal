import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { scrubMetadata } from '@wrenmi/core';

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, '..', '..', '..', 'fixtures', 'attachments', 'yellow-coupe.png');

const DIGEST = '95ab528d1b55d008bbc453d2feeaaed00eaa3d25e2b35b5a2dbd2b548ba879bb';
const BYTES = 2_923_469;

const image = (): Uint8Array => new Uint8Array(readFileSync(FIXTURE));

const PLANTED = [
  'NIKON CORPORATION',
  'NIKON Z 6_2',
  '6002145',
  '20051133',
  'NIKKOR Z 85mm f/1.8 S',
  'Bea Wolfram',
  '2024:06:18 14:23:51',
  'WGS-84',
  'Adobe Photoshop Lightroom Classic 13.2 (Windows)',
  'Roadside stop above the lake on the way to Walchensee',
];
const has = (bytes: Uint8Array, text: string): boolean =>
  Buffer.from(bytes).includes(Buffer.from(text, 'latin1'));

describe('the committed photograph', () => {
  it('is the file every other case here assumes', () => {
    const bytes = image();
    expect(bytes.length).toBe(BYTES);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(DIGEST);
  });

  it('carries provenance metadata a hand-written fixture would not have thought of', () => {
    const bytes = image();
    expect(has(bytes, 'caBX')).toBe(true);
    expect(has(bytes, 'urn:c2pa:')).toBe(true);
  });

  it('carries EXIF', () => {
    const bytes = image();
    expect(has(bytes, 'eXIf')).toBe(true);
    for (const planted of PLANTED) expect(has(bytes, planted), planted).toBe(true);
  });
});

describe('scrubbing a real photograph', () => {
  it('removes a chunk type the allow-list has never heard of', () => {
    const after = scrubMetadata(image());
    expect(after.recognised).toBe(true);
    expect(after.format).toBe('png');
    expect(has(after.bytes, 'caBX')).toBe(false);
  });

  it('no GPS, no serial and no timestamp survives', () => {
    const after = scrubMetadata(image()).bytes;
    for (const planted of PLANTED) expect(has(after, planted), planted).toBe(false);
    for (const block of ['eXIf', 'iTXt', 'tEXt', 'tIME']) {
      expect(has(after, block), block).toBe(false);
    }
  });

  it('leaves no readable trace of the coordinates', () => {
    const after = scrubMetadata(image()).bytes;
    expect(has(after, 'WGS-84')).toBe(false);
    expect(has(after, 'GPSLatitude')).toBe(false);
    expect(has(after, 'eXIf')).toBe(false);
  });

  it('takes the generator, the timestamp and the per-file identifiers with it', () => {
    const after = scrubMetadata(image()).bytes;
    for (const secret of [
      'urn:c2pa:00000000-0000-4000-8000-000000000001',
      'xmp:iid:00000000-0000-4000-8000-000000000002',
      '2026-01-02T03:04:05Z',
      'Example Camera Service',
      'example-generator',
      'original-name.png',
    ]) {
      expect(has(after, secret), secret).toBe(false);
    }
  });

  it('keeps the picture', () => {
    const after = scrubMetadata(image()).bytes;
    expect(has(after, 'IHDR')).toBe(true);
    expect(has(after, 'IDAT')).toBe(true);
    expect(has(after, 'IEND')).toBe(true);
    const ihdr = Buffer.from(after).indexOf(Buffer.from('IHDR', 'latin1'));
    expect(Buffer.from(after).readUInt32BE(ihdr + 4)).toBe(1448);
    expect(Buffer.from(after).readUInt32BE(ihdr + 8)).toBe(1086);
  });

  it('reports what it removed, in bytes', () => {
    const after = scrubMetadata(image());
    expect(after.removedBytes).toBe(BYTES - after.bytes.length);
    expect(after.removedBytes).toBeGreaterThan(23_617);
    expect(after.bytes.length).toBe(BYTES - after.removedBytes);
  });

  it('never writes through the fixture', () => {
    const original = image();
    const before = Buffer.from(original).toString('base64').slice(0, 64);
    scrubMetadata(original);
    expect(Buffer.from(original).toString('base64').slice(0, 64)).toBe(before);
    expect(createHash('sha256').update(original).digest('hex')).toBe(DIGEST);
  });

  it('leaves it exactly as supplied when metadata is kept, which is the default', () => {
    const bytes = image();
    for (const planted of PLANTED) expect(has(bytes, planted), planted).toBe(true);
    expect(createHash('sha256').update(bytes).digest('hex')).toBe(DIGEST);
  });
});
