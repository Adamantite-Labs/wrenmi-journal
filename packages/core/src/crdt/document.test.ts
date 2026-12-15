import { describe, expect, it } from 'vitest';

import * as Y from 'yjs';

import {
  BODY_FIELD,
  ENTRY_META_FIELD,
  NO_THUMBNAIL,
  THUMBNAIL_KEY,
  appendParagraphs,
  previewOf,
  withoutAttachment,
  applyUpdate,
  attachmentIdsIn,
  shownAttachmentIdsIn,
  attachmentNamesIn,
  repointAttachment,
  bodyFragment,
  documentFrom,
  documentWithText,
  encodeDelta,
  encodeState,
  mergeStates,
  newDocument,
  normalizeBodyState,
  withoutDeletedText,
  setText,
  stateVector,
  textOf,
  fieldValuesOf,
  withFieldValues,
  fieldTextOf,
} from './document.js';

function editParagraph(doc: Y.Doc, index: number, text: string): void {
  const paragraph = bodyFragment(doc).get(index) as Y.XmlElement;
  doc.transact(() => {
    if (paragraph.length > 0) paragraph.delete(0, paragraph.length);
    paragraph.insert(0, [new Y.XmlText(text)]);
  });
}

describe('round-tripping a body', () => {
  it('carries text through encode and decode', () => {
    for (const text of ['', 'one line', 'two\nlines', 'café 日本語 \u{1F510}']) {
      expect(textOf(documentFrom(encodeState(documentWithText(text))))).toBe(text);
    }
  });

  it('treats empty state as an empty document rather than an error', () => {
    expect(textOf(documentFrom(new Uint8Array(0)))).toBe('');
  });
});

describe('setText', () => {
  it('round-trips multi-paragraph text through the fragment', () => {
    const doc = documentWithText('one\ntwo\nthree');
    expect(textOf(doc)).toBe('one\ntwo\nthree');
  });

  it('separates block nodes, so a join does not fuse two words', () => {
    const doc = documentWithText('alpha\nbeta');
    expect(textOf(doc)).toContain('alpha');
    expect(textOf(doc)).toContain('beta');
    expect(textOf(doc)).not.toContain('alphabeta');
  });

  it('handles insertion in the middle, deletion, and full replacement', () => {
    const doc = documentWithText('alpha gamma');
    setText(doc, 'alpha beta gamma');
    expect(textOf(doc)).toBe('alpha beta gamma');
    setText(doc, 'alpha gamma');
    expect(textOf(doc)).toBe('alpha gamma');
    setText(doc, 'entirely different');
    expect(textOf(doc)).toBe('entirely different');
    setText(doc, '');
    expect(textOf(doc)).toBe('');
  });

  it('does nothing when the text is unchanged', () => {
    const doc = documentWithText('unchanged');
    const before = encodeState(doc);
    setText(doc, 'unchanged');
    expect(encodeDelta(doc, stateVector(documentFrom(before))).length).toBeLessThanOrEqual(
      encodeDelta(documentFrom(before), stateVector(documentFrom(before))).length,
    );
    expect(textOf(doc)).toBe('unchanged');
  });
});

describe('merging', () => {
  it('merges concurrent edits to different paragraphs, made as a real editor makes them', () => {
    const origin = encodeState(documentWithText('one\ntwo\nthree'));

    const deviceA = documentFrom(origin);
    editParagraph(deviceA, 0, 'ONE');

    const deviceB = documentFrom(origin);
    editParagraph(deviceB, 2, 'THREE');

    const merged = textOf(documentFrom(mergeStates(encodeState(deviceA), encodeState(deviceB))));
    expect(merged).toBe('ONE\ntwo\nTHREE');
  });

  it('duplicates rather than merges when both devices used setText, which is why it is not the editing path', () => {
    const origin = encodeState(documentWithText('one\ntwo\nthree'));
    const a = documentFrom(origin);
    setText(a, 'ONE\ntwo\nthree');
    const b = documentFrom(origin);
    setText(b, 'one\ntwo\nTHREE');

    const merged = textOf(documentFrom(mergeStates(encodeState(a), encodeState(b))));

    expect(merged).not.toBe('ONE\ntwo\nTHREE');
  });

  it('converges regardless of the order updates arrive in', () => {
    const origin = encodeState(documentWithText('base\nsecond'));
    const a = documentFrom(origin);
    editParagraph(a, 0, 'base plus A');
    const b = documentFrom(origin);
    editParagraph(b, 1, 'second plus B');

    const ab = mergeStates(encodeState(a), encodeState(b));
    const ba = mergeStates(encodeState(b), encodeState(a));
    expect(textOf(documentFrom(ab))).toBe(textOf(documentFrom(ba)));
  });

  it('is idempotent — applying the same update twice changes nothing', () => {
    const doc = documentWithText('hello');
    const update = encodeState(doc);
    const target = newDocument();
    applyUpdate(target, update);
    const once = textOf(target);
    applyUpdate(target, update);
    expect(textOf(target)).toBe(once);
  });

  it('produces a delta a peer can apply without the whole document', () => {
    const doc = documentWithText('a long body that has been written over time');
    const peer = documentFrom(encodeState(doc));
    const peerVector = stateVector(peer);

    setText(doc, 'a long body that has been written over time, and then extended');
    const delta = encodeDelta(doc, peerVector);
    applyUpdate(peer, delta);

    expect(textOf(peer)).toBe(textOf(doc));
    expect(delta.length).toBeLessThan(encodeState(doc).length);
  });
});

