import * as Y from 'yjs';

import { MARKS, NOTE_ID, isAllowedHref, normaliseInline, type Block, type InlineNode, type Mark, type MarkName } from './model.js';

export const NOTES_MAP = 'notes';

export interface StoredNote {
  readonly content: readonly Block[];
  readonly at: number;
  readonly tags?: readonly string[];
}

export const NOTE_TAGS_KEY = 'noteTags';

const ENTRY_MAP = 'entry';

function tagsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const tag of value) {
    if (typeof tag !== 'string') continue;
    const clean = tag.trim();
    if (clean === '' || clean.length > 128 || out.some((t) => t.toLowerCase() === clean.toLowerCase())) continue;
    out.push(clean);
    if (out.length >= 64) break;
  }
  return out;
}

export interface NumberedNote extends StoredNote {
  readonly id: string;
  readonly number: number;
  readonly placed: boolean;
}

const LIST_ITEM_LIMIT = 10_000;

export function noteContentOf(value: unknown): Block[] | null {
  if (!Array.isArray(value)) return null;
  const out: Block[] = [];
  for (const item of value) {
    const block = noteBlock(item, 0);
    if (block === null) return null;
    out.push(block);
  }
  return out;
}

function noteBlock(value: unknown, depth: number): Block | null {
  if (depth > 20 || value === null || typeof value !== 'object') return null;
  const node = value as { type?: unknown; content?: unknown; attrs?: { start?: unknown } };
  switch (node.type) {
    case 'paragraph': {
      const inline = noteInline(node.content ?? []);
      return inline === null ? null : { type: 'paragraph', content: inline };
    }
    case 'bulletList':
    case 'orderedList': {
      if (!Array.isArray(node.content) || node.content.length === 0 || node.content.length > LIST_ITEM_LIMIT) return null;
      const items: Block[] = [];
      for (const child of node.content) {
        const item = listItem(child, depth + 1);
        if (item === null) return null;
        items.push(item);
      }
      if (node.type === 'bulletList') return { type: 'bulletList', content: items as never };
      const start = node.attrs?.start;
      return { type: 'orderedList', attrs: { start: Number.isInteger(start) && (start as number) >= 0 ? (start as number) : 1 }, content: items as never };
    }
    default:
      return null;
  }
}

function listItem(value: unknown, depth: number): Block | null {
  if (value === null || typeof value !== 'object') return null;
  const node = value as { type?: unknown; content?: unknown };
  if (node.type !== 'listItem' || !Array.isArray(node.content) || node.content.length === 0) return null;
  const content: Block[] = [];
  for (const child of node.content) {
    const block = noteBlock(child, depth + 1);
    if (block === null) return null;
    content.push(block);
  }
  if (content[0]?.type !== 'paragraph') return null;
  return { type: 'listItem', content };
}

const HEX32 = /^[0-9a-f]{32}$/;

function noteLink(attrs: Record<string, unknown> | undefined): InlineNode | null {
  const kind = attrs?.['kind'];
  const docId = attrs?.['docId'];
  const label = typeof attrs?.['label'] === 'string' && attrs['label'].trim() !== '' && !/[[\]\n]/.test(attrs['label']) ? attrs['label'] : undefined;
  const anchor = typeof attrs?.['anchor'] === 'string' && NOTE_ID.test(attrs['anchor']) ? attrs['anchor'] : undefined;
  if ((kind === 'entry' || kind === 'notebook') && typeof docId === 'string' && HEX32.test(docId)) {
    return {
      type: 'wrenmiLink',
      attrs: { kind, docId, ...(label === undefined ? {} : { label }), ...(kind === 'entry' && anchor !== undefined ? { anchor } : {}) },
    };
  }
  if (kind === 'file' && typeof attrs?.['blobId'] === 'string' && HEX32.test(attrs['blobId'])) return { type: 'text', text: label ?? 'a file' };
  return null;
}

function noteInline(value: unknown): InlineNode[] | null {
  if (!Array.isArray(value)) return null;
  const out: InlineNode[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object') return null;
    const node = item as { type?: unknown; text?: unknown; marks?: unknown; attrs?: Record<string, unknown> };
    if (node.type === 'hardBreak') {
      out.push({ type: 'hardBreak' });
      continue;
    }
    if (node.type === 'wrenmiLink') {
      const link = noteLink(node.attrs);
      if (link === null) return null;
      out.push(link);
      continue;
    }
    if (node.type !== 'text' || typeof node.text !== 'string') return null;
    const marks = noteMarks(node.marks ?? []);
    if (marks === null) return null;
    out.push(marks.length === 0 ? { type: 'text', text: node.text } : { type: 'text', text: node.text, marks });
  }
  return normaliseInline(out);
}

function noteMarks(value: unknown): Mark[] | null {
  if (!Array.isArray(value)) return null;
  const out: Mark[] = [];
  for (const item of value) {
    if (item === null || typeof item !== 'object') return null;
    const mark = item as { type?: unknown; attrs?: { href?: unknown; title?: unknown } };
    if (!(MARKS as readonly unknown[]).includes(mark.type)) return null;
    if (mark.type === 'link') {
      const href = mark.attrs?.href;
      if (typeof href !== 'string' || !isAllowedHref(href)) return null;
      const title = mark.attrs?.title;
      out.push({ type: 'link', attrs: { href, title: typeof title === 'string' ? title : null } });
    } else {
      out.push({ type: mark.type as Exclude<MarkName, 'link'> });
    }
  }
  return out;
}

