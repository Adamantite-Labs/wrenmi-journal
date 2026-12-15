import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  attachmentIdsIn,
  base64,
  jsonSink,
  bodyFragment,
  encodeState,
  hex,
  newDocument,
  utf8,
} from '@wrenmi/core';
import { MAX_NOTEBOOK_DEPTH } from '@wrenmi/db';

import { NotAnExportError, memberSource } from './import-source.js';
import {
  IMPORT_FILL_CEILING,
  ImportTooLargeError,
  commitImport,
  entryDiffers,
  importNotebookName,
  planImport,
  reviewImport,
  treeToRebuild,
  type ImportContext,
  type VaultCapacity,
} from './import.js';

function body(text: string, blobId?: string): Uint8Array {
  const doc = newDocument();
  const fragment = bodyFragment(doc);
  doc.transact(() => {
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText(text)]);
    fragment.insert(0, [paragraph]);
    if (blobId !== undefined) {
      const image = new Y.XmlElement('attachmentImage');
      image.setAttribute('blobId', blobId);
      fragment.insert(1, [image]);
    }
  });
  return encodeState(doc);
}

const SOURCE_BLOB = 'a'.repeat(32);
const IMPORTED_AT = new Date(2026, 8, 23, 14, 5).getTime();
const DOC_A = '11'.repeat(16);
const DOC_B = '22'.repeat(16);

function exportOf(options: {
  readonly entries: readonly {
    docId: string;
    title: string;
    bodyState: Uint8Array;
    attachments?: string[];
    notebookId?: string | null;
    tags?: string[];
  }[];
  readonly notebooks?: readonly { id: string; title: string; parentId: string | null }[];
  readonly attachments?: readonly { id: string; bytes: Uint8Array }[];
  readonly omitFiles?: readonly string[];
}) {
  const attachments = options.attachments ?? [];
  const journal = {
    format: 'wrenmi-export',
    version: 1,
    exportedAt: new Date(1_700_000_000_000).toISOString(),
    ...(options.notebooks === undefined ? {} : { notebooks: options.notebooks }),
    entries: options.entries.map((e) => ({
      docId: e.docId,
      title: e.title,
      text: 'flattened',
      bodyState: base64(e.bodyState),
      tags: e.tags ?? ['moved'],
      createdAt: new Date(1_600_000_000_000).toISOString(),
      updatedAt: new Date(1_650_000_000_000).toISOString(),
      trashedAt: null,
      attachments: e.attachments ?? [],
      ...(e.notebookId === undefined ? {} : { notebookId: e.notebookId }),
    })),
    attachments: attachments.map((a) => ({
      id: a.id,
      mediaType: 'image/jpeg',
      byteLength: a.bytes.length,
      path: `attachments/${a.id}.jpg`,
    })),
  };

  const members = [{ path: 'journal.json', bytes: utf8(JSON.stringify(journal)) }];
  for (const a of attachments) {
    if (options.omitFiles?.includes(a.id) === true) continue;
    members.push({ path: `attachments/${a.id}.jpg`, bytes: a.bytes });
  }
  return memberSource(members);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}

function unhexed(text: string): Uint8Array {
  return Uint8Array.from(text.match(/../gu)!, (pair) => parseInt(pair, 16));
}

interface FakeEntry {
  title: string;
  bodyState: Uint8Array;
  tags: readonly string[];
  createdAt: number;
  updatedAt: number;
  notebookId?: Uint8Array | null;
}