describe('older bodies (normalizeBodyState)', () => {
  function legacyTextBody(text: string): Uint8Array {
    const doc = new Y.Doc();
    doc.getText(BODY_FIELD).insert(0, text);
    return Y.encodeStateAsUpdate(doc);
  }

  it('converts a Y.Text body into a fragment the editor can bind to', () => {
    const legacy = legacyTextBody('Rained the whole way.');

    const before = documentFrom(legacy).getXmlFragment(BODY_FIELD).toArray();
    expect(before.length).toBe('Rained the whole way.'.length);
    expect(before.every((c) => c instanceof Y.XmlElement)).toBe(false);

    const after = documentFrom(normalizeBodyState(legacy)).getXmlFragment(BODY_FIELD).toArray();
    expect(after.every((c) => c instanceof Y.XmlElement)).toBe(true);
    expect(textOf(documentFrom(normalizeBodyState(legacy)))).toBe('Rained the whole way.');
  });

  it('keeps every line of a multi-paragraph legacy body', () => {
    const normalized = normalizeBodyState(legacyTextBody('First line.\nSecond line.'));
    const children = documentFrom(normalized).getXmlFragment(BODY_FIELD).toArray();
    expect(children.length).toBe(2);
    expect(textOf(documentFrom(normalized))).toBe('First line.\nSecond line.');
  });

  it('returns a current-shape body byte-for-byte unchanged', () => {
    const current = encodeState(documentWithText('Already a fragment.'));
    expect(normalizeBodyState(current)).toBe(current);
  });

  it('leaves an empty body alone', () => {
    expect(normalizeBodyState(new Uint8Array())).toEqual(new Uint8Array());
  });

  it('is idempotent', () => {
    const once = normalizeBodyState(legacyTextBody('Converted once.'));
    expect(normalizeBodyState(once)).toBe(once);
  });
});

function deletedItems(state: Uint8Array): number {
  const doc = documentFrom(state);
  let deleted = 0;
  doc.store.clients.forEach((items) => {
    for (const item of items) if (item.deleted) deleted += 1;
  });
  return deleted;
}

describe('appendParagraphs', () => {
  const base = 'Grey and still again today.\nWalked to the market anyway.';

  it('adds to the end without touching what is there', () => {
    const doc = documentWithText(base);
    appendParagraphs(doc, 'One more thing: the tap is still dripping.');
    expect(textOf(doc)).toBe(`${base}\nOne more thing: the tap is still dripping.`);
  });

  it('leaves no deletion tombstone, which setText cannot manage', () => {
    const start = encodeState(documentWithText(base));
    expect(deletedItems(start)).toBe(0);

    const appended = documentFrom(start);
    appendParagraphs(appended, 'A later thought.');
    expect(deletedItems(encodeState(appended))).toBe(0);

    const replaced = documentFrom(start);
    setText(replaced, `${textOf(replaced)}\nA later thought.`);
    expect(deletedItems(encodeState(replaced))).toBeGreaterThan(0);
  });

  it('accumulates across sessions without ever deleting', () => {
    let state = encodeState(documentWithText(base));
    for (let i = 0; i < 6; i++) {
      const doc = documentFrom(state);
      appendParagraphs(doc, `A thought on day ${String(i)}.`);
      state = encodeState(doc);
    }
    expect(deletedItems(state)).toBe(0);
    expect(textOf(documentFrom(state)).split('\n')).toHaveLength(8);
  });

  it('does nothing for empty text', () => {
    const doc = documentWithText(base);
    appendParagraphs(doc, '');
    expect(textOf(doc)).toBe(base);
    expect(deletedItems(encodeState(doc))).toBe(0);
  });
});

