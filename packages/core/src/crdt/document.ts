import * as Y from 'yjs';
import { copyNotes } from '../markdown/notes.js';

export const BODY_FIELD = 'body';

export type DocumentState = Uint8Array;

export function newDocument(): Y.Doc {
  return new Y.Doc();
}

export function documentFrom(state: DocumentState): Y.Doc {
  const doc = new Y.Doc();
  if (state.length > 0) Y.applyUpdate(doc, state);
  return doc;
}

function isLegacyTextBody(doc: Y.Doc): boolean {
  return doc
    .getXmlFragment(BODY_FIELD)
    .toArray()
    .some((child) => !(child instanceof Y.XmlElement) && !(child instanceof Y.XmlText));
}

export function normalizeBodyState(state: DocumentState): DocumentState {
  if (state.length === 0) return state;

  const probe = documentFrom(state);
  if (!isLegacyTextBody(probe)) return state;

  const legacy = documentFrom(state);
  return encodeState(documentWithText(legacy.getText(BODY_FIELD).toString()));
}

/** An open editor keeps deleted text for undo, and its encoded state holds it. Loading drops it. */
export function withoutDeletedText(state: DocumentState): DocumentState {
  return state.length === 0 ? state : encodeState(documentFrom(state));
}

export function encodeState(doc: Y.Doc): DocumentState {
  return Y.encodeStateAsUpdate(doc);
}

export function encodeDelta(doc: Y.Doc, since: Uint8Array): DocumentState {
  return Y.encodeStateAsUpdate(doc, since);
}

export function stateVector(doc: Y.Doc): Uint8Array {
  return Y.encodeStateVector(doc);
}

export function applyUpdate(doc: Y.Doc, update: DocumentState): void {
  Y.applyUpdate(doc, update);
}

export function bodyFragment(doc: Y.Doc): Y.XmlFragment {
  return doc.getXmlFragment(BODY_FIELD);
}

export function textOf(doc: Y.Doc): string {
  const out: string[] = [];
  collectText(bodyFragment(doc), out);
  return out.join('').replace(/\n{3,}/g, '\n\n').trim();
}

const BLOCK_NODES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'listItem',
  'bulletList',
  'orderedList',
  'horizontalRule',
]);

function collectText(node: Y.XmlFragment | Y.XmlElement | Y.XmlText, out: string[]): void {
  if (node instanceof Y.XmlText) {
    out.push(node.toString());
    return;
  }
  const isBlock = node instanceof Y.XmlElement && BLOCK_NODES.has(node.nodeName);
  for (const child of node.toArray()) {
    collectText(child as Y.XmlElement | Y.XmlText, out);
  }
  if (isBlock) out.push('\n');
}

export function appendParagraphs(doc: Y.Doc, text: string): void {
  if (text === '') return;
  const fragment = bodyFragment(doc);
  doc.transact(() => {
    for (const line of text.split('\n')) {
      const paragraph = new Y.XmlElement('paragraph');
      if (line !== '') paragraph.insert(0, [new Y.XmlText(line)]);
      fragment.push([paragraph]);
    }
  });
}

export function setText(doc: Y.Doc, next: string): void {
  if (textOf(doc) === next) return;

  const fragment = bodyFragment(doc);
  const paragraphs = next === '' ? [] : next.split('\n');

  doc.transact(() => {
    if (fragment.length > 0) fragment.delete(0, fragment.length);
    for (const line of paragraphs) {
      const paragraph = new Y.XmlElement('paragraph');
      if (line !== '') paragraph.insert(0, [new Y.XmlText(line)]);
      fragment.push([paragraph]);
    }
  });
}

export function documentWithText(text: string): Y.Doc {
  const doc = newDocument();
  setText(doc, text);
  return doc;
}

export function withBodyOf(current: DocumentState, source: DocumentState): DocumentState {
  const doc = documentFrom(normalizeBodyState(current));
  const from = documentFrom(normalizeBodyState(source));
  const fragment = bodyFragment(doc);
  const copies = bodyFragment(from)
    .toArray()
    .filter((node): node is Y.XmlElement | Y.XmlText => node instanceof Y.XmlElement || node instanceof Y.XmlText)
    .map((node) => node.clone());
  doc.transact(() => {
    if (fragment.length > 0) fragment.delete(0, fragment.length);
    if (copies.length > 0) fragment.insert(0, copies);
    copyNotes(doc, from);
  });
  return encodeState(doc);
}

export function mergeStates(a: DocumentState, b: DocumentState): DocumentState {
  const doc = documentFrom(a);
  if (b.length > 0) Y.applyUpdate(doc, b);
  return encodeState(doc);
}

