import { Node, mergeAttributes, type Editor, type JSONContent } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';
import * as Y from 'yjs';

import { ENTRY_META_FIELD, NOTES_MAP, NOTE_TAGS_KEY } from '@wrenmi/api-contract';

export type NoteContent = readonly JSONContent[];

export interface NoteItem {
  readonly id: string;
  readonly number: number;
  readonly content: NoteContent;
  readonly at: number;
  readonly placed: boolean;
  readonly tags: readonly string[];
}

const NOTE_ID = /^[0-9a-f]{12}$/;
const SCHEMES = ['http:', 'https:', 'mailto:'];

export function allowedHref(href: unknown): href is string {
  const scheme = typeof href === 'string' ? /^([a-z][a-z0-9+.-]*:)/i.exec(href)?.[1]?.toLowerCase() : undefined;
  return scheme !== undefined && SCHEMES.includes(scheme);
}

export function boundDoc(editor: Editor): Y.Doc | null {
  const collaboration = editor.extensionManager.extensions.find((e) => e.name === 'collaboration');
  const doc = (collaboration?.options as { document?: unknown } | undefined)?.document;
  return doc instanceof Y.Doc ? doc : null;
}

export function cleanNote(content: readonly JSONContent[] | undefined): JSONContent[] | null {
  const marks = (list: JSONContent['marks']): JSONContent['marks'] =>
    (list ?? []).flatMap((mark) => {
      if (mark.type === 'link') return allowedHref(mark.attrs?.['href']) ? [{ type: 'link', attrs: { href: mark.attrs['href'], title: null } }] : [];
      return ['bold', 'italic', 'strike', 'underline', 'code', 'highlight', 'superscript', 'subscript'].includes(mark.type) ? [{ type: mark.type }] : [];
    });
  const inline = (nodes: readonly JSONContent[] | undefined): JSONContent[] =>
    (nodes ?? []).flatMap((node): JSONContent[] => {
      if (node.type === 'hardBreak') return [{ type: 'hardBreak' }];
      if (node.type === 'wrenmiLink') {
        const link = entryLinkOf(node.attrs);
        return link === null ? [] : [{ type: 'wrenmiLink', attrs: link }];
      }
      if (node.type !== 'text' || typeof node.text !== 'string' || node.text === '') return [];
      const kept = marks(node.marks);
      return [kept === undefined || kept.length === 0 ? { type: 'text', text: node.text } : { type: 'text', text: node.text, marks: kept }];
    });
  const blocks = (nodes: readonly JSONContent[] | undefined): JSONContent[] =>
    (nodes ?? []).flatMap((node): JSONContent[] => {
      if (node.type === 'paragraph') return [{ type: 'paragraph', content: inline(node.content) }];
      if (node.type === 'bulletList' || node.type === 'orderedList') {
        const items = (node.content ?? []).flatMap((item): JSONContent[] => {
          if (item.type !== 'listItem') return [];
          const inner = blocks(item.content);
          return inner[0]?.type === 'paragraph' ? [{ type: 'listItem', content: inner }] : [];
        });
        if (items.length === 0) return [];
        const start = node.attrs?.['start'];
        return [node.type === 'bulletList' ? { type: 'bulletList', content: items } : { type: 'orderedList', attrs: { start: typeof start === 'number' ? start : 1 }, content: items }];
      }
      return [];
    });
  const out = blocks(content);
  while (out.length > 0 && out[out.length - 1]?.type === 'paragraph' && (out[out.length - 1]?.content ?? []).length === 0) out.pop();
  return out.length === 0 ? null : out;
}

const HEX32 = /^[0-9a-f]{32}$/;

function entryLinkOf(attrs: Record<string, unknown> | undefined): Record<string, string | null> | null {
  const kind = attrs?.['kind'];
  const docId = attrs?.['docId'];
  const blobId = attrs?.['blobId'];
  const label = typeof attrs?.['label'] === 'string' && attrs['label'].trim() !== '' && !/[[\]\n]/.test(attrs['label']) ? attrs['label'] : null;
  const anchor = typeof attrs?.['anchor'] === 'string' && NOTE_ID.test(attrs['anchor']) ? attrs['anchor'] : null;
  if ((kind === 'entry' || kind === 'notebook') && typeof docId === 'string' && HEX32.test(docId)) {
    return { kind, docId, blobId: null, label, anchor: kind === 'entry' ? anchor : null };
  }
  if (kind === 'file' && typeof blobId === 'string' && HEX32.test(blobId)) {
    return { kind, docId: typeof docId === 'string' && HEX32.test(docId) ? docId : null, blobId, label, anchor: null };
  }
  return null;
}

export function noteWords(content: NoteContent): string {
  const lines: string[] = [];
  const walk = (nodes: readonly JSONContent[]): void => {
    for (const node of nodes) {
      if (node.type === 'paragraph') {
        lines.push((node.content ?? []).map((n) => (n.type === 'hardBreak' ? ' ' : n.type === 'wrenmiLink' ? String(n.attrs?.['label'] ?? '') : (n.text ?? ''))).join(''));
      }
      else walk(node.content ?? []);
    }
  };
  walk(content);
  return lines.join(' ').replace(/\s+/g, ' ').trim();
}

