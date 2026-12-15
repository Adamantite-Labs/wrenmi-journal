import {
  KEY_BYTES,
  ARGON2ID_PARAMS,
  ascii,
  deriveKek,
  generateSlotKeys,
  hkdfSha512,
  sealAuthWrap,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';
import { describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { QUANTUM_BYTES, SLOT_COUNT } from './geometry.js';
import { newSlotHeader, sealSlotHeader, SLOT_HEADER_NONCE_OFFSET } from './slot-header.js';
import { readerFor, unlockContainer } from './unlock.js';

const BLOCK = 8192;
function prf(label: string): RandomBytesFn {
  const seed = ascii(`wrenmi/test/${label}`);
  let counter = 0;
  return (len) => {
    const out = new Uint8Array(len);
    for (let off = 0; off < len; off += BLOCK) {
      const block = hkdfSha512(seed, ascii(`b/${String(counter++)}`), BLOCK);
      out.set(block.subarray(0, Math.min(BLOCK, len - off)), off);
    }
    return out;
  };
}

function countingArgon2id(): Argon2idFn & { calls: string[] } {
  const calls: string[] = [];
  const fn = (async (password: Uint8Array, _salt: Uint8Array, params) => {
    calls.push(`${String(params.m)}/${String(params.t)}/${String(params.p)}`);
    return hkdfSha512(password, ascii(`stub/${String(params.m)}/${String(params.t)}`), params.dkLen);
  }) as Argon2idFn & { calls: string[] };
  fn.calls = calls;
  return fn;
}

const PASSWORD = ascii('correct horse battery staple');
const WRONG = ascii('incorrect horse battery staple');
const REGION = QUANTUM_BYTES;

async function vaultContainer(slot: number, wrap: number, password: Uint8Array) {
  const rng = prf('vault');
  const c = createContainer(rng, { regionBytes: REGION, tailBytes: 0 });
  const bytes = new Uint8Array(c.bytes);
  const argon2id = countingArgon2id();

  const kPw = await argon2id(password, c.fileSalt, { ...ARGON2ID_PARAMS, dkLen: KEY_BYTES });
  const kek = deriveKek([kPw]);
  const { masterKey, headerKey } = generateSlotKeys(rng);

  const offset = c.geometry.slots[slot]!.offset;
  bytes.set(sealAuthWrap(kek, slot, wrap, headerKey, rng), offset + wrap * 72);
  const header = newSlotHeader(rng, masterKey, 1_700_000_000_000);
  bytes.set(sealSlotHeader(headerKey, header, rng), offset + SLOT_HEADER_NONCE_OFFSET);

  return { bytes, header, masterKey, headerKey };
}

describe('unlock', () => {
  it('opens the vault and yields MK', async () => {
    const { bytes, masterKey } = await vaultContainer(2, 5, PASSWORD);
    const result = await unlockContainer({
      read: readerFor(bytes),
      fileSize: bytes.length,
      password: PASSWORD,
      argon2id: countingArgon2id(),
    });
    expect(result).not.toBeNull();
    expect(result?.slot).toBe(2);
    expect(result?.wrap).toBe(5);
    expect(result?.header.masterKey).toEqual(masterKey);
  });

  it('finds a vault in any slot', async () => {
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const { bytes } = await vaultContainer(slot, 0, PASSWORD);
      const result = await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password: PASSWORD,
        argon2id: countingArgon2id(),
      });
      expect(result?.slot).toBe(slot);
    }
  });

  it('returns null for a wrong password', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    expect(
      await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password: WRONG,
        argon2id: countingArgon2id(),
      }),
    ).toBeNull();
  });
});

