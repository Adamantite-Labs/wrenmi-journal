import { MAX_NOTEBOOK_DEPTH } from '@wrenmi/api-contract';

export const FULL_STEPS = 3;

export function indentOf(depth: number): number {
  const capped = Math.min(depth, MAX_NOTEBOOK_DEPTH);
  return capped <= FULL_STEPS ? capped : FULL_STEPS + (capped - FULL_STEPS) / 2;
}
