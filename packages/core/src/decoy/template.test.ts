import { describe, expect, it } from 'vitest';

import { expand, sentence, tidy } from './template.js';
import { seededRng } from './rng.js';

const rng = () => seededRng(new Uint8Array(32).fill(11));

describe('expand', () => {
  it('substitutes a vocabulary slot', () => {
    expect(expand('a {colour} thing', { colour: ['red'] }, rng())).toBe('a red thing');
  });

  it('picks between literal alternatives, empty included', () => {
    const seen = new Set<string>();
    const r = rng();
    for (let i = 0; i < 200; i++) seen.add(expand('x{|y|z}', {}, r));
    expect([...seen].sort()).toEqual(['x', 'xy', 'xz']);
  });

  it('re-expands a vocabulary entry that carries its own slot', () => {
    const vocab = { outer: ['{inner} tea'], inner: ['mint'] };
    expect(expand('made {outer}', vocab, rng())).toBe('made mint tea');
  });

  it('throws on an unknown slot rather than leaving it in the text', () => {
    expect(() => expand('for {shorduration}', { shortduration: ['an hour'] }, rng())).toThrow(
      /unknown or empty vocabulary "shorduration"/,
    );
  });

  it('throws on an empty vocabulary list', () => {
    expect(() => expand('{nothing}', { nothing: [] }, rng())).toThrow(/unknown or empty/);
  });

  it('refuses a cycle instead of looping forever', () => {
    expect(() => expand('{loop}', { loop: ['{loop}'] }, rng())).toThrow(/did not fully expand/);
  });
});

describe('tidy', () => {
  it('closes the gap an empty alternative leaves', () => {
    expect(tidy('Put a bit aside , which was fine')).toBe('Put a bit aside, which was fine');
    expect(tidy('Out  and  about')).toBe('Out and about');
  });
});

describe('sentence', () => {
  it('capitalises after a full stop, not only at the start', () => {
    expect(sentence('a quiet one. tea in the kitchen')).toBe('A quiet one. Tea in the kitchen');
  });

  it('leaves an already-capitalised word alone', () => {
    expect(sentence('Anna called. She sounded tired')).toBe('Anna called. She sounded tired');
  });
});
