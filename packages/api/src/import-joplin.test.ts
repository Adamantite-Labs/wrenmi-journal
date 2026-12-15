import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { ENTRY_META_FIELD, FIELDS_MAP, IMPORTED_KEY, bodyFragment, documentFrom, hex, importDocId, markdown, type Argon2idFn } from '@wrenmi/core';

import { JOPLIN_SCHEMA_VERSIONS, NotAJoplinExportError, itemsFromDatabase, parseItem, readJoplin, type JoplinData } from './import-joplin.js';
import { NotAnExportError, identifyImportSource, openImportSource, type ImportSource } from './import-source.js';
import { WrongImportSourceError } from './import-rules.js';
import { UnsupportedJoplinEncryptionError, WrongJoplinPasswordError } from './import-joplin-crypto.js';
import type { SqliteFile } from './sqlite-read.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', '..', 'fixtures', 'markdown', 'joplin');
const scratch = join(here, '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'import-joplin-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const VAULT_ID = new Uint8Array(16).fill(4);
const idFor = (source: string): Uint8Array => importDocId(VAULT_ID, source);
const noteId = (id: string): string => hex(idFor(`joplin:note:${id}`));
const folderId = (id: string): string => hex(idFor(`joplin:folder:${id}`));
const resourceId = (id: string): string => hex(idFor(`joplin:resource:${id}`));
const argon2id = (() => {
  throw new Error('no archive here');
}) as unknown as Argon2idFn;

const open = (path: string, app: 'joplin' | 'obsidian' | 'markdown' | 'wrenmi' = 'joplin', password = ''): Promise<ImportSource> =>
  openImportSource(path, { app, password: new TextEncoder().encode(password), argon2id, idFor });

const blocksOf = (state: Uint8Array): readonly markdown.Block[] => markdown.readFragment(bodyFragment(documentFrom(state))).doc.content;
const textOf = (state: Uint8Array): string => markdown.stateToMarkdown(state).markdown;
const inline = (blocks: readonly unknown[]): unknown[] =>
  blocks.flatMap((b) => {
    const content = (b as { content?: unknown[] }).content;
    if (content === undefined) return [b];
    return [...((b as { type?: string }).type === 'paragraph' || (b as { type?: string }).type === 'heading' ? content : []), ...inline(content)];
  });
const importedOf = (state: Uint8Array) =>
  documentFrom(state).getMap(ENTRY_META_FIELD).get(IMPORTED_KEY) as {
    source: string;
    id: string;
    fields: Record<string, unknown>;
    links?: Record<string, string>;
  };
const fieldsOf = (state: Uint8Array) => documentFrom(state).getMap(FIELDS_MAP).toJSON() as Record<string, unknown>;

const ID = {
  folder: '7f24e002ccd8485d84c5b88ff89f5b29',
  deeper: 'd19ce10647e84b03962413ced3a52786',
  welcomeFolder: '712c303a57724dfb8df3bdf4fa039ed7',
  privacy: 'a734dacf059f48c8b6e61df94edd71e6',
  importing: '7ca7db5f747748cba00158e66c5b4cda',
  newNote: 'c655707e329347e69f6fda8505144ca5',
  welcome: '5cf8de0cf1984453b6eadcdf3fc13244',
  trashed: '6f8c0642f5184cdc94b21431ce97f602',
  cat: '6efc79c452c2498fb18daa99b1fcf988',
  catOrphan: 'a8970127d9514b579088113ca642a697',
} as const;

const entryOf = (source: ImportSource, id: string) => source.journal.entries.find((e) => hex(e.docId) === noteId(id))!;

describe('a real export file and RAW folder', () => {
  it('brings the notebook, its sub-notebook with both emoji, the three notes and both tags', async () => {
    const source = await open(join(fixtures, 'e2ee-on', 'export.jex'));
    expect(source.app).toBe('joplin');
    expect(source.journal.notebooks).toEqual([
      { id: folderId(ID.folder), title: '😘 Folder notebook with emoji', parentId: null },
      { id: folderId(ID.deeper), title: '🤑 deeper level of notebook', parentId: folderId(ID.folder) },
    ]);
    expect(source.journal.entries.map((e) => e.title).sort()).toEqual(['2. Importing and exporting notes', '5. Joplin Privacy Policy', 'a new note here']);
    expect(entryOf(source, ID.privacy).tags).toEqual(['onetag', 'another-tag']);
    expect(entryOf(source, ID.newNote).notebookId).toBe(folderId(ID.deeper));
    expect(source.joplinLeftOut).toEqual({ encrypted: 0, unused: 0, files: 0, revisions: 0, pages: 0, emptyTags: 0 });
  });

  it('dates every note by the times Joplin shows, created and updated', async () => {
    const note = entryOf(await open(join(fixtures, 'e2ee-on', 'export.jex')), ID.newNote);
    expect(note.createdAt).toBe(Date.parse('2026-10-25T10:01:55.438Z'));
    expect(note.updatedAt).toBe(Date.parse('2026-10-26T09:37:36.757Z'));
    expect(note.deletedAt).toBeNull();
  });

  it('brings the picture with its note, from inside the export, by the resource’s id', async () => {
    const source = await open(join(fixtures, 'e2ee-on', 'export.jex'));
    const note = entryOf(source, ID.newNote);
    expect(note.attachments).toEqual([resourceId(ID.cat)]);
    expect(source.journal.attachments).toEqual([
      { id: resourceId(ID.cat), mediaType: 'image/png', byteLength: 1_452_426, path: `resources/${ID.cat}.png` },
    ]);
    expect(await source.has(`resources/${ID.cat}.png`)).toBe(true);
    const image = blocksOf(note.bodyState)
      .flatMap((b) => (b.type === 'paragraph' ? b.content : []))
      .find((n) => n.type === 'attachmentImage');
    expect(image).toEqual({ type: 'attachmentImage', attrs: { blobId: resourceId(ID.cat), alt: 'Screenshot 2026-10-26 at 09.36.10.png', width: null } });
  });

  it('links a note to the note it names, whether or not that note is in this export', async () => {
    const note = entryOf(await open(join(fixtures, 'e2ee-on', 'export.jex')), ID.newNote);
    expect(textOf(note.bodyState)).toContain(`[1. Welcome to Joplin!](wrenmi:entry/${noteId(ID.welcome)})`);
    expect(textOf(note.bodyState)).not.toContain(':/');
    expect(importedOf(note.bodyState)).toMatchObject({
      links: { [noteId(ID.welcome)]: `joplin://x-callback-url/openNote?id=${ID.welcome}` },
    });
  });

  it('offers the note’s location as a place, and keeps every property Joplin wrote in its details', async () => {
    const source = await open(join(fixtures, 'e2ee-on', 'export.jex'));
    const note = entryOf(source, ID.newNote);
    const place = source.journal.fields?.find((f) => f.name === 'Place');
    expect(place).toMatchObject({ type: 'place' });
    expect(fieldsOf(note.bodyState)[place!.id]).toEqual({ latitude: 51.4769, longitude: -0.0005 });
    const details = importedOf(note.bodyState);
    expect(details).toMatchObject({ source: 'Joplin', id: ID.newNote });
    expect(details.fields).toMatchObject({ altitude: '0.0000', source_application: 'net.cozic.joplin-desktop' });
    expect(fieldsOf(entryOf(source, ID.privacy).bodyState)[place!.id]).toBeUndefined();
  });

  it('reads the RAW folder exactly as the export file it unpacks', async () => {
    const jex = await open(join(fixtures, 'e2ee-on', 'export.jex'));
    const raw = await open(join(fixtures, 'e2ee-on', 'raw'));
    expect(raw.journal.notebooks).toEqual(jex.journal.notebooks);
    expect(raw.journal.attachments).toEqual(jex.journal.attachments);
    const summary = (s: ImportSource) =>
      s.journal.entries.map((e) => ({ id: hex(e.docId), title: e.title, tags: e.tags, text: textOf(e.bodyState) }));
    expect(summary(raw)).toEqual(summary(jex));
    expect(Buffer.from((await raw.read(`resources/${ID.cat}.png`))!).equals(Buffer.from((await jex.read(`resources/${ID.cat}.png`))!))).toBe(true);
  });

  it('brings a notebook exported on its own to the top, its parent not being in the file', async () => {
    const source = await open(join(fixtures, 'e2ee-off', 'export-one-notebook.jex'));
    expect(source.journal.notebooks).toEqual([{ id: folderId(ID.deeper), title: '🤑 deeper level of notebook', parentId: null }]);
    expect(source.journal.entries.map((e) => e.title)).toEqual(['a new note here']);
  });

  it('reads an export made with end-to-end encryption on exactly as one made with it off: Joplin decrypts on export', async () => {
    const off = await open(join(fixtures, 'e2ee-off', 'export.jex'));
    const on = await open(join(fixtures, 'e2ee-on', 'export.jex'));
    expect(on.journal.notebooks).toEqual(off.journal.notebooks);
    expect(on.joplinLeftOut?.encrypted).toBe(0);
    expect(entryOf(on, ID.privacy).bodyState.length).toBeGreaterThan(0);
    expect(textOf(entryOf(on, ID.privacy).bodyState)).toBe(textOf(entryOf(off, ID.privacy).bodyState));
  });
});

describe('pages saved by Joplin’s clipper', () => {
  const CLIP = {
    news: 'f45209c0873d43d5a140c26c95409867',
    wiki: '7152dd707eea4016af992b4f279449a8',
    simplified: 'd9ba1223e35e407190582ecbf7c7eb6b',
  };

  it('brings each saved page as its article, with nothing kept as raw HTML, and says the page layout stayed behind', async () => {
    const source = await open(join(fixtures, 'clips', 'clips.jex'));
    expect(source.journal.entries).toHaveLength(3);
    for (const id of [CLIP.news, CLIP.wiki, CLIP.simplified]) {
      expect(source.reports?.get(noteId(id))?.kept).toEqual({});
      const text = textOf(entryOf(source, id).bodyState);
      expect(text.length).toBeLessThan(8000);
      expect(text).not.toMatch(/<(div|span|style|svg|script)\b/);
    }
    expect(source.joplinLeftOut?.pages).toBe(2);
  });

  it('keeps the article and leaves the site around it', async () => {
    const text = textOf(entryOf(await open(join(fixtures, 'clips', 'clips.jex')), CLIP.news).bodyState);
    expect(text).toMatch(/^# Harbour ferry to run all winter with cheaper morning tickets/);
    expect(text).toContain('**Running the harbour ferry through the winter');
    expect(text).toContain('- Keeping the 55p fare for anyone who boards before eight');
    expect(text).toContain('[the Gazette reports, external](https://gazette.example/');
    for (const furniture of ['Skip to content', 'Accessibility Help', 'Terms of Use', 'Contact Example News']) expect(text).not.toContain(furniture);
  });

  it('brings the article’s pictures with the page as their source, and leaves out what only claimed to be one', async () => {
    const source = await open(join(fixtures, 'clips', 'clips.jex'));
    const news = entryOf(source, CLIP.news);
    const pictures = inline(blocksOf(news.bodyState)).filter(
      (n) => (n as { type: string }).type === 'attachmentImage',
    ) as markdown.AttachmentImageNode[];
    expect(pictures.length).toBeGreaterThan(0);
    for (const picture of pictures) {
      expect(picture.attrs.source).toBe('https://news.example/articles/harbour-ferry');
    }
    const wiki = entryOf(source, CLIP.wiki);
    expect(wiki.attachments).toEqual([]);
    expect(source.joplinLeftOut?.files).toBeGreaterThan(0);
  });

  it('reads the Wikipedia page the same from its HTML as from Joplin’s own simplified copy', async () => {
    const source = await open(join(fixtures, 'clips', 'clips.jex'));
    const words = (id: string) => textOf(entryOf(source, id).bodyState);
    for (const sentence of ['Ny isam-ponina dia 5053 mponina tamin', '## Jeografia']) {
      expect(words(CLIP.wiki)).toContain(sentence);
      expect(words(CLIP.simplified)).toContain(sentence);
    }
  });
});

describe('Joplin’s profile folder, read where it lies and never written', () => {
  it('reads every notebook and note in the database, the trashed one still trashed', async () => {
    const source = await open(join(fixtures, 'e2ee-off', 'profile'));
    expect(source.journal.notebooks.map((n) => n.title).sort()).toEqual([
      '👋 Welcome!',
      '😘 Folder notebook with emoji',
      '🤑 deeper level of notebook',
    ]);
    expect(source.journal.entries).toHaveLength(7);
    expect(entryOf(source, ID.trashed).deletedAt).toBe(1_792_923_000_831);
    expect(source.joplinLeftOut).toEqual({ encrypted: 0, unused: 0, files: 0, revisions: 3, pages: 0, emptyTags: 0 });
  });

  it('names the pictures the database lists whose files are not beside it, so the review can say they are missing', async () => {
    const source = await open(join(fixtures, 'e2ee-off', 'profile'));
    const welcome = entryOf(source, ID.welcome);
    expect(welcome.attachments).toHaveLength(2);
    for (const id of welcome.attachments) {
      const attachment = source.journal.attachments.find((a) => a.id === id)!;
      expect(await source.has(attachment.path)).toBe(false);
    }
  });

  it('brings the picture from the profile’s resources folder, and counts the copy no note shows', async () => {
    const source = await open(join(fixtures, 'e2ee-on', 'profile'));
    expect(entryOf(source, ID.newNote).attachments).toEqual([resourceId(ID.cat)]);
    expect(await source.has(`resources/${ID.cat}.png`)).toBe(true);
    expect(source.journal.attachments.some((a) => a.id === resourceId(ID.catOrphan))).toBe(false);
    expect(source.joplinLeftOut).toEqual({ encrypted: 0, unused: 1, files: 0, revisions: 4, pages: 0, emptyTags: 0 });
  });

  it('gives a note the same id here from the profile as from an export, so either after the other adds nothing twice', async () => {
    const profile = await open(join(fixtures, 'e2ee-on', 'profile'));
    const jex = await open(join(fixtures, 'e2ee-on', 'export.jex'));
    for (const entry of jex.journal.entries) expect(profile.journal.entries.some((e) => hex(e.docId) === hex(entry.docId))).toBe(true);
  });

  it('leaves the database byte for byte as it was', async () => {
    const path = join(fixtures, 'e2ee-on', 'profile', 'database.sqlite');
    const before = readFileSync(path);
    await open(join(fixtures, 'e2ee-on', 'profile'));
    expect(readFileSync(path).equals(before)).toBe(true);
  });

  it('refuses a profile Joplin still has open, rather than reading half of it', async () => {
    const profile = join(workspace, 'open-profile');
    cpSync(join(fixtures, 'e2ee-on', 'profile'), profile, { recursive: true });
    writeFileSync(join(profile, 'database.sqlite-journal'), 'mid-write');
    await expect(open(profile)).rejects.toThrow(/Joplin seems to be open/);
    rmSync(join(profile, 'database.sqlite-journal'));
    writeFileSync(join(profile, 'database.sqlite-wal'), 'newest writes');
    await expect(open(profile)).rejects.toThrow(/Joplin seems to be open/);
    writeFileSync(join(profile, 'database.sqlite-wal'), '');
    await expect(open(profile)).resolves.toMatchObject({ app: 'joplin' });
  });

  it('refuses a database version it has not been checked against, and says what to do instead', () => {
    const fake = (version: number): SqliteFile => ({
      tables: ['version'],
      table: (name) => (name === 'version' ? { columns: ['version'], rows: [{ version }] } : null),
    });
    expect(JOPLIN_SCHEMA_VERSIONS).toContain(54);
    expect(() => itemsFromDatabase(fake(55))).toThrow(NotAJoplinExportError);
    expect(() => itemsFromDatabase(fake(55))).toThrow(/version 55.*Export a JEX file/);
  });
});

describe('what the fixtures do not hold', () => {
  const item = (props: Record<string, string>, title?: string, body?: string): string =>
    [...(title === undefined ? [] : [title, '', ...(body === undefined ? [] : [body, ''])]), ...Object.entries(props).map(([k, v]) => `${k}: ${v}`)].join('\n');
  const note = (id: string, title: string, body: string, extra: Record<string, string> = {}) =>
    parseItem(item({ id, parent_id: '', created_time: '2024-03-21T10:00:00.000Z', updated_time: '2024-03-21T10:00:00.000Z', encryption_applied: '0', markup_language: '1', ...extra, type_: '1' }, title, body));
  const data = (over: Partial<JoplinData>): JoplinData => ({ notes: [], folders: [], tags: [], noteTags: [], resources: [], revisions: 0, ...over });

  it('counts the tags no note carries, which have nothing to be on here', () => {
    const tag = (id: string, title: string) => parseItem(item({ id, encryption_applied: '0', type_: '5' }, title));
    const link = (noteId: string, tagId: string) => parseItem(item({ id: noteId.slice(0, 31) + tagId.slice(0, 1), note_id: noteId, tag_id: tagId, type_: '6' }));
    const journal = readJoplin(
      data({
        notes: [note('a'.repeat(32), 'Tagged', 'Hello.')],
        tags: [tag('1'.repeat(32), 'kept'), tag('2'.repeat(32), 'unused'), tag('3'.repeat(32), 'also unused')],
        noteTags: [link('a'.repeat(32), '1'.repeat(32))],
      }),
      idFor,
    );
    expect(journal.entries[0]?.tags).toEqual(['kept']);
    expect(journal.leftOut.emptyTags).toBe(2);
  });

  it('lists an item Joplin still holds encrypted as unreadable, and brings nothing of it', () => {
    const locked = parseItem(item({ id: 'b'.repeat(32), encryption_cipher_text: 'JED01…', encryption_applied: '1', type_: '1' }, '', ''));
    const journal = readJoplin(data({ notes: [note('a'.repeat(32), 'Readable', 'Hello.'), locked] }), idFor);
    expect(journal.entries.map((e) => e.title)).toEqual(['Readable']);
    expect(journal.leftOut.encrypted).toBe(1);
  });

  it('converts a note saved as a web page to its article, never keeping the page’s script, and counts it', () => {
    const html =
      '<html><head><style>p{color:red}</style></head><body><nav><a href="https://x.example/">Home</a></nav>' +
      '<article><h1>Clipped</h1><p>A <b>bold</b> word and a <a href="https://x.example/more">link</a>.</p>' +
      '<script>alert(1)</script><button>Share</button></article><footer>© x.example</footer></body></html>';
    const journal = readJoplin(
      data({ notes: [note('c'.repeat(32), 'Clipped', html, { markup_language: '2', source_url: 'https://x.example/story' })] }),
      idFor,
    );
    const [entry] = journal.entries;
    expect(blocksOf(entry!.bodyState).map((b) => b.type)).toEqual(['heading', 'paragraph']);
    const text = textOf(entry!.bodyState);
    expect(text).toContain('A **bold** word and a [link](https://x.example/more).');
    for (const gone of ['alert', 'Share', 'Home', 'color:red', '©']) expect(text).not.toContain(gone);
    expect(journal.reports.get(hex(entry!.docId))?.kept).toEqual({});
    expect(journal.leftOut.pages).toBe(1);
  });

  it('brings a saved page’s pictures, each with the page as its source, and leaves out a file that is not one', () => {
    const photo = parseItem(item({ id: 'd'.repeat(32), mime: 'image/jpeg', file_extension: 'jpg', size: '10', encryption_applied: '0', type_: '4' }, 'p.jpg'));
    const icon = parseItem(item({ id: 'e'.repeat(32), mime: 'image/svg+xml', file_extension: 'svg', size: '10', encryption_applied: '0', type_: '4' }, 'i.svg'));
    const html =
      `<main><p><a href="https://x.example/big.jpg"><img src=":/${'d'.repeat(32)}" alt="The bridge"></a> The bridge.</p>` +
      `<p><img src=":/${'e'.repeat(32)}"> Logo</p><p><img src="https://cdn.example/far.jpg" alt="Far"></p></main>`;
    const journal = readJoplin(
      data({
        notes: [note('f'.repeat(32), 'Clip', html, { markup_language: '2', source_url: 'https://x.example/story' })],
        resources: [photo, icon],
      }),
      idFor,
    );
    const [entry] = journal.entries;
    const nodes = inline(blocksOf(entry!.bodyState));
    expect(nodes).toContainEqual({
      type: 'attachmentImage',
      attrs: { blobId: resourceId('d'.repeat(32)), alt: 'The bridge', width: null, source: 'https://x.example/story' },
    });
    expect(nodes).toContainEqual({
      type: 'webPicture',
      attrs: { src: 'https://cdn.example/far.jpg', alt: 'Far', page: 'https://x.example/story' },
    });
    expect(textOf(entry!.bodyState)).not.toMatch(/\(:\/[0-9a-f]{32}\)/);
    expect(journal.reports.get(hex(entry!.docId))?.kept).toEqual({});
    expect(journal.leftOut.files).toBe(1);
    expect(entry!.attachments).toHaveLength(1);
  });

  it('cleans what Joplin’s own Markdown carries over from a page, rather than keeping each block as written', () => {
    const junk = parseItem(item({ id: 'e'.repeat(32), mime: 'text/plain', file_extension: 'txt', size: '10', encryption_applied: '0', type_: '4' }, 'x.txt'));
    const body = [
      'A town in <a id="mwBw"></a>[Australia](https://x.example/au "Australia").',
      'Since 2014.<sup><a id="mwDA"></a>[\\[1\\]](#cite_note-1)</sup>',
      `[![](:/${'e'.repeat(32)})](https://x.example/flag.svg) Flag`,
      '<div class="joplin-table-wrapper"><table><tr><td>One</td><td><b>Two</b></td></tr></table></div>',
    ].join('\n\n');
    const journal = readJoplin(data({ notes: [note('f'.repeat(32), 'Clip', body)], resources: [junk] }), idFor);
    const [entry] = journal.entries;
    expect(journal.reports.get(hex(entry!.docId))?.kept).toEqual({});
    const text = textOf(entry!.bodyState);
    expect(text).toContain('A town in [Australia](https://x.example/au "Australia").');
    expect(text).toContain('Since 2014.[1]');
    expect(text).toContain('| One | **Two** |');
    expect(text).not.toMatch(/<a id|<sup|<div|:\/e{32}/);
    expect(journal.leftOut.files).toBe(1);
  });

  it('gives the pictures of a simplified clip the page as their source too', () => {
    const photo = parseItem(item({ id: 'd'.repeat(32), mime: 'image/png', file_extension: 'png', size: '10', encryption_applied: '0', type_: '4' }, 'p.png'));
    const journal = readJoplin(
      data({
        notes: [note('f'.repeat(32), 'Clip', `![](:/${'d'.repeat(32)})`, { source_url: 'https://x.example/story' })],
        resources: [photo],
      }),
      idFor,
    );
    expect(inline(blocksOf(journal.entries[0]!.bodyState))).toContainEqual({
      type: 'attachmentImage',
      attrs: { blobId: resourceId('d'.repeat(32)), alt: null, width: null, source: 'https://x.example/story' },
    });
  });

  it('turns a resized picture, written as an <img> tag, into a picture of that width, and keeps a PDF as a file', () => {
    const picture = parseItem(item({ id: 'd'.repeat(32), mime: 'image/jpeg', file_extension: 'jpg', size: '10', encryption_applied: '0', type_: '4' }, 'p.jpg'));
    const pdf = parseItem(item({ id: 'e'.repeat(32), mime: 'application/pdf', file_extension: 'pdf', size: '10', encryption_applied: '0', type_: '4' }, 'a.pdf'));
    const body = `<img src=":/${'d'.repeat(32)}" alt="View" width="300"/>\n\n[a.pdf](:/${'e'.repeat(32)})`;
    const journal = readJoplin(data({ notes: [note('f'.repeat(32), 'Trip', body)], resources: [picture, pdf] }), idFor);
    const [entry] = journal.entries;
    expect(textOf(entry!.bodyState)).toContain(`![View|300](wrenmi:${resourceId('d'.repeat(32))})`);
    expect(textOf(entry!.bodyState)).toContain(`![a.pdf](wrenmi:file/${resourceId('e'.repeat(32))})`);
    expect(entry!.attachments).toContain(resourceId('e'.repeat(32)));
    expect(journal.reports.get(hex(entry!.docId))?.unsupported).toEqual({ video: 0, audio: 0, pdf: 0 });
  });

  it('turns a recording, which Joplin links without a `!`, into a clip under the link’s words', () => {
    const voice = parseItem(item({ id: 'a'.repeat(32), mime: 'audio/x-m4a', file_extension: 'm4a', size: '10', encryption_applied: '0', type_: '4' }, 'voice.m4a'));
    const body = `Out early.\n\n[voice.m4a](:/${'a'.repeat(32)})`;
    const journal = readJoplin(data({ notes: [note('f'.repeat(32), 'Walk', body)], resources: [voice] }), idFor);
    const [entry] = journal.entries;
    expect(inline(blocksOf(entry!.bodyState))).toContainEqual({
      type: 'attachmentAudio',
      attrs: { blobId: resourceId('a'.repeat(32)), name: 'voice.m4a' },
    });
    expect(entry!.attachments).toContain(resourceId('a'.repeat(32)));
    expect(journal.attachments.find((a) => a.id === resourceId('a'.repeat(32)))?.mediaType).toBe('audio/x-m4a');
    expect(journal.reports.get(hex(entry!.docId))?.unsupported).toEqual({ video: 0, audio: 0, pdf: 0 });
  });

  it('turns Joplin’s `&nbsp;` into the space it names: an empty line on its own, a space that does not break in a sentence', () => {
    const journal = readJoplin(data({ notes: [note('2'.repeat(32), 'Spaced', 'one\n\n&nbsp;\n\ntwo&nbsp;three\n\n`&nbsp;`')] }), idFor);
    const [entry] = journal.entries;
    const blocks = blocksOf(entry!.bodyState);
    expect(blocks[1]).toEqual({ type: 'paragraph', content: [] });
    expect(textOf(entry!.bodyState)).toContain('two\u00a0three');
    expect(textOf(entry!.bodyState)).toContain('`&nbsp;`');
    expect(journal.reports.get(hex(entry!.docId))?.kept).toEqual({});
  });

  it('leaves a link inside code as it was written', () => {
    const body = `\`[x](:/${'a'.repeat(32)})\`\n\n\`\`\`\n![](:/${'d'.repeat(32)})\n\`\`\``;
    const journal = readJoplin(data({ notes: [note('f'.repeat(32), 'Code', body)] }), idFor);
    expect(textOf(journal.entries[0]!.bodyState)).not.toContain('wrenmi:');
  });

  it('brings a to-do as fields: whether it is one, whether it is done, and when it is due', () => {
    const todo = note('1'.repeat(32), 'Call', 'Ring back.', { is_todo: '1', todo_completed: '1711015200000', todo_due: '2024-03-22T09:00:00.000Z' });
    const journal = readJoplin(data({ notes: [todo] }), idFor);
    const values = fieldsOf(journal.entries[0]!.bodyState);
    const byName = Object.fromEntries((journal.fields ?? []).map((f) => [f.name, values[f.id]]));
    expect(byName).toEqual({ 'To-do': true, Done: true, Due: '2024-03-22' });
    expect((journal.fields ?? []).map((f) => [f.name, f.role])).toEqual([
      ['To-do', 'todo'],
      ['Done', 'done'],
      ['Due', 'due'],
    ]);
  });
});

describe('choosing Joplin, and choosing something else', () => {
  it('names every Joplin shape before opening it, and says which shapes Joplin takes', async () => {
    for (const path of [join('e2ee-on', 'export.jex'), join('e2ee-on', 'raw'), join('e2ee-on', 'profile')]) {
      expect(await identifyImportSource(join(fixtures, path), 'joplin')).toEqual({ kind: 'joplin', needsPassword: false, app: 'joplin', accepted: true });
    }
    expect(await identifyImportSource(join(fixtures, 'e2ee-on', 'export.jex'), 'wrenmi')).toMatchObject({ kind: 'joplin', app: 'joplin', accepted: false });
  });

  it('refuses a JEX file chosen as another source by name', async () => {
    await expect(open(join(fixtures, 'e2ee-on', 'export.jex'), 'obsidian')).rejects.toThrow(WrongImportSourceError);
    await expect(open(join(fixtures, 'e2ee-on', 'export.jex'), 'wrenmi')).rejects.toThrow(/does not come as a JEX file/);
  });

  it('sends Joplin’s Markdown export to Markdown, which reads any folder of Markdown', async () => {
    await expect(open(join(fixtures, 'e2ee-on', 'markdown'))).rejects.toThrow(NotAnExportError);
    await expect(open(join(fixtures, 'e2ee-on', 'markdown'))).rejects.toThrow(/comes in as Markdown/);
    const asVault = await open(join(fixtures, 'e2ee-on', 'markdown'), 'markdown');
    expect(asVault.journal.entries.map((e) => e.title).sort()).toEqual(['2. Importing and exporting notes', '5. Joplin Privacy Policy', 'a new note here']);
  });
});

describe('Joplin’s sync folder, encrypted with Joplin’s password', () => {
  const sync = join(fixtures, 'e2ee-on', 'sync');
  const zip = join(fixtures, 'e2ee-on', 'sync.zip');

  it('is named before it is opened, as needing Joplin’s password, whether a folder or a zip', async () => {
    for (const path of [sync, zip]) {
      expect(await identifyImportSource(path, 'joplin')).toEqual({ kind: 'joplin-encrypted', needsPassword: true, app: 'joplin', accepted: true });
    }
  });

  it('reads nothing without the password, and nothing with a wrong one', async () => {
    await expect(open(sync)).rejects.toThrow(WrongJoplinPasswordError);
    await expect(open(sync, 'joplin', 'password2')).rejects.toThrow(WrongJoplinPasswordError);
    await expect(open(zip, 'joplin', 'password2')).rejects.toThrow(WrongJoplinPasswordError);
  });

  it('with the password, brings exactly what the profile holds: every notebook, note, tag and date', async () => {
    const fromSync = await open(sync, 'joplin', 'password1');
    const fromProfile = await open(join(fixtures, 'e2ee-on', 'profile'));
    const summary = (source: ImportSource) =>
      source.journal.entries
        .map((e) => ({ id: hex(e.docId), title: e.title, tags: [...e.tags].sort(), created: e.createdAt, updated: e.updatedAt, trashed: e.deletedAt, text: textOf(e.bodyState) }))
        .sort((a, b) => a.id.localeCompare(b.id));
    expect(summary(fromSync)).toEqual(summary(fromProfile));
    const titles = (source: ImportSource) => source.journal.notebooks.map((n) => n.title).sort();
    expect(titles(fromSync)).toEqual(titles(fromProfile));
    expect(fromSync.joplinLeftOut).toEqual({ encrypted: 0, unused: 1, files: 0, revisions: 5, pages: 0, emptyTags: 0 });
  });

  it('decrypts each picture as it is read, byte for byte the one Joplin exported', async () => {
    const source = await open(sync, 'joplin', 'password1');
    const cat = source.journal.attachments.find((a) => a.id === resourceId(ID.cat))!;
    expect(cat.path).toBe(`.resource/${ID.cat}`);
    const bytes = await source.read(cat.path);
    expect(Buffer.from(bytes!).equals(readFileSync(join(fixtures, 'e2ee-on', 'raw', 'resources', `${ID.cat}.png`)))).toBe(true);
    const welcome = entryOf(source, ID.welcome).attachments;
    for (const id of welcome) {
      const picture = await source.read(source.journal.attachments.find((a) => a.id === id)!.path);
      expect(Buffer.from(picture!.subarray(1, 4)).toString()).toBe('PNG');
    }
  });

  it('reads the zip as the folder, from inside the folder it wraps, and a folder holding only that folder', async () => {
    const fromZip = await open(zip, 'joplin', 'password1');
    const fromFolder = await open(sync, 'joplin', 'password1');
    expect(fromZip.journal.entries.map((e) => hex(e.docId)).sort()).toEqual(fromFolder.journal.entries.map((e) => hex(e.docId)).sort());
    const wrapped = join(workspace, 'unzipped');
    cpSync(sync, join(wrapped, 'joplin-sync'), { recursive: true });
    mkdirSync(join(wrapped, '__MACOSX'));
    const fromWrapped = await open(wrapped, 'joplin', 'password1');
    expect(fromWrapped.journal.entries).toHaveLength(7);
  });

  it('gives each note the id it has from an export, so the sync folder after a JEX adds nothing twice', async () => {
    const fromSync = await open(sync, 'joplin', 'password1');
    const jex = await open(join(fixtures, 'e2ee-on', 'export.jex'));
    for (const entry of jex.journal.entries) expect(fromSync.journal.entries.some((e) => hex(e.docId) === hex(entry.docId))).toBe(true);
  });

  it('refuses, by name, data an older Joplin encrypted, rather than guessing at its cipher', async () => {
    const old = join(workspace, 'old-joplin');
    cpSync(sync, old, { recursive: true });
    const info = JSON.parse(readFileSync(join(old, 'info.json'), 'utf8')) as { masterKeys: { encryption_method: number }[] };
    info.masterKeys[0]!.encryption_method = 4;
    writeFileSync(join(old, 'info.json'), JSON.stringify(info));
    await expect(open(old, 'joplin', 'password1')).rejects.toThrow(UnsupportedJoplinEncryptionError);
  });

  it('names a newer Joplin’s encryption as newer, not as older', async () => {
    const newer = join(workspace, 'newer-cipher');
    cpSync(sync, newer, { recursive: true });
    const info = JSON.parse(readFileSync(join(newer, 'info.json'), 'utf8')) as { masterKeys: { encryption_method: number }[] };
    info.masterKeys[0]!.encryption_method = 9;
    writeFileSync(join(newer, 'info.json'), JSON.stringify(info));
    await expect(open(newer, 'joplin', 'password1')).rejects.toThrow(/newer Joplin/);
  });

  it('refuses, by name, a sync folder of a format it has not been checked against', async () => {
    const newer = join(workspace, 'newer-sync');
    cpSync(sync, newer, { recursive: true });
    const info = JSON.parse(readFileSync(join(newer, 'info.json'), 'utf8')) as { version: number };
    info.version = 4;
    writeFileSync(join(newer, 'info.json'), JSON.stringify(info));
    const refused = open(newer, 'joplin', 'password1');
    await expect(refused).rejects.toThrow(NotAnExportError);
    await expect(refused).rejects.toThrow(/sync folder is format 4, and this build reads format 3/);
  });
});
