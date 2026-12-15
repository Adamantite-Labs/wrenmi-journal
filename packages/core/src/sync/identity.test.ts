import { describe, expect, it } from 'vitest';

import type { RandomBytesFn } from '../crypto/random.js';
import { DEVICE_ID_BYTES, type HlcTimestamp } from '../clock/hlc.js';
import {
  ID_BYTES,
  INITIAL_KEY_EPOCH,
  isDeleted,
  newDocId,
  newRecordIdentity,
  restore,
  tombstone,
} from './identity.js';

const deviceId = new Uint8Array(DEVICE_ID_BYTES).fill(0xa1);
const hlcAt = (wallMs: number, counter = 0): HlcTimestamp => ({ wallMs, counter, deviceId });

let seed = 0;
const counterRng: RandomBytesFn = (n) => new Uint8Array(n).fill(seed++ & 0xff);

describe('docId', () => {
  it('is 16 bytes', () => {
    expect(newDocId(counterRng)).toHaveLength(ID_BYTES);
  });

  it('is random, not sequential or content-derived', () => {
    const ids = new Set<string>();
    for (let i = 0; i < 50; i++) ids.add(newDocId(counterRng).join(','));
    expect(ids.size).toBe(50);
  });

  it('rejects an RNG that returns the wrong length', () => {
    expect(() => newDocId(() => new Uint8Array(4))).toThrow(/expected 16/);
  });
});

describe('newRecordIdentity (sync identity)', () => {
  const identity = newRecordIdentity(counterRng, hlcAt(1000));

  it('carries every identity field from the first release', () => {
    expect(identity.docId).toHaveLength(ID_BYTES);
    expect(identity.hlc).toEqual(hlcAt(1000));
    expect(identity.keyEpoch).toBe(INITIAL_KEY_EPOCH);
    expect(identity.deletedAt).toBeNull();
  });

  it('starts live', () => {
    expect(isDeleted(identity)).toBe(false);
  });

  it('accepts an explicit key epoch for records written after a rotation', () => {
    expect(newRecordIdentity(counterRng, hlcAt(1), 3).keyEpoch).toBe(3);
  });
});

describe('tombstones', () => {
  const live = newRecordIdentity(counterRng, hlcAt(1000));

  it('retains the row and its identity', () => {
    const dead = tombstone(live, hlcAt(2000), 2000);
    expect(dead.docId).toBe(live.docId);
    expect(isDeleted(dead)).toBe(true);
    expect(dead.deletedAt).toBe(2000);
  });

  it('stamps a new HLC so the delete competes with concurrent edits', () => {
    const dead = tombstone(live, hlcAt(2000), 2000);
    expect(dead.hlc).not.toEqual(live.hlc);
  });

  it('does not mutate the record it is given', () => {
    tombstone(live, hlcAt(2000), 2000);
    expect(live.deletedAt).toBeNull();
  });

  it('restores as an ordinary edit carrying a new HLC', () => {
    const dead = tombstone(live, hlcAt(2000), 2000);
    const back = restore(dead, hlcAt(3000));
    expect(isDeleted(back)).toBe(false);
    expect(back.docId).toBe(live.docId);
    expect(back.hlc).toEqual(hlcAt(3000));
  });

  it('rejects a nonsensical deletion time', () => {
    expect(() => tombstone(live, hlcAt(1), -1)).toThrow(/non-negative/);
  });
});
