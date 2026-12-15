import * as Y from 'yjs';

import { bodyFragment, documentFrom, encodeState, newDocument, normalizeBodyState, type DocumentState } from '../crdt/document.js';

import { isEmptyParagraph, normaliseDocument as normaliseBlocks, parseBlocks, parseSpanned, renderBlocks, type BlockOptions, type WriteOptions } from './block.js';
import { splitFrontMatter, type FrontMatter } from './front-matter.js';
import { MARK_TAG_NAMES } from './inline.js';
import { nodesEqual, type Block, type Doc, type InlineNode, type KeptReason } from './model.js';
import { noteContentOf, notesIn, numberNotes, replaceNotes, type NumberedNote, type StoredNote } from './notes.js';
import { blockElement, readBlock, readFragment, writeFragment, type ReadReport } from './yjs.js';

export type { FrontMatter, FrontMatterValue } from './front-matter.js';
export type { BlockOptions as ParseOptions, WriteOptions } from './block.js';
export * from './model.js';
export { readFragment, writeFragment, type ReadReport } from './yjs.js';
export { newAnchor, sectionsOf, withAnchoredSections, type Section } from './sections.js';
export * from './notes.js';

export interface ConversionReport {
  readonly blocks: number;
  readonly kept: Readonly<Partial<Record<KeptReason, number>>>;
}

export interface ParseResult {
  readonly doc: Doc;
  readonly frontMatter: FrontMatter | null;
  readonly report: ConversionReport;
  readonly notes: readonly ParsedNote[];
}

export interface ParsedNote {
  readonly id: string;
  readonly content: readonly Block[];
}

export interface ReadOptions extends BlockOptions {
  readonly footnotes?: boolean;
  readonly noteId?: (label: string) => string;
}

function normaliseSource(markdown: string): string {
  return markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
}

function linesOf(body: string): string[] {
  if (body === '') return [];
  const lines = body.split('\n');
  if (body.endsWith('\n')) lines.pop();
  return lines;
}

export function parseMarkdown(markdown: string, options: ReadOptions = {}): ParseResult {
  const { frontMatter, body } = splitFrontMatter(normaliseSource(markdown));
  const { converted, notes } = convertNoted(linesOf(body), options);
  const doc: Doc = { type: 'doc', content: withoutTrailingEmpties(converted.map((b) => b.block)) };
  return { doc, frontMatter, report: reportOf(doc), notes };
}

export function parseBody(markdown: string, options: ReadOptions = {}): { doc: Doc; report: ConversionReport; notes: readonly ParsedNote[] } {
  const { converted, notes } = convertNoted(linesOf(normaliseSource(markdown)), options);
  const doc: Doc = { type: 'doc', content: withoutTrailingEmpties(converted.map((b) => b.block)) };
  return { doc, report: reportOf(doc), notes };
}

const DEFINITION = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/;

function definitionNote(raw: string): { label: string; content: Block[] } | null {
  const [first = '', ...rest] = raw.split('\n');
  const head = DEFINITION.exec(first);
  if (head === null) return null;
  const text = [head[2] as string, ...rest.map((line) => line.replace(/^(?: {1,4}|\t)/, ''))].join('\n');
  const parsed = convertLines(linesOf(text), {}).map((b) => b.block);
  const content = noteContentOf(withoutTrailingEmpties(parsed));
  return content === null ? null : { label: head[1] as string, content };
}

function convertNoted(lines: readonly string[], options: ReadOptions): { converted: { block: Block; raw: string }[]; notes: ParsedNote[] } {
  if (options.footnotes !== true || options.noteId === undefined) return { converted: convertLines(lines, options), notes: [] };
  const definitions = new Map<number, { label: string; content: Block[] }>();
  const labels = new Set<string>();
  parseSpanned(lines, options).forEach(({ block, start, end }, index) => {
    if (block.type !== 'keptAsWritten' || block.attrs.reason !== 'footnote') return;
    const note = definitionNote(lines.slice(start, end + 1).join('\n'));
    if (note === null || labels.has(note.label)) return;
    labels.add(note.label);
    definitions.set(index, note);
  });
  if (labels.size === 0) return { converted: convertLines(lines, options), notes: [] };

  const ids = new Map([...labels].map((label) => [label, options.noteId!(label)]));
  const converted = convertLines(lines, { ...options, notes: labels })
    .filter((_, index) => !definitions.has(index))
    .map(({ block, raw }) => ({ block: withNoteIds(block, ids), raw }));
  const notes = [...definitions.values()].map((note) => ({ id: ids.get(note.label)!, content: note.content }));
  return { converted, notes };
}

