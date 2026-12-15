import { Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

export interface Match {
  readonly from: number;
  readonly to: number;
}

function fold(char: string): string {
  return char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
}

function folded(text: string): { readonly text: string; readonly from: number[] } {
  let out = '';
  const from: number[] = [];
  let at = 0;
  for (const char of text) {
    const f = fold(char);
    for (let i = 0; i < f.length; i += 1) from.push(at);
    out += f;
    at += char.length;
  }
  from.push(at);
  return { text: out, from };
}

const WORD = /[\p{L}\p{N}]/u;

export function termsOf(input: string): { readonly words: string[]; readonly prefix: boolean }[] {
  const terms: { words: string[]; prefix: boolean }[] = [];
  for (const match of input.matchAll(/"([^"]*)"?|(\S+)/g)) {
    const phrase = match[1] !== undefined;
    const raw = (phrase ? match[1] : match[2]) ?? '';
    const after = input.slice((match.index ?? 0) + match[0].length);
    const prefix = phrase ? after.startsWith('*') : raw.endsWith('*');
    const bare = phrase ? raw : prefix ? raw.slice(0, -1) : raw;
    const words = folded(bare).text.split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (words.length > 0) terms.push({ words, prefix });
  }
  return terms;
}

function blocksOf(doc: PmNode): { readonly text: string; readonly pos: number[] }[] {
  const blocks: { text: string; pos: number[] }[] = [];
  doc.descendants((node, start) => {
    if (!node.isTextblock) return true;
    let text = '';
    const pos: number[] = [];
    node.forEach((child, offset) => {
      const at = start + 1 + offset;
      if (child.isText) {
        const t = child.text ?? '';
        for (let i = 0; i < t.length; i += 1) pos.push(at + i);
        text += t;
      } else {
        pos.push(at);
        text += '￼';
      }
    });
    pos.push(start + 1 + node.content.size);
    blocks.push({ text, pos });
    return false;
  });
  return blocks;
}

export function findMatches(doc: PmNode, query: string, mode: 'anywhere' | 'words'): Match[] {
  const matches: Match[] = [];
  const needle = folded(query.trim()).text;
  if (needle === '') return matches;
  const terms = mode === 'words' ? termsOf(query) : [];
  if (mode === 'words' && terms.length === 0) return matches;

  for (const block of blocksOf(doc)) {
    const hay = folded(block.text);
    const place = (from: number, to: number) => {
      const a = block.pos[hay.from[from] ?? 0];
      const b = block.pos[hay.from[to] ?? block.text.length];
      if (a !== undefined && b !== undefined && b > a) matches.push({ from: a, to: b });
    };
    if (mode === 'anywhere') {
      for (let at = hay.text.indexOf(needle); at !== -1; at = hay.text.indexOf(needle, at + needle.length)) {
        place(at, at + needle.length);
      }
      continue;
    }
    const runs: { start: number; end: number; word: string }[] = [];
    for (let at = 0; at < hay.text.length; ) {
      if (!WORD.test(hay.text[at]!)) {
        at += 1;
        continue;
      }
      let end = at;
      while (end < hay.text.length && WORD.test(hay.text[end]!)) end += 1;
      runs.push({ start: at, end, word: hay.text.slice(at, end) });
      at = end;
    }
    for (const term of terms) {
      for (let i = 0; i + term.words.length <= runs.length; i += 1) {
        const ok = term.words.every((word, k) => {
          const run = runs[i + k]!.word;
          const last = k === term.words.length - 1;
          return last && term.prefix ? run.startsWith(word) : run === word;
        });
        if (ok) place(runs[i]!.start, runs[i + term.words.length - 1]!.end);
      }
    }
  }
  return matches.sort((a, b) => a.from - b.from);
}

interface FindState {
  readonly matches: readonly Match[];
  readonly current: number;
  readonly flash: boolean;
  readonly decorations: DecorationSet;
}

export const findKey = new PluginKey<FindState>('wrenmi-find');

type FindMeta = { readonly matches: readonly Match[]; readonly current: number; readonly flash: boolean };

function draw(doc: PmNode, meta: FindMeta): DecorationSet {
  return DecorationSet.create(
    doc,
    meta.matches.map((m, at) =>
      Decoration.inline(m.from, m.to, {
        class: at === meta.current ? (meta.flash ? 'find-hit find-now find-flash' : 'find-hit find-now') : 'find-hit',
        'data-find': at === meta.current ? (meta.flash ? 'flash' : 'current') : 'hit',
      }),
    ),
  );
}

export function setFound(tr: Transaction, meta: FindMeta): Transaction {
  return tr.setMeta(findKey, meta);
}

export function foundIn(state: EditorState): FindState | undefined {
  return findKey.getState(state);
}

export const FindInEntry = Extension.create<{ readonly query: () => { text: string; mode: 'anywhere' | 'words' } | null }>({
  name: 'findInEntry',
  addOptions() {
    return { query: () => null };
  },
  addProseMirrorPlugins() {
    const query = this.options.query;
    return [
      new Plugin<FindState>({
        key: findKey,
        state: {
          init: () => ({ matches: [], current: -1, flash: false, decorations: DecorationSet.empty }),
          apply(tr, was, _old, now) {
            const meta = tr.getMeta(findKey) as FindMeta | undefined;
            if (meta !== undefined) return { ...meta, decorations: draw(now.doc, meta) };
            if (!tr.docChanged || was.matches.length === 0) return was;
            const asked = query();
            if (asked === null) return { matches: [], current: -1, flash: false, decorations: DecorationSet.empty };
            const matches = findMatches(now.doc, asked.text, asked.mode);
            const next = { matches, current: Math.min(was.current, matches.length - 1), flash: false };
            return { ...next, decorations: draw(now.doc, next) };
          },
        },
        props: {
          decorations: (state) => findKey.getState(state)?.decorations,
        },
      }),
    ];
  },
});

let wantsJump: { readonly docId: string; readonly words: string } | null = null;

let jumpedWith: { readonly docId: string; readonly words: string } | null = null;

const FIND_EVENT = 'wrenmi:find';
const JUMP_EVENT = 'wrenmi:jump';

export function requestJump(docId: string, words: string): void {
  if (words.trim() === '') return;
  wantsJump = { docId, words };
  jumpedWith = { docId, words };
  window.dispatchEvent(new CustomEvent(JUMP_EVENT, { detail: docId }));
}

export function takeJump(docId: string): string | null {
  if (wantsJump?.docId !== docId) return null;
  const { words } = wantsJump;
  wantsJump = null;
  return words;
}

export function wordsToFind(docId: string): string {
  return jumpedWith?.docId === docId ? jumpedWith.words.replace(/["*]/g, '').trim() : '';
}

export function requestFind(docId: string): void {
  window.dispatchEvent(new CustomEvent(FIND_EVENT, { detail: docId }));
}

export function onFindRequests(docId: string, find: () => void, jump: () => void): () => void {
  const onFind = (event: Event) => {
    if ((event as CustomEvent<string>).detail === docId) find();
  };
  const onJump = (event: Event) => {
    if ((event as CustomEvent<string>).detail === docId) jump();
  };
  window.addEventListener(FIND_EVENT, onFind);
  window.addEventListener(JUMP_EVENT, onJump);
  return () => {
    window.removeEventListener(FIND_EVENT, onFind);
    window.removeEventListener(JUMP_EVENT, onJump);
  };
}

export const FIND_FIELD_ID = 'find-in-entry';
