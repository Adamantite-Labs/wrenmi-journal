import { describe, expect, it } from 'vitest';

import { fromUtf8, utf8 } from './bytes.js';
import { KEY_BYTES } from './argon2.js';
import { TAG_HMAC_BYTES, deriveTagKey, normaliseTag, tagHmac } from './tag.js';

const RECORD_KEY = new Uint8Array(KEY_BYTES).fill(7);
const REPLACEMENT = '�';

describe('deriveTagKey', () => {
  it('produces a hierarchy-width key distinct from the one it came from', () => {
    const tagKey = deriveTagKey(RECORD_KEY);
    expect(tagKey).toHaveLength(KEY_BYTES);
    expect(tagKey).not.toEqual(RECORD_KEY);
  });

  it('is deterministic, because a filter must match an insert', () => {
    expect(deriveTagKey(RECORD_KEY)).toEqual(deriveTagKey(RECORD_KEY));
  });

  it('rejects a key of the wrong width', () => {
    expect(() => deriveTagKey(new Uint8Array(16))).toThrow(/32 bytes/);
  });
});

describe('tagHmac', () => {
  const key = deriveTagKey(RECORD_KEY);

  it('is deterministic and the documented width', () => {
    expect(tagHmac(key, 'travel')).toEqual(tagHmac(key, 'travel'));
    expect(tagHmac(key, 'travel')).toHaveLength(TAG_HMAC_BYTES);
  });

  it('folds case and whitespace, so one tag is one tag', () => {
    const canonical = tagHmac(key, 'travel');
    expect(tagHmac(key, 'Travel')).toEqual(canonical);
    expect(tagHmac(key, '  TRAVEL  ')).toEqual(canonical);
  });

  it('folds Unicode composition, which is invisible to the user', () => {
    const precomposed = tagHmac(key, 'travél');
    const decomposed = tagHmac(key, 'travél');
    expect(decomposed).toEqual(precomposed);
  });

  it('separates different tags', () => {
    expect(tagHmac(key, 'travel')).not.toEqual(tagHmac(key, 'travels'));
  });

  it('separates the same tag under different keys, so one vault cannot probe another', () => {
    const other = deriveTagKey(new Uint8Array(KEY_BYTES).fill(9));
    expect(tagHmac(other, 'travel')).not.toEqual(tagHmac(key, 'travel'));
  });

  it('normalises identically to the exported helper', () => {
    expect(normaliseTag('  Travel ')).toBe('travel');
    expect(normaliseTag('travél')).toBe('travél');
  });
});

describe('utf8 round-trip', () => {
  it('carries text through unchanged', () => {
    for (const text of ['', 'plain', 'café', '日本語', 'emoji \u{1F510} here']) {
      expect(fromUtf8(utf8(text))).toBe(text);
    }
  });

  it('encodes each plane at the documented width', () => {
    expect(utf8('a')).toHaveLength(1);
    expect(utf8('é')).toHaveLength(2);
    expect(utf8('日')).toHaveLength(3);
    expect(utf8('\u{1F510}')).toHaveLength(4);
  });

  it('matches TextEncoder, which is the thing it exists to avoid depending on', () => {
    const encoder = new TextEncoder();
    for (const text of ['', 'plain', 'café', '日本語', '\u{1F510}', 'mix é 日 \u{1F510}']) {
      expect(utf8(text), text).toEqual(encoder.encode(text));
    }
  });

  it('replaces a lone surrogate rather than throwing mid-save', () => {
    expect(utf8('a\uD800b')).toEqual(new TextEncoder().encode('a' + REPLACEMENT + 'b'));
  });

  it('replaces malformed input on the way back, rather than losing the entry', () => {
    expect(fromUtf8(new Uint8Array([0xff, 0x41]))).toBe(REPLACEMENT + 'A');
    expect(fromUtf8(new Uint8Array([0xc2]))).toBe(REPLACEMENT);
    expect(fromUtf8(new Uint8Array([0xc1, 0x81]))).toBe(REPLACEMENT);
  });
});
