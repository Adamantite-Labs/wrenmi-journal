import * as Y from 'yjs';

import { ENTRY_META_FIELD, MAIN_AUDIO_KEY } from '@wrenmi/api-contract';

const BLOB_ID = /^[0-9a-f]{32}$/;

export interface Clip {
  readonly blobId: string;
  readonly name: string | null;
  readonly loop: boolean;
}

export function clipsIn(doc: Y.Doc): Clip[] {
  const found: Clip[] = [];
  const walk = (node: Y.XmlElement | Y.XmlFragment | Y.XmlText | Y.XmlHook): void => {
    if (node instanceof Y.XmlElement && node.nodeName === 'attachmentAudio') {
      const id = node.getAttribute('blobId');
      const name = node.getAttribute('name');
      const loop = node.getAttribute('loop') as unknown;
      if (typeof id === 'string' && BLOB_ID.test(id) && !found.some((c) => c.blobId === id)) {
        found.push({ blobId: id, name: typeof name === 'string' && name !== '' ? name : null, loop: loop === true || loop === 'true' });
      }
    }
    if (node instanceof Y.XmlElement || node instanceof Y.XmlFragment) {
      for (const child of node.toArray()) walk(child);
    }
  };
  walk(doc.getXmlFragment('body'));
  return found;
}

export function mainAudioOf(doc: Y.Doc): Clip | null {
  const chosen = doc.getMap(ENTRY_META_FIELD).get(MAIN_AUDIO_KEY);
  if (typeof chosen !== 'string') return null;
  return clipsIn(doc).find((clip) => clip.blobId === chosen) ?? null;
}

export function chooseMainAudio(doc: Y.Doc, blobId: string): void {
  doc.getMap(ENTRY_META_FIELD).set(MAIN_AUDIO_KEY, blobId);
}

export function removeMainAudio(doc: Y.Doc): void {
  doc.getMap(ENTRY_META_FIELD).delete(MAIN_AUDIO_KEY);
}
