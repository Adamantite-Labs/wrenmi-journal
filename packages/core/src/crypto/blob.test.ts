import { describe, expect, it } from 'vitest';

import {
  BLOB_CHUNK_BYTES,
  BLOB_ID_BYTES,
  CHUNK_BYTES,
  resealChunks,
  blobId,
  chunkCount,
  openBlob,
  openChunk,
  sealBlob,
  sealChunk,
  splitChunks,
} from './blob.js';
import { KEY_BYTES } from './argon2.js';

const BLOB_KEY = new Uint8Array(KEY_BYTES).fill(0x11);
const OTHER_BLOB_KEY = new Uint8Array(KEY_BYTES).fill(0x22);

function bytes(n: number, seed = 1): Uint8Array {
  const out = new Uint8Array(n);
  let x = seed;
  for (let i = 0; i < n; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    out[i] = x & 0xff;
  }
  return out;
}

const randomBytes = (n: number) => bytes(n, 0xbeef + n);

describe('blob identifiers', () => {
  it('is the documented width and is deterministic', () => {
    const file = bytes(1000);
    expect(blobId(BLOB_KEY, file)).toHaveLength(BLOB_ID_BYTES);
    expect(blobId(BLOB_KEY, file)).toEqual(blobId(BLOB_KEY, file));
  });

  it('gives identical files the same id, which is what dedup is', () => {
    expect(blobId(BLOB_KEY, bytes(500))).toEqual(blobId(BLOB_KEY, bytes(500)));
  });

  it('gives different files different ids', () => {
    expect(blobId(BLOB_KEY, bytes(500, 1))).not.toEqual(blobId(BLOB_KEY, bytes(500, 2)));
  });

  it('gives the same file different ids under different vault keys', () => {
    const file = bytes(500);
    expect(blobId(OTHER_BLOB_KEY, file)).not.toEqual(blobId(BLOB_KEY, file));
  });
});

describe('chunking', () => {
  it('splits a stored file on the boundary that fills whole pages', () => {
    expect(chunkCount(0)).toBe(1);
    expect(chunkCount(1)).toBe(1);
    expect(chunkCount(BLOB_CHUNK_BYTES)).toBe(1);
    expect(chunkCount(BLOB_CHUNK_BYTES + 1)).toBe(2);
    expect(chunkCount(BLOB_CHUNK_BYTES * 3)).toBe(3);
    expect(chunkCount(CHUNK_BYTES, CHUNK_BYTES)).toBe(1);
    expect(chunkCount(CHUNK_BYTES + 1, CHUNK_BYTES)).toBe(2);
  });

  it('opens a file cut at the old 64 KiB length exactly as before, and seals it again at the new one', () => {
    const file = bytes(CHUNK_BYTES * 2 + 777, 9);
    const fileKey = bytes(KEY_BYTES, 3);
    const id = blobId(BLOB_KEY, file);
    const old = splitChunks(file, CHUNK_BYTES).map((part, i, all) => sealChunk(fileKey, id, i, all.length, part, randomBytes));
    expect(old).toHaveLength(3);
    expect(openBlob(fileKey, id, old)).toEqual(file);
    const again = resealChunks(fileKey, id, file, randomBytes);
    expect(again).toHaveLength(chunkCount(file.length));
    expect(openBlob(fileKey, id, again)).toEqual(file);
    expect(() => openBlob(fileKey, id, again.slice(0, -1))).toThrow();
  });

  it('reassembles exactly', () => {
    const file = bytes(CHUNK_BYTES * 2 + 1234);
    const parts = splitChunks(file);
    expect(parts).toHaveLength(3);
    expect(parts.reduce((n, p) => n + p.length, 0)).toBe(file.length);
  });
});

describe('sealing and opening a file', () => {
  it('round-trips across sizes, including empty and multi-chunk', () => {
    for (const size of [0, 1, 100, CHUNK_BYTES - 1, CHUNK_BYTES, CHUNK_BYTES + 1, CHUNK_BYTES * 3 + 7]) {
      const file = bytes(size, size + 1);
      const sealed = sealBlob(BLOB_KEY, file, randomBytes);
      expect(openBlob(sealed.fileKey, sealed.id, sealed.chunks), `size ${String(size)}`).toEqual(file);
      expect(sealed.byteLength).toBe(size);
    }
  });

  it('draws a fresh file key per file, so identical files are not identical at rest', () => {
    const file = bytes(2000);
    const a = sealBlob(BLOB_KEY, file, (n) => bytes(n, 7));
    const b = sealBlob(BLOB_KEY, file, (n) => bytes(n, 9));
    expect(a.id).toEqual(b.id);
    expect(a.fileKey).not.toEqual(b.fileKey);
    expect(a.chunks[0]).not.toEqual(b.chunks[0]);
  });

  it('refuses a chunk altered by a single bit', () => {
    const sealed = sealBlob(BLOB_KEY, bytes(5000), randomBytes);
    const chunks = sealed.chunks.map((c) => new Uint8Array(c));
    const first = chunks[0]!;
    first[40] = (first[40] ?? 0) ^ 0x01;
    expect(() => openBlob(sealed.fileKey, sealed.id, chunks)).toThrow();
  });

  it('refuses a chunk opened under another file key', () => {
    const sealed = sealBlob(BLOB_KEY, bytes(5000), randomBytes);
    const wrong = new Uint8Array(KEY_BYTES).fill(0x33);
    expect(() => openBlob(wrong, sealed.id, sealed.chunks)).toThrow();
  });
});

describe('the AAD stops rearrangement', () => {
  const file = bytes(CHUNK_BYTES * 4 + 99);
  const sealed = sealBlob(BLOB_KEY, file, randomBytes);

  it('refuses reordered chunks', () => {
    const swapped = [...sealed.chunks];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    expect(() => openBlob(sealed.fileKey, sealed.id, swapped)).toThrow();
  });

  it('refuses a truncated file — the case a counter alone does not catch', () => {
    for (const keep of [1, 2, sealed.chunks.length - 1]) {
      expect(() => openBlob(sealed.fileKey, sealed.id, sealed.chunks.slice(0, keep))).toThrow();
    }
  });

  it('refuses an extended file', () => {
    const extra = sealChunk(sealed.fileKey, sealed.id, 5, 6, bytes(10), randomBytes);
    expect(() => openBlob(sealed.fileKey, sealed.id, [...sealed.chunks, extra])).toThrow();
  });

  it('refuses a chunk moved from another file', () => {
    const other = sealBlob(BLOB_KEY, bytes(CHUNK_BYTES * 4 + 99, 42), randomBytes);
    const spliced = [...sealed.chunks];
    spliced[1] = other.chunks[1]!;
    expect(() => openBlob(sealed.fileKey, sealed.id, spliced)).toThrow();
  });

  it('refuses a chunk presented at the wrong index', () => {
    expect(() =>
      openChunk(sealed.fileKey, sealed.id, 2, sealed.chunks.length, sealed.chunks[1]!),
    ).toThrow();
  });

  it('opens when nothing was moved', () => {
    expect(openBlob(sealed.fileKey, sealed.id, sealed.chunks)).toEqual(file);
  });
});
