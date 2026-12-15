import type { SeededRng } from './rng.js';

export interface DecoyEntry {
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
}

export interface DecoyContentProvider {
  readonly id: string;
  readonly displayName: string;
  generate(rng: SeededRng, count: number): DecoyEntry[];
}

export const MAX_DECOY_ENTRIES = 100_000;

export function checkEntryCount(count: number): void {
  if (!Number.isInteger(count) || count < 0) {
    throw new RangeError(`entry count must be a non-negative integer, got ${String(count)}`);
  }
  if (count > MAX_DECOY_ENTRIES) {
    throw new RangeError(
      `entry count ${String(count)} exceeds the ${String(MAX_DECOY_ENTRIES)} limit`,
    );
  }
}
