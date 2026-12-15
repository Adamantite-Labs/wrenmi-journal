import { describe, expect, it } from 'vitest';

import {
  ARCHIVE_FORMAT_VERSION,
  ARCHIVE_HEADER_BYTES,
  ARCHIVE_MAGIC,
  ARCHIVE_SALT_BYTES,
  openArchiveChunk,
  readArchiveChunks,
  readArchiveHeader,
  sealArchiveChunk,
  writeArchiveHeader,
} from './archive.js';
import { KEY_BYTES } from '../crypto/argon2.js';
import { CHUNK_BYTES } from '../crypto/blob.js';

const EXPORT_KEY = new Uint8Array(KEY_BYTES).fill(0x33);
const OTHER_KEY = new Uint8Array(KEY_BYTES).fill(0x44);
const SALT = new Uint8Array(ARCHIVE_SALT_BYTES).fill(0x55);

function fakeRandom(seed = 1): (n: number) => Uint8Array {
  let x = seed;
  return (n: number) => {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      x = (x * 1103515245 + 12345) & 0x7fffffff;
      out[i] = x & 0xff;
    }
    return out;
  };
}

function header(chunkCount = 1): Uint8Array {
  return writeArchiveHeader({ salt: SALT, chunkCount });
}

describe('the archive header', () => {
  it('is exactly the fixed width', () => {
    expect(header()).toHaveLength(ARCHIVE_HEADER_BYTES);
  });

  it('round-trips every field', () => {
    const read = readArchiveHeader(writeArchiveHeader({ salt: SALT, chunkCount: 9 }));
    expect(read.version).toBe(ARCHIVE_FORMAT_VERSION);
    expect(read.salt).toEqual(SALT);
    expect(read.chunkCount).toBe(9);
  });

  it('announces itself, which the container format deliberately does not', () => {
    expect(header().subarray(0, ARCHIVE_MAGIC.length)).toEqual(ARCHIVE_MAGIC);
  });

  it('zero-fills the reserved tail rather than padding it with noise', () => {
    expect(header().subarray(44)).toEqual(new Uint8Array(ARCHIVE_HEADER_BYTES - 44));
  });

  it('refuses a salt of the wrong width', () => {
    expect(() => writeArchiveHeader({ salt: new Uint8Array(8), chunkCount: 1 })).toThrow(
      /salt must be/,
    );
  });

  it('refuses to declare an archive with no chunks', () => {
    expect(() => writeArchiveHeader({ salt: SALT, chunkCount: 0 })).toThrow(
      /at least one chunk/,
    );
  });
});

describe('reading a header that is not one', () => {
  it('rejects a file too short to hold a header', () => {
    expect(() => readArchiveHeader(new Uint8Array(16))).toThrow(/too short/);
  });

  it('rejects a file that is simply not an archive', () => {
    expect(() => readArchiveHeader(new Uint8Array(ARCHIVE_HEADER_BYTES))).toThrow(/not an export archive/);
  });

  it('rejects a format version it does not know, rather than guessing', () => {
    const bytes = header();
    new DataView(bytes.buffer).setUint16(16, 99, false);
    expect(() => readArchiveHeader(bytes)).toThrow(/version 99 is not supported/);
  });

  it('rejects Argon2id parameters this build does not have', () => {
    const bytes = header();
    new DataView(bytes.buffer).setUint16(18, 77, false);
    expect(() => readArchiveHeader(bytes)).toThrow(/does not have/);
  });

  it('names distinct failures, because a restoring user needs the difference', () => {
    const notAnArchive = (): unknown => readArchiveHeader(new Uint8Array(ARCHIVE_HEADER_BYTES));
    const newerVersion = (): unknown => {
      const bytes = header();
      new DataView(bytes.buffer).setUint16(16, 2, false);
      return readArchiveHeader(bytes);
    };
    expect(notAnArchive).toThrow();
    expect(newerVersion).toThrow();
    let a = '';
    let b = '';
    try {
      notAnArchive();
    } catch (e) {
      a = (e as Error).message;
    }
    try {
      newerVersion();
    } catch (e) {
      b = (e as Error).message;
    }
    expect(a).not.toBe(b);
  });
});

