import { describe, expect, it } from 'vitest';

import { displayTime, strengthOf } from './password-strength.js';

describe('the passwords everybody uses', () => {
  it('finds the top of the list in a handful of guesses', () => {
    for (const worst of ['password', '123456', 'qwerty', 'letmein', 'monkey', 'dragon']) {
      const { guesses, score } = strengthOf(worst);
      expect(guesses, worst).toBeLessThan(100);
      expect(score, worst).toBe(0);
    }
  });

  it('is not fooled by substitution, which is the whole point of the exercise', () => {
    expect(strengthOf('P@ssw0rd').score).toBe(0);
    expect(strengthOf('p@ssw0rd').guesses).toBeLessThan(1000);
    expect(strengthOf('M0nk3y').score).toBeLessThan(2);
  });

  it('is not fooled by a capital and a digit stuck on the end', () => {
    expect(strengthOf('Password1').score).toBeLessThan(2);
    expect(strengthOf('Dragon123').score).toBeLessThan(2);
  });

  it('is not fooled by reversing it', () => {
    expect(strengthOf('drowssap').guesses).toBeLessThan(1000);
  });

  it('reads a keyboard walk as a walk', () => {
    expect(strengthOf('qwertyuiop').score).toBe(0);
    expect(strengthOf('asdfghjkl').score).toBe(0);
  });

  it('reads a run and a repeat as what they are', () => {
    expect(strengthOf('abcdefgh').score).toBe(0);
    expect(strengthOf('aaaaaaaa').score).toBe(0);
    expect(strengthOf('abcabcabcabc').score).toBeLessThan(2);
  });

  it('does not credit a year for being four digits', () => {
    expect(strengthOf('michael1990').guesses).toBeLessThan(strengthOf('michael7364').guesses);
  });
});

describe('passwords that are actually hard', () => {
  it('rates a long random string at the top', () => {
    const { score, time } = strengthOf('zK7#mQ9!pL2$xR4&');
    expect(score).toBe(4);
    expect(time).toBe('centuries');
  });

  it('does not call four common words excellent, because against this attacker it is not', () => {
    const phrase = strengthOf('correcthorsebatterystaple');
    expect(phrase.score).toBe(0);
    expect(phrase.seconds).toBeLessThan(60 * 60);
  });

  it('rewards the word that turns a passphrase into one', () => {
    expect(strengthOf('copper anchor velvet').score).toBeLessThan(2);
    expect(strengthOf('copper anchor velvet marble').score).toBe(4);
  });

  it('moves with every character of a random password', () => {
    expect(strengthOf('zK7#mQ9!').score).toBeLessThan(2);
    expect(strengthOf('zK7#mQ9!pL').score).toBeGreaterThan(strengthOf('zK7#mQ9!').score);
    expect(strengthOf('zK7#mQ9!pL2$').score).toBe(4);
  });

  it('grows with length rather than with punctuation theatre', () => {
    expect(strengthOf('bluemountainriver').guesses).toBeGreaterThan(strengthOf('Blue1!').guesses);
  });
});

describe('the ladder, which is stricter than zxcvbn on purpose', () => {
  const at = (seconds: number): string => {
    const guesses = seconds * 1e9;
    return String(guesses);
  };

  it('puts anything under a month at the bottom', () => {
    expect(strengthOf('monkey123').score).toBe(0);
    expect(strengthOf('k7mQ9pL2').score).toBe(0);
    expect(strengthOf('k7mQ9pL2').seconds).toBeGreaterThan(1);
    expect(at(1)).toBe('1000000000');
  });

  it('climbs through weak, fair and strong before it says very strong', () => {
    const ladder = [
      strengthOf('zK7#mQ9!').score,
      strengthOf('zK7#mQ9!p').score,
      strengthOf('zK7#mQ9!pL').score,
      strengthOf('zK7#mQ9!pL2$').score,
    ];
    expect(ladder).toEqual([...ladder].sort((a, b) => a - b));
    expect(new Set(ladder).size).toBeGreaterThan(2);
  });
});

describe('the advisory line', () => {
  it('says the thing the user can act on, at every scale', () => {
    expect(displayTime(0.4)).toBe('less than a second');
    expect(displayTime(1)).toBe('1 second');
    expect(displayTime(42)).toBe('42 seconds');
    expect(displayTime(60 * 3)).toBe('3 minutes');
    expect(displayTime(3600 * 5)).toBe('5 hours');
    expect(displayTime(86400 * 9)).toBe('9 days');
    expect(displayTime(86400 * 31 * 7)).toBe('7 months');
    expect(displayTime(86400 * 31 * 12 * 40)).toBe('40 years');
    expect(displayTime(86400 * 31 * 12 * 100)).toBe('centuries');
  });

  it('says "1 second" rather than "1 seconds"', () => {
    expect(displayTime(1)).toBe('1 second');
    expect(displayTime(60)).toBe('1 minute');
  });
});

describe('what it must never do', () => {
  it('answers for an empty password without claiming anything about it', () => {
    const empty = strengthOf('');
    expect(empty.guesses).toBe(0);
    expect(empty.score).toBe(0);
  });

  it('is pure: the same password answers the same way, and nothing is retained', () => {
    const first = strengthOf('a password for this journal');
    strengthOf('something else entirely');
    expect(strengthOf('a password for this journal')).toEqual(first);
  });

  it('stays cheap enough to run on a keystroke, including on a long one', () => {
    const started = performance.now();
    for (const sample of ['correcthorsebatterystaple', 'x'.repeat(99), 'y'.repeat(400)]) {
      strengthOf(sample);
    }
    expect(performance.now() - started).toBeLessThan(500);
    expect(strengthOf('y'.repeat(400)).time).toBe('centuries');
  });
});
