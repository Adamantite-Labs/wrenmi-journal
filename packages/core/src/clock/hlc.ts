import { bytesEqual } from '../crypto/bytes.js';

export const DEVICE_ID_BYTES = 16;

export const MAX_COUNTER = 0xffff;

export interface HlcTimestamp {
  readonly wallMs: number;
  readonly counter: number;
  readonly deviceId: Uint8Array;
}

export type NowMsFn = () => number;

function compareBytes(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = a[i]! - b[i]!;
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return a.length === b.length ? 0 : a.length < b.length ? -1 : 1;
}

export function compareHlc(a: HlcTimestamp, b: HlcTimestamp): number {
  if (a.wallMs !== b.wallMs) return a.wallMs < b.wallMs ? -1 : 1;
  if (a.counter !== b.counter) return a.counter < b.counter ? -1 : 1;
  return compareBytes(a.deviceId, b.deviceId);
}

export function hlcEquals(a: HlcTimestamp, b: HlcTimestamp): boolean {
  return a.wallMs === b.wallMs && a.counter === b.counter && bytesEqual(a.deviceId, b.deviceId);
}

export class HybridLogicalClock {
  #wallMs = 0;
  #counter = 0;

  constructor(
    private readonly deviceId: Uint8Array,
    private readonly nowMs: NowMsFn,
  ) {
    if (deviceId.length !== DEVICE_ID_BYTES) {
      throw new Error(
        `deviceId must be ${String(DEVICE_ID_BYTES)} bytes, got ${String(deviceId.length)}`,
      );
    }
  }

  peek(): HlcTimestamp {
    return { wallMs: this.#wallMs, counter: this.#counter, deviceId: this.deviceId };
  }

  send(): HlcTimestamp {
    const pt = this.nowMs();
    if (pt > this.#wallMs) {
      this.#wallMs = pt;
      this.#counter = 0;
    } else {
      this.#counter += 1;
    }
    this.#absorbCounterOverflow();
    return this.peek();
  }

  receive(incoming: HlcTimestamp): HlcTimestamp {
    const pt = this.nowMs();
    const prevWall = this.#wallMs;
    const prevCounter = this.#counter;

    this.#wallMs = Math.max(prevWall, incoming.wallMs, pt);

    if (this.#wallMs === prevWall && this.#wallMs === incoming.wallMs) {
      this.#counter = Math.max(prevCounter, incoming.counter) + 1;
    } else if (this.#wallMs === prevWall) {
      this.#counter = prevCounter + 1;
    } else if (this.#wallMs === incoming.wallMs) {
      this.#counter = incoming.counter + 1;
    } else {
      this.#counter = 0;
    }

    this.#absorbCounterOverflow();
    return this.peek();
  }

  #absorbCounterOverflow(): void {
    while (this.#counter > MAX_COUNTER) {
      this.#wallMs += 1;
      this.#counter -= MAX_COUNTER + 1;
    }
  }
}
