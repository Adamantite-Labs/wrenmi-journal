import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { fromUtf8 } from '../crypto/bytes.js';
import {
  attachmentIdsIn,
  bodyFragment,
  documentFrom,
  encodeState,
  newDocument,
  withFieldValues,
  textOf,
} from '../crdt/document.js';

import * as markdown from '../markdown/index.js';

import { assertSafePath, readBundle, writeBundle } from './bundle.js';
import {
  entryFileName,
  fromBase64,
  hex,
  safeTitleSegment,
  type ExportEntry,
  type ExportPayload,
} from './model.js';
import { attachmentPath, jsonSink, markdownSink } from './sinks.js';

function docId(fill: number): Uint8Array {
  return new Uint8Array(16).fill(fill);
}

function entry(over: Partial<ExportEntry> = {}): ExportEntry {
  return {
    docId: docId(0xab),
    title: 'A day',
    text: 'It rained.',
    bodyState: new Uint8Array([1, 2, 3, 4]),
    tags: ['weather'],
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_100_000,
    deletedAt: null,
    attachments: [],
    notebookId: null,
    ...over,
  };
}

function payload(over: Partial<ExportPayload> = {}): ExportPayload {
  return {
    entries: [entry()],
    notebooks: [],
    attachments: [],
    exportedAt: 1_700_000_200_000,
    ...over,
  };
}

describe('a title cannot become a path', () => {
  it('strips traversal out of a title', () => {
    expect(safeTitleSegment('../../../.bashrc')).not.toContain('..');
    expect(safeTitleSegment('../../../.bashrc')).not.toContain('/');
  });

  it('produces a filename with no separator, whatever the title', () => {
    for (const title of ['../../etc/passwd', 'a/b\\c', '....//....//x', '\u0000nul']) {
      const name = entryFileName(entry({ title }), 'md');
      expect(name).not.toContain('/');
      expect(name).not.toContain('\\');
      expect(name).not.toContain('\0');
      expect(() => assertSafePath(`entries/${name}`)).not.toThrow();
    }
  });

  it('never leaves a name the filesystem treats specially', () => {
    expect(entryFileName(entry({ title: 'CON' }), 'md')).toMatch(/^_CON-/);
    expect(entryFileName(entry({ title: 'trailing dot.' }), 'md')).not.toContain('.-');
  });

  it('keeps the doc id, so two entries with one title cannot collide', () => {
    const a = entryFileName(entry({ title: 'Same', docId: docId(1) }), 'md');
    const b = entryFileName(entry({ title: 'Same', docId: docId(2) }), 'md');
    expect(a).not.toBe(b);
  });

  it('falls back to the doc id when a title sanitises to nothing', () => {
    expect(entryFileName(entry({ title: '///???' }), 'md')).toBe(`${'ab'.repeat(16)}.md`);
  });
});

describe('the markdown sink', () => {
  it('writes one file per entry, under entries/', () => {
    const files = markdownSink(payload());
    expect(files).toHaveLength(1);
    expect(files[0]?.path.startsWith('entries/')).toBe(true);
  });

  it('cannot have its front matter forged by a title', () => {
    const files = markdownSink(payload({ entries: [entry({ title: 'x"\ntags: ["forged"]' })] }));
    const text = fromUtf8(files[0]!.bytes);
    expect(text).toContain('tags: ["weather"]');
    expect(text).not.toContain('tags: ["forged"]');
  });

  it('marks a trashed entry rather than dropping it', () => {
    const files = markdownSink(payload({ entries: [entry({ deletedAt: 1_700_000_300_000 })] }));
    expect(fromUtf8(files[0]!.bytes)).toContain('trashed: ');
  });

  it('never holds attachment bytes — it only names them', () => {
    const files = markdownSink(
      payload({ attachments: [{ id: docId(7), mediaType: 'image/jpeg', byteLength: 4 }] }),
    );
    expect(files.every((f) => f.path.startsWith('entries/'))).toBe(true);
  });

  it('references an attachment at the path the writer will use', () => {
    const info = { id: docId(7), mediaType: 'image/jpeg', byteLength: 4 };
    const files = markdownSink(
      payload({ entries: [entry({ attachments: [docId(7)] })], attachments: [info] }),
    );
    expect(fromUtf8(files[0]!.bytes)).toContain(attachmentPath(info));
  });
});

