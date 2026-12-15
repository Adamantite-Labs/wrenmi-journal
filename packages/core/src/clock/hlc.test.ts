import { describe, expect, it } from 'vitest';

import {
  DEVICE_ID_BYTES,
  HybridLogicalClock,
  MAX_COUNTER,
  compareHlc,
  hlcEquals,
  type HlcTimestamp,
} from './hlc.js';

const deviceA = new Uint8Array(DEVICE_ID_BYTES).fill(0xa1);
const deviceB = new Uint8Array(DEVICE_ID_BYTES).fill(0xb2);

function fakeClock(start = 1_000) {
  let now = start;
  return { now: () => now, set: (v: number) => (now = v), advance: (d: number) => (now += d) };
}

describe('send', () => {
  it('adopts physical time and resets the counter when time advances', () => {
    const clock = fakeClock(1000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    expect(hlc.send()).toMatchObject({ wallMs: 1000, counter: 0 });
    clock.advance(5);
    expect(hlc.send()).toMatchObject({ wallMs: 1005, counter: 0 });
  });

  it('increments the counter when time stands still', () => {
    const clock = fakeClock(1000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    hlc.send();
    expect(hlc.send()).toMatchObject({ wallMs: 1000, counter: 1 });
    expect(hlc.send()).toMatchObject({ wallMs: 1000, counter: 2 });
  });

  it('keeps stamps increasing even when the clock moves backwards', () => {
    const clock = fakeClock(5000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    const first = hlc.send();
    clock.set(1000);
    const second = hlc.send();
    expect(compareHlc(second, first)).toBeGreaterThan(0);
    expect(second.wallMs).toBe(5000);
  });

  it('is strictly monotonic across many events', () => {
    const clock = fakeClock(1000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    let prev = hlc.send();
    for (let i = 0; i < 200; i++) {
      if (i % 3 === 0) clock.advance(1);
      const next = hlc.send();
      expect(compareHlc(next, prev)).toBeGreaterThan(0);
      prev = next;
    }
  });
});

describe('receive', () => {
  it('takes the remote time when it is ahead, and follows its counter', () => {
    const clock = fakeClock(1000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    hlc.send();
    const merged = hlc.receive({ wallMs: 2000, counter: 4, deviceId: deviceB });
    expect(merged).toMatchObject({ wallMs: 2000, counter: 5 });
  });

  it('breaks a tie on the higher counter, plus one', () => {
    const clock = fakeClock(1000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    hlc.send();
    hlc.send();
    const merged = hlc.receive({ wallMs: 1000, counter: 7, deviceId: deviceB });
    expect(merged).toMatchObject({ wallMs: 1000, counter: 8 });
  });

  it('advances its own counter when local time already leads', () => {
    const clock = fakeClock(5000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    hlc.send();
    clock.set(1);
    const merged = hlc.receive({ wallMs: 100, counter: 3, deviceId: deviceB });
    expect(merged).toMatchObject({ wallMs: 5000, counter: 1 });
  });

  it('resets the counter when physical time overtakes both', () => {
    const clock = fakeClock(1000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    hlc.send();
    clock.set(9000);
    const merged = hlc.receive({ wallMs: 2000, counter: 3, deviceId: deviceB });
    expect(merged).toMatchObject({ wallMs: 9000, counter: 0 });
  });

  it('never emits a stamp at or below the one it received', () => {
    const clock = fakeClock(1000);
    const hlc = new HybridLogicalClock(deviceA, clock.now);
    const incoming: HlcTimestamp = { wallMs: 4000, counter: 9, deviceId: deviceB };
    expect(compareHlc(hlc.receive(incoming), incoming)).toBeGreaterThan(0);
  });
});

describe('convergence', () => {
  it('orders a concurrent pair identically on both devices', () => {
    const a = new HybridLogicalClock(deviceA, fakeClock(1000).now);
    const b = new HybridLogicalClock(deviceB, fakeClock(1000).now);
    const fromA = a.send();
    const fromB = b.send();

    expect(compareHlc(fromA, fromB)).toBe(-compareHlc(fromB, fromA));
    expect(compareHlc(fromA, fromB)).not.toBe(0);
  });

  it('uses device_id only as a last resort', () => {
    const x: HlcTimestamp = { wallMs: 1, counter: 1, deviceId: deviceA };
    const y: HlcTimestamp = { wallMs: 1, counter: 1, deviceId: deviceB };
    expect(compareHlc(x, y)).toBeLessThan(0);
    expect(compareHlc({ ...x, counter: 2 }, y)).toBeGreaterThan(0);
    expect(compareHlc({ ...x, wallMs: 2 }, { ...y, counter: 99 })).toBeGreaterThan(0);
  });

  it('recognises an identical stamp', () => {
    const t: HlcTimestamp = { wallMs: 7, counter: 2, deviceId: deviceA };
    expect(hlcEquals(t, { ...t, deviceId: new Uint8Array(deviceA) })).toBe(true);
    expect(hlcEquals(t, { ...t, deviceId: deviceB })).toBe(false);
    expect(compareHlc(t, { ...t })).toBe(0);
  });
});

describe('guards', () => {
  it('rejects a device id of the wrong width', () => {
    expect(() => new HybridLogicalClock(new Uint8Array(4), () => 0)).toThrow(/must be 16 bytes/);
  });

  it('keeps stamping when the physical clock never advances', () => {
    const hlc = new HybridLogicalClock(deviceA, () => 1000);
    let prev = hlc.send();
    for (let i = 0; i <= MAX_COUNTER + 2; i++) {
      const next = hlc.send();
      expect(compareHlc(next, prev)).toBeGreaterThan(0);
      prev = next;
    }
    expect(prev.wallMs).toBeGreaterThan(1000);
    expect(prev.counter).toBeLessThanOrEqual(MAX_COUNTER);
  });

  it('absorbs an overflow arriving through receive()', () => {
    const hlc = new HybridLogicalClock(deviceA, () => 1000);
    const merged = hlc.receive({ wallMs: 1000, counter: MAX_COUNTER, deviceId: deviceB });
    expect(merged.wallMs).toBe(1001);
    expect(merged.counter).toBe(0);
    expect(compareHlc(merged, { wallMs: 1000, counter: MAX_COUNTER, deviceId: deviceB })).toBeGreaterThan(0);
  });
});