describe('the attachments a document still refers to', () => {
  const withAttachments = (...ids: string[]): Uint8Array => {
    const doc = newDocument();
    const body = bodyFragment(doc);
    doc.transact(() => {
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.insert(0, [new Y.XmlText('a day worth keeping')]);
      body.insert(0, [paragraph]);
      for (const [i, id] of ids.entries()) {
        const node = new Y.XmlElement('attachmentImage');
        node.setAttribute('blobId', id);
        body.insert(i + 1, [node]);
      }
    });
    return encodeState(doc);
  };

  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);

  it('finds every one of them', () => {
    expect([...attachmentIdsIn(withAttachments(A, B))].sort()).toEqual([A, B]);
  });

  it('finds none in a document that has none', () => {
    expect(attachmentIdsIn(withAttachments())).toEqual([]);
  });

  it('reports one file once, however many times it appears', () => {
    expect(attachmentIdsIn(withAttachments(A, A))).toEqual([A]);
  });

  it('ignores an attribute that is not a blob id', () => {
    const doc = newDocument();
    doc.transact(() => {
      const node = new Y.XmlElement('attachmentImage');
      node.setAttribute('blobId', 'not-a-blob-id');
      bodyFragment(doc).insert(0, [node]);
    });
    expect(attachmentIdsIn(encodeState(doc))).toEqual([]);
  });

  it('counts a node it has never heard of, if it carries a blob id', () => {
    const doc = newDocument();
    doc.transact(() => {
      const node = new Y.XmlElement('someFutureAttachment');
      node.setAttribute('blobId', B);
      bodyFragment(doc).insert(0, [node]);
    });
    expect(attachmentIdsIn(encodeState(doc))).toEqual([B]);
  });

  it('looks inside nested nodes, not only at the top level', () => {
    const doc = newDocument();
    doc.transact(() => {
      const quote = new Y.XmlElement('blockquote');
      const node = new Y.XmlElement('attachmentImage');
      node.setAttribute('blobId', A);
      quote.insert(0, [node]);
      bodyFragment(doc).insert(0, [quote]);
    });
    expect(attachmentIdsIn(encodeState(doc))).toEqual([A]);
  });
});

describe('pointing an entry at a different file', () => {
  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);
  const C = 'c'.repeat(32);

  const withNodes = (...nodes: { id: string; width?: string }[]): Uint8Array => {
    const doc = newDocument();
    const body = bodyFragment(doc);
    doc.transact(() => {
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.insert(0, [new Y.XmlText('a day worth keeping')]);
      body.insert(0, [paragraph]);
      for (const [i, spec] of nodes.entries()) {
        const node = new Y.XmlElement('attachmentImage');
        node.setAttribute('blobId', spec.id);
        if (spec.width !== undefined) node.setAttribute('width', spec.width);
        body.insert(i + 1, [node]);
      }
    });
    return encodeState(doc);
  };

  it('points every reference at the new file and leaves the others alone', () => {
    const next = repointAttachment(withNodes({ id: A }, { id: B }), A, C);
    expect([...attachmentIdsIn(next)].sort()).toEqual([B, C].sort());
  });

  it('points all of them when the same file appears more than once', () => {
    const next = repointAttachment(withNodes({ id: A }, { id: A }), A, C);
    expect(attachmentIdsIn(next)).toEqual([C]);
  });

  it('keeps how wide the picture is on the page', () => {
    const next = repointAttachment(withNodes({ id: A, width: 'small' }), A, C);
    const doc = documentFrom(next);
    const node = bodyFragment(doc).toArray()[1] as Y.XmlElement;
    expect(node.getAttribute('blobId')).toBe(C);
    expect(node.getAttribute('width')).toBe('small');
  });

  it('changes nothing when the document does not show that file', () => {
    const before = withNodes({ id: A });
    const after = repointAttachment(before, B, C);
    expect(attachmentIdsIn(after)).toEqual([A]);
  });
});