function tagList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const tag of value) {
    if (typeof tag === 'string' && tag.trim() !== '' && !out.some((t) => t.toLowerCase() === tag.trim().toLowerCase())) out.push(tag.trim());
  }
  return out;
}

function storedNotes(doc: Y.Doc): Map<string, { content: NoteContent; at: number; tags: readonly string[] }> {
  const out = new Map<string, { content: NoteContent; at: number; tags: readonly string[] }>();
  for (const [id, value] of doc.getMap(NOTES_MAP).entries()) {
    if (!NOTE_ID.test(id) || value === null || typeof value !== 'object') continue;
    const note = value as { content?: unknown; at?: unknown; tags?: unknown };
    if (!Array.isArray(note.content)) continue;
    out.set(id, { content: note.content as NoteContent, at: typeof note.at === 'number' ? note.at : 0, tags: tagList(note.tags) });
  }
  return out;
}

const has = (tags: readonly string[], tag: string): boolean => tags.some((t) => t.toLowerCase() === tag.toLowerCase());

export function noteTagCounts(doc: Y.Doc): Map<string, number> {
  const out = new Map<string, number>();
  for (const note of storedNotes(doc).values()) {
    for (const tag of note.tags) {
      const key = [...out.keys()].find((k) => k.toLowerCase() === tag.toLowerCase()) ?? tag;
      out.set(key, (out.get(key) ?? 0) + 1);
    }
  }
  return out;
}

export function syncNoteTags(doc: Y.Doc, entryTags: readonly string[]): readonly string[] | null {
  const carried = [...noteTagCounts(doc).keys()];
  const meta = doc.getMap(ENTRY_META_FIELD);
  const recorded = tagList(meta.get(NOTE_TAGS_KEY));
  let next = [...entryTags];
  let record = [...recorded];
  for (const tag of carried) {
    if (has(next, tag)) continue;
    next.push(tag);
    if (!has(record, tag)) record.push(tag);
  }
  for (const tag of recorded) {
    if (has(carried, tag)) continue;
    next = next.filter((t) => t.toLowerCase() !== tag.toLowerCase());
    record = record.filter((t) => t.toLowerCase() !== tag.toLowerCase());
  }
  if (JSON.stringify(record) !== JSON.stringify(recorded)) {
    if (record.length === 0) meta.delete(NOTE_TAGS_KEY);
    else meta.set(NOTE_TAGS_KEY, record);
  }
  return JSON.stringify(next) === JSON.stringify(entryTags) ? null : next;
}

export function dropNoteTags(doc: Y.Doc, removed: readonly string[]): void {
  if (removed.length === 0) return;
  const map = doc.getMap(NOTES_MAP);
  const meta = doc.getMap(ENTRY_META_FIELD);
  doc.transact(() => {
    for (const [id, value] of [...map.entries()]) {
      if (value === null || typeof value !== 'object') continue;
      const tags = tagList((value as { tags?: unknown }).tags);
      const kept = tags.filter((tag) => !has(removed, tag));
      if (kept.length === tags.length) continue;
      const rest = { ...(value as Record<string, unknown>) };
      delete rest['tags'];
      map.set(id, kept.length === 0 ? rest : { ...rest, tags: kept });
    }
    const recorded = tagList(meta.get(NOTE_TAGS_KEY));
    const left = recorded.filter((tag) => !has(removed, tag));
    if (left.length !== recorded.length) {
      if (left.length === 0) meta.delete(NOTE_TAGS_KEY);
      else meta.set(NOTE_TAGS_KEY, left);
    }
  });
}

function placesIn(state: EditorState): { id: string; pos: number; size: number }[] {
  const out: { id: string; pos: number; size: number }[] = [];
  state.doc.descendants((node, pos) => {
    if (node.type.name === 'noteRef') out.push({ id: String(node.attrs['id'] ?? ''), pos, size: node.nodeSize });
    return node.isBlock;
  });
  return out;
}

export function numberedNotes(state: EditorState, doc: Y.Doc): NoteItem[] {
  const stored = storedNotes(doc);
  const out: NoteItem[] = [];
  const placed = new Set<string>();
  for (const { id } of placesIn(state)) {
    const note = stored.get(id);
    if (note === undefined || placed.has(id)) continue;
    placed.add(id);
    out.push({ id, ...note, number: out.length + 1, placed: true });
  }
  const rest = [...stored].filter(([id]) => !placed.has(id)).sort(([a, x], [b, y]) => x.at - y.at || (a < b ? -1 : 1));
  for (const [id, note] of rest) out.push({ id, ...note, number: out.length + 1, placed: false });
  return out;
}

const numbersKey = new PluginKey<DecorationSet>('noteNumbers');

