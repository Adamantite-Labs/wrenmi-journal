import { describe, expect, it } from 'vitest';

import { compareTexts, diffSequence, textChange, tokensOf, versionLines, type Segment } from './compare.js';

const marked = (lines: Segment[][]): string[] => lines.flat().filter((s) => s.changed).map((s) => s.text);
const whole = (lines: Segment[][]): string[] => lines.map((line) => line.map((s) => s.text).join(''));

const PARAGRAPH =
  'Ran into Sam outside the corner shop, which was odd because I had been thinking about them.';

describe('the comparison, to the word', () => {
  it('marks only "!!!" when it is added at the end of a long paragraph', () => {
    const { was, now } = compareTexts(['Odds and ends', '', PARAGRAPH], ['Odds and ends', '', `${PARAGRAPH}!!!`]);
    expect(marked(was)).toEqual([]);
    expect(marked(now)).toEqual(['!!!']);
    expect(whole(was)).toEqual(['Odds and ends', '', PARAGRAPH]);
    expect(whole(now)).toEqual(['Odds and ends', '', `${PARAGRAPH}!!!`]);
  });

  it('marks a word replaced inside a line on each side', () => {
    const { was, now } = compareTexts(['it was very cold'], ['it was quite cold']);
    expect(marked(was)).toEqual(['very']);
    expect(marked(now)).toEqual(['quite']);
  });

  it('marks a line removed and a line added whole, and keeps the lines that stayed unmarked', () => {
    const { was, now } = compareTexts(['a', 'gone', 'c'], ['a', 'c', 'new']);
    expect(marked(was)).toEqual(['gone']);
    expect(marked(now)).toEqual(['new']);
    expect(whole(was)).toEqual(['a', 'gone', 'c']);
  });

  it('pairs the lines both sides share, for the two to scroll level', () => {
    expect(compareTexts(['a', 'gone', 'c'], ['a', 'c', 'new']).pairs).toEqual([
      [0, 0],
      [2, 1],
    ]);
    expect(compareTexts(['x'], ['y']).pairs).toEqual([]);
  });

  it('follows a paragraph split in two across the lines', () => {
    const { was, now } = compareTexts(['one two three four'], ['one two', '', 'three four']);
    expect(whole(now)).toEqual(['one two', '', 'three four']);
    expect(marked(was).join('')).toBe(' ');
  });

  it('shows two very different long texts whole, marked, rather than freezing', () => {
    const before = Array.from({ length: 3_000 }, (_, i) => `line ${String(i)} of the old`);
    const after = Array.from({ length: 3_000 }, (_, i) => `row ${String(i)} of the new`);
    const started = Date.now();
    const { was, now } = compareTexts(before, after);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(whole(was)).toEqual(before);
    expect(whole(now)).toEqual(after);
  });

  it('is the shortest edit script, and gives up past its bound', () => {
    expect(diffSequence(['a', 'b', 'c', 'a', 'b', 'b', 'a'], ['c', 'b', 'a', 'b', 'a', 'c'])!.filter((op) => op !== 'same')).toHaveLength(5);
    expect(diffSequence(['x'], ['y'], 1)).toBeNull();
    expect(diffSequence([], ['y'])).toEqual(['added']);
  });

  it('splits words, spaces and each mark of punctuation, in any script', () => {
    expect(tokensOf('them.!!! Καλή μέρα')).toEqual(['them', '.', '!', '!', '!', ' ', 'Καλή', ' ', 'μέρα']);
  });

  it('puts the title first, then a blank line, then the body', () => {
    expect(versionLines('', 'one\n\ntwo\n')).toEqual(['Untitled', '', 'one', '', 'two']);
  });
});

describe('what a row says changed', () => {
  const NONE = { link: 0, picture: 0, file: 0, recording: 0 };

  it('quotes one short addition or removal', () => {
    expect(textChange(`${PARAGRAPH}\n`, `${PARAGRAPH}!!!\n`)).toEqual({ quote: { kind: 'added', text: '!!!' }, words: 0, added: NONE, removed: NONE, formatting: false });
    expect(textChange('it was very cold\n', 'it was cold\n').quote).toEqual({ kind: 'removed', text: 'very' });
  });

  it('counts the words of a longer change, or of two', () => {
    const change = textChange('the day was long and grey\n', 'the night was short and grey\n');
    expect(change.quote).toBeUndefined();
    expect(change.words).toBe(2);
    expect(textChange('a\n', 'a and then a great deal more than twenty characters\n').words).toBe(9);
  });

  it('names links, pictures, files and recordings that came or went, and not their addresses as words', () => {
    const blob = 'a'.repeat(32);
    const change = textChange(
      `See this.\n\n![song](wrenmi:audio/${blob})\n`,
      `See [this](https://example.org/a/long/address).\n\n![receipt.pdf](wrenmi:file/${blob})\n\n![](wrenmi:${blob})\n`,
    );
    expect(change.added).toEqual({ link: 1, picture: 1, file: 1, recording: 0 });
    expect(change.removed).toEqual({ link: 0, picture: 0, file: 0, recording: 1 });
    expect(change.words).toBe(0);
  });

  it('says the formatting when only that changed', () => {
    expect(textChange('Rain\n', '## Rain\n').formatting).toBe(true);
    expect(textChange('it **poured**\n', 'it poured\n').formatting).toBe(true);
    expect(textChange('same\n', 'same\n').formatting).toBe(false);
  });
});