describe('the markdown sink writes the body through the converter', () => {
  const body = (md: string): Uint8Array => markdown.markdownToState(md).state;
  const photo = { id: docId(7), mediaType: 'image/jpeg', byteLength: 4 };
  const blob = hex(photo.id);

  it('keeps formatting instead of flattening it', () => {
    const files = markdownSink(payload({ entries: [entry({ bodyState: body('# Rain\n\nIt **poured**.\n\n- umbrella\n- boots\n') })] }));
    expect(fromUtf8(files[0]!.bytes)).toContain('\n\n# Rain\n\nIt **poured**.\n\n- umbrella\n- boots\n');
  });

  it('puts each picture where it sat, as a link to its file', () => {
    const files = markdownSink(
      payload({
        entries: [entry({ bodyState: body(`Before ![the car|240](wrenmi:${blob}) after\n`), attachments: [photo.id] })],
        attachments: [photo],
      }),
    );
    expect(fromUtf8(files[0]!.bytes)).toContain(`Before ![the car|240](../${attachmentPath(photo)}) after`);
  });

  it('writes a renamed file by its new name', () => {
    const file = { id: docId(8), mediaType: 'text/plain', byteLength: 5, name: 'New name.txt' };
    const files = markdownSink(
      payload({
        entries: [entry({ bodyState: body(`See ![Old name.txt](wrenmi:file/${hex(file.id)})\n`), attachments: [file.id] })],
        attachments: [file],
      }),
    );
    expect(fromUtf8(files[0]!.bytes)).toContain(`![New name.txt](../${attachmentPath(file)})`);
  });

  it('writes a link to an entry by its title', () => {
    const target = entry({ docId: docId(0x11), title: 'Trip to Rome', bodyState: body('Ciao.\n') });
    const linking = entry({ bodyState: body(`See <wrenmi:entry/${hex(docId(0x11))}>.\n`) });
    const files = markdownSink(payload({ entries: [linking, target] }));
    expect(fromUtf8(files[0]!.bytes)).toContain('See [[Trip to Rome]].');
  });

  it('keeps the id when the title cannot be a wiki link', () => {
    const target = entry({ docId: docId(0x11), title: 'a | b', bodyState: body('x\n') });
    const linking = entry({ bodyState: body(`See <wrenmi:entry/${hex(docId(0x11))}>.\n`) });
    const files = markdownSink(payload({ entries: [linking, target] }));
    expect(fromUtf8(files[0]!.bytes)).toContain(`See <wrenmi:entry/${hex(docId(0x11))}>.`);
  });

  it('writes a kept-as-written block byte for byte', () => {
    const kept = '<div class="x">clipped</div>';
    const files = markdownSink(payload({ entries: [entry({ bodyState: body(`${kept}\n`) })] }));
    expect(fromUtf8(files[0]!.bytes)).toContain(`\n\n${kept}\n`);
  });

  it('falls back to the words when a body is not a document', () => {
    const files = markdownSink(payload({ entries: [entry({ bodyState: new Uint8Array([1, 2, 3, 4]), text: 'It rained.' })] }));
    expect(fromUtf8(files[0]!.bytes)).toContain('\n\nIt rained.\n');
  });

  it('is read back by the converter as the body it came from', () => {
    const source = '## A day\n\n> [!note] Weather\n> Rain.\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n- [x] walked\n';
    const files = markdownSink(payload({ entries: [entry({ bodyState: body(source) })] }));
    const written = fromUtf8(files[0]!.bytes);
    const parsed = markdown.parseMarkdown(written);
    expect(markdown.serializeMarkdown(parsed.doc)).toBe(source);
    expect(parsed.frontMatter?.fields.get('title')).toBe('A day');
  });
});

describe('attachment paths', () => {
  it('use the extension for a media type this application stores', () => {
    expect(attachmentPath({ id: docId(7), mediaType: 'image/jpeg', byteLength: 1 })).toMatch(/\.jpg$/);
  });

  it('give an unknown media type an inert extension', () => {
    expect(
      attachmentPath({ id: docId(7), mediaType: 'text/html; charset=x', byteLength: 1 }),
    ).toMatch(/\.bin$/);
  });

  it('stay inside the export root', () => {
    expect(() =>
      assertSafePath(attachmentPath({ id: docId(7), mediaType: 'image/png', byteLength: 1 })),
    ).not.toThrow();
  });
});