describe('payload chunks', () => {
  const plaintext = new Uint8Array([1, 2, 3, 4, 5]);

  it('round-trip under the right key', () => {
    const h = header();
    const sealed = sealArchiveChunk(EXPORT_KEY, h, 0, 1, plaintext, fakeRandom());
    expect(openArchiveChunk(EXPORT_KEY, h, 0, 1, sealed)).toEqual(plaintext);
  });

  it('do not open under a different key', () => {
    const h = header();
    const sealed = sealArchiveChunk(EXPORT_KEY, h, 0, 1, plaintext, fakeRandom());
    expect(() => openArchiveChunk(OTHER_KEY, h, 0, 1, sealed)).toThrow();
  });

  it('do not open at a different index — reordering fails', () => {
    const h = header(3);
    const sealed = sealArchiveChunk(EXPORT_KEY, h, 1, 3, plaintext, fakeRandom());
    expect(() => openArchiveChunk(EXPORT_KEY, h, 2, 3, sealed)).toThrow();
  });

  it('do not open under a different count — truncation fails', () => {
    const h = header(3);
    const sealed = sealArchiveChunk(EXPORT_KEY, h, 1, 3, plaintext, fakeRandom());
    expect(() => openArchiveChunk(EXPORT_KEY, h, 1, 2, sealed)).toThrow();
  });

  it('reject a chunk too short to hold a nonce and a tag', () => {
    expect(() => openArchiveChunk(EXPORT_KEY, header(), 0, 1, new Uint8Array(4))).toThrow(/too short/);
  });

  it('refuse a K_export of the wrong width', () => {
    expect(() => sealArchiveChunk(new Uint8Array(16), header(), 0, 1, plaintext, fakeRandom())).toThrow(
      /K_export must be/,
    );
  });
});

describe('the header is authenticated by every chunk', () => {
  const plaintext = new Uint8Array([9, 8, 7]);

  it('refuses altered Argon2id parameters before any key is derived', () => {
    const tampered = header();
    new DataView(tampered.buffer).setUint16(18, 1, false);
    expect(() => readArchiveHeader(tampered)).toThrow(/does not have/);
  });

  it('a substituted salt fails the tag instead of changing the key', () => {
    const h = header();
    const sealed = sealArchiveChunk(EXPORT_KEY, h, 0, 1, plaintext, fakeRandom());
    const tampered = h.slice();
    tampered.set(new Uint8Array(ARCHIVE_SALT_BYTES).fill(0x66), 20);
    expect(() => openArchiveChunk(EXPORT_KEY, tampered, 0, 1, sealed)).toThrow();
  });

  it('an inflated chunk count fails the tag', () => {
    const h = header(1);
    const sealed = sealArchiveChunk(EXPORT_KEY, h, 0, 1, plaintext, fakeRandom());
    const tampered = h.slice();
    new DataView(tampered.buffer).setBigUint64(36, 5n, false);
    expect(() => openArchiveChunk(EXPORT_KEY, tampered, 0, 1, sealed)).toThrow();
  });
});

describe('reading a whole archive back', () => {
  function seal(plaintext: Uint8Array): { bytes: Uint8Array; header: Uint8Array } {
    const count = Math.max(1, Math.ceil(plaintext.length / CHUNK_BYTES));
    const h = writeArchiveHeader({ salt: SALT, chunkCount: count });
    const parts: Uint8Array[] = [h];
    const random = fakeRandom();
    for (let i = 0; i < count; i++) {
      const slice = plaintext.subarray(i * CHUNK_BYTES, Math.min((i + 1) * CHUNK_BYTES, plaintext.length));
      parts.push(sealArchiveChunk(EXPORT_KEY, h, i, count, slice, random));
    }
    const total = parts.reduce((n, p) => n + p.length, 0);
    const out = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      out.set(part, at);
      at += part.length;
    }
    return { bytes: out, header: h };
  }

  function body(n: number): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = (i * 31 + 7) % 256;
    return out;
  }

  it('round-trips a payload that fits in one chunk', () => {
    const plaintext = body(100);
    const { bytes } = seal(plaintext);
    expect(readArchiveChunks(EXPORT_KEY, bytes, readArchiveHeader(bytes))).toEqual(plaintext);
  });

  it('round-trips a payload spanning several chunks', () => {
    const plaintext = body(CHUNK_BYTES * 2 + 1234);
    const { bytes } = seal(plaintext);
    expect(readArchiveChunks(EXPORT_KEY, bytes, readArchiveHeader(bytes))).toEqual(plaintext);
  });

  it('round-trips a payload that is an exact multiple of the chunk size', () => {
    const plaintext = body(CHUNK_BYTES * 2);
    const { bytes } = seal(plaintext);
    expect(readArchiveChunks(EXPORT_KEY, bytes, readArchiveHeader(bytes))).toEqual(plaintext);
  });

  it('refuses a truncated archive rather than returning what survived', () => {
    const { bytes } = seal(body(CHUNK_BYTES * 2 + 10));
    const cut = bytes.subarray(0, bytes.length - CHUNK_BYTES);
    expect(() => readArchiveChunks(EXPORT_KEY, cut, readArchiveHeader(cut))).toThrow();
  });

  it('does not open under the wrong key', () => {
    const { bytes } = seal(body(200));
    expect(() => readArchiveChunks(OTHER_KEY, bytes, readArchiveHeader(bytes))).toThrow();
  });
});
