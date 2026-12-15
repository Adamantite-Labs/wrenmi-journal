import { describe, expect, it } from 'vitest';

import { lockPages, tryLockPages, tryUnlockPages, unlockPages } from './secure-memory.js';

describe('locking a buffer into RAM', () => {
  it('locks a key-sized buffer and releases it again', () => {
    const key = new Uint8Array(32).fill(7);
    const locked = lockPages(key);
    expect(locked.supported).toBe(true);
    expect(locked.locked).toBe(true);
    expect(locked.failedCall).toBeNull();

    const released = unlockPages(key);
    expect(released.locked).toBe(true);
    expect(released.failedCall).toBeNull();
  });

  it('leaves the contents exactly as they were', () => {
    const key = Uint8Array.from({ length: 32 }, (_, i) => i);
    lockPages(key);
    unlockPages(key);
    expect([...key]).toEqual([...Array.from({ length: 32 }, (_, i) => i)]);
  });

  it('locks a buffer that straddles a page boundary', () => {
    const big = new Uint8Array(9000);
    expect(lockPages(big).locked).toBe(true);
    expect(unlockPages(big).locked).toBe(true);
  });

  it('reports an empty buffer as not locked rather than as locked', () => {
    const empty = new Uint8Array(0);
    const status = lockPages(empty);
    expect(status.locked).toBe(false);
    expect(status.failedCall).toBe('page_range');
  });

  it('refuses a view whose element size is not a byte', () => {
    expect(() => lockPages(new Float64Array(4) as unknown as Uint8Array)).toThrow(/Uint8Array/);
  });

  it('refuses something that is not a TypedArray at all', () => {
    expect(() => lockPages(42 as unknown as Uint8Array)).toThrow(/TypedArray/);
    expect(() => lockPages(undefined as unknown as Uint8Array)).toThrow(/TypedArray/);
  });

  it('never throws through the try* wrappers, whatever it is given', () => {
    expect(() => tryLockPages(new Float64Array(4) as unknown as Uint8Array)).not.toThrow();
    expect(tryLockPages(new Float64Array(4) as unknown as Uint8Array).locked).toBe(false);
    expect(() => tryUnlockPages(undefined as unknown as Uint8Array)).not.toThrow();
  });
});
