import { describe, expect, it } from 'vitest';

import { KEY_BYTES } from './argon2.js';
import { ascii, concatBytes } from './bytes.js';
import { hkdfSha512, deriveKek } from './hkdf.js';
import { WRAP_ENTRY_BYTES, randomAuthWrap, sealAuthWrap } from './authwrap.js';
import { AUTH_WRAPS_PER_SLOT, SLOT_COUNT } from '../format.js';
import type { RandomBytesFn } from './random.js';

function prfStream(label: string): RandomBytesFn {
  const seed = ascii(`wrenmi/test/${label}`);
  let counter = 0;
  let buffer: Uint8Array = new Uint8Array(0);
  return (len) => {
    while (buffer.length < len) {
      buffer = concatBytes([buffer, hkdfSha512(seed, ascii(`block/${String(counter++)}`), 64)]);
    }
    const out = buffer.slice(0, len);
    buffer = buffer.slice(len);
    return out;
  };
}

const SAMPLES = 1000;

function collect(bytes: Uint8Array[]): Uint8Array {
  return concatBytes(bytes);
}

function counts(data: Uint8Array): number[] {
  const c = new Array<number>(256).fill(0);
  for (const b of data) c[b] = (c[b] ?? 0) + 1;
  return c;
}

function chiSquaredUniform(data: Uint8Array): number {
  const expected = data.length / 256;
  return counts(data).reduce((sum, n) => sum + (n - expected) ** 2 / expected, 0);
}

function chiSquaredTwoSample(a: Uint8Array, b: Uint8Array): number {
  const ca = counts(a);
  const cb = counts(b);
  const na = a.length;
  const nb = b.length;
  let chi = 0;
  for (let v = 0; v < 256; v++) {
    const total = (ca[v] ?? 0) + (cb[v] ?? 0);
    if (total === 0) continue;
    const ea = (total * na) / (na + nb);
    const eb = (total * nb) / (na + nb);
    chi += ((ca[v] ?? 0) - ea) ** 2 / ea + ((cb[v] ?? 0) - eb) ** 2 / eb;
  }
  return chi;
}

function shannonEntropy(data: Uint8Array): number {
  return counts(data).reduce((h, n) => {
    if (n === 0) return h;
    const p = n / data.length;
    return h - p * Math.log2(p);
  }, 0);
}

const CHI2_CRITICAL_255 = 330.5;

const used: Uint8Array[] = [];
const unused: Uint8Array[] = [];
{
  const sealRng = prfStream('seal');
  const fillRng = prfStream('fill');
  const headerKey = new Uint8Array(KEY_BYTES).fill(0x5a);
  for (let i = 0; i < SAMPLES; i++) {
    const kek = deriveKek([hkdfSha512(ascii(`factor/${String(i)}`), ascii('kek-src'))]);
    used.push(sealAuthWrap(kek, i % SLOT_COUNT, (i * 3) % AUTH_WRAPS_PER_SLOT, headerKey, sealRng));
    unused.push(randomAuthWrap(fillRng));
  }
}

describe('a used auth-wrap is indistinguishable from unused fill', () => {
  const usedBytes = collect(used);
  const unusedBytes = collect(unused);

  it('produces the same number of bytes either way', () => {
    expect(usedBytes.length).toBe(SAMPLES * WRAP_ENTRY_BYTES);
    expect(unusedBytes.length).toBe(usedBytes.length);
  });

  it('used wraps are uniform over byte values', () => {
    expect(chiSquaredUniform(usedBytes)).toBeLessThan(CHI2_CRITICAL_255);
  });

  it('unused fill is uniform over byte values', () => {
    expect(chiSquaredUniform(unusedBytes)).toBeLessThan(CHI2_CRITICAL_255);
  });

  it('both carry essentially full entropy', () => {
    expect(shannonEntropy(usedBytes)).toBeGreaterThan(7.99);
    expect(shannonEntropy(unusedBytes)).toBeGreaterThan(7.99);
  });

  it('the two populations are not separable by byte distribution', () => {
    expect(chiSquaredTwoSample(usedBytes, unusedBytes)).toBeLessThan(CHI2_CRITICAL_255);
  });

  it('no byte offset gives the entry away', () => {
    for (let offset = 0; offset < WRAP_ENTRY_BYTES; offset++) {
      const atUsed = new Uint8Array(used.map((w) => w[offset] ?? 0));
      const atUnused = new Uint8Array(unused.map((w) => w[offset] ?? 0));
      const meanUsed = atUsed.reduce((s, v) => s + v, 0) / atUsed.length;
      const meanUnused = atUnused.reduce((s, v) => s + v, 0) / atUnused.length;
      expect(Math.abs(meanUsed - 127.5), `used offset ${String(offset)}`).toBeLessThan(15);
      expect(Math.abs(meanUnused - 127.5), `unused offset ${String(offset)}`).toBeLessThan(15);
    }
  });

  it('two wraps of the same K_hdr never repeat bytes', () => {
    const seen = new Set(used.map((w) => w.slice(0, 24).join(',')));
    expect(seen.size).toBe(SAMPLES);
  });

  it('detects a distinguisher when one is deliberately introduced', () => {
    const broken = unused.map((w) => {
      const copy = new Uint8Array(w);
      copy.fill(0, 60);
      return copy;
    });
    const brokenBytes = collect(broken);
    expect(chiSquaredUniform(brokenBytes)).toBeGreaterThan(CHI2_CRITICAL_255);
    expect(chiSquaredTwoSample(usedBytes, brokenBytes)).toBeGreaterThan(CHI2_CRITICAL_255);
  });
});
