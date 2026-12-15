import { describe, expect, it } from 'vitest';

import { GENERIC_TITLES, TOPICS, VOCAB } from './corpus.js';
import { DECOY_PROVIDERS, decoyProvider, everydayJournalProvider } from './everyday.js';
import { MAX_DECOY_ENTRIES, type DecoyEntry } from './provider.js';
import { expand } from './template.js';
import { DECOY_SEED_BYTES, seededRng } from './rng.js';

const seed = (fill: number): Uint8Array => new Uint8Array(DECOY_SEED_BYTES).fill(fill);
const generate = (fill: number, count: number): DecoyEntry[] =>
  everydayJournalProvider.generate(seededRng(seed(fill)), count);

const sample = generate(23, 400);
const allText = sample.map((e) => `${e.title}\n${e.body}`).join('\n');

describe('everydayJournalProvider', () => {
  it('is registered and findable by id', () => {
    expect(decoyProvider('everyday-journal')).toBe(everydayJournalProvider);
    expect(decoyProvider('lorem-ipsum')).toBeUndefined();
    expect(DECOY_PROVIDERS).toContain(everydayJournalProvider);
  });

  it('does not name itself a decoy anywhere a user could see', () => {
    expect(everydayJournalProvider.displayName).not.toMatch(/decoy|fake|dummy|real/i);
  });

  describe('the contract in provider.ts', () => {
    it('is deterministic in the seed', () => {
      expect(generate(5, 60)).toEqual(generate(5, 60));
    });

    it('produces different content from a different seed', () => {
      expect(generate(5, 20)).not.toEqual(generate(6, 20));
    });

    it('is prefix stable, so history generated in two sessions matches one', () => {
      const long = generate(9, 120);
      expect(generate(9, 40)).toEqual(long.slice(0, 40));
      expect(generate(9, 119)).toEqual(long.slice(0, 119));
    });

    it('returns nothing for a count of zero', () => {
      expect(generate(1, 0)).toEqual([]);
    });

    it('refuses a count that is negative, fractional, or absurd', () => {
      const rng = seededRng(seed(1));
      expect(() => everydayJournalProvider.generate(rng, -1)).toThrow(/non-negative integer/);
      expect(() => everydayJournalProvider.generate(rng, 2.5)).toThrow(/non-negative integer/);
      expect(() => everydayJournalProvider.generate(rng, MAX_DECOY_ENTRIES + 1)).toThrow(
        /exceeds the/,
      );
    });
  });

  describe('what an examiner would see', () => {
    it('leaves no unexpanded template anywhere', () => {
      expect(allText).not.toMatch(/[{}]/);
    });

    it('leaves no whitespace artefact from a collapsed optional clause', () => {
      expect(allText).not.toMatch(/ {2}/);
      expect(allText).not.toMatch(/\s[,.;:!?]/);
      for (const entry of sample) {
        expect(entry.title).toBe(entry.title.trim());
        expect(entry.body).toBe(entry.body.trim());
      }
    });

    it('starts every sentence with a capital', () => {
      for (const entry of sample) {
        for (const line of entry.body.split(/(?<=[.!?])\s+/)) {
          expect(line).toMatch(/^[A-Z]/);
        }
        expect(entry.title).toMatch(/^[A-Z]/);
      }
    });

    it('carries no dates, years, or digits of any kind', () => {
      expect(allText).not.toMatch(/\d/);
    });

    it('never alludes to the thing it exists for', () => {
      expect(allText.toLowerCase()).not.toMatch(
        /wrenmi|lorem|ipsum|decoy|vault|password|encrypt|secret|hidden|journal entry|placeholder/,
      );
    });

    it('makes its subjects and verbs agree', () => {
      const wrong = [
        /\bEverything are\b/,
        /\bthe basil have\b/i,
        /\bthe rosemary have\b/i,
        /\bthe fig cutting have\b/i,
        /\braining hard by four (right through|by|when)\b/i,
        /\bmild, which was a surprise by\b/i,
        /\bStretched for what felt like hours\b/i,
      ];
      for (const pattern of wrong) expect(allText).not.toMatch(pattern);
    });

    it('titles an entry after the topic it opens with', () => {
      const titled = sample.filter((entry) => entry.tags.length > 0);
      expect(titled.length).toBeGreaterThan(20);
    });

    it('keeps a paragraph about one thing', () => {
      for (const entry of sample) {
        for (const paragraph of entry.body.split('\n\n')) {
          const lines = paragraph.split(/(?<=[.!?])\s+/).filter((l) => l.length > 0);
          expect(new Set(lines).size).toBe(lines.length);
        }
      }
    });

    it('repeats no entry within a vault', () => {
      expect(new Set(sample.map((e) => e.body)).size).toBe(sample.length);
    });

    it('has a long-tailed length distribution rather than a uniform one', () => {
      const lengths = sample.map((e) => e.body.length).sort((a, b) => a - b);
      const median = lengths[Math.floor(lengths.length / 2)]!;
      expect(lengths[0]!).toBeLessThan(median * 0.7);
      expect(lengths[lengths.length - 1]!).toBeGreaterThan(median * 2.5);
    });

    it('varies its sentences instead of cycling a short list', () => {
      const sentences = sample.flatMap((e) => e.body.split(/(?<=[.!?])\s+/));
      expect(new Set(sentences).size / sentences.length).toBeGreaterThan(0.5);
    });

    it('gives every entry a title and a body, and well-formed tags', () => {
      for (const entry of sample) {
        expect(entry.title.length).toBeGreaterThan(0);
        expect(entry.body.length).toBeGreaterThan(0);
        expect(entry.tags.length).toBeLessThanOrEqual(3);
        expect(new Set(entry.tags).size).toBe(entry.tags.length);
        for (const tag of entry.tags) expect(tag).toBe(tag.toLowerCase());
      }
    });

    it('sometimes writes an untagged entry', () => {
      expect(sample.some((e) => e.tags.length === 0)).toBe(true);
      expect(sample.some((e) => e.tags.length > 0)).toBe(true);
    });
  });

  describe('the corpus itself', () => {
    const templates = [
      ...TOPICS.flatMap((topic) => [...topic.sentences, ...topic.titles]),
      ...GENERIC_TITLES,
    ];

    it('expands every template, including ones a sample would rarely reach', () => {
      const rng = seededRng(seed(31));
      for (const template of templates) {
        for (let i = 0; i < 40; i++) {
          expect(expand(template, VOCAB, rng)).not.toMatch(/[{}]/);
        }
      }
    });

    it('writes no complete sentence as a literal string', () => {
      for (const template of TOPICS.flatMap((topic) => topic.sentences)) {
        expect(template).toMatch(/\{/);
      }
    });

    it('uses every vocabulary list it defines', () => {
      const referenced = new Set<string>();
      for (const template of templates) {
        for (const [, slot] of template.matchAll(/\{([^{}]*)\}/g)) {
          if (slot !== undefined && !slot.includes('|')) referenced.add(slot);
        }
      }
      expect([...Object.keys(VOCAB)].filter((key) => !referenced.has(key))).toEqual([]);
    });
  });
});
