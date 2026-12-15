import type { Argon2idFn, Argon2idParams } from './argon2.js';

export interface Argon2idVector {
  readonly name: string;
  readonly password: string;
  readonly salt: string;
  readonly params: Argon2idParams & { readonly dkLen: number };
  readonly tag: string;
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(s: string): Uint8Array {
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = Number.parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export const ARGON2ID_VECTORS: readonly Argon2idVector[] = Object.freeze([
  {
    name: 'all-zero password and salt, m=32 t=1 p=1',
    password: '0000000000000000',
    salt: '00000000000000000000000000000000',
    params: { m: 32, t: 1, p: 1, dkLen: 32 },
    tag: '083857930d3682c9b079c023acbecf525b369f9312853d454528483ff1af7b53',
  },
  {
    name: 'RFC-shaped inputs without secret or AD, m=32 t=3 p=4',
    password: '0101010101010101010101010101010101010101010101010101010101010101',
    salt: '02020202020202020202020202020202',
    params: { m: 32, t: 3, p: 4, dkLen: 32 },
    tag: '03aab965c12001c9d7d0d2de33192c0494b684bb148196d73c1df1acaf6d0c2e',
  },
  {
    name: 'ASCII password, m=64 t=2 p=2, 64-byte tag',
    password: '636f727265637420686f727365',
    salt: '736f6d652d7369787465656e2d6279',
    params: { m: 64, t: 2, p: 2, dkLen: 64 },
    tag: '1324e58dc1652537df2685944e76712ca9fc0c4dda5431125160f81b36215c94ff923f52dd69fce5b0640787b4e373bbb92370cd94c8ac52aa9c6dfe52f7255a',
  },
] as const);

export interface ConformanceFailure {
  readonly vector: string;
  readonly expected: string;
  readonly actual: string;
}

export async function checkArgon2idConformance(
  argon2id: Argon2idFn,
): Promise<readonly ConformanceFailure[]> {
  const failures: ConformanceFailure[] = [];
  for (const vector of ARGON2ID_VECTORS) {
    let actual: string;
    try {
      actual = hex(await argon2id(fromHex(vector.password), fromHex(vector.salt), vector.params));
    } catch (error) {
      actual = `threw: ${error instanceof Error ? error.message : String(error)}`;
    }
    if (actual !== vector.tag) {
      failures.push({ vector: vector.name, expected: vector.tag, actual });
    }
  }
  return failures;
}

export async function assertArgon2idConformance(argon2id: Argon2idFn): Promise<void> {
  const failures = await checkArgon2idConformance(argon2id);
  if (failures.length > 0) {
    const detail = failures.map((f) => `  ${f.vector}\n    expected ${f.expected}\n    actual   ${f.actual}`);
    throw new Error(`Argon2id implementation is not conforming:\n${detail.join('\n')}`);
  }
}
