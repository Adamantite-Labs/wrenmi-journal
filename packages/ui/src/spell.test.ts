import { describe, expect, it } from 'vitest';

import gbText from './dictionaries/en-GB.txt?raw';
import usText from './dictionaries/en-US.txt?raw';
import manifestText from './dictionaries/MANIFEST.json?raw';
import { isSpelledRight, lexiconOf, misspellingsIn, suggestionsFor } from './spell.js';

const gb = lexiconOf(gbText);
const us = lexiconOf(usText);
const none = new Set<string>();

describe('the word lists', () => {
  it('are the files the manifest names, byte for byte', async () => {
    const manifest = JSON.parse(manifestText) as Record<string, { sha256: string }>;
    const texts: Record<string, string> = { 'en-GB': gbText, 'en-US': usText };
    for (const [language, entry] of Object.entries(manifest)) {
      const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(texts[language]));
      const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
      expect(hex, language).toBe(entry.sha256);
    }
  });

  it('spell each country its own way', () => {
    expect(isSpelledRight('colour', gb, none)).toBe(true);
    expect(isSpelledRight('colour', us, none)).toBe(false);
    expect(isSpelledRight('color', us, none)).toBe(true);
  });
});

describe('checking', () => {
  it('accepts a word in any of the cases it is written in, a possessive, a hyphenated pair and a curly apostrophe', () => {
    for (const word of ['running', 'Running', 'RUNNING', 'London', 'LONDON', 'don’t', "Harry's", 'well-known', 'reconsidered']) {
      expect(isSpelledRight(word, gb, none), word).toBe(true);
    }
    expect(isSpelledRight('london', gb, none)).toBe(false);
  });

  it('flags a misspelling with where it is, and passes over numbers, acronyms and addresses', () => {
    const text = 'I recieved 3rd place at NATO, see https://exampel.org/teh or mail sam@exampel.org, teh end.';
    expect(misspellingsIn(text, gb, none)).toEqual([
      { from: 2, to: 10, word: 'recieved' },
      { from: 83, to: 86, word: 'teh' },
    ]);
  });

  it('takes the words the person added, case ignored', () => {
    expect(misspellingsIn('Ottoline wrote to Ottoline', gb, new Set(['ottoline']))).toEqual([]);
  });

  it('offers the nearest corrections first, in the case the word was written in', () => {
    expect(suggestionsFor('recieved', gb)[0]).toBe('received');
    expect(suggestionsFor('Teh', gb)).toContain('The');
    expect(suggestionsFor('HELO', gb)).toContain('HELLO');
  });

  it('checks a long entry quickly enough to run on every pause in typing', () => {
    const words = 'the quick brown fox jumps over teh lazy dog while recieving letters from a freind'.split(' ');
    const text = Array.from({ length: 20_000 }, (_, i) => words[i % words.length]).join(' ');
    const started = performance.now();
    const found = misspellingsIn(text, gb, none);
    const took = performance.now() - started;
    expect(found.length).toBeGreaterThan(3000);
    expect(took).toBeLessThan(250);
  });
});