function decorate(state: EditorState, doc: Y.Doc | null): DecorationSet {
  const places = placesIn(state);
  if (places.length === 0) return DecorationSet.empty;
  const notes = doc === null ? [] : numberedNotes(state, doc);
  const byId = new Map(notes.map((note) => [note.id, note]));
  return DecorationSet.create(
    state.doc,
    places.map(({ id, pos, size }) => {
      const note = byId.get(id);
      if (note === undefined) return Decoration.node(pos, pos + size, { class: 'note-ref missing', 'aria-hidden': 'true' });
      const words = noteWords(note.content);
      return Decoration.node(pos, pos + size, {
        'data-n': String(note.number),
        role: 'link',
        'aria-label': `Note ${String(note.number)}`,
        title: words.length > 240 ? `${words.slice(0, 239)}…` : words,
      });
    }),
  );
}

export function goToNote(id: string): void {
  const item = document.getElementById(`note-${id}`);
  if (item === null) return;
  item.scrollIntoView({ block: 'center', behavior: 'smooth' });
  item.classList.remove('flash');
  void item.offsetWidth;
  item.classList.add('flash');
  item.querySelector<HTMLElement>('.note-back, .note-words')?.focus({ preventScroll: true });
}

export function goToPlace(editor: Editor, id: string): void {
  const place = placesIn(editor.state).find((p) => p.id === id);
  if (place === undefined) return;
  editor.chain().setTextSelection(place.pos + place.size).run();
  editor.view.focus();
  const dom = editor.view.nodeDOM(place.pos);
  if (dom instanceof HTMLElement) {
    dom.scrollIntoView({ block: 'center', behavior: 'smooth' });
    dom.classList.remove('flash');
    void dom.offsetWidth;
    dom.classList.add('flash');
  }
}

export const NoteRef = Node.create({
  name: 'noteRef',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      id: {
        default: null,
        parseHTML: (element: HTMLElement) => element.getAttribute('data-note-id'),
        renderHTML: (attrs: { id?: string | null }) => (attrs.id == null ? {} : { 'data-note-id': attrs.id }),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'sup[data-note-id]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['sup', mergeAttributes(HTMLAttributes, { class: 'note-ref' })];
  },

  renderText() {
    return '';
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<DecorationSet>({
        key: numbersKey,
        state: {
          init: (_, state) => decorate(state, boundDoc(editor)),
          apply: (tr, old, _before, state) => (tr.docChanged || tr.getMeta(numbersKey) === true ? decorate(state, boundDoc(editor)) : old),
        },
        props: {
          decorations: (state) => numbersKey.getState(state),
          handleClickOn: (_view, _pos, node) => {
            if (node.type.name !== 'noteRef') return false;
            goToNote(String(node.attrs['id'] ?? ''));
            return true;
          },
        },
        view: (view) => {
          const doc = boundDoc(editor);
          if (doc === null) return {};
          const map = doc.getMap(NOTES_MAP);
          const changed = (): void => {
            queueMicrotask(() => {
              if (!view.isDestroyed) view.dispatch(view.state.tr.setMeta(numbersKey, true).setMeta('addToHistory', false));
            });
          };
          map.observe(changed);
          return { destroy: () => map.unobserve(changed) };
        },
      }),
    ];
  },
});

function newNoteId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');
}

export function placedNoteCount(doc: Y.Doc): number {
  const notes = storedNotes(doc);
  const placed = new Set<string>();
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      const id = child.getAttribute('id');
      if (child.nodeName === 'noteRef' && typeof id === 'string' && notes.has(id)) placed.add(id);
      else walk(child);
    }
  };
  walk(doc.getXmlFragment('body'));
  return placed.size;
}

export function addNote(editor: Editor, content: NoteContent, tags: readonly string[] = []): boolean {
  const doc = boundDoc(editor);
  if (doc === null) return false;
  const id = newNoteId();
  doc.getMap(NOTES_MAP).set(id, { content, at: Date.now(), ...(tags.length === 0 ? {} : { tags: [...tags] }) });
  const at = editor.state.selection.to;
  return editor
    .chain()
    .focus()
    .insertContentAt(at, { type: 'noteRef', attrs: { id } })
    .setTextSelection(at + 1)
    .run();
}

export function changeNote(editor: Editor, id: string, content: NoteContent, tags: readonly string[] = []): void {
  const doc = boundDoc(editor);
  const current = doc?.getMap(NOTES_MAP).get(id) as { at?: number } | undefined;
  if (doc === null || current === undefined) return;
  doc.getMap(NOTES_MAP).set(id, { content, at: typeof current.at === 'number' ? current.at : Date.now(), ...(tags.length === 0 ? {} : { tags: [...tags] }) });
}

export function deleteNote(editor: Editor, id: string): void {
  const doc = boundDoc(editor);
  if (doc === null) return;
  const places = placesIn(editor.state).filter((p) => p.id === id);
  if (places.length > 0) {
    editor.commands.command(({ tr }) => {
      for (const place of [...places].reverse()) tr.delete(place.pos, place.pos + place.size);
      return true;
    });
  }
  doc.getMap(NOTES_MAP).delete(id);
}

export function canAddNote(editor: Editor): boolean {
  const { selection } = editor.state;
  return !selection.empty && selection.$to.parent.isTextblock && selection.$to.parent.type.spec.code !== true && boundDoc(editor) !== null;
}