function withNoteIds<T>(node: T, ids: ReadonlyMap<string, string>): T {
  if (node === null || typeof node !== 'object') return node;
  const n = node as unknown as { type?: string; attrs?: { id?: string }; content?: unknown };
  if (n.type === 'noteRef') {
    const id = ids.get(n.attrs?.id ?? '');
    return (id === undefined ? node : ({ type: 'noteRef', attrs: { id } } satisfies InlineNode as unknown as T));
  }
  if (!Array.isArray(n.content)) return node;
  return { ...node, content: (n.content as unknown[]).map((child) => withNoteIds(child, ids)) };
}

function convertLines(lines: readonly string[], options: BlockOptions): { block: Block; raw: string }[] {
  return parseSpanned(lines, options).map(({ block, start, end }) => {
    const raw = lines.slice(start, end + 1).join('\n');
    return { block: survives(block, raw, options) ? block : keptAs('other', raw), raw };
  });
}

function keptAs(reason: KeptReason, text: string): Block {
  return { type: 'keptAsWritten', attrs: { reason }, text };
}

function survives(block: Block, raw: string, options: BlockOptions): boolean {
  if (block.type === 'keptAsWritten') return true;
  if (block.type === 'paragraph' && block.content.length === 0) return true;
  const written = renderBlocks([block]).join('\n');
  const back = parseBlocks(linesOf(written), options);
  return back.length === 1 && nodesEqual(back[0], block) && skeleton(raw) === skeleton(written);
}

const MARK_TAGS_AND_BREAKS = new RegExp(`<\\/?(?:${MARK_TAG_NAMES.join('|')})>|<br\\s*\\/?>`, 'gi');