export function attachmentIdsIn(state: DocumentState): readonly string[] {
  const found = new Set<string>();

  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlElement) {
      const id = node.getAttribute('blobId');
      if (typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) found.add(id);
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
    }
  };

  walk(bodyFragment(documentFrom(state)));
  return [...found];
}

export function shownAttachmentIdsIn(state: DocumentState): readonly string[] {
  const found = new Set<string>();
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlElement) {
      if (node.nodeName === 'wrenmiLink') return;
      const id = node.getAttribute('blobId');
      if (typeof id === 'string' && /^[0-9a-f]{32}$/.test(id)) found.add(id);
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
    }
  };
  walk(bodyFragment(documentFrom(state)));
  return [...found];
}

export function attachmentNamesIn(state: DocumentState): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlElement) {
      const id = node.getAttribute('blobId');
      const named = node.getAttribute('name') ?? node.getAttribute('alt');
      if (typeof id === 'string' && /^[0-9a-f]{32}$/.test(id) && typeof named === 'string' && named.trim() !== '') {
        if (!found.has(id)) found.set(id, named.trim());
      }
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
    }
  };
  walk(bodyFragment(documentFrom(state)));
  return found;
}

export function withoutAttachment(state: DocumentState, blobId: string): DocumentState {
  const doc = documentFrom(state);

  const doomed: { parent: Y.XmlElement | Y.XmlFragment; index: number }[] = [];

  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (!(node instanceof Y.XmlElement || node instanceof Y.XmlFragment)) return;
    const children = node.toArray();
    children.forEach((child, index) => {
      if (child instanceof Y.XmlElement && child.getAttribute('blobId') === blobId) {
        doomed.push({ parent: node, index });
        return;
      }
      walk(child);
    });
  };

  walk(bodyFragment(doc));

  for (const { parent, index } of [...doomed].reverse()) {
    parent.delete(index, 1);
  }

  const meta = doc.getMap(ENTRY_META_FIELD);
  if (meta.get(THUMBNAIL_KEY) === blobId) meta.delete(THUMBNAIL_KEY);
  if (meta.get(MAIN_AUDIO_KEY) === blobId) meta.delete(MAIN_AUDIO_KEY);

  return encodeState(doc);
}

export function repointLinks(
  state: DocumentState,
  kind: 'entry' | 'notebook',
  map: ReadonlyMap<string, string>,
): DocumentState | null {
  const doc = documentFrom(state);
  let changed = false;
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (!(node instanceof Y.XmlElement || node instanceof Y.XmlFragment)) return;
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement && child.nodeName === 'wrenmiLink' && child.getAttribute('kind') === kind) {
        const to = map.get(String(child.getAttribute('docId')));
        if (to !== undefined) {
          child.setAttribute('docId', to);
          changed = true;
        }
        continue;
      }
      walk(child);
    }
  };
  walk(bodyFragment(doc));
  return changed ? encodeState(doc) : null;
}

export function repointAttachment(
  state: DocumentState,
  fromBlobId: string,
  toBlobId: string,
): DocumentState {
  const doc = documentFrom(state);

  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (!(node instanceof Y.XmlElement || node instanceof Y.XmlFragment)) return;
    for (const child of node.toArray()) {
      if (child instanceof Y.XmlElement && child.getAttribute('blobId') === fromBlobId) {
        child.setAttribute('blobId', toBlobId);
        continue;
      }
      walk(child);
    }
  };

  walk(bodyFragment(doc));
  const meta = doc.getMap(ENTRY_META_FIELD);
  if (meta.get(THUMBNAIL_KEY) === fromBlobId) meta.set(THUMBNAIL_KEY, toBlobId);
  if (meta.get(MAIN_AUDIO_KEY) === fromBlobId) meta.set(MAIN_AUDIO_KEY, toBlobId);
  return encodeState(doc);
}

export const ENTRY_META_FIELD = 'entry';

export const THUMBNAIL_KEY = 'thumbnail';

export const NO_THUMBNAIL = 'none';

export const MAIN_AUDIO_KEY = 'mainAudio';

export const IMPORTED_KEY = 'imported';

const BLOB_ID = /^[0-9a-f]{32}$/;

export const ICON_KEY = 'icon';

export const ICON = /^(?:emoji:[^\s\p{Cc}]{1,24}|(?:lucide|phosphor):[a-z0-9-]{1,64})$/u;

export function iconOf(doc: Y.Doc): string | null {
  const icon = doc.getMap(ENTRY_META_FIELD).get(ICON_KEY);
  return typeof icon === 'string' && ICON.test(icon) ? icon : null;
}