describe('what the sidebar shows of an entry', () => {
  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);

  const entry = (ids: string[], chosen?: string): Uint8Array => {
    const doc = newDocument();
    const body = bodyFragment(doc);
    doc.transact(() => {
      const first = new Y.XmlElement('paragraph');
      const text = new Y.XmlText();
      text.insert(0, 'Walked around ');
      text.insert(14, 'the city', { bold: true });
      first.insert(0, [text]);
      const second = new Y.XmlElement('paragraph');
      second.insert(0, [new Y.XmlText('and saw things.')]);
      body.insert(0, [first, second]);
      for (const [i, id] of ids.entries()) {
        const node = new Y.XmlElement('attachmentImage');
        node.setAttribute('blobId', id);
        body.insert(i + 2, [node]);
      }
      if (chosen !== undefined) doc.getMap(ENTRY_META_FIELD).set(THUMBNAIL_KEY, chosen);
    });
    return encodeState(doc);
  };

  it('excerpts the words on one line, without the tags formatting is stored as', () => {
    expect(previewOf(entry([])).excerpt).toBe('Walked around the city and saw things.');
  });

  it('cuts a long body at 240 characters', () => {
    const long = encodeState(documentWithText('word '.repeat(200)));
    expect([...previewOf(long).excerpt].length).toBe(240);
  });

  it('shows the first picture, or none when there is none', () => {
    expect(previewOf(entry([A, B])).thumbnail).toBe(A);
    expect(previewOf(entry([])).thumbnail).toBeNull();
  });

  it('shows the chosen picture, and none once the user removed it', () => {
    expect(previewOf(entry([A, B], B)).thumbnail).toBe(B);
    expect(previewOf(entry([A, B], NO_THUMBNAIL)).thumbnail).toBeNull();
  });

  it('falls back to the first picture when the chosen one is no longer in the body', () => {
    expect(previewOf(entry([A], B)).thumbnail).toBe(A);
  });

  it('follows the chosen picture when it is repointed, and lets it go when it is removed', () => {
    const C = 'c'.repeat(32);
    expect(previewOf(repointAttachment(entry([A, B], B), B, C)).thumbnail).toBe(C);
    const without = withoutAttachment(entry([A, B], B), B);
    expect(documentFrom(without).getMap(ENTRY_META_FIELD).has(THUMBNAIL_KEY)).toBe(false);
    expect(previewOf(without).thumbnail).toBe(A);
  });

  it('previews an empty or unreadable body as empty', () => {
    expect(previewOf(new Uint8Array())).toEqual({ excerpt: '', thumbnail: null, icon: null, fields: {} });
    expect(previewOf(new Uint8Array([1, 2, 3]))).toEqual({ excerpt: '', thumbnail: null, icon: null, fields: {} });
  });
});

describe('custom field values', () => {
  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);

  it('sets and removes only the fields named, and says when nothing changed', () => {
    const start = encodeState(documentWithText('words'));
    const one = withFieldValues(start, { [A]: 'calm', [B]: 4 })!;
    expect(fieldValuesOf(one)).toEqual({ [A]: 'calm', [B]: 4 });
    expect(withFieldValues(one, { [A]: 'calm' })).toBeNull();
    const two = withFieldValues(one, { [A]: null })!;
    expect(fieldValuesOf(two)).toEqual({ [B]: 4 });
    expect(withFieldValues(two, { [A]: null })).toBeNull();
    expect(textOf(documentFrom(two))).toBe('words');
  });

  it('merges two devices that each gave an entry its first field, keeping both', () => {
    const start = encodeState(documentWithText('shared'));
    const here = withFieldValues(start, { [A]: 'calm' })!;
    const there = withFieldValues(start, { [B]: 3 })!;
    expect(fieldValuesOf(mergeStates(here, there))).toEqual({ [A]: 'calm', [B]: 3 });
    expect(fieldValuesOf(mergeStates(there, here))).toEqual({ [A]: 'calm', [B]: 3 });
  });

  it('gives the words of every value for the search index, and leaves yes/no out', () => {
    const state = withFieldValues(encodeState(newDocument()), {
      [A]: { name: 'Belém', locality: 'Lisbon', latitude: 38.7 },
      [B]: true,
    })!;
    expect(fieldTextOf(state).split('\n')).toEqual(['Belém', 'Lisbon', '38.7']);
  });
});