function vault(capacity: Partial<VaultCapacity> = {}): {
  readonly context: ImportContext;
  readonly entries: Map<string, FakeEntry>;
  readonly blobs: Map<string, Uint8Array>;
  readonly links: Map<string, Set<string>>;
  readonly notebooks: Map<string, { title: string; parentId: string | null }>;
} {
  const entries = new Map<string, FakeEntry>();
  const blobs = new Map<string, Uint8Array>();
  const links = new Map<string, Set<string>>();
  const notebooks = new Map<string, { title: string; parentId: string | null }>();
  let used = capacity.usedBytes ?? 0;

  const context = {
    entries: {
      get: (docId: Uint8Array) => {
        const found = entries.get(hex(docId));
        return found === undefined ? null : { ...found, docId };
      },
      importEntry: (input: {
        docId: Uint8Array;
        title: string;
        bodyState: Uint8Array;
        tags: readonly string[];
        createdAt: number;
        updatedAt: number;
        notebookId?: Uint8Array | null;
      }) => {
        if (entries.has(hex(input.docId))) return false;
        entries.set(hex(input.docId), {
          title: input.title,
          bodyState: input.bodyState,
          tags: input.tags,
          createdAt: input.createdAt,
          updatedAt: input.updatedAt,
          notebookId: input.notebookId ?? null,
        });
        used += input.bodyState.length + 512;
        return true;
      },
      update: (docId: Uint8Array, patch: { title?: string; bodyState?: Uint8Array; tags?: readonly string[] }) => {
        const found = entries.get(hex(docId));
        if (found === undefined) return false;
        entries.set(hex(docId), {
          ...found,
          ...(patch.title === undefined ? {} : { title: patch.title }),
          ...(patch.bodyState === undefined ? {} : { bodyState: patch.bodyState }),
          ...(patch.tags === undefined ? {} : { tags: patch.tags }),
          updatedAt: IMPORTED_AT,
        });
        return true;
      },
      setDates: (docId: Uint8Array, dates: { createdAt?: number; updatedAt?: number }) => {
        const found = entries.get(hex(docId));
        if (found === undefined) return false;
        entries.set(hex(docId), { ...found, ...dates });
        return true;
      },
      versions: () => [],
      tags: () => [...new Set([...entries.values()].flatMap((e) => e.tags))],
    },
    blobs: {
      get: (id: Uint8Array) => {
        const found = blobs.get(hex(id));
        return found === undefined ? null : { bytes: found, mediaType: 'image/jpeg' };
      },
      holds: (bytes: Uint8Array) => [...blobs.values()].some((held) => sameBytes(held, bytes)),
      put: (bytes: Uint8Array) => {
        for (const [key, held] of blobs) {
          if (sameBytes(held, bytes)) {
            return { blobId: unhexed(key), mediaType: 'image/jpeg', byteLength: bytes.length };
          }
        }
        const id = new Uint8Array(16).fill(0xbb);
        id[15] = blobs.size;
        blobs.set(hex(id), bytes);
        used += bytes.length;
        return { blobId: id, mediaType: 'image/jpeg', byteLength: bytes.length };
      },
      describe: (id: Uint8Array) =>
        blobs.has(hex(id))
          ? { blobId: id, mediaType: 'image/jpeg', byteLength: blobs.get(hex(id))!.length }
          : null,
      link: (docId: Uint8Array, id: Uint8Array) => {
        const key = hex(docId);
        const held = links.get(key) ?? new Set<string>();
        held.add(hex(id));
        links.set(key, held);
      },
      filesByTag: () => new Map<string, Uint8Array[]>([['on-a-file', []]]),
    },
    notebooks: {
      create: (input: { title: string; parentId: Uint8Array | null }) => {
        const id = new Uint8Array(16).fill(0x5e);
        id[15] = notebooks.size;
        notebooks.set(hex(id), {
          title: input.title,
          parentId: input.parentId === null ? null : hex(input.parentId),
        });
        return id;
      },
    },
    nowMs: () => IMPORTED_AT,
    capacity: (): VaultCapacity => ({
      usedBytes: used,
      regionBytes: capacity.regionBytes ?? 1_000_000,
      maxAttachmentBytes: capacity.maxAttachmentBytes ?? 500_000,
      boundBy: capacity.boundBy ?? 'wal',
    }),
  } as unknown as ImportContext;

  return { context, entries, blobs, links, notebooks };
}

