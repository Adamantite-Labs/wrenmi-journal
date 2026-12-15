export const SPELLING_LANGUAGES = [
  { language: 'en-GB', name: 'English (UK)' },
  { language: 'en-US', name: 'English (US)' },
] as const;
export type SpellingLanguage = (typeof SPELLING_LANGUAGES)[number]['language'];

export interface Lexicon {
  readonly words: ReadonlySet<string>;
  readonly unsuggested: ReadonlySet<string>;
}

export function lexiconOf(text: string): Lexicon {
  const words = new Set<string>();
  const unsuggested = new Set<string>();
  for (const line of text.split('\n')) {
    if (line === '') continue;
    if (line.startsWith('!')) {
      words.add(line.slice(1));
      unsuggested.add(line.slice(1));
    } else words.add(line);
  }
  return { words, unsuggested };
}

const loaded = new Map<SpellingLanguage, Promise<Lexicon>>();

export function loadLexicon(language: SpellingLanguage): Promise<Lexicon> {
  let found = loaded.get(language);
  if (found === undefined) {
    found = (language === 'en-US' ? import('./dictionaries/en-US.txt?raw') : import('./dictionaries/en-GB.txt?raw')).then(
      (m) => lexiconOf(m.default),
      (error: unknown) => {
        loaded.delete(language);
        throw error;
      },
    );
    loaded.set(language, found);
  }
  return found;
}

const plain = (word: string): string => word.replace(/[’ʼ]/gu, "'");

export function isCheckable(word: string): boolean {
  if (word.length < 2 || /\d/u.test(word)) return false;
  if (word.length <= 4 && word === word.toLocaleUpperCase() && word !== word.toLocaleLowerCase()) return false;
  return /^\p{L}[\p{L}\p{M}'’-]*\p{L}$/u.test(word);
}

export function isSpelledRight(word: string, lexicon: Lexicon, own: ReadonlySet<string>): boolean {
  const w = plain(word);
  if (own.has(w.toLocaleLowerCase())) return true;
  if (lexicon.words.has(w)) return true;
  const lower = w.toLocaleLowerCase();
  const capitalised = w[0] !== w[0]?.toLocaleLowerCase();
  if (capitalised && (lexicon.words.has(lower) || lexicon.words.has(lower[0]!.toLocaleUpperCase() + lower.slice(1)))) return true;
  if (w.endsWith("'s") && isSpelledRight(w.slice(0, -2), lexicon, own)) return true;
  if (w.includes('-')) return w.split('-').every((part) => part === '' || !isCheckable(part) || isSpelledRight(part, lexicon, own));
  return false;
}

const LETTERS = "abcdefghijklmnopqrstuvwxyz'";

function edits(word: string): string[] {
  const swapped: string[] = [];
  const removed: string[] = [];
  const inserted: string[] = [];
  const changed: string[] = [];
  for (let i = 0; i <= word.length; i++) {
    const head = word.slice(0, i);
    const tail = word.slice(i);
    if (tail.length > 1) swapped.push(head + tail[1]! + tail[0]! + tail.slice(2));
    if (tail !== '') removed.push(head + tail.slice(1));
    for (const c of LETTERS) {
      if (tail !== '') changed.push(head + c + tail.slice(1));
      inserted.push(head + c + tail);
    }
  }
  return [...swapped, ...removed, ...inserted, ...changed];
}

export function suggestionsFor(word: string, lexicon: Lexicon, limit = 5): string[] {
  const w = plain(word);
  const lower = w.toLocaleLowerCase();
  const allCaps = w.length > 1 && w === w.toLocaleUpperCase();
  const capitalised = !allCaps && w[0] !== w[0]?.toLocaleLowerCase();
  const known = (candidate: string): string | null => {
    if (lexicon.unsuggested.has(candidate)) return null;
    if (lexicon.words.has(candidate)) return candidate;
    const title = candidate[0]?.toLocaleUpperCase() + candidate.slice(1);
    if (lexicon.words.has(title) && !lexicon.unsuggested.has(title)) return title;
    return null;
  };
  const found: string[] = [];
  const take = (candidates: Iterable<string>): void => {
    for (const candidate of candidates) {
      const hit = known(candidate);
      if (hit !== null && hit !== w && !found.includes(hit)) found.push(hit);
      if (found.length >= limit) return;
    }
  };
  const first = edits(lower);
  take(first);
  if (found.length < limit && lower.length <= 12) {
    for (const one of first) {
      take(edits(one));
      if (found.length >= limit) break;
    }
  }
  return found.slice(0, limit).map((s) => (allCaps ? s.toLocaleUpperCase() : capitalised ? s[0]!.toLocaleUpperCase() + s.slice(1) : s));
}

export interface Misspelling {
  readonly from: number;
  readonly to: number;
  readonly word: string;
}

const WORD = /[\p{L}\p{M}][\p{L}\p{M}'’-]*[\p{L}\p{M}]|[\p{L}]/gu;

export function misspellingsIn(text: string, lexicon: Lexicon, own: ReadonlySet<string>): Misspelling[] {
  const out: Misspelling[] = [];
  const addresses = [...text.matchAll(/\b(?:https?:\/\/|www\.)\S+|\S+@\S+\.\S+/gu)].map((m) => [m.index, m.index + m[0].length] as const);
  for (const match of text.matchAll(WORD)) {
    const word = match[0];
    const from = match.index;
    if (!isCheckable(word)) continue;
    if (addresses.some(([a, b]) => from >= a && from < b)) continue;
    if (/\d/u.test(text[from - 1] ?? '') || /\d/u.test(text[from + word.length] ?? '')) continue;
    if (!isSpelledRight(word, lexicon, own)) out.push({ from, to: from + word.length, word });
  }
  return out;
}
