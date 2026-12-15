import { describe, expect, it } from 'vitest';

import { SLOT_COUNT } from '../format.js';
import { KEY_BYTES } from './argon2.js';
import { ascii } from './bytes.js';
import { deriveFromMasterKey, deriveKek } from './hkdf.js';
import {
  WRAP_ENTRY_BYTES,
  rewrapAuthWrap,
  sealAuthWrap,
  randomWrapArray,
  trialOpenAllWraps,
} from './authwrap.js';
import { ID_BYTES, openRecord, sealRecord } from './envelope.js';
import {
  MK_NONCE_BYTES,
  WRAPPED_MK_BYTES,
  generateSlotKeys,
  rotateMasterKey,
  unwrapMasterKey,
  wrapMasterKey,
} from './masterkey.js';
import type { RandomBytesFn } from './random.js';

function seq(seed = 1): RandomBytesFn {
  let state = seed >>> 0;
  return (len) => {
    const out = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      out[i] = (state >>> 24) & 0xff;
    }
    return out;
  };
}

describe('generateSlotKeys', () => {
  it('produces two independent 32-byte keys', () => {
    const { masterKey, headerKey } = generateSlotKeys(seq());
    expect(masterKey).toHaveLength(KEY_BYTES);
    expect(headerKey).toHaveLength(KEY_BYTES);
    expect([...masterKey]).not.toEqual([...headerKey]);
  });

  it('refuses an RNG that returns the wrong length', () => {
    expect(() => generateSlotKeys(() => new Uint8Array(8))).toThrow(/expected 32/);
  });
});

describe('wrapMasterKey', () => {
  const rng = seq();
  const { masterKey, headerKey } = generateSlotKeys(rng);

  it('round-trips under the right K_hdr', () => {
    const wrapped = wrapMasterKey(headerKey, masterKey, rng);
    expect(wrapped).toHaveLength(MK_NONCE_BYTES + WRAPPED_MK_BYTES);
    expect(unwrapMasterKey(headerKey, wrapped)).toEqual(masterKey);
  });

  it('refuses the wrong K_hdr', () => {
    const wrapped = wrapMasterKey(headerKey, masterKey, rng);
    expect(unwrapMasterKey(new Uint8Array(KEY_BYTES).fill(0xee), wrapped)).toBeNull();
  });

  it('refuses a tampered blob, and returns null rather than throwing', () => {
    const wrapped = wrapMasterKey(headerKey, masterKey, rng);
    wrapped[MK_NONCE_BYTES] = wrapped[MK_NONCE_BYTES]! ^ 0x01;
    expect(unwrapMasterKey(headerKey, wrapped)).toBeNull();
    expect(unwrapMasterKey(headerKey, new Uint8Array(3))).toBeNull();
  });
});

