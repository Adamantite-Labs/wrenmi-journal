import { COMMON_NAMES, COMMON_PASSWORDS, ENGLISH_WORDS } from './password-dictionaries.js';

interface Match {
  i: number;
  j: number;
  token: string;
  guesses: number;
}

export interface Strength {
  score: 0 | 1 | 2 | 3 | 4;
  label: string;
  guesses: number;
  seconds: number;
  time: string;
}

const GUESSES_PER_SECOND = 1e9;

const MIN_GUESSES_BEFORE_GROWING_SEQUENCE = 1e4;

const MIN_SUBMATCH_GUESSES_SINGLE_CHAR = 10;
const MIN_SUBMATCH_GUESSES_MULTI_CHAR = 50;

const DICTIONARIES: readonly ReadonlyMap<string, number>[] = [
  COMMON_PASSWORDS,
  ENGLISH_WORDS,
  COMMON_NAMES,
].map((list) => new Map(list.map((word, index) => [word, index + 1])));

const L33T: Readonly<Record<string, string>> = {
  '4': 'a',
  '@': 'a',
  '8': 'b',
  '(': 'c',
  '3': 'e',
  '6': 'g',
  '1': 'l',
  '0': 'o',
  '$': 's',
  '5': 's',
  '7': 't',
  '+': 't',
  '2': 'z',
};

const KEYBOARD_ROWS: readonly string[] = [
  '`1234567890-=',
  'qwertyuiop[]\\',
  'asdfghjkl;\'',
  'zxcvbnm,./',
];

function factorial(n: number): number {
  let out = 1;
  for (let i = 2; i <= n; i++) out *= i;
  return out;
}

function uppercaseVariations(token: string): number {
  if (token === token.toLowerCase()) return 1;
  if (/^[A-Z][^A-Z]*$/.test(token) || token === token.toUpperCase()) return 2;
  const upper = [...token].filter((c) => /[A-Z]/.test(c)).length;
  const lower = [...token].filter((c) => /[a-z]/.test(c)).length;
  let variations = 0;
  for (let i = 1; i <= Math.min(upper, lower); i++) {
    variations += factorial(upper + lower) / (factorial(i) * factorial(upper + lower - i));
  }
  return Math.max(variations, 2);
}

function l33tVariations(token: string, substituted: boolean): number {
  if (!substituted) return 1;
  let variations = 1;
  for (const [cipher, plain] of Object.entries(L33T)) {
    const subbed = [...token].filter((c) => c === cipher).length;
    const unsubbed = [...token.toLowerCase()].filter((c) => c === plain).length;
    if (subbed === 0 || unsubbed === 0) {
      continue;
    }
    let possibilities = 0;
    for (let i = 1; i <= Math.min(subbed, unsubbed); i++) {
      possibilities += factorial(subbed + unsubbed) / (factorial(i) * factorial(subbed + unsubbed - i));
    }
    variations *= possibilities;
  }
  return Math.max(variations, 1);
}

function unleet(token: string): { plain: string; substituted: boolean } {
  let substituted = false;
  let plain = '';
  for (const character of token) {
    const replacement = L33T[character];
    if (replacement === undefined) {
      plain += character;
    } else {
      plain += replacement;
      substituted = true;
    }
  }
  return { plain, substituted };
}

function dictionaryMatches(password: string): Match[] {
  const found: Match[] = [];
  const lower = password.toLowerCase();

  for (let i = 0; i < password.length; i++) {
    for (let j = i; j < password.length; j++) {
      const token = password.slice(i, j + 1);
      const candidates = lower.slice(i, j + 1);
      const { plain, substituted } = unleet(candidates);

      for (const dictionary of DICTIONARIES) {
        for (const [form, reversed] of [
          [candidates, false],
          [plain, false],
          [[...candidates].reverse().join(''), true],
        ] as const) {
          const rank = dictionary.get(form);
          if (rank === undefined) continue;
          if (token.length < 3 && form !== candidates) continue;

          const wasSubstituted = form === plain && substituted;
          const guesses =
            rank *
            uppercaseVariations(token) *
            l33tVariations(token, wasSubstituted) *
            (reversed ? 2 : 1);
          found.push({ i, j, token, guesses });
        }
      }
    }
  }
  return found;
}

