import * as Y from 'yjs';

import type { FileToSave } from './transport.js';

export type { FileToSave } from './transport.js';

export interface SaveFilesRequest {
  readonly files: readonly FileToSave[];
  readonly entryTitle?: string;
}

export const SAVE_FILES_EVENT = 'wrenmi:save-files';
export const PREVIEW_PDF_EVENT = 'wrenmi:preview-pdf';

export function requestSave(request: SaveFilesRequest): void {
  window.dispatchEvent(new CustomEvent<SaveFilesRequest>(SAVE_FILES_EVENT, { detail: request }));
}

export interface PreviewRequest extends FileToSave {
  readonly text?: { readonly mediaType: string };
  readonly choose?: boolean;
  readonly onReplaced?: (now: string) => void;
}

export function requestPreview(file: PreviewRequest): void {
  window.dispatchEvent(new CustomEvent<PreviewRequest>(PREVIEW_PDF_EVENT, { detail: file }));
}

const BLOB_ID = /^[0-9a-f]{32}$/;

const UNNAMED: Readonly<Record<string, string>> = {
  attachmentImage: 'Picture',
  attachmentAudio: 'Audio',
  attachmentFile: 'Attachment',
};

export function filesIn(doc: Y.Doc, kinds: readonly string[] = Object.keys(UNNAMED)): FileToSave[] {
  const found: FileToSave[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlElement && node.nodeName in UNNAMED && kinds.includes(node.nodeName)) {
      const id = node.getAttribute('blobId');
      const named = node.getAttribute(node.nodeName === 'attachmentImage' ? 'alt' : 'name');
      if (typeof id === 'string' && BLOB_ID.test(id) && !found.some((f) => f.blobId === id)) {
        const name = typeof named === 'string' && named.trim() !== '' ? named : (UNNAMED[node.nodeName] as string);
        found.push({ blobId: id, name });
      }
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
    }
  };
  walk(doc.getXmlFragment('body'));
  return found;
}

export function filesBesideDocument(doc: Y.Doc): FileToSave[] {
  return filesIn(doc, ['attachmentFile', 'attachmentAudio']);
}