export function skeleton(markdown: string): string {
  return markdown
    .replace(/^([ \t>]*)(?:[-+*]|[0-9]{1,9}[.)])[ \t]+\[[ xX]\]/gm, '$1')
    .replace(/^([ \t>]*)[0-9]{1,9}[.)](?=[ \t]|$)/gm, '$1')
    .replace(/\[([^\]\n]*)\]\(<?\1>?\)/g, '$1')
    .replace(/<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/g, '$1')
    .replace(/<([^\s<>@]+@[^\s<>]+)>/g, '$1')
    .replace(MARK_TAGS_AND_BREAKS, '')
    .replace(/[\s\\*_~=#>\-+.)(\][!|`:]/g, '');
}

function reportOf(doc: Doc): ConversionReport {
  const kept: Partial<Record<KeptReason, number>> = {};
  const walk = (blocks: readonly Block[]): void => {
    for (const block of blocks) {
      if (block.type === 'keptAsWritten') kept[block.attrs.reason] = (kept[block.attrs.reason] ?? 0) + 1;
      else if ('content' in block && Array.isArray(block.content)) walk(block.content as readonly Block[]);
    }
  };
  walk(doc.content);
  const blocks = doc.content.filter((b) => !(b.type === 'paragraph' && b.content.length === 0)).length;
  return { blocks, kept };
}

function withoutTrailingEmpties(blocks: readonly Block[]): Block[] {
  let end = blocks.length;
  while (end > 0 && isEmptyParagraph(blocks[end - 1] as Block)) end -= 1;
  return blocks.slice(0, end);
}

export function normaliseDocument(doc: Doc): Doc {
  return { type: 'doc', content: withoutTrailingEmpties(normaliseBlocks(doc.content)) };
}

export function serializeMarkdown(doc: Doc, options: WriteOptions = {}, notes: readonly NumberedNote[] = []): string {
  const numbers = new Map(notes.map((note) => [note.id, String(note.number)]));
  const writers: WriteOptions = notes.length === 0 ? options : { ...options, noteLabel: (id) => numbers.get(id) ?? null };
  const lines = renderBlocks(withoutTrailingEmpties(doc.content), writers, false, true);
  for (const note of notes) {
    if (lines.length > 0) lines.push('');
    const written = renderBlocks(note.content, options);
    const [first = '', ...rest] = written;
    lines.push(`[^${note.number}]: ${first}`.trimEnd(), ...rest.map((line) => (line === '' ? '' : `    ${line}`)));
  }
  return lines.length === 0 ? '' : `${lines.join('\n')}\n`;
}

export interface StateWriteOptions extends WriteOptions {
  readonly notes?: boolean;
}

export interface StateResult extends ParseResult {
  readonly state: DocumentState;
}

export function markdownToState(markdown: string, options: ReadOptions = {}, at = 0): StateResult {
  const parsed = parseMarkdown(markdown, options);
  const ydoc = newDocument();
  ydoc.transact(() => {
    writeFragment(bodyFragment(ydoc), parsed.doc);
    writeNotes(ydoc, parsed.notes, at);
  });
  return { ...parsed, state: encodeState(ydoc) };
}

export function writeNotes(ydoc: Y.Doc, notes: readonly ParsedNote[], at: number): void {
  if (notes.length === 0) return;
  replaceNotes(ydoc, new Map([...notesIn(ydoc), ...notes.map((n, i): [string, StoredNote] => [n.id, { content: n.content, at: at + i }])]));
}

export function stateToMarkdown(state: DocumentState, options: StateWriteOptions = {}): { markdown: string; report: ReadReport } {
  const ydoc = documentFrom(normalizeBodyState(state));
  const { doc, report } = documentOf(ydoc);
  if (options.notes === false) return { markdown: serializeMarkdown(doc, { ...options, noteLabel: () => null }), report };
  return { markdown: serializeMarkdown(doc, options, numberNotes(doc.content, notesIn(ydoc))), report };
}

export function notesOf(state: DocumentState): NumberedNote[] {
  if (state.length === 0) return [];
  try {
    const ydoc = documentFrom(normalizeBodyState(state));
    return numberNotes(documentOf(ydoc).doc.content, notesIn(ydoc));
  } catch {
    return [];
  }
}

export function documentOf(ydoc: Y.Doc): { doc: Doc; report: ReadReport } {
  return readFragment(bodyFragment(ydoc));
}

export interface MarkdownEdit {
  readonly state: DocumentState;
  readonly changed: boolean;
  readonly removed: number;
  readonly inserted: number;
  readonly report: ConversionReport;
}

const ALIGN_LIMIT = 4_000_000;

export function withMarkdownOf(current: DocumentState, markdown: string, options: ReadOptions = {}): MarkdownEdit {
  const ydoc = documentFrom(normalizeBodyState(current));
  const fragment = bodyFragment(ydoc);
  const stored = notesIn(ydoc);
  const numbered = numberNotes(documentOf(ydoc).doc.content, stored);
  const byNumber = new Map(numbered.map((note) => [String(note.number), note.id]));
  const noteId = options.noteId;
  const reading: ReadOptions =
    noteId === undefined ? options : { ...options, footnotes: true, noteId: (label) => byNumber.get(label) ?? noteId(label) };

  const unknown = new Set<string>();
  const before: { index: number; key: string; norm: Block }[] = [];
  fragment.toArray().forEach((child, index) => {
    if (!(child instanceof Y.XmlElement)) return;
    const block = readBlock(child, unknown);
    before.push({ index, key: renderBlocks([block]).join('\n'), norm: normaliseBlocks([block])[0] as Block });
  });
  while (before.length > 0 && isEmptyParagraph(before[before.length - 1]!.norm)) before.pop();

  const read = convertNoted(linesOf(normaliseSource(markdown)), reading);
  const after = read.converted.map(({ block, raw }) => ({
    block,
    key: raw.split('\n').map((line) => line.replace(/[ \t]+$/, '')).join('\n'),
  }));
  while (after.length > 0 && isEmptyParagraph(after[after.length - 1]!.block)) after.pop();

  const same = (i: number, j: number): boolean => {
    const old = before[i]!;
    const now = after[j]!;
    return nodesEqual(old.norm, now.block) || (!isEmptyParagraph(now.block) && old.key === now.key);
  };
  const ops = align(before.length, after.length, same);
  const report = reportOf({ type: 'doc', content: after.map((a) => a.block) });
  const removed = ops.filter((op) => op.kind === 'remove').length;
  const inserted = ops.filter((op) => op.kind === 'insert').length;
  const now = Date.now();
  const nextNotes =
    noteId === undefined
      ? stored
      : new Map(read.notes.map((n): [string, StoredNote] => [n.id, { content: n.content, at: stored.get(n.id)?.at ?? now }]));
  const notesChanged = noteId !== undefined && JSON.stringify([...nextNotes].sort()) !== JSON.stringify([...stored].sort());
  if (removed === 0 && inserted === 0 && !notesChanged) return { state: current, changed: false, removed, inserted, report };

  ydoc.transact(() => {
    if (notesChanged) replaceNotes(ydoc, nextNotes);
    let shift = 0;
    let cursor = 0;
    let anchors: string[] = [];
    for (const op of ops) {
      if (op.kind === 'keep') {
        anchors = [];
        cursor = before[op.old]!.index + shift + 1;
      } else if (op.kind === 'remove') {
        const gone = before[op.old]!.norm;
        if (gone.type === 'heading' && gone.attrs.anchor !== undefined) anchors.push(gone.attrs.anchor);
        fragment.delete(before[op.old]!.index + shift, 1);
        shift -= 1;
        cursor = before[op.old]!.index + shift + 1;
      } else {
        const block = after[op.now]!.block;
        const anchor = block.type === 'heading' && block.attrs.anchor === undefined ? anchors.shift() : undefined;
        const placed = anchor === undefined || block.type !== 'heading' ? block : { ...block, attrs: { ...block.attrs, anchor } };
        fragment.insert(cursor, [blockElement(placed)]);
        cursor += 1;
        shift += 1;
      }
    }
  });
  return { state: encodeState(ydoc), changed: true, removed, inserted, report };
}

type AlignOp = { kind: 'keep'; old: number } | { kind: 'remove'; old: number } | { kind: 'insert'; now: number };

function align(n: number, m: number, same: (i: number, j: number) => boolean): AlignOp[] {
  let head = 0;
  while (head < n && head < m && same(head, head)) head += 1;
  let tail = 0;
  while (tail < n - head && tail < m - head && same(n - 1 - tail, m - 1 - tail)) tail += 1;

  const ops: AlignOp[] = [];
  for (let k = 0; k < head; k += 1) ops.push({ kind: 'keep', old: k });

  const oldEnd = n - tail;
  const newEnd = m - tail;
  const rows = oldEnd - head;
  const cols = newEnd - head;
  if (rows * cols > ALIGN_LIMIT) {
    for (let i = head; i < oldEnd; i += 1) ops.push({ kind: 'remove', old: i });
    for (let j = head; j < newEnd; j += 1) ops.push({ kind: 'insert', now: j });
  } else {
    const lengths: Uint32Array[] = Array.from({ length: rows + 1 }, () => new Uint32Array(cols + 1));
    for (let i = rows - 1; i >= 0; i -= 1) {
      for (let j = cols - 1; j >= 0; j -= 1) {
        lengths[i]![j] = same(head + i, head + j) ? lengths[i + 1]![j + 1]! + 1 : Math.max(lengths[i + 1]![j]!, lengths[i]![j + 1]!);
      }
    }
    let i = 0;
    let j = 0;
    let removals: AlignOp[] = [];
    let insertions: AlignOp[] = [];
    const flush = (): void => {
      ops.push(...removals, ...insertions);
      removals = [];
      insertions = [];
    };
    while (i < rows || j < cols) {
      if (i < rows && j < cols && same(head + i, head + j) && lengths[i]![j] === lengths[i + 1]![j + 1]! + 1) {
        flush();
        ops.push({ kind: 'keep', old: head + i });
        i += 1;
        j += 1;
      } else if (j >= cols || (i < rows && lengths[i + 1]![j]! >= lengths[i]![j + 1]!)) {
        removals.push({ kind: 'remove', old: head + i });
        i += 1;
      } else {
        insertions.push({ kind: 'insert', now: head + j });
        j += 1;
      }
    }
    flush();
  }
  for (let k = 0; k < tail; k += 1) ops.push({ kind: 'keep', old: oldEnd + k });
  return ops;
}
export { decodeEntities, htmlToMarkdown, type HtmlConversion } from './html.js';