function spatialMatches(password: string): Match[] {
  const found: Match[] = [];
  const lower = password.toLowerCase();

  for (const row of KEYBOARD_ROWS) {
    for (let i = 0; i < lower.length - 2; i++) {
      const start = row.indexOf(lower[i]!);
      if (start === -1) continue;

      for (const direction of [1, -1]) {
        let length = 1;
        while (
          i + length < lower.length &&
          start + direction * length >= 0 &&
          start + direction * length < row.length &&
          lower[i + length] === row[start + direction * length]
        ) {
          length++;
        }
        if (length < 3) continue;
        const guesses = row.length * 2 * length * (direction === -1 ? 2 : 1);
        found.push({ i, j: i + length - 1, token: password.slice(i, i + length), guesses });
      }
    }
  }
  return found;
}

function repeatMatches(password: string): Match[] {
  const found: Match[] = [];
  let i = 0;
  while (i < password.length) {
    let best: { base: string; count: number; end: number } | null = null;
    for (let size = 1; size <= Math.floor((password.length - i) / 2); size++) {
      const base = password.slice(i, i + size);
      let count = 1;
      while (password.startsWith(base, i + size * count)) count++;
      if (count >= 2 && (best === null || size * count > best.count * best.base.length)) {
        best = { base, count, end: i + size * count - 1 };
      }
    }
    if (best === null) {
      i++;
      continue;
    }
    const baseGuesses = Math.max(
      strengthOf(best.base).guesses,
      best.base.length === 1 ? MIN_SUBMATCH_GUESSES_SINGLE_CHAR : MIN_SUBMATCH_GUESSES_MULTI_CHAR,
    );
    found.push({
      i,
      j: best.end,
      token: password.slice(i, best.end + 1),
      guesses: baseGuesses * best.count,
    });
    i = best.end + 1;
  }
  return found;
}

function sequenceMatches(password: string): Match[] {
  const found: Match[] = [];
  if (password.length < 3) return found;

  let i = 0;
  while (i < password.length - 2) {
    const delta = password.charCodeAt(i + 1) - password.charCodeAt(i);
    if (Math.abs(delta) !== 1) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j + 1 < password.length && password.charCodeAt(j + 1) - password.charCodeAt(j) === delta) {
      j++;
    }
    if (j - i + 1 >= 3) {
      const token = password.slice(i, j + 1);
      const first = token[0]!;
      const base = 'aA1 0'.includes(first) ? 4 : /[0-9]/.test(first) ? 10 : 26;
      found.push({ i, j, token, guesses: base * token.length * (delta < 0 ? 2 : 1) });
      i = j + 1;
    } else {
      i++;
    }
  }
  return found;
}

function yearMatches(password: string): Match[] {
  const found: Match[] = [];
  const pattern = /19\d\d|20[0-4]\d/g;
  let hit: RegExpExecArray | null;
  while ((hit = pattern.exec(password)) !== null) {
    found.push({
      i: hit.index,
      j: hit.index + hit[0].length - 1,
      token: hit[0],
      guesses: 119,
    });
  }
  return found;
}

function cardinality(password: string): number {
  let total = 0;
  if (/[a-z]/.test(password)) total += 26;
  if (/[A-Z]/.test(password)) total += 26;
  if (/[0-9]/.test(password)) total += 10;
  if (/[^a-zA-Z0-9]/.test(password)) total += 33;
  return Math.max(total, 1);
}