describe('planImport (the dry run writes nothing)', () => {
  it('counts what it would write, and writes none of it', async () => {
    const source = exportOf({
      entries: [
        { docId: DOC_A, title: 'A day', bodyState: body('It rained.') },
        { docId: DOC_B, title: 'Another', bodyState: body('It stopped.') },
      ],
    });
    const { context, entries } = vault();

    const plan = await planImport(source, context);
    expect(plan.entriesNew).toBe(2);
    expect(plan.entriesExisting).toBe(0);
    expect(entries.size).toBe(0);
  });

  it('counts an entry already here as a skip, not as new', async () => {
    const source = exportOf({ entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x') }] });
    const { context } = vault();
    await commitImport(source, context);

    const second = await planImport(source, context);
    expect(second.entriesNew).toBe(0);
    expect(second.entriesExisting).toBe(1);
  });

  it('reports a photograph the user deleted out of the folder', async () => {
    const source = exportOf({
      entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x', SOURCE_BLOB) }],
      attachments: [{ id: SOURCE_BLOB, bytes: new Uint8Array(64).fill(9) }],
      omitFiles: [SOURCE_BLOB],
    });
    const plan = await planImport(source, vault().context);
    expect(plan.attachmentsMissing).toBe(1);
  });
});

describe('a review, and importing what was chosen from it', () => {
  const TRAVEL = '0a'.repeat(16);
  const EMPTY = '0d'.repeat(16);
  const OTHER_BLOB = 'c'.repeat(32);
  const photo = new Uint8Array(64).fill(9);
  const other = new Uint8Array(80).fill(7);
  const source = () =>
    exportOf({
      notebooks: [
        { id: TRAVEL, title: 'Travel', parentId: null },
        { id: EMPTY, title: 'Ideas', parentId: null },
      ],
      entries: [
        { docId: DOC_A, title: 'Lisbon', bodyState: body('x', SOURCE_BLOB), notebookId: TRAVEL },
        { docId: DOC_B, title: 'Porto', bodyState: body('y', OTHER_BLOB), notebookId: TRAVEL },
      ],
      attachments: [
        { id: SOURCE_BLOB, bytes: photo },
        { id: OTHER_BLOB, bytes: other },
      ],
    });
  const all = {
    entries: new Set([DOC_A, DOC_B]),
    notebooks: new Set([TRAVEL, EMPTY]),
    attachments: new Set([SOURCE_BLOB, OTHER_BLOB]),
  };

  it('lists every entry by title, every notebook and every picture, and writes nothing', async () => {
    const { context, entries, blobs } = vault();
    const review = await reviewImport(source(), context);

    expect(review.notebooks.map((n) => n.title)).toEqual(['Travel', 'Ideas']);
    expect(review.entries.map((e) => [e.title, e.notebookId, e.alreadyHere])).toEqual([
      ['Lisbon', TRAVEL, false],
      ['Porto', TRAVEL, false],
    ]);
    expect(review.attachments.map((a) => [a.id, a.state, a.entries, a.byteLength])).toEqual([
      [SOURCE_BLOB, 'new', [DOC_A], 64],
      [OTHER_BLOB, 'new', [DOC_B], 80],
    ]);
    expect(review.room.ceilingBytes).toBe(Math.floor(1_000_000 * IMPORT_FILL_CEILING));
    expect(entries.size).toBe(0);
    expect(blobs.size).toBe(0);
  });

  it('shows a picture this journal already holds as already here, whatever id the source gave it', async () => {
    const { context } = vault();
    context.blobs.put(photo, 'image/jpeg');
    const review = await reviewImport(source(), context);
    expect(review.attachments.find((a) => a.id === SOURCE_BLOB)?.state).toBe('already-here');
  });

  it('marks a picture larger than one write can take, so it is never offered', async () => {
    const { context } = vault({ maxAttachmentBytes: 70 });
    const review = await reviewImport(source(), context);
    expect(review.attachments.find((a) => a.id === OTHER_BLOB)?.state).toBe('too-large');
  });

  it('marks an entry already here, and never writes it again', async () => {
    const { context } = vault();
    await commitImport(source(), context, { ...all, entries: new Set([DOC_A]) });
    const review = await reviewImport(source(), context);
    expect(review.entries.map((e) => e.alreadyHere)).toEqual([true, false]);
  });

  it('lists the pictures of entries already here, as already here, on a re-run', async () => {
    const { context } = vault();
    await commitImport(source(), context, all);
    const review = await reviewImport(source(), context);
    expect(review.entries.every((e) => e.alreadyHere)).toBe(true);
    expect(review.attachments.map((a) => [a.id, a.state, a.entries])).toEqual([
      [SOURCE_BLOB, 'already-here', [DOC_A]],
      [OTHER_BLOB, 'already-here', [DOC_B]],
    ]);
  });

  it('writes only the entries left selected, and the pictures they still need', async () => {
    const { context, entries, blobs } = vault();
    const report = await commitImport(source(), context, {
      ...all,
      entries: new Set([DOC_A]),
    });

    expect(report.entriesWritten).toBe(1);
    expect([...entries.values()].map((e) => e.title)).toEqual(['Lisbon']);
    expect(blobs.size).toBe(1);
    const again = await reviewImport(source(), context);
    expect(again.entries.find((e) => e.id === DOC_B)?.alreadyHere).toBe(false);
  });

  it('leaves a deselected picture as a placeholder, and does not count it as a failure', async () => {
    const { context, entries, blobs } = vault();
    const report = await commitImport(source(), context, { ...all, attachments: new Set([OTHER_BLOB]) });
    expect(attachmentIdsIn(entries.get(DOC_A)!.bodyState)).toEqual([SOURCE_BLOB]);
    expect(blobs.size).toBe(1);
    expect(report.attachmentsWithoutRoom).toBe(0);
    expect(report.attachmentsMissing).toBe(0);
  });

  it('relinks a picture already here even though it had no checkbox to tick', async () => {
    const { context, entries, blobs } = vault();
    const here = context.blobs.put(photo, 'image/jpeg');
    await commitImport(source(), context, { ...all, attachments: new Set() });
    expect(attachmentIdsIn(entries.get(DOC_A)!.bodyState)).toEqual([hex(here.blobId)]);
    expect(blobs.size).toBe(1);
  });

  it('makes the notebooks chosen, an empty one included, and not the ones left out', async () => {
    const withEmpty = vault();
    await commitImport(source(), withEmpty.context, all);
    expect([...withEmpty.notebooks.values()].map((n) => n.title).sort()).toEqual(
      ['Ideas', 'Imported from Wrenmi Journal 23 Sep 2026, 14:05:00', 'Travel'],
    );

    const without = vault();
    await commitImport(source(), without.context, { ...all, notebooks: new Set() });
    expect([...without.notebooks.values()].map((n) => n.title).sort()).toEqual([
      'Imported from Wrenmi Journal 23 Sep 2026, 14:05:00',
      'Travel',
    ]);
  });

  it('makes nothing when nothing is chosen', async () => {
    const { context, notebooks, entries } = vault();
    const report = await commitImport(source(), context, {
      entries: new Set(),
      notebooks: new Set(),
      attachments: new Set(),
    });
    expect(report.notebookTitle).toBeNull();
    expect(notebooks.size).toBe(0);
    expect(entries.size).toBe(0);
  });

  it('refuses a selection that does not fit, whole, and writes nothing', async () => {
    const heavy = exportOf({
      notebooks: [{ id: TRAVEL, title: 'Travel', parentId: null }],
      entries: [
        { docId: DOC_A, title: 'Lisbon', bodyState: body('x', SOURCE_BLOB), notebookId: TRAVEL },
        { docId: DOC_B, title: 'Porto', bodyState: body('y', OTHER_BLOB), notebookId: TRAVEL },
      ],
      attachments: [
        { id: SOURCE_BLOB, bytes: new Uint8Array(3_000).fill(1) },
        { id: OTHER_BLOB, bytes: new Uint8Array(3_000).fill(2) },
      ],
    });
    const { context, entries, blobs, notebooks } = vault({ regionBytes: 10_000 });
    await expect(commitImport(heavy, context, all)).rejects.toBeInstanceOf(ImportTooLargeError);
    expect(entries.size).toBe(0);
    expect(blobs.size).toBe(0);
    expect(notebooks.size).toBe(0);
  });
});

describe('the tags an import would add', () => {
  const source = () =>
    exportOf({
      entries: [
        { docId: DOC_A, title: 'Palette', bodyState: body('x'), tags: ['2a2320', 'Design', 'on-a-file', '0e1a14'] },
        { docId: DOC_B, title: 'Notes', bodyState: body('y'), tags: ['design', 'Kept', '2024', 'decade'] },
      ],
    });

  it('lists only the tags this journal has nowhere, counted, with colour codes and numbers marked', async () => {
    const { context, entries } = vault();
    entries.set('33'.repeat(16), { title: 'here', bodyState: body('z'), tags: ['kept'], createdAt: 0, updatedAt: 0 });
    const review = await reviewImport(source(), context);
    expect(review.tags).toEqual([
      { name: 'Design', entries: 2, noise: false },
      { name: '0e1a14', entries: 1, noise: true },
      { name: '2024', entries: 1, noise: true },
      { name: '2a2320', entries: 1, noise: true },
      { name: 'decade', entries: 1, noise: false },
    ]);
  });

  it('leaves the tags left out off every entry, case ignored, and still brings the entries', async () => {
    const { context, entries } = vault();
    await commitImport(source(), context, {
      entries: new Set([DOC_A, DOC_B]),
      notebooks: new Set(),
      attachments: new Set(),
      leaveOutTags: new Set(['2A2320', '0e1a14', '2024', 'DESIGN']),
    });
    expect(entries.get(DOC_A)?.tags).toEqual(['on-a-file']);
    expect(entries.get(DOC_B)?.tags).toEqual(['Kept', 'decade']);
  });
});

describe('an entry here whose copy in the file says something else', () => {
  const TRAVEL = '0a'.repeat(16);
  const file = (title: string) =>
    exportOf({
      notebooks: [{ id: TRAVEL, title: 'Travel', parentId: null }],
      entries: [{ docId: DOC_A, title, bodyState: body('It rained.'), notebookId: TRAVEL }],
    });
  const none = { entries: new Set<string>(), notebooks: new Set<string>(), attachments: new Set<string>() };

  async function imported() {
    const made = vault();
    await commitImport(file('Saw the new neighbour'), made.context);
    return made;
  }

  it('reads the same writing as the same, whatever the body bytes', () => {
    const a = { title: 'x', bodyState: body('It rained.'), tags: ['a', 'b'] };
    expect(entryDiffers(a, { ...a, bodyState: body('It rained.'), tags: ['b', 'a'] })).toBe(false);
    expect(entryDiffers(a, { ...a, title: 'y' })).toBe(true);
    expect(entryDiffers(a, { ...a, bodyState: body('It rained again.') })).toBe(true);
    expect(entryDiffers(a, { ...a, tags: ['a'] })).toBe(true);
    expect(entryDiffers(a, { ...a, bodyState: body('It rained.', SOURCE_BLOB) })).toBe(true);
  });

  it('marks it changed, not already here, and says what this journal calls it', async () => {
    const { context } = await imported();
    const review = await reviewImport(file('Saw the new neighbour again'), context);
    expect(review.entries[0]).toMatchObject({
      alreadyHere: false,
      changed: true,
      hereTitle: 'Saw the new neighbour',
    });

    const same = await reviewImport(file('Saw the new neighbour'), context);
    expect(same.entries[0]).toMatchObject({ alreadyHere: true, changed: false, hereTitle: null });
  });

  it('keeps this journal\'s version unless told otherwise', async () => {
    const { context, entries, notebooks } = await imported();
    const before = notebooks.size;
    const report = await commitImport(file('Saw the new neighbour again'), context, none);
    expect(entries.get(DOC_A)?.title).toBe('Saw the new neighbour');
    expect(report.entriesReplaced + report.entriesCopied).toBe(0);
    expect(notebooks.size).toBe(before);
  });

  it('replaces it with the file\'s version, in place, with the file\'s dates', async () => {
    const { context, entries, notebooks } = await imported();
    const where = entries.get(DOC_A)!.notebookId;
    entries.set(DOC_A, { ...entries.get(DOC_A)!, createdAt: 5, updatedAt: 5 });
    const before = notebooks.size;

    const report = await commitImport(file('Saw the new neighbour again'), context, {
      ...none,
      replace: new Set([DOC_A]),
    });

    expect(report.entriesReplaced).toBe(1);
    const now = entries.get(DOC_A)!;
    expect(now.title).toBe('Saw the new neighbour again');
    expect(now.notebookId).toEqual(where);
    expect(now.createdAt).toBe(1_600_000_000_000);
    expect(now.updatedAt).toBe(1_650_000_000_000);
    expect(notebooks.size).toBe(before);
    const again = await reviewImport(file('Saw the new neighbour again'), context);
    expect(again.entries[0]?.alreadyHere).toBe(true);
  });

  it('brings the file\'s version in beside it, under a new id, in the import\'s notebooks', async () => {
    const { context, entries, notebooks } = await imported();
    const report = await commitImport(file('Saw the new neighbour again'), context, {
      ...none,
      copy: new Set([DOC_A]),
    });

    expect(report.entriesCopied).toBe(1);
    expect(entries.get(DOC_A)?.title).toBe('Saw the new neighbour');
    const [copyId, copy] = [...entries].find(([id]) => id !== DOC_A)!;
    expect(copyId).not.toBe(DOC_A);
    expect(copyId).toMatch(/^[0-9a-f]{32}$/u);
    expect(copy.title).toBe('Saw the new neighbour again');
    const home = notebooks.get(hex(copy.notebookId!))!;
    expect(home.title).toBe('Travel');
    expect(notebooks.get(home.parentId!)?.title).toBe('Imported from Wrenmi Journal 23 Sep 2026, 14:05:00');
  });

  it('never rewrites an entry that does not differ, whatever the request says', async () => {
    const { context, entries } = await imported();
    const report = await commitImport(file('Saw the new neighbour'), context, {
      ...none,
      replace: new Set([DOC_A]),
      copy: new Set([DOC_A]),
    });
    expect(report.entriesReplaced + report.entriesCopied).toBe(0);
    expect(entries.size).toBe(1);
  });

  it('brings the pictures a replaced entry shows, and relinks them', async () => {
    const { context, entries, blobs } = await imported();
    const withPhoto = exportOf({
      notebooks: [{ id: TRAVEL, title: 'Travel', parentId: null }],
      entries: [{ docId: DOC_A, title: 'Now with a photo', bodyState: body('x', SOURCE_BLOB), notebookId: TRAVEL }],
      attachments: [{ id: SOURCE_BLOB, bytes: new Uint8Array(64).fill(9) }],
    });
    const review = await reviewImport(withPhoto, context);
    expect(review.attachments.map((a) => [a.id, a.entries])).toEqual([[SOURCE_BLOB, [DOC_A]]]);

    await commitImport(withPhoto, context, {
      ...none,
      attachments: new Set([SOURCE_BLOB]),
      replace: new Set([DOC_A]),
    });
    expect(blobs.size).toBe(1);
    expect(attachmentIdsIn(entries.get(DOC_A)!.bodyState)).toEqual([...blobs.keys()]);
  });
});

describe('commitImport', () => {
  it('preserves the doc id and the dates, because a journal is its dates', async () => {
    const source = exportOf({ entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x') }] });
    const { context, entries } = vault();

    await commitImport(source, context);
    const written = entries.get(DOC_A);
    expect(written).toBeDefined();
    expect(written?.createdAt).toBe(1_600_000_000_000);
  });

  it('puts every imported entry in a new notebook named for when it ran', async () => {
    const source = exportOf({
      entries: [
        { docId: DOC_A, title: 'A day', bodyState: body('x') },
        { docId: DOC_B, title: 'Another', bodyState: body('y') },
      ],
    });
    const { context, entries, notebooks } = vault();

    const report = await commitImport(source, context);
    expect(report.notebookTitle).toBe('Imported from Wrenmi Journal 23 Sep 2026, 14:05:00');
    expect(report.notebooksCreated).toBe(0);
    expect([...notebooks.values()]).toEqual([{ title: 'Imported from Wrenmi Journal 23 Sep 2026, 14:05:00', parentId: null }]);
    const [dated] = [...notebooks.keys()];
    expect(hex(entries.get(DOC_A)!.notebookId!)).toBe(dated);
    expect(hex(entries.get(DOC_B)!.notebookId!)).toBe(dated);
  });

  it('makes no notebook when a run adds no entry', async () => {
    const source = exportOf({ entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x') }] });
    const { context, notebooks } = vault();
    await commitImport(source, context);
    expect(notebooks.size).toBe(1);

    const again = await commitImport(source, context);
    expect(again.notebookTitle).toBeNull();
    expect(notebooks.size).toBe(1);
    expect((await planImport(source, context)).notebooksNew).toBe(0);
  });

  it('relinks a photograph, because the same bytes get a different id here', async () => {
    const source = exportOf({
      entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x', SOURCE_BLOB) }],
      attachments: [{ id: SOURCE_BLOB, bytes: new Uint8Array(64).fill(9) }],
    });
    const { context, entries, blobs, links } = vault();

    const report = await commitImport(source, context);
    expect(report.attachmentsWritten).toBe(1);

    const stored = [...blobs.keys()][0]!;
    const written = entries.get(DOC_A)!;
    expect(attachmentIdsIn(written.bodyState)).toEqual([stored]);
    expect(attachmentIdsIn(written.bodyState)).not.toContain(SOURCE_BLOB);

    expect(links.get(DOC_A), 'the imported entry references nothing').toEqual(
      new Set([stored]),
    );
  });

  it('is idempotent: running it twice writes the entry once', async () => {
    const source = exportOf({ entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x') }] });
    const { context, entries } = vault();

    const first = await commitImport(source, context);
    const second = await commitImport(source, context);

    expect(first.entriesWritten).toBe(1);
    expect(second.entriesWritten).toBe(0);
    expect(second.entriesSkipped).toBe(1);
    expect(entries.size).toBe(1);
  });

  it('keeps an entry whose photograph is missing, with the reference intact', async () => {
    const source = exportOf({
      entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x', SOURCE_BLOB) }],
      attachments: [{ id: SOURCE_BLOB, bytes: new Uint8Array(64).fill(9) }],
      omitFiles: [SOURCE_BLOB],
    });
    const { context, entries, links } = vault();

    const report = await commitImport(source, context);
    expect(report.entriesWritten).toBe(1);
    expect(report.attachmentsMissing).toBe(1);
    expect(attachmentIdsIn(entries.get(DOC_A)!.bodyState)).toEqual([SOURCE_BLOB]);

    expect(links.get(DOC_A) ?? new Set()).toEqual(new Set());
  });
});

describe('when the room runs out', () => {
  it('imports every entry and as many photographs as fit', async () => {
    const attachments = Array.from({ length: 10 }, (_u, i) => ({
      id: `${String(i).padStart(2, '0')}${'a'.repeat(30)}`,
      bytes: new Uint8Array(60_000).fill(i + 1),
    }));
    const source = exportOf({
      entries: attachments.map((a, i) => ({
        docId: `${String(i).padStart(2, '0')}${'1'.repeat(30)}`,
        title: `Entry ${String(i)}`,
        bodyState: body('text', a.id),
      })),
      attachments,
    });
    const { context, entries } = vault({ regionBytes: 500_000, maxAttachmentBytes: 200_000 });

    const report = await commitImport(source, context);

    expect(report.entriesWritten).toBe(10);
    expect(report.attachmentsWritten).toBeGreaterThan(0);
    expect(report.attachmentsWithoutRoom).toBeGreaterThan(0);
    expect(report.attachmentsWritten + report.attachmentsWithoutRoom).toBe(10);
    expect(entries.size).toBe(10);
    expect(report.fillAfter).toBeLessThanOrEqual(IMPORT_FILL_CEILING);
  });

  it('a re-run after making room fills in what it could not take', async () => {
    const attachments = Array.from({ length: 6 }, (_u, i) => ({
      id: `${String(i).padStart(2, '0')}${'a'.repeat(30)}`,
      bytes: new Uint8Array(60_000).fill(i + 1),
    }));
    const source = exportOf({
      entries: attachments.map((a, i) => ({
        docId: `${String(i).padStart(2, '0')}${'1'.repeat(30)}`,
        title: `Entry ${String(i)}`,
        bodyState: body('text', a.id),
      })),
      attachments,
    });

    const cramped = vault({ regionBytes: 260_000, maxAttachmentBytes: 200_000 });
    const first = await commitImport(source, cramped.context);
    expect(first.attachmentsWithoutRoom).toBeGreaterThan(0);
    const beforeRerun = cramped.blobs.size;

    const roomy = { ...cramped.context, capacity: () => ({
      usedBytes: 0,
      regionBytes: 10_000_000,
      maxAttachmentBytes: 5_000_000,
      boundBy: 'wal' as const,
    }) };
    const second = await commitImport(source, roomy);

    expect(second.entriesWritten).toBe(0);
    expect(second.entriesSkipped).toBe(6);
    expect(second.attachmentsWritten).toBeGreaterThan(0);
    expect(cramped.blobs.size).toBeGreaterThan(beforeRerun);

    const linkedIds = new Set([...cramped.links.values()].flatMap((set) => [...set]));
    expect(linkedIds.size, 'photographs landed that no entry references').toBe(
      cramped.blobs.size,
    );
  });

  it('refuses outright when the entries alone do not fit, and writes nothing', async () => {
    const source = exportOf({
      entries: Array.from({ length: 20 }, (_u, i) => ({
        docId: `${String(i).padStart(2, '0')}${'1'.repeat(30)}`,
        title: `Entry ${String(i)}`,
        bodyState: body('a lot of text '.repeat(200)),
      })),
    });
    const { context, entries } = vault({ regionBytes: 20_000, maxAttachmentBytes: 1000 });

    await expect(commitImport(source, context)).rejects.toBeInstanceOf(ImportTooLargeError);
    expect(entries.size).toBe(0);
  });

  it('says when an import is what costs the vault its key rotation', async () => {
    const big = new Uint8Array(90_000).fill(3);
    const source = exportOf({
      entries: [{ docId: DOC_A, title: 'A day', bodyState: body('x', SOURCE_BLOB) }],
      attachments: [{ id: SOURCE_BLOB, bytes: big }],
    });
    const { context } = vault({ regionBytes: 200_000, maxAttachmentBytes: 150_000 });
    const report = await commitImport(source, context);
    expect(report.losesRotation).toBe(true);
  });
});

describe('the tree an import rebuilds', () => {
  const TRAVEL = '0a'.repeat(16);
  const EUROPE = '0b'.repeat(16);
  const Y2025 = '0c'.repeat(16);
  const EMPTY = '0d'.repeat(16);
  const DOC_C = '33'.repeat(16);
  const DOC_D = '44'.repeat(16);
  const TREE = [
    { id: TRAVEL, title: 'Travel', parentId: null },
    { id: EUROPE, title: 'Europe', parentId: TRAVEL },
    { id: Y2025, title: '2025', parentId: EUROPE },
    { id: EMPTY, title: 'Ideas', parentId: null },
  ];

  function drawn(
    made: ReadonlyMap<string, { title: string; parentId: string | null }>,
    entries: ReadonlyMap<string, { title: string; notebookId?: Uint8Array | null }>,
  ): Record<string, string[]> {
    const path = (id: string): string => {
      const at = made.get(id)!;
      return at.parentId === null ? at.title : `${path(at.parentId)} › ${at.title}`;
    };
    const out: Record<string, string[]> = {};
    for (const id of made.keys()) out[path(id)] = [];
    for (const entry of entries.values()) out[path(hex(entry.notebookId!))]!.push(entry.title);
    return out;
  }

  it('rebuilds the source tree inside the dated notebook, empty notebooks included', async () => {
    const source = exportOf({
      notebooks: TREE,
      entries: [
        { docId: DOC_A, title: 'Lisbon', bodyState: body('a'), notebookId: EUROPE },
        { docId: DOC_B, title: 'Porto', bodyState: body('b'), notebookId: Y2025 },
        { docId: DOC_C, title: 'Loose', bodyState: body('c'), notebookId: null },
        { docId: DOC_D, title: 'Stray', bodyState: body('d'), notebookId: 'ff'.repeat(16) },
      ],
    });
    const { context, entries, notebooks } = vault();

    const plan = await planImport(source, context);
    expect(plan.notebooksNew).toBe(4);
    expect(plan.notebooksFlattened).toBe(0);

    const report = await commitImport(source, context);
    expect(report.notebooksCreated).toBe(4);
    const top = 'Imported from Wrenmi Journal 23 Sep 2026, 14:05:00';
    expect(drawn(notebooks, entries)).toEqual({
      [top]: ['Loose', 'Stray'],
      [`${top} › Travel`]: [],
      [`${top} › Travel › Europe`]: ['Lisbon'],
      [`${top} › Travel › Europe › 2025`]: ['Porto'],
      [`${top} › Ideas`]: [],
    });
  });

  it('folds what is past the tenth level into its parent’s name', async () => {
    const id = (level: number) => level.toString(16).padStart(2, '0').repeat(16);
    const deep = Array.from({ length: 11 }, (_, at) => ({
      id: id(at + 1),
      title: `L${String(at + 1)}`,
      parentId: at === 0 ? null : id(at),
    }));
    const source = exportOf({
      notebooks: deep,
      entries: [
        { docId: DOC_A, title: 'Ninth', bodyState: body('a'), notebookId: id(9) },
        { docId: DOC_B, title: 'Tenth', bodyState: body('b'), notebookId: id(10) },
        { docId: DOC_C, title: 'Eleventh', bodyState: body('c'), notebookId: id(11) },
      ],
    });
    const { context, entries, notebooks } = vault();

    const plan = await planImport(source, context);
    expect(plan.notebooksFlattened).toBe(2);
    await commitImport(source, context);

    const top = 'Imported from Wrenmi Journal 23 Sep 2026, 14:05:00';
    const above = [top, 'L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8'].join(' › ');
    const got = drawn(notebooks, entries);
    expect(got[`${above} › L9`]).toEqual(['Ninth']);
    expect(got[`${above} › L9 / L10`]).toEqual(['Tenth']);
    expect(got[`${above} › L9 / L10 / L11`]).toEqual(['Eleventh']);
    expect(Math.max(...Object.keys(got).map((path) => path.split(' › ').length))).toBe(MAX_NOTEBOOK_DEPTH);
  });

  it('on a later run, makes only the notebooks the new entries need', async () => {
    const first = exportOf({
      notebooks: TREE,
      entries: [{ docId: DOC_A, title: 'Lisbon', bodyState: body('a'), notebookId: EUROPE }],
    });
    const { context, entries, notebooks } = vault();
    await commitImport(first, context);
    const before = notebooks.size;

    const second = exportOf({
      notebooks: TREE,
      entries: [
        { docId: DOC_A, title: 'Lisbon', bodyState: body('a'), notebookId: EUROPE },
        { docId: DOC_B, title: 'Porto', bodyState: body('b'), notebookId: Y2025 },
      ],
    });
    const report = await commitImport(second, context);
    expect(report.entriesWritten).toBe(1);
    expect(notebooks.size - before).toBe(4);
    expect(report.notebooksCreated).toBe(3);
    expect(Object.keys(drawn(notebooks, entries)).filter((p) => p.endsWith('Ideas'))).toHaveLength(1);
  });

  it('survives a file that is not a tree: a missing parent and a cycle', () => {
    const rebuilt = treeToRebuild(
      [
        { id: TRAVEL, title: 'Orphan', parentId: 'ee'.repeat(16) },
        { id: EUROPE, title: 'Loop A', parentId: Y2025 },
        { id: Y2025, title: 'Loop B', parentId: EUROPE },
      ],
      'all',
    );
    expect(rebuilt).toHaveLength(3);
    const made = new Set<string>();
    for (const notebook of rebuilt) {
      if (notebook.parentSourceId !== null) expect(made.has(notebook.parentSourceId)).toBe(true);
      made.add(notebook.sourceId);
    }
    expect(rebuilt.find((n) => n.sourceId === TRAVEL)?.parentSourceId).toBeNull();
  });

  it('names the notebook as a person reads a date, in local time', () => {
    expect(importNotebookName(new Date(2026, 0, 5, 9, 3).getTime())).toBe('Imported 5 Jan 2026, 09:03:00');
    expect(importNotebookName(new Date(2026, 0, 5, 9, 3, 7).getTime())).toBe('Imported 5 Jan 2026, 09:03:07');
    expect(importNotebookName(IMPORTED_AT)).toBe('Imported 23 Sep 2026, 14:05:00');
    expect(importNotebookName(IMPORTED_AT, 'joplin')).toBe('Imported from Joplin 23 Sep 2026, 14:05:00');
    expect(importNotebookName(IMPORTED_AT, 'dayone')).toBe('Imported from Day One 23 Sep 2026, 14:05:00');
  });
});

describe('reading the tree out of an export', () => {
  const file = (journal: unknown) =>
    memberSource([{ path: 'journal.json', bytes: utf8(JSON.stringify(journal)) }]);
  const base = {
    format: 'wrenmi-export',
    version: 1,
    entries: [
      {
        docId: DOC_A,
        title: 'A day',
        text: 'x',
        bodyState: base64(body('x')),
        tags: [],
        createdAt: new Date(1).toISOString(),
        updatedAt: new Date(1).toISOString(),
        trashedAt: null,
        attachments: [],
      },
    ],
  };

  it('reads an export from before the tree as one with no notebooks', () => {
    const source = file(base);
    expect(source.journal.notebooks).toEqual([]);
    expect(source.journal.entries[0]?.notebookId).toBeNull();
  });

  it('round-trips what the JSON sink writes', () => {
    const TRAVEL = new Uint8Array(16).fill(1);
    const [written] = jsonSink({
      entries: [
        {
          docId: new Uint8Array(16).fill(0x11),
          title: 'A day',
          text: 'x',
          bodyState: body('x'),
          tags: [],
          createdAt: 1,
          updatedAt: 1,
          deletedAt: null,
          attachments: [],
          notebookId: TRAVEL,
        },
      ],
      notebooks: [{ docId: TRAVEL, title: 'Travel', parentId: null }],
      attachments: [],
      exportedAt: 1,
    });
    const source = memberSource([written!]);
    expect(source.journal.notebooks).toEqual([{ id: '01'.repeat(16), title: 'Travel', parentId: null }]);
    expect(source.journal.entries[0]?.notebookId).toBe('01'.repeat(16));
  });

  it('refuses a notebook it could not write, rather than repairing it', () => {
    for (const notebooks of [
      'not a list',
      [{ id: '01'.repeat(16), title: '', parentId: null }],
      [{ id: '01'.repeat(16), title: 'x'.repeat(1025), parentId: null }],
      [{ id: 'not hex', title: 'Travel', parentId: null }],
      [{ title: 'Travel', parentId: null }],
      [{ id: '01', title: 'Travel', parentId: null }],
      [
        { id: '01'.repeat(16), title: 'Travel', parentId: null },
        { id: '01'.repeat(16), title: 'Europe', parentId: null },
      ],
    ]) {
      expect(() => file({ ...base, notebooks })).toThrow(NotAnExportError);
    }
  });

  it('refuses an entry id no vault would mint, so a match on it means an import', () => {
    for (const docId of ['01', '02'.repeat(8), '0'.repeat(33), 'AB'.repeat(16), 'zz'.repeat(16)]) {
      expect(() => file({ ...base, entries: [{ ...base.entries[0], docId }] })).toThrow(NotAnExportError);
    }
    expect(() =>
      file({ ...base, entries: [{ ...base.entries[0], notebookId: '01' }] }),
    ).toThrow(NotAnExportError);
  });

  it('refuses a file that names one entry twice, rather than importing one of them', () => {
    const twice = { ...base, entries: [base.entries[0], { ...base.entries[0], title: 'Another day' }] };
    expect(() => file(twice)).toThrow(/two entries share the id/);
  });
});