describe('constant work', () => {
  async function evaluations(bytes: Uint8Array, password: Uint8Array, fileSize = bytes.length) {
    const argon2id = countingArgon2id();
    await unlockContainer({ read: readerFor(bytes), fileSize, password, argon2id });
    return argon2id.calls;
  }

  it('performs one Argon2id evaluation, always', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    const calls = await evaluations(bytes, PASSWORD);
    expect(calls).toHaveLength(1);
  });

  it('does identical work for a correct and an incorrect password', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    expect(await evaluations(bytes, PASSWORD)).toEqual(await evaluations(bytes, WRONG));
  });

  it('does identical work for an empty container', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    const empty = createContainer(prf('empty'), { regionBytes: REGION, tailBytes: 0 }).bytes;
    expect(await evaluations(empty, PASSWORD)).toEqual(await evaluations(bytes, PASSWORD));
  });

  it('does identical work for a file that is not a container at all', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    const jpeg = new Uint8Array(40).fill(0xff);
    expect(await evaluations(jpeg, PASSWORD)).toEqual(await evaluations(bytes, PASSWORD));
  });

  it('does identical work for a truncated container', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    const truncated = bytes.slice(0, Math.floor(bytes.length / 3));
    expect(await evaluations(truncated, PASSWORD)).toEqual(await evaluations(bytes, PASSWORD));
  });

  it('does not vary with where the vault sits', async () => {
    const first = await vaultContainer(0, 0, PASSWORD);
    const last = await vaultContainer(SLOT_COUNT - 1, 7, PASSWORD);
    expect(await evaluations(first.bytes, PASSWORD)).toEqual(
      await evaluations(last.bytes, PASSWORD),
    );
  });

  it('does not vary with how many factors were supplied', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    const withToken = countingArgon2id();
    await unlockContainer({
      read: readerFor(bytes),
      fileSize: bytes.length,
      password: PASSWORD,
      argon2id: withToken,
      factors: {
        tokenSecrets: [new Uint8Array(KEY_BYTES).fill(9)],
        recoveryKey: new Uint8Array(KEY_BYTES).fill(8),
      },
    });
    expect(withToken.calls).toEqual(await evaluations(bytes, PASSWORD));
  });

  it('keeps no record of the attempt', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    const before = new Uint8Array(bytes);
    for (let i = 0; i < 5; i++) {
      await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password: WRONG,
        argon2id: countingArgon2id(),
      });
    }
    expect([...bytes]).toEqual([...before]);
    expect(
      await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password: PASSWORD,
        argon2id: countingArgon2id(),
      }),
    ).not.toBeNull();
  });
});

describe('factor sets', () => {
  it('opens with a recovery key alone', async () => {
    const rng = prf('recovery');
    const c = createContainer(rng, { regionBytes: REGION, tailBytes: 0 });
    const bytes = new Uint8Array(c.bytes);
    const recoveryKey = new Uint8Array(KEY_BYTES).fill(0x5e);
    const { masterKey, headerKey } = generateSlotKeys(rng);

    const offset = c.geometry.slots[2]!.offset;
    bytes.set(sealAuthWrap(deriveKek([recoveryKey]), 2, 4, headerKey, rng), offset + 4 * 72);
    bytes.set(
      sealSlotHeader(headerKey, newSlotHeader(rng, masterKey, 1), rng),
      offset + SLOT_HEADER_NONCE_OFFSET,
    );

    const result = await unlockContainer({
      read: readerFor(bytes),
      fileSize: bytes.length,
      password: WRONG,
      argon2id: countingArgon2id(),
      factors: { recoveryKey },
    });
    expect(result?.slot).toBe(2);
    expect(result?.header.masterKey).toEqual(masterKey);
  });

  it('does not open with a recovery key that was never registered', async () => {
    const { bytes } = await vaultContainer(2, 5, PASSWORD);
    expect(
      await unlockContainer({
        read: readerFor(bytes),
        fileSize: bytes.length,
        password: WRONG,
        argon2id: countingArgon2id(),
        factors: { recoveryKey: new Uint8Array(KEY_BYTES).fill(1) },
      }),
    ).toBeNull();
  });
});