describe('password change is O(1)', () => {
  const rng = seq();
  const VAULT = new Uint8Array(ID_BYTES).fill(0x11);

  function makeVault() {
    const { masterKey, headerKey } = generateSlotKeys(rng);
    const oldKek = deriveKek([new Uint8Array(KEY_BYTES).fill(1)]);

    const slots: Uint8Array[] = [];
    for (let i = 0; i < SLOT_COUNT; i++) slots.push(randomWrapArray(rng));
    slots[2]!.set(sealAuthWrap(oldKek, 2, 5, headerKey, rng), 5 * WRAP_ENTRY_BYTES);

    const recordKey = deriveFromMasterKey(masterKey, 'record');
    const records = ['first entry', 'second entry', 'third entry'].map((text, i) => {
      const docId = new Uint8Array(ID_BYTES).fill(0x20 + i);
      return {
        docId,
        envelope: sealRecord(recordKey, { vaultId: VAULT, docId, keyEpoch: 0 }, ascii(text), rng),
        text,
      };
    });

    return { masterKey, headerKey, oldKek, slots, records };
  }

  it('rewrites exactly one 72-byte wrap and nothing else', () => {
    const { headerKey, oldKek, slots, records } = makeVault();
    const before = slots.map((s) => new Uint8Array(s));
    const recordsBefore = records.map((r) => new Uint8Array(r.envelope));

    const newKek = deriveKek([new Uint8Array(KEY_BYTES).fill(9)]);
    slots[2]!.set(rewrapAuthWrap(headerKey, newKek, 2, 5, rng), 5 * WRAP_ENTRY_BYTES);

    records.forEach((r, i) => {
      expect([...r.envelope]).toEqual([...recordsBefore[i]!]);
    });

    let changedBytes = 0;
    for (let i = 0; i < SLOT_COUNT; i++) {
      for (let b = 0; b < slots[i]!.length; b++) {
        if (slots[i]![b] !== before[i]![b]) changedBytes++;
      }
    }
    expect(changedBytes).toBeGreaterThan(0);
    expect(changedBytes).toBeLessThanOrEqual(WRAP_ENTRY_BYTES);

    void oldKek;
  });

  it('leaves MK unchanged, so every existing record still opens', () => {
    const { masterKey, headerKey, slots, records } = makeVault();

    const newKek = deriveKek([new Uint8Array(KEY_BYTES).fill(9)]);
    slots[2]!.set(rewrapAuthWrap(headerKey, newKek, 2, 5, rng), 5 * WRAP_ENTRY_BYTES);

    const match = trialOpenAllWraps(newKek, slots);
    expect(match?.headerKey).toEqual(headerKey);

    const recordKey = deriveFromMasterKey(masterKey, 'record');
    for (const r of records) {
      expect([...openRecord(recordKey, { vaultId: VAULT, docId: r.docId }, r.envelope)]).toEqual([
        ...ascii(r.text),
      ]);
    }
  });

  it('retires the old password', () => {
    const { headerKey, oldKek, slots } = makeVault();
    const newKek = deriveKek([new Uint8Array(KEY_BYTES).fill(9)]);
    slots[2]!.set(rewrapAuthWrap(headerKey, newKek, 2, 5, rng), 5 * WRAP_ENTRY_BYTES);
    expect(trialOpenAllWraps(oldKek, slots)).toBeNull();
  });
});

describe('key rotation', () => {
  const rng = seq();

  it('mints a new key and advances the epoch', () => {
    const { masterKey } = generateSlotKeys(rng);
    const rotated = rotateMasterKey(rng, 0);
    expect(rotated.keyEpoch).toBe(1);
    expect([...rotated.masterKey]).not.toEqual([...masterKey]);
  });

  it('is a different operation from a password change: every derived key moves', () => {
    const { masterKey } = generateSlotKeys(rng);
    const rotated = rotateMasterKey(rng, 4);
    expect(rotated.keyEpoch).toBe(5);
    for (const purpose of ['db', 'record', 'blob', 'sync', 'device'] as const) {
      expect([...deriveFromMasterKey(masterKey, purpose)]).not.toEqual([
        ...deriveFromMasterKey(rotated.masterKey, purpose),
      ]);
    }
  });

  it('does not retroactively protect what was already copied', () => {
    const { masterKey } = generateSlotKeys(rng);
    const docId = new Uint8Array(ID_BYTES).fill(3);
    const vaultId = new Uint8Array(ID_BYTES).fill(1);
    const stolenKey = deriveFromMasterKey(masterKey, 'record');
    const stolenCiphertext = sealRecord(
      stolenKey,
      { vaultId, docId, keyEpoch: 0 },
      ascii('already copied'),
      rng,
    );

    rotateMasterKey(rng, 0);

    expect([...openRecord(stolenKey, { vaultId, docId }, stolenCiphertext)]).toEqual([
      ...ascii('already copied'),
    ]);
  });

  it('refuses an epoch that would overflow the envelope u32', () => {
    expect(() => rotateMasterKey(rng, 0xffff_ffff)).toThrow(/overflow/);
    expect(() => rotateMasterKey(rng, -1)).toThrow(/non-negative/);
  });
});
