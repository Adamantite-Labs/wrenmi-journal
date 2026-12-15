import { Extension } from '@tiptap/core';
import type { Node as ProseNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

import { call, type Transport } from './transport.js';
import { loadLexicon, misspellingsIn, suggestionsFor, type Lexicon, type SpellingLanguage } from './spell.js';

const UNCHECKED_BLOCKS = new Set(['codeBlock', 'mathBlock', 'keptAsWritten', 'entryEmbed']);
const UNCHECKED_MARKS = new Set(['code', 'link']);

export class SpellingStore {
  #enabled = false;
  #lexicon: Lexicon | null = null;
  #own = new Set<string>();
  #transport: Transport | null = null;
  #generation = 0;
  readonly #listeners = new Set<() => void>();

  get enabled(): boolean {
    return this.#enabled && this.#lexicon !== null;
  }
  get lexicon(): Lexicon | null {
    return this.#lexicon;
  }
  get own(): ReadonlySet<string> {
    return this.#own;
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }
  #changed(): void {
    for (const listener of this.#listeners) listener();
  }

  async configure(transport: Transport, enabled: boolean, language: SpellingLanguage): Promise<void> {
    const generation = ++this.#generation;
    this.#transport = transport;
    this.#enabled = enabled;
    if (!enabled) {
      this.#changed();
      return;
    }
    let lexicon: Lexicon;
    let own: string[];
    try {
      [lexicon, own] = await Promise.all([
        loadLexicon(language),
        call<{ words: string[] }>(transport, 'GET', '/spelling').then((got) => got.words, () => [] as string[]),
      ]);
    } catch {
      return;
    }
    if (generation !== this.#generation) return;
    this.#lexicon = lexicon;
    this.#own = new Set(own);
    this.#changed();
  }

  async add(word: string): Promise<void> {
    if (this.#transport === null) return;
    const got = await call<{ words: string[] }>(this.#transport, 'PATCH', '/spelling', { add: [word] });
    this.#own = new Set(got.words);
    this.#changed();
  }

  reset(): void {
    this.#generation += 1;
    this.#enabled = false;
    this.#lexicon = null;
    this.#own = new Set();
    this.#transport = null;
    this.#changed();
  }
}

export const spelling = new SpellingStore();

export const spellKey = new PluginKey<DecorationSet>('spellcheck');

function decorate(doc: ProseNode, state: EditorState | null, store: SpellingStore): DecorationSet {
  const lexicon = store.lexicon;
  if (!store.enabled || lexicon === null) return DecorationSet.empty;
  const head = state?.selection.empty === true ? state.selection.head : -1;
  const found: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (UNCHECKED_BLOCKS.has(node.type.name)) return false;
    if (!node.isText || node.text === undefined) return true;
    if (node.marks.some((mark) => UNCHECKED_MARKS.has(mark.type.name))) return false;
    for (const miss of misspellingsIn(node.text, lexicon, store.own)) {
      const from = pos + miss.from;
      const to = pos + miss.to;
      if (head === to) continue;
      found.push(Decoration.inline(from, to, { class: 'misspelled', 'data-misspelled': '', 'data-word': miss.word }));
    }
    return false;
  });
  return DecorationSet.create(doc, found);
}

export function misspellingAt(state: EditorState, pos: number): { from: number; to: number; word: string; suggestions: string[] } | null {
  const set = spellKey.getState(state);
  const lexicon = spelling.lexicon;
  if (set === undefined || lexicon === null) return null;
  const hit = set.find(pos, pos)[0];
  if (hit === undefined) return null;
  const word = state.doc.textBetween(hit.from, hit.to);
  return { from: hit.from, to: hit.to, word, suggestions: suggestionsFor(word, lexicon) };
}

const PAUSE_MS = 300;

export const Spellcheck = Extension.create<{ store: SpellingStore }>({
  name: 'spellcheck',
  addOptions() {
    return { store: spelling };
  },
  addProseMirrorPlugins() {
    const store = this.options.store;
    return [
      new Plugin<DecorationSet>({
        key: spellKey,
        state: {
          init: (_config, state) => decorate(state.doc, null, store),
          apply: (tr, old, _before, after) => {
            if (tr.getMeta(spellKey) === 'refresh') return decorate(after.doc, after, store);
            return tr.docChanged ? old.map(tr.mapping, tr.doc) : old;
          },
        },
        props: {
          decorations: (state) => spellKey.getState(state),
        },
        view: (view) => {
          let timer: ReturnType<typeof setTimeout> | undefined;
          const refresh = (): void => {
            if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(spellKey, 'refresh').setMeta('addToHistory', false));
          };
          const unsubscribe = store.subscribe(refresh);
          queueMicrotask(refresh);
          return {
            update: (_view, before) => {
              const moved = !before.selection.eq(view.state.selection);
              if (!before.doc.eq(view.state.doc) || moved) {
                clearTimeout(timer);
                timer = setTimeout(refresh, PAUSE_MS);
              }
            },
            destroy: () => {
              clearTimeout(timer);
              unsubscribe();
            },
          };
        },
      }),
    ];
  },
});