function search(password: string, matches: readonly Match[]): number {
  const n = password.length;
  if (n === 0) return 0;

  const alphabet = cardinality(password);

  const g: Map<number, number>[] = Array.from({ length: n }, () => new Map());
  const pi: Map<number, number>[] = Array.from({ length: n }, () => new Map());
  const endsInBruteforce: Map<number, boolean>[] = Array.from({ length: n }, () => new Map());

  const consider = (
    match: Match,
    length: number,
    bruteforce: boolean,
  ): void => {
    const whole = match.i === 0 && match.j === n - 1;
    const own =
      bruteforce || whole
        ? match.guesses
        : Math.max(
            match.guesses,
            match.token.length === 1
              ? MIN_SUBMATCH_GUESSES_SINGLE_CHAR
              : MIN_SUBMATCH_GUESSES_MULTI_CHAR,
          );
    let product = own;
    if (length > 1) {
      const prior = pi[match.i - 1]?.get(length - 1);
      if (prior === undefined) return;
      product *= prior;
    }
    const total = factorial(length) * product + MIN_GUESSES_BEFORE_GROWING_SEQUENCE ** (length - 1);

    for (const [otherLength, otherTotal] of g[match.j]!) {
      if (otherLength <= length && otherTotal <= total) return;
    }
    g[match.j]!.set(length, total);
    pi[match.j]!.set(length, product);
    endsInBruteforce[match.j]!.set(length, bruteforce);
  };

  const byEnd: Match[][] = Array.from({ length: n }, () => []);
  for (const match of matches) if (match.j < n) byEnd[match.j]!.push(match);

  for (let k = 0; k < n; k++) {
    for (const match of byEnd[k]!) {
      if (match.i === 0) consider(match, 1, false);
      else for (const length of g[match.i - 1]!.keys()) consider(match, length + 1, false);
    }

    for (let i = 0; i <= k; i++) {
      const run: Match = {
        i,
        j: k,
        token: password.slice(i, k + 1),
        guesses: alphabet ** (k - i + 1),
      };
      if (i === 0) {
        consider(run, 1, true);
        continue;
      }
      for (const [length, wasBruteforce] of endsInBruteforce[i - 1]!) {
        if (wasBruteforce) continue;
        consider(run, length + 1, true);
      }
    }
  }

  let best = Infinity;
  for (const total of g[n - 1]!.values()) best = Math.min(best, total);
  return best === Infinity ? alphabet ** n : best;
}

const MINUTE = 60;
const HOUR = MINUTE * 60;
const DAY = HOUR * 24;
const MONTH = DAY * 31;
const YEAR = MONTH * 12;
const CENTURY = YEAR * 100;

function scoreOf(seconds: number): { score: Strength['score']; label: string } {
  if (seconds < MONTH) return { score: 0, label: 'Very weak' };
  if (seconds < 5 * YEAR) return { score: 1, label: 'Weak' };
  if (seconds < CENTURY) return { score: 2, label: 'Fair' };
  if (seconds < 1e6 * YEAR) return { score: 3, label: 'Strong' };
  return { score: 4, label: 'Very strong' };
}

export function displayTime(seconds: number): string {
  const say = (value: number, unit: string): string =>
    `${String(value)} ${unit}${value === 1 ? '' : 's'}`;

  if (seconds < 1) return 'less than a second';
  if (seconds < MINUTE) return say(Math.round(seconds), 'second');
  if (seconds < HOUR) return say(Math.round(seconds / MINUTE), 'minute');
  if (seconds < DAY) return say(Math.round(seconds / HOUR), 'hour');
  if (seconds < MONTH) return say(Math.round(seconds / DAY), 'day');
  if (seconds < YEAR) return say(Math.round(seconds / MONTH), 'month');
  if (seconds < CENTURY) return say(Math.round(seconds / YEAR), 'year');
  return 'centuries';
}

export function strengthOf(password: string): Strength {
  if (password === '') {
    return { score: 0, label: 'Very weak', guesses: 0, seconds: 0, time: 'less than a second' };
  }

  if (password.length > 100) {
    const guesses = Number.MAX_SAFE_INTEGER;
    return {
      score: 4,
      label: 'Very strong',
      guesses,
      seconds: guesses / GUESSES_PER_SECOND,
      time: 'centuries',
    };
  }

  const matches = [
    ...dictionaryMatches(password),
    ...spatialMatches(password),
    ...sequenceMatches(password),
    ...yearMatches(password),
  ];
  matches.push(...repeatMatches(password));

  const guesses = Math.max(search(password, matches), 1);
  const seconds = guesses / GUESSES_PER_SECOND;
  return { ...scoreOf(seconds), guesses, seconds, time: displayTime(seconds) };
}
