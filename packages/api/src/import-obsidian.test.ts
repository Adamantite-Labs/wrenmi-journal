import { cpSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import {
  ENTRY_META_FIELD,
  FIELDS_MAP,
  IMPORTED_KEY,
  bodyFragment,
  documentFrom,
  hex,
  importDocId,
  markdown,
  type Argon2idFn,
} from '@wrenmi/core';

import { bookmarksToPins, inlineTags, readObsidian, type Vault, type VaultFile } from './import-obsidian.js';
import { NotAnExportError, identifyImportSource, markdownFilesSource, openImportSource, type ImportSource } from './import-source.js';
import { WrongImportSourceError } from './import-rules.js';
import { LockedZipError, WrongZipPassphraseError } from './zip-read.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, '..', '..', '..', 'fixtures', 'markdown', 'obsidian');
const scratch = join(here, '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'import-obsidian-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const VAULT_ID = new Uint8Array(16).fill(3);
const idFor = (source: string): Uint8Array => importDocId(VAULT_ID, source);
const noteId = (path: string): string => hex(idFor(`obsidian:note:${path}`));
const folderId = (path: string): string => hex(idFor(`obsidian:folder:${path}`));
const argon2id = (() => {
  throw new Error('no archive here');
}) as unknown as Argon2idFn;

const open = (path: string, password = ''): Promise<ImportSource> =>
  openImportSource(join(fixtures, path), { app: 'obsidian', password: new TextEncoder().encode(password), argon2id, idFor });

const blocksOf = (state: Uint8Array): readonly markdown.Block[] => markdown.readFragment(bodyFragment(documentFrom(state))).doc.content;
const textOf = (state: Uint8Array): string => markdown.stateToMarkdown(state).markdown;
const importedOf = (state: Uint8Array) =>
  documentFrom(state).getMap(ENTRY_META_FIELD).get(IMPORTED_KEY) as { source: string; id: string; fields: Record<string, unknown> };
const fieldsOf = (state: Uint8Array) => documentFrom(state).getMap(FIELDS_MAP).toJSON() as Record<string, unknown>;

function inline(blocks: readonly markdown.Block[]): markdown.InlineNode[] {
  const out: markdown.InlineNode[] = [];
  const walk = (block: markdown.Block): void => {
    if (block.type === 'paragraph' || block.type === 'heading') out.push(...block.content);
    else if ('content' in block && Array.isArray(block.content)) for (const child of block.content as markdown.Block[]) walk(child);
  };
  blocks.forEach(walk);
  return out;
}

function vault(files: Readonly<Record<string, string | number>>, folders: readonly string[] = [], at = Date.UTC(2024, 2, 21)): Vault {
  return {
    folders,
    files: Object.entries(files).map(([path, content]): VaultFile =>
      typeof content === 'number'
        ? { path, size: content, times: [at] }
        : { path, size: content.length, times: [at], bytes: new TextEncoder().encode(content) },
    ),
  };
}

describe('a real vault, in all three shapes', () => {
  it('reads the folder, the zip and the locked zip as the same journal', async () => {
    const shapes = await Promise.all([open('vault'), open('vault.zip'), open('vault-locked-password1.zip', 'password1')]);
    const summary = (source: ImportSource) => ({
      app: source.app,
      notebooks: source.journal.notebooks.map((n) => [n.title, n.parentId]).sort(),
      entries: source.journal.entries.map((e) => [e.title, e.notebookId]).sort(),
      bodies: source.journal.entries.map((e) => textOf(e.bodyState)).sort(),
      pins: source.journal.pins,
      leftOut: source.leftOut,
    });
    const [folder, zip, locked] = shapes.map(summary);
    expect(folder!.app).toBe('obsidian');
    expect(zip).toEqual(folder);
    expect(locked).toEqual(folder);
  });

  it('asks for the locked zip’s passphrase, and refuses a wrong one by name', async () => {
    await expect(open('vault-locked-password1.zip')).rejects.toBeInstanceOf(LockedZipError);
    await expect(open('vault-locked-password1.zip', 'password2')).rejects.toBeInstanceOf(WrongZipPassphraseError);
  });

  it('makes a notebook of each folder, the zip’s own wrapping folder not among them', async () => {
    const { journal } = await open('vault.zip');
    expect(journal.notebooks.map((n) => n.title).sort()).toEqual([
      'a folder here',
      'another folder',
      'deeper folder',
      'even deeper folder',
      'much deeper folder',
      'very deep folder',
    ]);
    const deep = journal.entries.find((e) => e.title === 'a note here')!;
    expect(deep.notebookId).toBe(folderId('another folder/deeper folder/even deeper folder/much deeper folder/very deep folder'));
    expect(journal.entries.find((e) => e.title === 'entry that references whole content of other wiki')!.notebookId).toBeNull();
  });

  it('links a note to the note it names, wherever it sits, and shows an embedded note as an embedded entry', async () => {
    const { journal, leftOut } = await open('vault');
    const deep = journal.entries.find((e) => e.title === 'a note here')!;
    expect(inline(blocksOf(deep.bodyState))).toContainEqual({
      type: 'wrenmiLink',
      attrs: { kind: 'entry', docId: noteId('a folder here/somethingInteresting.md') },
    });
    const embedding = journal.entries.find((e) => e.title === 'entry that references whole content of other wiki')!;
    expect(blocksOf(embedding.bodyState)).toContainEqual({ type: 'entryEmbed', attrs: { docId: hex(deep.docId) } });
    expect(textOf(embedding.bodyState)).toContain(`!<wrenmi:entry/${hex(deep.docId)}>`);
    expect(leftOut?.embeds).toBe(0);
  });

  it('converts the formatting, keeps maths and the comment as written, counted, and the footnote comes in as a note', async () => {
    const source = await open('vault');
    const note = source.journal.entries.find((e) => e.title === 'somethingInteresting')!;
    const blocks = blocksOf(note.bodyState);
    const marks = inline(blocks).flatMap((n) => (n.type === 'text' ? (n.marks ?? []).map((m) => m.type) : []));
    expect(new Set(marks)).toEqual(new Set(['bold', 'highlight', 'code', 'strike']));
    expect(blocks.map((b) => b.type)).toEqual(expect.arrayContaining(['table', 'horizontalRule', 'codeBlock', 'heading']));
    expect(blocks.find((b) => b.type === 'callout')).toMatchObject({ attrs: { kind: 'NOTE', title: 'Title' } });
    expect(source.reports?.get(hex(note.docId))?.kept).toEqual({ comment: 1 });
    const notes = markdown.notesOf(note.bodyState);
    expect(notes.map((n) => [n.number, n.placed, markdown.noteWords(n.content)])).toEqual([[1, true, 'an obsidian footnote is here']]);
  });

  it('turns the bookmarks into pins, matched by the end of their path, in the file’s order', async () => {
    const { journal, leftOut } = await open('vault.zip');
    expect(journal.pins).toEqual([
      { kind: 'pin', id: noteId('entry that references whole content of other wiki.md') },
      { kind: 'pin', id: noteId('another folder/deeper folder/even deeper folder/much deeper folder/very deep folder/a note here.md') },
      { kind: 'pin', id: folderId('another folder') },
    ]);
    expect(leftOut?.bookmarks).toBe(0);
  });

  it('dates a note from the zip by the time the zip carries for it', async () => {
    const { journal } = await open('vault.zip');
    const note = journal.entries.find((e) => e.title === 'somethingInteresting')!;
    const listed = Date.UTC(2026, 9, 24, 22, 44, 2);
    expect(Math.abs(note.createdAt - listed)).toBeLessThanOrEqual(2000);
    expect(note.updatedAt).toBe(note.createdAt);
  });

  it('is named an Obsidian vault before it is opened, and a locked one is not called Wrenmi Journal’s', async () => {
    expect((await identifyImportSource(join(fixtures, 'vault'), 'obsidian')).kind).toBe('obsidian');
    expect((await identifyImportSource(join(fixtures, 'vault.zip'), 'obsidian')).kind).toBe('obsidian');
    expect((await identifyImportSource(join(fixtures, 'vault'), 'wrenmi')).app).toBe('obsidian');
    const locked = await identifyImportSource(join(fixtures, 'vault-locked-password1.zip'), 'obsidian');
    expect(locked).toMatchObject({ kind: 'locked-zip', needsPassword: true, app: null, accepted: true });
  });

  it('is not read as a vault when another source is chosen, and an export is not read as one when Obsidian is', async () => {
    for (const app of ['wrenmi', 'dayone'] as const) {
      await expect(
        openImportSource(join(fixtures, 'vault.zip'), { app, password: new Uint8Array(), argon2id, idFor }),
      ).rejects.toBeInstanceOf(NotAnExportError);
    }
    const wrenmi = join(workspace, 'wrenmi-export');
    mkdirSync(wrenmi, { recursive: true });
    writeFileSync(join(wrenmi, 'journal.json'), JSON.stringify({ format: 'wrenmi-export', version: 1, entries: [], attachments: [] }));
    writeFileSync(join(wrenmi, 'note.md'), 'a Markdown copy beside it');
    await expect(
      openImportSource(wrenmi, { app: 'obsidian', password: new Uint8Array(), argon2id, idFor }),
    ).rejects.toBeInstanceOf(WrongImportSourceError);
  });
});

describe('dates from a folder', () => {
  it('takes the earliest of the file’s own times as both its dates', async () => {
    const copy = join(workspace, 'dated');
    cpSync(join(fixtures, 'vault'), copy, { recursive: true });
    const path = join(copy, 'a folder here', 'somethingInteresting.md');
    const accessed = new Date(Date.UTC(2021, 5, 1, 12));
    const modified = new Date(Date.UTC(2019, 0, 2, 8));
    utimesSync(path, accessed, modified);
    const source = await openImportSource(copy, { app: 'obsidian', password: new Uint8Array(), argon2id, idFor });
    const note = source.journal.entries.find((e) => e.title === 'somethingInteresting')!;
    expect(note.createdAt).toBe(modified.getTime());
    expect(note.updatedAt).toBe(modified.getTime());
  });
});

describe('what an Obsidian note becomes', () => {
  it('links by name as Obsidian does — case ignored, shortest path first — with a label’s words, and a heading kept as written', () => {
    const journal = readObsidian(
      vault({
        'Plans.md': 'See [[plans]], [[Plans|the plan]], [[Plans#Later]], [[deep/plans]] and [[Nowhere]].',
        'deep/plans.md': 'Deeper.',
      }),
      idFor,
    );
    const plans = journal.entries.find((e) => e.title === 'Plans')!;
    const nodes = inline(blocksOf(plans.bodyState));
    const links = nodes.filter((n) => n.type === 'wrenmiLink').map((n) => (n as markdown.WrenmiLinkNode).attrs);
    expect(links.map((l) => l.docId)).toEqual([noteId('Plans.md'), noteId('Plans.md'), noteId('Plans.md'), noteId('deep/plans.md')]);
    expect(links.map((l) => l.label)).toEqual([undefined, 'the plan', undefined, undefined]);
    expect(textOf(plans.bodyState)).toContain(`[the plan](wrenmi:entry/${noteId('Plans.md')})`);
    expect(nodes).toContainEqual({ type: 'wikiLink', attrs: { target: 'Nowhere', heading: null, label: null } });
    expect(importedOf(plans.bodyState).fields['links as written']).toEqual(['[[Plans#Later]]']);
  });

  it('links `[[Note#Heading]]` to that section: every heading comes in anchored, found by its words', () => {
    const files = {
      'Trip.md': '# Lisbon\n\nFirst.\n\n## Day 2\n\nSecond.\n\n### Evening\n\nLate.',
      'Diary.md': 'See [[Trip#day 2]], [[Trip#Day 2#Evening|that evening]], [[#Mine]] and [[Trip#Nowhere]].\n\n## Mine\n\nHere.',
    };
    const journal = readObsidian(vault(files), idFor);
    const trip = journal.entries.find((e) => e.title === 'Trip')!;
    const diary = journal.entries.find((e) => e.title === 'Diary')!;
    const sections = markdown.sectionsOf(trip.bodyState);
    expect(sections.map((s) => s.text)).toEqual(['Lisbon', 'Day 2', 'Evening']);
    expect(sections.every((s) => s.anchor !== null && /^[0-9a-f]{12}$/.test(s.anchor))).toBe(true);
    const mine = markdown.sectionsOf(diary.bodyState)[0]!.anchor;

    const links = inline(blocksOf(diary.bodyState))
      .filter((n) => n.type === 'wrenmiLink')
      .map((n) => (n as markdown.WrenmiLinkNode).attrs);
    expect(links).toEqual([
      { kind: 'entry', docId: noteId('Trip.md'), anchor: sections[1]!.anchor },
      { kind: 'entry', docId: noteId('Trip.md'), label: 'that evening', anchor: sections[2]!.anchor },
      { kind: 'entry', docId: noteId('Diary.md'), anchor: mine },
      { kind: 'entry', docId: noteId('Trip.md') },
    ]);
    expect(importedOf(diary.bodyState).fields['links as written']).toEqual(['[[Trip#Nowhere]]']);

    expect(markdown.sectionsOf(readObsidian(vault(files), idFor).entries.find((e) => e.title === 'Trip')!.bodyState)).toEqual(sections);
  });

  it('brings pictures by name, beside the note or anywhere, keeps a size hint, and never fetches one', () => {
    const journal = readObsidian(
      vault({
        'Trip/Day one.md': '![[beach.png|300]]\n\n![](photos/hill.jpg)\n\n![](https://example.com/x.png)\n\n![[drawing.svg]]',
        'Trip/photos/hill.jpg': 100,
        'attachments/beach.png': 200,
        'drawing.svg': 50,
      }),
      idFor,
    );
    const entry = journal.entries[0]!;
    const pictures = inline(blocksOf(entry.bodyState)).filter((n) => n.type === 'attachmentImage') as markdown.AttachmentImageNode[];
    expect(pictures.map((p) => p.attrs.width)).toEqual([300, null]);
    expect(journal.attachments.map((a) => [a.path, a.mediaType, a.byteLength]).sort()).toEqual([
      ['Trip/photos/hill.jpg', 'image/jpeg', 100],
      ['attachments/beach.png', 'image/png', 200],
      ['drawing.svg', 'application/octet-stream', 50],
    ]);
    expect(entry.attachments).toHaveLength(3);
    expect(inline(blocksOf(entry.bodyState))).toContainEqual({
      type: 'webPicture',
      attrs: { src: 'https://example.com/x.png', alt: null },
    });
    const files = inline(blocksOf(entry.bodyState)).filter((n) => n.type === 'attachmentFile');
    expect(files).toEqual([{ type: 'attachmentFile', attrs: { blobId: expect.any(String) as string, name: 'drawing.svg' } }]);
    expect(pictures).toHaveLength(2);
    expect(journal.reports.get(hex(entry.docId))?.kept).toEqual({});
    expect(journal.leftOut.other).toBe(0);
  });

  it('embeds a note shown on a line of its own, and links one shown inside a sentence, counted', () => {
    const journal = readObsidian(vault({ 'Host.md': 'Before.\n\n![[Guest]]\n\nSee ![[Guest]] here.', 'Guest.md': 'Guest text.' }), idFor);
    const host = journal.entries.find((e) => e.title === 'Host')!;
    const blocks = blocksOf(host.bodyState);
    expect(blocks).toContainEqual({ type: 'entryEmbed', attrs: { docId: noteId('Guest.md') } });
    expect(inline(blocks)).toContainEqual({ type: 'wrenmiLink', attrs: { kind: 'entry', docId: noteId('Guest.md') } });
    expect(journal.leftOut.embeds).toBe(1);
  });

  it('leaves a picture or a link written inside code as it is', () => {
    const journal = readObsidian(
      vault({ 'Help.md': 'Write `![[beach.png]]` to show it.\n\n```\n![[beach.png]]\n[[Other]]\n```', 'beach.png': 10, 'Other.md': 'x' }),
      idFor,
    );
    const help = journal.entries.find((e) => e.title === 'Help')!;
    expect(textOf(help.bodyState)).toContain('`![[beach.png]]`');
    expect(textOf(help.bodyState)).toContain('```\n![[beach.png]]\n[[Other]]\n```');
    expect(help.attachments).toEqual([]);
  });

  it('takes the file name as the title, and a first heading repeating it is not repeated', () => {
    const journal = readObsidian(vault({ 'Garden.md': '# Garden\n\nTomatoes.', 'Notes.md': '# Something else\n\nText.' }), idFor);
    expect(textOf(journal.entries.find((e) => e.title === 'Garden')!.bodyState).trim()).toBe('Tomatoes.');
    expect(textOf(journal.entries.find((e) => e.title === 'Notes')!.bodyState)).toContain('# Something else');
  });

  it('makes tags of front matter’s and the text’s, and fields of the other properties, typed', () => {
    const journal = readObsidian(
      vault({
        'A.md': '---\ntags:\n  - travel\n  - "#work"\nmood: good\nrating: 4\ndone: true\nwhen: 2024-03-21\npeople: [Ann, Bo]\n---\n\nAt #home and #travel, not `#code` or #123.',
        'B.md': '---\ntags: diary\nrating: 5\ndone: false\nwhen: 2024-04-01\n---\nText.',
      }),
      idFor,
    );
    const a = journal.entries.find((e) => e.title === 'A')!;
    expect(a.tags).toEqual(['travel', 'work', 'home']);
    expect(journal.entries.find((e) => e.title === 'B')!.tags).toEqual(['diary']);
    const types = Object.fromEntries((journal.fields ?? []).map((f) => [f.name, f.type]));
    expect(types).toEqual({ mood: 'text', rating: 'number', done: 'yesno', when: 'date', people: 'text' });
    const byName = (name: string) => journal.fields!.find((f) => f.name === name)!.id;
    expect(fieldsOf(a.bodyState)).toEqual({
      [byName('mood')]: 'good',
      [byName('rating')]: 4,
      [byName('done')]: true,
      [byName('when')]: '2024-03-21',
      [byName('people')]: 'Ann, Bo',
    });
    expect(importedOf(a.bodyState)).toMatchObject({ source: 'Obsidian', id: 'A.md' });
    expect(importedOf(a.bodyState).fields['front matter']).toContain('mood: good');
  });

  it('keeps plugin blocks as written, and leaves Canvas files and Obsidian’s settings behind, counted', () => {
    const journal = readObsidian(
      vault({
        'Index.md': '```dataview\nLIST FROM #travel\n```',
        'Board.canvas': '{}',
        '.obsidian/app.json': '{}',
        '.obsidian/workspace.json': '{}',
        '.trash/old.md': 'gone',
        'notes.pdf': 900,
      }),
      idFor,
    );
    expect(journal.entries.map((e) => e.title)).toEqual(['Index']);
    expect(journal.leftOut).toMatchObject({ canvas: 1, settings: 2, other: 2 });
    expect(textOf(journal.entries[0]!.bodyState)).toContain('LIST FROM #travel');
  });

  it('makes a notebook of an empty folder, and of none inside a dot-folder', () => {
    const journal = readObsidian(vault({ 'Top.md': 'x' }, ['Empty', 'Empty/Inner', '.obsidian', '.obsidian/plugins']), idFor);
    expect(journal.notebooks.map((n) => [n.title, n.parentId])).toEqual([
      ['Empty', null],
      ['Inner', folderId('Empty')],
    ]);
  });

  it('gives a note the same id on every run, from its path', () => {
    const first = readObsidian(vault({ 'x/y.md': 'one' }), idFor);
    const second = readObsidian(vault({ 'x/y.md': 'one, edited' }), idFor);
    expect(hex(second.entries[0]!.docId)).toBe(hex(first.entries[0]!.docId));
  });
});

describe('bookmarks to pins', () => {
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const notes = ['Inbox.md', 'Work/Plan.md', 'Work/Deep/Note.md'];
  const folders = ['Work', 'Work/Deep'];
  const ids = { noteId: (p: string) => `n:${p}`, folderId: (p: string) => `f:${p}` };

  it('makes a pin group of a group, `Parent / Child` of one inside it, and counts what names nothing', () => {
    const { pins, unmatched } = bookmarksToPins(
      json({
        items: [
          { type: 'file', path: 'MyVault/Inbox.md' },
          {
            type: 'group',
            title: 'Work',
            items: [
              { type: 'file', path: 'Work/Plan.md' },
              { type: 'group', title: 'Deep', items: [{ type: 'folder', path: 'Work/Deep' }, { type: 'file', path: 'Work/Deep/Note.md' }] },
              { type: 'search', query: 'tag:#x' },
            ],
          },
          { type: 'file', path: 'Gone.md' },
          { type: 'url', url: 'https://example.com' },
        ],
      }),
      notes,
      folders,
      ids.noteId,
      ids.folderId,
    );
    expect(pins).toEqual([
      { kind: 'pin', id: 'n:Inbox.md' },
      { kind: 'group', name: 'Work', ids: ['n:Work/Plan.md'] },
      { kind: 'group', name: 'Work / Deep', ids: ['f:Work/Deep', 'n:Work/Deep/Note.md'] },
    ]);
    expect(unmatched).toBe(3);
  });

  it('reads a damaged bookmarks file as none, rather than failing the import', () => {
    expect(bookmarksToPins(new TextEncoder().encode('{not json'), notes, folders, ids.noteId, ids.folderId)).toEqual({ pins: [], unmatched: 0 });
  });
});

describe('inline tags', () => {
  it('finds `#tags` outside code, not headings or numbers', () => {
    expect(inlineTags('# Heading\n#one two#not (#three) #4 #a/b\n```\n#fenced\n```\n`#span` #last')).toEqual(['one', 'three', 'a/b', 'last']);
  });

  it('reads none in HTML or comments, as Obsidian reads none there: colour codes stay colour codes', () => {
    const note = [
      'Kept #kept, and <span style="color: #2a2320">red</span> #after',
      '',
      '<div style="background: #0e1a14;',
      '  border: 1px solid #8f3d26">',
      '#inside-the-block',
      '</div>',
      '',
      '<style>',
      '.a { color: #ff00aa; }',
      '',
      '.b { color: #c0ffee; }',
      '</style>',
      '%% #hidden',
      'still #hidden %% #visible <!-- #commented -->',
      '#last',
    ].join('\n');
    expect(inlineTags(note)).toEqual(['kept', 'after', 'visible', 'last']);
  });
});

describe('a folder of Markdown with no `.obsidian`', () => {
  it('is read as a vault when Obsidian is chosen', async () => {
    const plain = join(workspace, 'plain');
    mkdirSync(join(plain, 'sub'), { recursive: true });
    writeFileSync(join(plain, 'sub', 'One.md'), 'Hello [[Two]].');
    writeFileSync(join(plain, 'Two.md'), 'There.');
    const source = await openImportSource(plain, { app: 'obsidian', password: new Uint8Array(), argon2id, idFor });
    expect(source.journal.entries.map((e) => e.title).sort()).toEqual(['One', 'Two']);
    expect((await identifyImportSource(plain, 'obsidian')).kind).toBe('obsidian');
    expect((await identifyImportSource(plain, 'wrenmi')).kind).toBe('markdown');
  });

  it('refuses a folder with no note in it', async () => {
    const empty = join(workspace, 'empty');
    mkdirSync(empty, { recursive: true });
    writeFileSync(join(empty, 'readme.txt'), 'nothing');
    await expect(openImportSource(empty, { app: 'obsidian', password: new Uint8Array(), argon2id, idFor })).rejects.toThrow(/no note/);
  });
});

describe('Markdown by its own name', () => {
  it('reads a folder of plain Markdown as Markdown: folders become notebooks, links stay links, its entries name Markdown', async () => {
    const plain = join(workspace, 'plain-markdown');
    mkdirSync(join(plain, 'Trips', 'Portugal'), { recursive: true });
    writeFileSync(join(plain, 'Trips', 'Portugal', 'Lisbon.md'), 'Tram 28, then [[Porto]].');
    writeFileSync(join(plain, 'Porto.md'), 'Bridges.');
    const source = await openImportSource(plain, { app: 'markdown', password: new Uint8Array(), argon2id, idFor });
    expect(source.app).toBe('markdown');
    expect(source.journal.notebooks.map((n) => n.title).sort()).toEqual(['Portugal', 'Trips']);
    const lisbon = source.journal.entries.find((e) => e.title === 'Lisbon')!;
    expect(lisbon.notebookId).toBe(folderId('Trips/Portugal'));
    expect(inline(blocksOf(lisbon.bodyState))).toContainEqual({ type: 'wrenmiLink', attrs: { kind: 'entry', docId: noteId('Porto.md') } });
    expect(importedOf(lisbon.bodyState)).toMatchObject({ source: 'Markdown' });
  });

  it('reads an Obsidian vault chosen as Markdown, and the zip of one', async () => {
    const asMarkdown = await openImportSource(join(fixtures, 'vault'), { app: 'markdown', password: new Uint8Array(), argon2id, idFor });
    const asObsidian = await open('vault');
    expect(asMarkdown.app).toBe('markdown');
    expect(asMarkdown.journal.entries.map((e) => [e.title, e.notebookId]).sort()).toEqual(asObsidian.journal.entries.map((e) => [e.title, e.notebookId]).sort());
  });

  it('reads .md files chosen themselves as one folder, so links between them find each other, and one by itself', async () => {
    const loose = join(workspace, 'loose');
    mkdirSync(join(loose, 'a'), { recursive: true });
    mkdirSync(join(loose, 'b'), { recursive: true });
    writeFileSync(join(loose, 'a', 'Plans.md'), 'See [[Groceries]].');
    writeFileSync(join(loose, 'Groceries.md'), '- milk');
    writeFileSync(join(loose, 'b', 'Plans.md'), 'Other plans.');
    const several = await markdownFilesSource([join(loose, 'a', 'Plans.md'), join(loose, 'Groceries.md'), join(loose, 'b', 'Plans.md')], idFor);
    expect(several.app).toBe('markdown');
    expect(several.journal.notebooks).toEqual([]);
    expect(several.journal.entries.map((e) => e.title).sort()).toEqual(['Groceries', 'Plans', 'b — Plans']);
    const plans = several.journal.entries.find((e) => e.title === 'Plans')!;
    expect(inline(blocksOf(plans.bodyState))).toContainEqual({ type: 'wrenmiLink', attrs: { kind: 'entry', docId: noteId('Groceries.md') } });

    const one = await openImportSource(join(loose, 'Groceries.md'), { app: 'markdown', password: new Uint8Array(), argon2id, idFor });
    expect(one.journal.entries.map((e) => e.title)).toEqual(['Groceries']);
    await expect(openImportSource(join(loose, 'Groceries.md'), { app: 'obsidian', password: new Uint8Array(), argon2id, idFor })).rejects.toThrow(
      WrongImportSourceError,
    );
    writeFileSync(join(loose, 'photo.jpg'), 'x');
    await expect(markdownFilesSource([join(loose, 'Groceries.md'), join(loose, 'photo.jpg')], idFor)).rejects.toThrow(/only Markdown files/);
  });
});

describe('Wrenmi Journal’s own Markdown export, read back', () => {
  const id = 'a'.repeat(32);
  const other = 'b'.repeat(32);
  const exported = (title: string, doc: string, body: string, extra = ''): string =>
    `---\ntitle: ${JSON.stringify(title)}\ndoc_id: ${doc}\ncreated: 2026-01-02T03:04:05.006Z\nupdated: 2026-02-03T04:05:06.007Z\n${extra}notebook: "Travel"\ntags: ["trips"]\nattachments:\n  - attachments/${'c'.repeat(32)}.png\n---\n\n${body}\n`;

  it('takes each entry’s title, dates and trash from its front matter, and none of the export’s own keys as properties', () => {
    const journal = readObsidian(
      vault({
        [`entries/Lisbon, day 3-${id}.md`]: exported('Lisbon, day 3', id, 'Tram 28.'),
        [`entries/Old-${other}.md`]: exported('Old', other, 'Gone.', 'trashed: 2026-03-01T00:00:00.000Z\n'),
      }),
      idFor,
    );
    const lisbon = journal.entries.find((e) => e.title === 'Lisbon, day 3')!;
    expect(lisbon.createdAt).toBe(Date.parse('2026-01-02T03:04:05.006Z'));
    expect(lisbon.updatedAt).toBe(Date.parse('2026-02-03T04:05:06.007Z'));
    expect(lisbon.deletedAt).toBeNull();
    expect(lisbon.tags).toEqual(['trips']);
    expect(Object.keys(fieldsOf(lisbon.bodyState))).toEqual([]);
    expect(journal.fields ?? []).toEqual([]);
    expect(journal.entries.find((e) => e.title === 'Old')!.deletedAt).toBe(Date.parse('2026-03-01T00:00:00.000Z'));
  });

  it('keeps a first heading that is the same as the title', () => {
    const journal = readObsidian(vault({ [`entries/Lisbon-${id}.md`]: exported('Lisbon', id, '# Lisbon\n\nTram 28.') }), idFor);
    expect(blocksOf(journal.entries[0]!.bodyState).map((b) => b.type)).toEqual(['heading', 'paragraph']);
  });

  it('brings each picture from `../attachments/`, with its source, and its links to other entries by title', () => {
    const journal = readObsidian(
      vault({
        [`entries/Lisbon-${id}.md`]: exported(
          'Lisbon',
          id,
          `![tram](../attachments/${'c'.repeat(32)}.png "https://news.example/tram")\n\nSee [[Porto]].\n\n![[Porto]]`,
        ),
        [`entries/Porto-${other}.md`]: exported('Porto', other, 'Bridges.'),
        [`attachments/${'c'.repeat(32)}.png`]: 40,
      }),
      idFor,
    );
    const lisbon = journal.entries.find((e) => e.title === 'Lisbon')!;
    const nodes = inline(blocksOf(lisbon.bodyState));
    const picture = nodes.find((n) => n.type === 'attachmentImage') as markdown.AttachmentImageNode;
    expect(picture.attrs.source).toBe('https://news.example/tram');
    expect(lisbon.attachments).toHaveLength(1);
    expect(nodes).toContainEqual({ type: 'wrenmiLink', attrs: { kind: 'entry', docId: noteId(`entries/Porto-${other}.md`) } });
    expect(blocksOf(lisbon.bodyState)).toContainEqual({ type: 'entryEmbed', attrs: { docId: noteId(`entries/Porto-${other}.md`) } });
  });

  it('never names a file outside the folder chosen, however a note climbs', () => {
    const journal = readObsidian(
      vault({ 'notes/a.md': '![](../../outside.png)\n\n![](../../../etc/x.png)\n\n![](../pics/in.png)', 'pics/in.png': 10, 'outside.png': 10 }),
      idFor,
    );
    const note = journal.entries[0]!;
    expect(note.attachments).toHaveLength(1);
    expect(textOf(note.bodyState)).toContain('../../outside.png');
    expect(textOf(note.bodyState)).toContain('../../../etc/x.png');
  });

  it('puts each entry back in its notebook from `notebook:`, and makes none of the export’s own folders', () => {
    const third = 'd'.repeat(32);
    const journal = readObsidian(
      vault({
        [`entries/Lisbon-${id}.md`]: exported('Lisbon', id, 'Tram 28.').replace('notebook: "Travel"', 'notebook: "Travel / 2025"'),
        [`entries/Porto-${other}.md`]: exported('Porto', other, 'Bridges.'),
        [`entries/Loose-${third}.md`]: exported('Loose', third, 'Nowhere.').replace('notebook: "Travel"\n', ''),
        [`attachments/${'c'.repeat(32)}.png`]: 40,
      }),
      idFor,
    );
    const byId = new Map(journal.notebooks.map((n) => [n.id, n]));
    const pathOf = (nb: string | null): string => {
      const parts: string[] = [];
      for (let at = nb === null ? undefined : byId.get(nb); at !== undefined; at = at.parentId === null ? undefined : byId.get(at.parentId)) parts.unshift(at.title);
      return parts.join(' / ');
    };
    expect(journal.notebooks.map((n) => n.title).sort()).toEqual(['2025', 'Travel']);
    const where = Object.fromEntries(journal.entries.map((e) => [e.title, pathOf(e.notebookId)]));
    expect(where).toEqual({ Lisbon: 'Travel / 2025', Porto: 'Travel', Loose: '' });
  });

  it('brings back the custom fields the export wrote, typed from their values', () => {
    const fields =
      'fields:\n  "Mood": "calm"\n  "Score": 4\n  "Done": true\n  "Due": "2026-05-01"\n  "Where": {"name":"Greenwich","latitude":51.4769,"longitude":-0.0005}\n  "Bad": {"script":"<x>"}\n';
    const journal = readObsidian(
      vault({
        [`entries/Lisbon-${id}.md`]: exported('Lisbon', id, 'Tram 28.', fields),
        [`entries/Porto-${other}.md`]: exported('Porto', other, 'Bridges.', 'fields:\n  "Score": 2\n'),
      }),
      idFor,
    );
    const types = Object.fromEntries((journal.fields ?? []).map((f) => [f.name, f.type]));
    expect(types).toEqual({ Mood: 'text', Score: 'number', Done: 'yesno', Due: 'date', Where: 'place' });
    const fieldId = (name: string): string => journal.fields!.find((f) => f.name === name)!.id;
    const lisbon = fieldsOf(journal.entries.find((e) => e.title === 'Lisbon')!.bodyState);
    expect(lisbon).toEqual({
      [fieldId('Mood')]: 'calm',
      [fieldId('Score')]: 4,
      [fieldId('Done')]: true,
      [fieldId('Due')]: '2026-05-01',
      [fieldId('Where')]: { name: 'Greenwich', latitude: 51.4769, longitude: -0.0005 },
    });
    expect(fieldsOf(journal.entries.find((e) => e.title === 'Porto')!.bodyState)).toEqual({ [fieldId('Score')]: 2 });
  });

  it('reads a folder that mixes the export’s notes with others by its folders, as any vault', () => {
    const journal = readObsidian(
      vault({ [`entries/Lisbon-${id}.md`]: exported('Lisbon', id, 'Tram 28.'), 'Ideas/Mine.md': 'Hello.' }),
      idFor,
    );
    expect(journal.notebooks.map((n) => n.title).sort()).toEqual(['Ideas', 'entries']);
  });

  it('reads a note that only looks like one of Wrenmi Journal’s as Obsidian’s', () => {
    const journal = readObsidian(vault({ 'My note.md': '---\ntitle: "Not mine"\n---\n\nHello.' }), idFor);
    expect(journal.entries[0]!.title).toBe('My note');
  });
});

describe('audio in a vault, as clips', () => {
  it('turns `![[voice.m4a]]` and `![](song.mp3)` into clips under the files’ names, and brings the files', () => {
    const journal = readObsidian(
      vault({
        'Walk.md': 'Out early.\n\n![[voice.m4a]]\n\n![](music/song.mp3)\n\nA link, not an embed: [[voice.m4a]]',
        'voice.m4a': 2048,
        'music/song.mp3': 4096,
      }),
      idFor,
    );
    const entry = journal.entries.find((e) => e.title === 'Walk')!;
    const clips = inline(blocksOf(entry.bodyState)).filter((n) => n.type === 'attachmentAudio');
    expect(clips.map((c) => (c.type === 'attachmentAudio' ? c.attrs.name : null))).toEqual(['voice.m4a', 'song.mp3']);
    expect(journal.attachments.map((a) => [a.path, a.mediaType]).sort()).toEqual([
      ['music/song.mp3', 'audio/mpeg'],
      ['voice.m4a', 'audio/mp4'],
    ]);
    for (const clip of clips) if (clip.type === 'attachmentAudio') expect(entry.attachments).toContain(clip.attrs.blobId);
    expect(journal.leftOut.other).toBe(0);
  });
});

describe('other files in a vault, as files kept on the entry', () => {
  it('brings a PDF and a spreadsheet a note shows or links to, every way Obsidian writes it, and only those', () => {
    const journal = readObsidian(
      vault({
        'Taxes.md': 'Embedded ![[Receipt.pdf]], linked [[Budget.xlsx]], [the lease](papers/Lease%20signed.pdf), and ![](papers/scan.pdf).\n\nA note: [[Other]]',
        'Other.md': 'x',
        'Receipt.pdf': 10,
        'Budget.xlsx': 20,
        'papers/Lease signed.pdf': 30,
        'papers/scan.pdf': 40,
        'unused.zip': 50,
      }),
      idFor,
    );
    const entry = journal.entries.find((e) => e.title === 'Taxes')!;
    const files = inline(blocksOf(entry.bodyState)).filter((n) => n.type === 'attachmentFile');
    expect(files.map((n) => (n.type === 'attachmentFile' ? n.attrs.name : null))).toEqual(['Receipt.pdf', 'Budget.xlsx', 'the lease', 'scan.pdf']);
    expect(journal.attachments.map((a) => a.path).sort()).toEqual(['Budget.xlsx', 'Receipt.pdf', 'papers/Lease signed.pdf', 'papers/scan.pdf']);
    expect(inline(blocksOf(entry.bodyState)).some((n) => n.type === 'wrenmiLink' || n.type === 'wikiLink')).toBe(true);
    expect(files).toHaveLength(4);
    expect(journal.leftOut.other).toBe(1);
  });
});
