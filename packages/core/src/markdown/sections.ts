import * as Y from 'yjs';

import { checkedRandomBytes, type RandomBytesFn } from '../crypto/random.js';
import { bodyFragment, documentFrom, encodeState, type DocumentState } from '../crdt/document.js';
import { ANCHOR } from './model.js';

export interface Section {
  readonly anchor: string | null;
  readonly level: number;
  readonly text: string;
}

export function newAnchor(randomBytes: RandomBytesFn): string {
  return Array.from(checkedRandomBytes(randomBytes, 6), (b) => b.toString(16).padStart(2, '0')).join('');
}

function headingsIn(fragment: Y.XmlFragment): Y.XmlElement[] {
  const found: Y.XmlElement[] = [];
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === 'heading') found.push(child);
      else walk(child);
    }
  };
  walk(fragment);
  return found;
}

function wordsOf(heading: Y.XmlElement): string {
  let text = '';
  for (const child of heading.toArray()) {
    if (!(child instanceof Y.XmlText)) continue;
    for (const op of child.toDelta() as { insert?: unknown }[]) if (typeof op.insert === 'string') text += op.insert;
  }
  return text.replace(/\s+/g, ' ').trim();
}

function anchorOf(heading: Y.XmlElement): string | null {
  const anchor = heading.getAttribute('anchor') as unknown;
  return typeof anchor === 'string' && ANCHOR.test(anchor) ? anchor : null;
}

export function sectionsOf(state: DocumentState): Section[] {
  if (state.length === 0) return [];
  return headingsIn(bodyFragment(documentFrom(state))).map((heading) => ({
    anchor: anchorOf(heading),
    level: Number(heading.getAttribute('level') as unknown) || 1,
    text: wordsOf(heading),
  }));
}

export function withAnchoredSections(
  state: DocumentState,
  randomBytes: RandomBytesFn,
): { readonly state: DocumentState; readonly changed: boolean; readonly sections: Section[] } {
  if (state.length === 0) return { state, changed: false, sections: [] };
  const ydoc = documentFrom(state);
  const headings = headingsIn(bodyFragment(ydoc));
  const seen = new Set<string>();
  const stamps: [Y.XmlElement, string][] = [];
  for (const heading of headings) {
    const anchor = anchorOf(heading);
    if (anchor !== null && !seen.has(anchor)) {
      seen.add(anchor);
      continue;
    }
    let fresh = newAnchor(randomBytes);
    while (seen.has(fresh)) fresh = newAnchor(randomBytes);
    seen.add(fresh);
    stamps.push([heading, fresh]);
  }
  if (stamps.length > 0) {
    ydoc.transact(() => {
      for (const [heading, anchor] of stamps) heading.setAttribute('anchor', anchor);
    });
  }
  const sections = headings.map((heading) => ({
    anchor: anchorOf(heading),
    level: Number(heading.getAttribute('level') as unknown) || 1,
    text: wordsOf(heading),
  }));
  return { state: stamps.length > 0 ? encodeState(ydoc) : state, changed: stamps.length > 0, sections };
}