export function withIcon(state: DocumentState, icon: string | null): { readonly state: DocumentState; readonly changed: boolean } {
  const doc = documentFrom(normalizeBodyState(state));
  if (iconOf(doc) === icon && (icon !== null || !doc.getMap(ENTRY_META_FIELD).has(ICON_KEY))) return { state, changed: false };
  const meta = doc.getMap(ENTRY_META_FIELD);
  if (icon === null) meta.delete(ICON_KEY);
  else meta.set(ICON_KEY, icon);
  return { state: encodeState(doc), changed: true };
}

export function thumbnailOf(doc: Y.Doc): string | null {
  const chosen = doc.getMap(ENTRY_META_FIELD).get(THUMBNAIL_KEY);
  if (chosen === NO_THUMBNAIL) return null;
  const shown = attachmentIdsOf(doc);
  if (typeof chosen === 'string' && shown.includes(chosen)) return chosen;
  return shown[0] ?? null;
}

function attachmentIdsOf(doc: Y.Doc): string[] {
  const found: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlElement && node.nodeName === 'attachmentImage') {
      const id = node.getAttribute('blobId');
      if (typeof id === 'string' && BLOB_ID.test(id) && !found.includes(id)) found.push(id);
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
    }
  };
  walk(bodyFragment(doc));
  return found;
}

export const EXCERPT_MAX_CHARS = 240;

export interface EntryPreview {
  readonly excerpt: string;
  readonly thumbnail: string | null;
  readonly icon: string | null;
  readonly fields: Readonly<Record<string, StoredFieldValue>>;
}

export function previewOf(state: DocumentState): EntryPreview {
  if (state.length === 0) return { excerpt: '', thumbnail: null, icon: null, fields: {} };
  try {
    const doc = documentFrom(normalizeBodyState(state));
    const words = wordsOf(doc).replace(/\s+/g, ' ').trim();
    return {
      excerpt: [...words].slice(0, EXCERPT_MAX_CHARS).join(''),
      thumbnail: thumbnailOf(doc),
      icon: iconOf(doc),
      fields: fieldValuesIn(doc),
    };
  } catch {
    return { excerpt: '', thumbnail: null, icon: null, fields: {} };
  }
}

function wordsOf(doc: Y.Doc): string {
  const out: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlText) {
      for (const op of node.toDelta() as { insert?: unknown }[]) {
        if (typeof op.insert === 'string') out.push(op.insert);
      }
      out.push(' ');
    } else if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
      out.push(' ');
    }
  };
  walk(bodyFragment(doc));
  return out.join('');
}

export const FIELDS_MAP = 'fields';

export type StoredFieldValue = string | number | boolean | Readonly<Record<string, string | number | undefined>>;

export function fieldValuesOf(state: DocumentState): Readonly<Record<string, StoredFieldValue>> {
  if (state.length === 0) return {};
  try {
    return fieldValuesIn(documentFrom(state));
  } catch {
    return {};
  }
}

function fieldValuesIn(doc: Y.Doc): Record<string, StoredFieldValue> {
  const out: Record<string, StoredFieldValue> = {};
  for (const [key, value] of doc.getMap(FIELDS_MAP).entries()) {
    if (value !== null && value !== undefined) out[key] = value as StoredFieldValue;
  }
  return out;
}

export function withFieldValues(
  state: DocumentState,
  patch: Readonly<Record<string, StoredFieldValue | null>>,
): DocumentState | null {
  const doc = documentFrom(state);
  const map = doc.getMap(FIELDS_MAP);
  let changed = false;
  doc.transact(() => {
    for (const [key, value] of Object.entries(patch)) {
      const current = map.get(key);
      if (value === null) {
        if (map.has(key)) {
          map.delete(key);
          changed = true;
        }
      } else if (JSON.stringify(current) !== JSON.stringify(value)) {
        map.set(key, value);
        changed = true;
      }
    }
  });
  return changed ? encodeState(doc) : null;
}

export function fieldTextOf(state: DocumentState): string {
  const out: string[] = [];
  const walk = (value: unknown): void => {
    if (typeof value === 'string') {
      if (value.trim() !== '') out.push(value.trim());
    } else if (typeof value === 'number' && Number.isFinite(value)) {
      out.push(String(value));
    } else if (typeof value === 'object' && value !== null) {
      for (const part of Object.values(value)) walk(part);
    }
  };
  for (const value of Object.values(fieldValuesOf(state))) walk(value);
  return out.join('\n');
}