describe('the json sink', () => {
  it('round-trips every entry field', () => {
    const files = jsonSink(payload({ entries: [entry({ tags: ['a', 'b'] })] }));
    const doc = JSON.parse(fromUtf8(files[0]!.bytes)) as {
      entries: { title: string; tags: string[]; trashedAt: string | null }[];
    };
    expect(doc.entries[0]?.title).toBe('A day');
    expect(doc.entries[0]?.tags).toEqual(['a', 'b']);
    expect(doc.entries[0]?.trashedAt).toBeNull();
  });

  it('indexes attachments by the path the writer will use', () => {
    const info = { id: docId(7), mediaType: 'image/png', byteLength: 2 };
    const files = jsonSink(payload({ attachments: [info] }));
    const doc = JSON.parse(fromUtf8(files[0]!.bytes)) as {
      attachments: { path: string; byteLength: number }[];
    };
    expect(doc.attachments[0]?.path).toBe(attachmentPath(info));
    expect(doc.attachments[0]?.byteLength).toBe(2);
  });

  it('is one document, with no attachment bytes in it', () => {
    const files = jsonSink(
      payload({ attachments: [{ id: docId(7), mediaType: 'image/png', byteLength: 2 }] }),
    );
    expect(files).toHaveLength(1);
    expect(files[0]?.path).toBe('journal.json');
  });
});

describe('the notebook tree', () => {
  const TRAVEL = docId(0x01);
  const EUROPE = docId(0x02);
  const tree = {
    notebooks: [
      { docId: TRAVEL, title: 'Travel', parentId: null },
      { docId: EUROPE, title: 'Europe', parentId: TRAVEL },
    ],
  };

  it('is carried by the JSON sink, and each entry says which notebook it sat in', () => {
    const files = jsonSink(payload({ ...tree, entries: [entry({ notebookId: EUROPE })] }));
    const doc = JSON.parse(fromUtf8(files[0]!.bytes)) as {
      version: number;
      notebooks: { id: string; title: string; parentId: string | null }[];
      entries: { notebookId: string | null }[];
    };
    expect(doc.version).toBe(1);
    expect(doc.notebooks).toEqual([
      { id: '01'.repeat(16), title: 'Travel', parentId: null },
      { id: '02'.repeat(16), title: 'Europe', parentId: '01'.repeat(16) },
    ]);
    expect(doc.entries[0]?.notebookId).toBe('02'.repeat(16));
  });

  it('is written into Markdown as a path, since Markdown has no tree', () => {
    const files = markdownSink(payload({ ...tree, entries: [entry({ notebookId: EUROPE })] }));
    expect(fromUtf8(files[0]!.bytes)).toContain('notebook: "Travel / Europe"');
  });

  it('leaves the notebook line out when an entry has none the export lists', () => {
    const files = markdownSink(payload({ ...tree, entries: [entry({ notebookId: docId(0x99) })] }));
    expect(fromUtf8(files[0]!.bytes)).not.toContain('notebook:');
  });

  it('cannot have its front matter forged by a notebook name', () => {
    const forged = { notebooks: [{ docId: TRAVEL, title: 'x"\ntags: ["forged"]', parentId: null }] };
    const files = markdownSink(payload({ ...forged, entries: [entry({ notebookId: TRAVEL })] }));
    expect(fromUtf8(files[0]!.bytes)).not.toContain('tags: ["forged"]');
  });
});

describe('the bundle', () => {
  const files = [
    { path: 'entries/a.md', bytes: new Uint8Array([1, 2, 3]) },
    { path: 'attachments/b.jpg', bytes: new Uint8Array(0) },
  ];

  it('round-trips', () => {
    expect(readBundle(writeBundle(files))).toEqual(files);
  });

  it('rejects a payload that is not one', () => {
    expect(() => readBundle(new Uint8Array(20))).toThrow(/not an export bundle/);
  });

  it('rejects a truncated bundle rather than returning what survived', () => {
    const whole = writeBundle(files);
    expect(() => readBundle(whole.subarray(0, whole.length - 2))).toThrow(/ends inside/);
  });

  it('refuses to write a path that escapes the root', () => {
    expect(() => writeBundle([{ path: '../escape', bytes: new Uint8Array(1) }])).toThrow(/escapes/);
  });

  it('refuses to read a path that escapes the root', () => {
    for (const path of ['../x', 'a/../../x', '/etc/passwd', 'C:/x', 'a\\..\\b', 'a\0b']) {
      expect(() => assertSafePath(path)).toThrow();
    }
  });
});

