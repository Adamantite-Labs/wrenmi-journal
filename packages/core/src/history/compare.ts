export type DiffOp = 'same' | 'removed' | 'added';

const MAX_EDITS = 2_000;
const MAX_TOKENS = 40_000;

export function diffSequence(a: readonly string[], b: readonly string[], maxEdits = MAX_EDITS): DiffOp[] | null {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const middle = myers(a.slice(start, endA), b.slice(start, endB), maxEdits);
  if (middle === null) return null;
  return [...new Array<DiffOp>(start).fill('same'), ...middle, ...new Array<DiffOp>(a.length - endA).fill('same')];
}

function myers(a: readonly string[], b: readonly string[], maxEdits: number): DiffOp[] | null {
  const n = a.length;
  const m = b.length;
  if (n === 0) return new Array<DiffOp>(m).fill('added');
  if (m === 0) return new Array<DiffOp>(n).fill('removed');
  const limit = Math.min(n + m, maxEdits);
  const off = limit + 1;
  const v = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  for (let d = 0; d <= limit; d += 1) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1]! < v[off + k + 1]!) ? v[off + k + 1]! : v[off + k - 1]! + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x += 1;
        y += 1;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, d, n, m);
    }
  }
  return null;
}

function backtrack(trace: readonly Int32Array[], edits: number, n: number, m: number): DiffOp[] {
  const out: DiffOp[] = [];
  let x = n;
  let y = m;
  for (let d = edits; d > 0; d -= 1) {
    const at = (k: number): number => trace[d]![k + d + 1]!;
    const k = x - y;
    const fromBelow = k === -d || (k !== d && at(k - 1) < at(k + 1));
    const prevK = fromBelow ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    const stepX = fromBelow ? prevX : prevX + 1;
    while (x > stepX) {
      out.push('same');
      x -= 1;
      y -= 1;
    }
    out.push(fromBelow ? 'added' : 'removed');
    x = prevX;
    y = prevY;
  }
  while (x > 0) {
    out.push('same');
    x -= 1;
  }
  return out.reverse();
}

export function tokensOf(text: string): string[] {
  return text.match(/\s+|[\p{L}\p{N}_]+|[^\s\p{L}\p{N}_]/gu) ?? [];
}

export interface Segment {
  readonly text: string;
  readonly changed: boolean;
}

export interface Compared {
  readonly was: Segment[][];
  readonly now: Segment[][];
  readonly pairs: [number, number][];
}

class Side {
  readonly lines: Segment[][] = [[]];

  add(text: string, changed: boolean): void {
    const parts = text.split('\n');
    parts.forEach((part, i) => {
      if (i > 0) this.lines.push([]);
      if (part === '') return;
      const line = this.lines[this.lines.length - 1]!;
      const last = line[line.length - 1];
      if (last !== undefined && last.changed === changed) line[line.length - 1] = { text: last.text + part, changed };
      else line.push({ text: part, changed });
    });
  }

  newline(): void {
    this.lines.push([]);
  }
}

export function versionLines(title: string, markdown: string): string[] {
  const body = markdown.replace(/\n$/, '');
  return [title === '' ? 'Untitled' : title, '', ...(body === '' ? [] : body.split('\n'))];
}

export function compareTexts(before: readonly string[], after: readonly string[]): Compared {
  const was = new Side();
  const now = new Side();
  const lines = diffSequence(before, after) ?? [
    ...new Array<DiffOp>(before.length).fill('removed'),
    ...new Array<DiffOp>(after.length).fill('added'),
  ];
  let i = 0;
  let j = 0;
  let firstWas = true;
  let firstNow = true;
  const pairs: [number, number][] = [];
  const lineTo = (side: Side, first: boolean): void => {
    if (!first) side.newline();
  };
  for (let at = 0; at < lines.length; ) {
    if (lines[at] === 'same') {
      lineTo(was, firstWas);
      lineTo(now, firstNow);
      firstWas = false;
      firstNow = false;
      was.add(before[i++]!, false);
      now.add(after[j++]!, false);
      pairs.push([was.lines.length - 1, now.lines.length - 1]);
      at += 1;
      continue;
    }
    const removed: string[] = [];
    const added: string[] = [];
    while (at < lines.length && lines[at] !== 'same') {
      if (lines[at] === 'removed') removed.push(before[i++]!);
      else added.push(after[j++]!);
      at += 1;
    }
    if (removed.length > 0) lineTo(was, firstWas);
    if (added.length > 0) lineTo(now, firstNow);
    if (removed.length > 0) firstWas = false;
    if (added.length > 0) firstNow = false;
    const ta = tokensOf(removed.join('\n'));
    const tb = tokensOf(added.join('\n'));
    const words = removed.length > 0 && added.length > 0 && ta.length + tb.length <= MAX_TOKENS ? diffSequence(ta, tb) : null;
    if (words === null) {
      if (removed.length > 0) was.add(removed.join('\n'), true);
      if (added.length > 0) now.add(added.join('\n'), true);
      continue;
    }
    let x = 0;
    let y = 0;
    for (const op of words) {
      if (op === 'same') {
        was.add(ta[x++]!, false);
        now.add(tb[y++]!, false);
      } else if (op === 'removed') was.add(ta[x++]!, true);
      else now.add(tb[y++]!, true);
    }
  }
  return { was: firstWas ? [] : was.lines, now: firstNow ? [] : now.lines, pairs };
}

