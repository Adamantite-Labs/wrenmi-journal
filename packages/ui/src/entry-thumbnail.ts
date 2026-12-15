import * as Y from 'yjs';

import { ENTRY_META_FIELD, NO_THUMBNAIL, THUMBNAIL_KEY } from '@wrenmi/api-contract';

const BLOB_ID = /^[0-9a-f]{32}$/;

function picturesIn(doc: Y.Doc): string[] {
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
  walk(doc.getXmlFragment('body'));
  return found;
}

export function thumbnailOf(doc: Y.Doc): string | null {
  const chosen = doc.getMap(ENTRY_META_FIELD).get(THUMBNAIL_KEY);
  if (chosen === NO_THUMBNAIL) return null;
  const shown = picturesIn(doc);
  if (typeof chosen === 'string' && shown.includes(chosen)) return chosen;
  return shown[0] ?? null;
}

export function chooseThumbnail(doc: Y.Doc, blobId: string): void {
  doc.getMap(ENTRY_META_FIELD).set(THUMBNAIL_KEY, blobId);
}

export function removeThumbnail(doc: Y.Doc): void {
  doc.getMap(ENTRY_META_FIELD).set(THUMBNAIL_KEY, NO_THUMBNAIL);
}

export function excerptOf(doc: Y.Doc): string {
  const out: string[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlText) out.push(plainOf(node), ' ');
    else if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
      out.push(' ');
    }
  };
  walk(doc.getXmlFragment('body'));
  return [...out.join('').replace(/\s+/g, ' ').trim()].slice(0, 240).join('');
}

function plainOf(text: Y.XmlText): string {
  return (text.toDelta() as { insert?: unknown }[])
    .map((op) => (typeof op.insert === 'string' ? op.insert : ''))
    .join('');
}