describe('what the JSON sink carries for an import', () => {
  function bodyWithImageInTheMiddle(blobId: string): Uint8Array {
    const doc = newDocument();
    const body = bodyFragment(doc);
    doc.transact(() => {
      const first = new Y.XmlElement('paragraph');
      first.insert(0, [new Y.XmlText('Before the photograph.')]);
      const image = new Y.XmlElement('attachmentImage');
      image.setAttribute('blobId', blobId);
      const last = new Y.XmlElement('paragraph');
      last.insert(0, [new Y.XmlText('After the photograph.')]);
      body.insert(0, [first, image, last]);
    });
    return encodeState(doc);
  }

  const BLOB = 'c'.repeat(32);

  it('carries the state, because the text cannot say where a photograph sat', () => {
    const state = bodyWithImageInTheMiddle(BLOB);
    const document = JSON.parse(
      fromUtf8(
        jsonSink(
          payload({ entries: [entry({ text: textOf(documentFrom(state)), bodyState: state })] }),
        )[0]!.bytes,
      ),
    ) as { entries: { text: string; bodyState: string }[] };

    const written = document.entries[0]!;

    expect(written.text).toContain('Before the photograph.');
    expect(written.text).toContain('After the photograph.');
    expect(written.text).not.toContain(BLOB);

    const back = fromBase64(written.bodyState);
    expect(back).toEqual(state);
    expect(attachmentIdsIn(back)).toEqual([BLOB]);
  });

  it('says which photographs an entry showed, as well as where', () => {
    const state = bodyWithImageInTheMiddle(BLOB);
    const document = JSON.parse(
      fromUtf8(
        jsonSink(
          payload({
            entries: [entry({ bodyState: state, attachments: [fromUtf8Hex(BLOB)] })],
          }),
        )[0]!.bytes,
      ),
    ) as { entries: { attachments: string[] }[] };
    expect(document.entries[0]!.attachments).toEqual([BLOB]);
  });
});

function fromUtf8Hex(hexText: string): Uint8Array {
  const out = new Uint8Array(hexText.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hexText.slice(i * 2, i * 2 + 2), 16);
  return out;
}

describe('pins in an export', () => {
  it('carries them in the JSON, loose and in named groups, in order, with their colours, beside version 1', () => {
    const [file] = jsonSink(
      payload({
        pins: [
          { kind: 'pin', id: docId(0x02), colour: 'fern' },
          { kind: 'group', name: 'Important', colour: 'amethyst', ids: [docId(0x01), docId(0x03)] },
          { kind: 'pin', id: docId(0x04) },
        ],
      }),
    );
    const document = JSON.parse(fromUtf8(file!.bytes)) as { version: number; pins: unknown[] };
    expect(document.version).toBe(1);
    expect(document.pins).toEqual([
      { kind: 'pin', id: '02'.repeat(16), colour: 'fern' },
      { kind: 'group', name: 'Important', colour: 'amethyst', ids: ['01'.repeat(16), '03'.repeat(16)] },
      { kind: 'pin', id: '04'.repeat(16) },
    ]);
  });

  it('writes an empty list when nothing is pinned', () => {
    const [file] = jsonSink(payload());
    expect((JSON.parse(fromUtf8(file!.bytes)) as { pins: string[] }).pins).toEqual([]);
  });
});

describe('custom fields in an export', () => {
  const MOOD = 'a1'.repeat(16);
  const GONE = 'b2'.repeat(16);
  const withValues = (): Uint8Array =>
    withFieldValues(encodeState(newDocument()), { [MOOD]: 'calm', [GONE]: 3, ['c3'.repeat(16)]: { name: 'Belém' } })!;
  const fields = [
    { fieldId: Uint8Array.from(Buffer.from(MOOD, 'hex')), name: 'Mood: "today"', type: 'choice', options: ['calm'], scope: { kind: 'all' } as const },
    { fieldId: Uint8Array.from(Buffer.from('c3'.repeat(16), 'hex')), name: 'Place', type: 'place', options: [], scope: { kind: 'all' } as const },
  ];

  it('writes each value under its field name in the Markdown front matter, and under its id when no field names it', () => {
    const [file] = markdownSink(payload({ entries: [entry({ bodyState: withValues() })], fields }));
    const text = fromUtf8(file!.bytes);
    const front = text.slice(0, text.indexOf('\n---', 4));
    expect(front).toContain('fields:\n');
    expect(front).toContain('  "Mood: \\"today\\"": "calm"');
    expect(front).toContain('  "Place": {"name":"Belém"}');
    expect(front).toContain(`  "${GONE}": 3`);
  });

  it('carries the definitions in the JSON, in order, beside version 1', () => {
    const [file] = jsonSink(payload({ fields }));
    const document = JSON.parse(fromUtf8(file!.bytes)) as { version: number; fields: unknown[] };
    expect(document.version).toBe(1);
    expect(document.fields).toEqual([
      { id: MOOD, name: 'Mood: "today"', type: 'choice', options: ['calm'], scope: { kind: 'all' } },
      { id: 'c3'.repeat(16), name: 'Place', type: 'place', options: [], scope: { kind: 'all' } },
    ]);
  });
});
