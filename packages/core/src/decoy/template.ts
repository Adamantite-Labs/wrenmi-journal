import type { SeededRng } from './rng.js';

export type Vocab = Readonly<Record<string, readonly string[]>>;

const SLOT = /\{([^{}]*)\}/g;

const MAX_PASSES = 4;

export function expand(template: string, vocab: Vocab, rng: SeededRng): string {
  let text = template;
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    if (!text.includes('{')) return text;
    text = text.replace(SLOT, (_match, slot: string) => {
      if (slot.includes('|')) return rng.pick(slot.split('|'));
      const options = vocab[slot];
      if (options === undefined || options.length === 0) {
        throw new Error(`template references unknown or empty vocabulary "${slot}"`);
      }
      return rng.pick(options);
    });
  }
  if (text.includes('{') || text.includes('}')) {
    throw new Error(`template did not fully expand after ${String(MAX_PASSES)} passes: ${text}`);
  }
  return text;
}

export function tidy(text: string): string {
  return text
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .trim();
}

export function sentence(text: string): string {
  return tidy(text).replace(/(^|[.!?]\s+)([a-z])/g, (_m, lead: string, letter: string) => {
    return lead + letter.toUpperCase();
  });
}