export interface KindCounts {
  readonly link: number;
  readonly picture: number;
  readonly file: number;
  readonly recording: number;
}

export interface TextChange {
  readonly quote?: { readonly kind: 'added' | 'removed'; readonly text: string };
  readonly words: number | null;
  readonly added: KindCounts;
  readonly removed: KindCounts;
  readonly formatting: boolean;
}

const QUOTE_MAX = 20;

function kindsOf(markdown: string): KindCounts {
  const count = (pattern: RegExp): number => markdown.match(pattern)?.length ?? 0;
  return {
    file: count(/!\[[^\]]*\]\(<?wrenmi:file\//g),
    recording: count(/!\[[^\]]*\]\(<?wrenmi:audio\//g),
    picture: count(/!\[[^\]]*\]\((?!<?wrenmi:(?:file|audio)\/)/g),
    link: count(/(?<!!)\[[^\]]*\]\([^)]*\)/g) + count(/<(?:https?:|mailto:|wrenmi:)[^>\s]*>/g),
  };
}

function plainOf(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<(?:https?:|mailto:|wrenmi:)[^>\s]*>/g, '')
    .replace(/\*\*|__|~~|==|\*/g, '')
    .replace(/^[ \t]*(?:#{1,6}[ \t]+|>[ \t]?|[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d+[.)][ \t]+)/gm, '');
}

const isWord = (token: string): boolean => /[\p{L}\p{N}]/u.test(token);

export function textChange(before: string, after: string): TextChange {
  const was = kindsOf(before);
  const now = kindsOf(after);
  const less = (a: KindCounts, b: KindCounts): KindCounts => ({
    link: Math.max(0, a.link - b.link),
    picture: Math.max(0, a.picture - b.picture),
    file: Math.max(0, a.file - b.file),
    recording: Math.max(0, a.recording - b.recording),
  });
  const added = less(now, was);
  const removed = less(was, now);
  const ta = tokensOf(plainOf(before));
  const tb = tokensOf(plainOf(after));
  const ops = ta.length + tb.length <= MAX_TOKENS ? diffSequence(ta, tb) : null;
  if (ops === null) return { words: null, added, removed, formatting: false };

  let x = 0;
  let y = 0;
  let removedWords = 0;
  let addedWords = 0;
  const runs: { removed: string; added: string }[] = [];
  let open = false;
  for (const op of ops) {
    if (op === 'same') {
      x += 1;
      y += 1;
      open = false;
      continue;
    }
    if (!open) runs.push({ removed: '', added: '' });
    open = true;
    const run = runs[runs.length - 1]!;
    if (op === 'removed') {
      const token = ta[x++]!;
      run.removed += token;
      if (isWord(token)) removedWords += 1;
    } else {
      const token = tb[y++]!;
      run.added += token;
      if (isWord(token)) addedWords += 1;
    }
  }
  const words = Math.max(removedWords, addedWords);
  const kindsMoved = Object.values(added).some((n) => n > 0) || Object.values(removed).some((n) => n > 0);
  const formatting = runs.length === 0 && !kindsMoved && before !== after;
  const only = runs.length === 1 ? runs[0]! : null;
  if (only !== null && (only.removed === '' || only.added === '')) {
    const kind = only.removed === '' ? 'added' : 'removed';
    const text = (kind === 'added' ? only.added : only.removed).trim();
    if (text !== '' && [...text].length <= QUOTE_MAX) return { quote: { kind, text }, words, added, removed, formatting };
  }
  return { words, added, removed, formatting };
}