describe('the name each attachment node gives its file', () => {
  const A = 'a'.repeat(32);
  const B = 'b'.repeat(32);
  const C = 'c'.repeat(32);
  const body = (build: (fragment: Y.XmlFragment) => void) => {
    const doc = new Y.Doc();
    build(doc.getXmlFragment('body'));
    return encodeState(doc);
  };
  const node = (type: string, attrs: Record<string, string>) => {
    const made = new Y.XmlElement(type);
    for (const [key, value] of Object.entries(attrs)) made.setAttribute(key, value);
    return made;
  };

  it("reads a file's and a clip's name, and a picture's description", () => {
    const names = attachmentNamesIn(
      body((f) =>
        f.insert(0, [
          node('attachmentFile', { blobId: A, name: 'Receipt.pdf' }),
          node('attachmentAudio', { blobId: B, name: 'Voice memo' }),
          node('attachmentImage', { blobId: C, alt: ' The harbour ' }),
        ]),
      ),
    );
    expect([...names]).toEqual([
      [A, 'Receipt.pdf'],
      [B, 'Voice memo'],
      [C, 'The harbour'],
    ]);
  });

  it('keeps the first name a file is given, and skips nodes with none', () => {
    const names = attachmentNamesIn(
      body((f) =>
        f.insert(0, [
          node('attachmentImage', { blobId: A }),
          node('attachmentImage', { blobId: A, alt: '  ' }),
          node('attachmentFile', { blobId: A, name: 'first' }),
          node('attachmentFile', { blobId: A, name: 'second' }),
          node('attachmentFile', { blobId: 'not-an-id', name: 'nothing' }),
        ]),
      ),
    );
    expect([...names]).toEqual([[A, 'first']]);
  });
});

describe('a link to a file', () => {
  const FILE = 'c'.repeat(32);
  const NEW = 'e'.repeat(32);
  const ENTRY = 'b'.repeat(32);
  const linking = (): Uint8Array => {
    const doc = newDocument();
    const paragraph = new Y.XmlElement('paragraph');
    const link = new Y.XmlElement('wrenmiLink');
    link.setAttribute('kind', 'file');
    link.setAttribute('blobId', FILE);
    link.setAttribute('docId', ENTRY);
    paragraph.insert(0, [new Y.XmlText('the budget: '), link]);
    bodyFragment(doc).insert(0, [paragraph]);
    return encodeState(doc);
  };
  const linkAttr = (state: Uint8Array, name: string): unknown => {
    let found: unknown;
    const walk = (node: Y.XmlElement | Y.XmlFragment): void => {
      for (const child of node.toArray()) {
        if (!(child instanceof Y.XmlElement)) continue;
        if (child.nodeName === 'wrenmiLink') found = child.getAttribute(name);
        walk(child);
      }
    };
    walk(bodyFragment(documentFrom(state)));
    return found;
  };

  it('counts as using the file, so the file is kept while something links to it', () => {
    expect(attachmentIdsIn(linking())).toEqual([FILE]);
  });

  it('is not a place the file is shown, so a missing file is not looked for there', () => {
    expect(shownAttachmentIdsIn(linking())).toEqual([]);
  });

  it('follows the file when it is stored anew, and keeps the entry it names', () => {
    const moved = repointAttachment(linking(), FILE, NEW);
    expect(linkAttr(moved, 'blobId')).toBe(NEW);
    expect(linkAttr(moved, 'docId')).toBe(ENTRY);
  });

  it('goes with the file when the file is deleted', () => {
    expect(linkAttr(withoutAttachment(linking(), FILE), 'kind')).toBeUndefined();
  });
});

describe('what was deleted while an editor kept it for undo', () => {
  it('is in the editor’s state, and not in what is stored', () => {
    const doc = documentWithText('Third, zebra');
    const text = (bodyFragment(doc).get(0) as Y.XmlElement).get(0) as Y.XmlText;
    const undo = new Y.UndoManager(bodyFragment(doc));
    text.delete(7, 5);
    const sent = encodeState(doc);
    expect(Buffer.from(sent).includes('zebra')).toBe(true);

    const stored = withoutDeletedText(sent);
    expect(Buffer.from(stored).includes('zebra')).toBe(false);
    expect(textOf(documentFrom(stored))).toBe('Third,');
    expect(withoutDeletedText(stored)).toEqual(stored);

    undo.undo();
    expect(textOf(doc)).toBe('Third, zebra');
    expect(withoutDeletedText(new Uint8Array())).toEqual(new Uint8Array());
  });
});