export function notesIn(ydoc: Y.Doc): Map<string, StoredNote> {
  const out = new Map<string, StoredNote>();
  for (const [id, value] of ydoc.getMap(NOTES_MAP).entries()) {
    if (!NOTE_ID.test(id) || value === null || typeof value !== 'object') continue;
    const stored = value as { content?: unknown; at?: unknown; tags?: unknown };
    const content = noteContentOf(stored.content);
    if (content === null) continue;
    const tags = tagsOf(stored.tags);
    out.set(id, { content, at: typeof stored.at === 'number' && Number.isFinite(stored.at) ? stored.at : 0, ...(tags.length === 0 ? {} : { tags }) });
  }
  return out;
}

export function noteRefsIn(blocks: readonly Block[]): string[] {
  const seen = new Set<string>();
  const walk = (nodes: readonly unknown[]): void => {
    for (const node of nodes) {
      if (node === null || typeof node !== 'object') continue;
      const n = node as { type?: unknown; attrs?: { id?: unknown }; content?: unknown };
      if (n.type === 'noteRef' && typeof n.attrs?.id === 'string') seen.add(n.attrs.id);
      else if (Array.isArray(n.content)) walk(n.content);
    }
  };
  walk(blocks);
  return [...seen];
}

export function numberNotes(blocks: readonly Block[], notes: ReadonlyMap<string, StoredNote>): NumberedNote[] {
  const out: NumberedNote[] = [];
  const placed = new Set<string>();
  for (const id of noteRefsIn(blocks)) {
    const note = notes.get(id);
    if (note === undefined) continue;
    placed.add(id);
    out.push({ id, ...note, number: out.length + 1, placed: true });
  }
  const rest = [...notes].filter(([id]) => !placed.has(id)).sort(([a, x], [b, y]) => x.at - y.at || (a < b ? -1 : 1));
  for (const [id, note] of rest) out.push({ id, ...note, number: out.length + 1, placed: false });
  return out;
}

export function replaceNotes(ydoc: Y.Doc, notes: ReadonlyMap<string, StoredNote>): boolean {
  const map = ydoc.getMap(NOTES_MAP);
  let changed = false;
  ydoc.transact(() => {
    for (const id of [...map.keys()]) {
      if (!notes.has(id)) {
        map.delete(id);
        changed = true;
      }
    }
    for (const [id, note] of notes) {
      const current = map.get(id) as { content?: unknown; tags?: unknown } | undefined;
      if (current !== undefined && JSON.stringify(noteContentOf(current.content)) === JSON.stringify(note.content)) continue;
      const tags = note.tags ?? tagsOf(current?.tags);
      map.set(id, { content: note.content, at: note.at, ...(tags.length === 0 ? {} : { tags }) });
      changed = true;
    }
  });
  return changed;
}

export function copyNotes(to: Y.Doc, from: Y.Doc): void {
  const source = from.getMap(NOTES_MAP);
  const target = to.getMap(NOTES_MAP);
  to.transact(() => {
    for (const id of [...target.keys()]) if (!source.has(id)) target.delete(id);
    for (const [id, value] of source.entries()) {
      if (JSON.stringify(target.get(id)) !== JSON.stringify(value)) target.set(id, JSON.parse(JSON.stringify(value)) as unknown);
    }
  });
}

export function retagNotes(ydoc: Y.Doc, from: string, to: string | null): boolean {
  const same = (tag: string): boolean => tag.toLowerCase() === from.toLowerCase();
  const swap = (tags: readonly string[]): string[] => {
    const out: string[] = [];
    for (const tag of tags) {
      const next = same(tag) ? to : tag;
      if (next !== null && !out.some((t) => t.toLowerCase() === next.toLowerCase())) out.push(next);
    }
    return out;
  };
  const notes = ydoc.getMap(NOTES_MAP);
  const meta = ydoc.getMap(ENTRY_MAP);
  let changed = false;
  ydoc.transact(() => {
    for (const [id, value] of [...notes.entries()]) {
      if (value === null || typeof value !== 'object') continue;
      const tags = tagsOf((value as { tags?: unknown }).tags);
      if (!tags.some(same)) continue;
      const next = swap(tags);
      const rest = { ...(value as Record<string, unknown>) };
      delete rest['tags'];
      notes.set(id, next.length === 0 ? rest : { ...rest, tags: next });
      changed = true;
    }
    const recorded = tagsOf(meta.get(NOTE_TAGS_KEY));
    if (recorded.some(same)) {
      const next = swap(recorded);
      if (next.length === 0) meta.delete(NOTE_TAGS_KEY);
      else meta.set(NOTE_TAGS_KEY, next);
      changed = true;
    }
  });
  return changed;
}

export function noteWords(content: readonly Block[]): string {
  const lines: string[] = [];
  const walk = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (block.type === 'paragraph') {
        lines.push(block.content.map((n) => (n.type === 'text' ? n.text : n.type === 'hardBreak' ? '\n' : n.type === 'wrenmiLink' ? (n.attrs.label ?? '') : '')).join(''));
      } else if ('content' in block && Array.isArray(block.content)) {
        walk(block.content as readonly Block[]);
      }
    }
  };
  walk(content);
  return lines.join('\n').trim();
}

export function notesTextOf(ydoc: Y.Doc): string {
  return [...notesIn(ydoc).values()].map((n) => noteWords(n.content)).filter((w) => w !== '').join('\n\n');
}
