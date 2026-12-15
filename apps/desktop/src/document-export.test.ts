import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  attachmentPaths,
  blankPdfInfo,
  bundledFontFaces,
  documentPlan,
  pdfDate,
  PdfMetadataError,
  entryHref,
  relativeEntryLinks,
  relativePdfLinks,
  writeDocumentFile,
  writeDocumentFolder,
} from './document-export.js';

const root = resolve(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
let scratch: string;

beforeEach(() => {
  const base = join(root, 'apps', 'desktop', 'build', 'test-scratch');
  mkdirSync(base, { recursive: true });
  scratch = mkdtempSync(join(base, 'document-'));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

function skiaPdf(info: string, extra = ''): Uint8Array {
  return new TextEncoder().encode(
    `%PDF-1.4\n1 0 obj\n<</Type /Catalog>>\nendobj\n${extra}7 0 obj\n${info}\nendobj\nxref\n0 1\ntrailer\n<</Size 8 /Root 1 0 R /Info 7 0 R>>\nstartxref\n0\n%%EOF\n`,
  );
}

const CHROMIUM_INFO =
  `<</Title (${'x'.repeat(4200)})\n/Creator (Chromium)\n/Producer (Skia/PDF m150)\n` +
  `/CreationDate (D:20261101201347+00'00')\n/ModDate (D:20261101201347+00'00')>>`;

describe('blankPdfInfo', () => {
  it('leaves only the title: no program, no version, no dates, and every byte offset where it was', () => {
    const before = skiaPdf(CHROMIUM_INFO);
    const after = blankPdfInfo(before, 'Letter to the bank');
    expect(after.length).toBe(before.length);
    const text = new TextDecoder('latin1').decode(after);
    expect(text).not.toMatch(/Creator|Producer|CreationDate|ModDate|Chromium|Skia|2026/);
    const hex = Buffer.from('Letter to the bank', 'utf16le').swap16().toString('hex').toUpperCase();
    expect(text).toContain(`/Title <FEFF${hex}>`);
    expect(text.indexOf('endobj\nxref')).toBe(new TextDecoder('latin1').decode(before).indexOf('endobj\nxref'));
  });

  it('writes any title, in any script, with nothing in it read as syntax', () => {
    const text = new TextDecoder('latin1').decode(blankPdfInfo(skiaPdf(CHROMIUM_INFO), 'Café (draft) \\ 日本'));
    expect(text).toMatch(/\/Title <FEFF[0-9A-F]+>>>/);
    expect(text).not.toContain('(draft)');
  });

  it('cuts a title short rather than overrun the room, and writes an empty dictionary when none fits', () => {
    const tight = skiaPdf('<</Title (xx) /Creator (Chromium)>>');
    const text = new TextDecoder('latin1').decode(blankPdfInfo(tight, 'A much longer title than fits'));
    expect(text).not.toContain('Chromium');
    expect(blankPdfInfo(tight, 'A much longer title than fits').length).toBe(tight.length);
  });

  it('dates an entry’s PDF with the entry’s two dates, never the export’s', () => {
    const before = skiaPdf(CHROMIUM_INFO);
    const dates = { createdAt: Date.UTC(2023, 4, 17, 9, 30, 5), updatedAt: Date.UTC(2023, 5, 1, 18, 0, 0) };
    const after = blankPdfInfo(before, 'Letter to the bank', dates);
    expect(after.length).toBe(before.length);
    const text = new TextDecoder('latin1').decode(after);
    expect(text).toContain('/CreationDate (D:20230517093005Z)/ModDate (D:20230601180000Z)/Title <FEFF');
    expect(text).not.toMatch(/Chromium|Skia|2026/);
  });

  it('writes a PDF date in UTC, padded, as the format spells it', () => {
    expect(pdfDate(Date.UTC(2009, 0, 2, 3, 4, 5))).toBe('D:20090102030405Z');
  });

  it('refuses rather than guesses: no trailer, no dictionary, or XMP metadata anywhere', () => {
    expect(() => blankPdfInfo(new TextEncoder().encode('%PDF-1.4\n%%EOF'), 't')).toThrow(PdfMetadataError);
    const noInfo = new TextEncoder().encode('%PDF-1.4\ntrailer\n<</Size 1>>\n%%EOF');
    expect(() => blankPdfInfo(noInfo, 't')).toThrow(PdfMetadataError);
    const xmp = skiaPdf(CHROMIUM_INFO, '9 0 obj\n<</Type /Metadata /Subtype /XML /Length 0>>\nstream\nendstream\nendobj\n');
    expect(() => blankPdfInfo(xmp, 't')).toThrow(/XMP/);
  });
});

describe('writeDocumentFile', () => {
  it('writes the whole document where it was asked, and nothing beside it', async () => {
    const at = join(scratch, 'letter.pdf');
    await writeDocumentFile(at, new TextEncoder().encode('whole'));
    expect(readFileSync(at, 'utf8')).toBe('whole');
    expect(readdirSync(scratch)).toEqual(['letter.pdf']);
  });

  it('replaces a file the person agreed to replace, in one step', async () => {
    const at = join(scratch, 'letter.pdf');
    writeFileSync(at, 'old');
    await writeDocumentFile(at, new TextEncoder().encode('new'));
    expect(readFileSync(at, 'utf8')).toBe('new');
    expect(readdirSync(scratch)).toEqual(['letter.pdf']);
  });

  it('gives the file its entry’s time, not the moment it was written', async () => {
    const at = join(scratch, 'letter.pdf');
    const written = Date.UTC(2023, 4, 17, 9, 30, 0);
    await writeDocumentFile(at, new TextEncoder().encode('whole'), written);
    expect(statSync(at).mtimeMs).toBe(written);
    expect(readdirSync(scratch)).toEqual(['letter.pdf']);
  });

  it('leaves nothing behind, and the old file as it was, when the write cannot finish', async () => {
    const at = join(scratch, 'taken');
    mkdirSync(at);
    writeFileSync(join(at, 'inside'), 'kept');
    await expect(writeDocumentFile(at, new TextEncoder().encode('new'))).rejects.toThrow();
    expect(readdirSync(scratch)).toEqual(['taken']);
    expect(readFileSync(join(at, 'inside'), 'utf8')).toBe('kept');
  });
});

describe('bundledFontFaces', () => {
  it('takes the text face and the maths face from the bundle, pointed at the print page, and nothing else', async () => {
    mkdirSync(join(scratch, 'assets'));
    writeFileSync(
      join(scratch, 'assets', 'index-abc.css'),
      '@font-face{font-family:Inter;src:url(./inter-latin-AB12.woff2)format("woff2");unicode-range:U+0-FF}' +
        '@font-face{font-family:Libre Baskerville;src:url(./libre-x.woff2)format("woff2")}' +
        '@font-face{font-family:STIX Two Math;src:url(./stix-Y.woff2)format("woff2")}' +
        '@font-face{font-family:Inter;src:url(https://example.com/x.woff2)}',
    );
    const faces = await bundledFontFaces(scratch, 'app://print/assets/');
    expect(faces).toContain('url(app://print/assets/inter-latin-AB12.woff2)');
    expect(faces).toContain('url(app://print/assets/stix-Y.woff2)');
    expect(faces).not.toContain('libre');
    expect(faces).not.toContain('app://print/assets/https');
  });

  it('is empty where there is no bundle, and the host’s faces are used', async () => {
    expect(await bundledFontFaces(join(scratch, 'nowhere'), 'app://print/assets/')).toBe('');
  });
});

describe('the whole journal as documents', () => {
  const id = (n: number) => String(n).padStart(32, '0');

  it('puts each entry in a folder per notebook, as the tree has them, and tells two of a name apart', () => {
    const notebooks = [
      { docId: id(1), title: 'Travel', parentId: null },
      { docId: id(2), title: 'Rome: 2025', parentId: id(1) },
    ];
    const plan = documentPlan(
      [
        { docId: id(10), title: 'Day 1', notebookId: id(2) },
        { docId: id(11), title: 'day 1', notebookId: id(2) },
        { docId: id(12), title: '../escape', notebookId: id(1) },
        { docId: id(13), title: '', notebookId: null },
      ],
      notebooks,
      'pdf',
    );
    expect(plan.map((p) => p.path)).toEqual([
      'Travel/Rome 2025/Day 1.pdf',
      'Travel/Rome 2025/day 1 (2).pdf',
      'Travel/escape.pdf',
      'Untitled.pdf',
    ]);
  });

  it('ends on a notebook tree that loops rather than spinning', () => {
    const plan = documentPlan(
      [{ docId: id(10), title: 'A', notebookId: id(1) }],
      [
        { docId: id(1), title: 'One', parentId: id(2) },
        { docId: id(2), title: 'Two', parentId: id(1) },
      ],
      'odt',
    );
    expect(plan[0]?.path.endsWith('/A.odt')).toBe(true);
  });

  it('writes into the chosen folder, and on a failure removes what it made and nothing else', async () => {
    const root = join(scratch, 'out');
    mkdirSync(root);
    writeFileSync(join(root, 'mine.txt'), 'kept');
    await writeDocumentFolder(root, [
      { path: 'Travel/Day 1.html', bytes: new TextEncoder().encode('one') },
      { path: 'Top.html', bytes: new TextEncoder().encode('two') },
    ]);
    expect(readFileSync(join(root, 'Travel', 'Day 1.html'), 'utf8')).toBe('one');
    expect(statSync(join(root, 'Top.html')).mtime.getFullYear()).toBeGreaterThan(2024);
    const dated = join(scratch, 'dated');
    mkdirSync(dated);
    await writeDocumentFolder(dated, [{ path: 'Old/Entry.html', bytes: new TextEncoder().encode('x'), entryTime: Date.UTC(2023, 0, 1) }]);
    expect(statSync(join(dated, 'Old', 'Entry.html')).mtimeMs).toBe(Date.UTC(2023, 0, 1));

    await expect(
      writeDocumentFolder(root, [
        { path: 'New/First.html', bytes: new TextEncoder().encode('x') },
        { path: 'Top.html', bytes: new TextEncoder().encode('y') },
      ]),
    ).rejects.toThrow();
    expect(readdirSync(root).sort()).toEqual(['Top.html', 'Travel', 'mine.txt']);
    expect(readFileSync(join(root, 'Top.html'), 'utf8')).toBe('two');
  });
});

describe('an entry out with its attachments', () => {
  it('puts each file under attachments/ by its name, once each, safe on any file system', () => {
    const paths = attachmentPaths([
      { blobId: 'a', name: 'Receipt.pdf', extension: 'pdf' },
      { blobId: 'b', name: 'receipt.pdf', extension: 'pdf' },
      { blobId: 'c', name: 'A/B: "C".csv', extension: 'csv' },
      { blobId: 'd', name: null, extension: 'm4a' },
      { blobId: 'e', name: '.hidden', extension: 'txt' },
      { blobId: 'f', name: 'CON', extension: 'txt' },
    ]);
    expect([...paths.values()]).toEqual([
      'attachments/Receipt.pdf',
      'attachments/receipt-2.pdf',
      'attachments/A-B-C.csv',
      'attachments/File.m4a',
      'attachments/hidden.txt',
      'attachments/File-CON.txt',
    ]);
  });

  it('names files with nothing a link has to escape, so every viewer finds them', () => {
    const paths = attachmentPaths([
      { blobId: 'a', name: 'some text here.txt', extension: 'txt' },
      { blobId: 'b', name: 'Το τραγούδι μου.mp3', extension: 'mp3' },
      { blobId: 'c', name: 'Привет, мир.ogg', extension: 'ogg' },
      { blobId: 'd', name: 'Café déjà vu.pdf', extension: 'pdf' },
      { blobId: 'e', name: '日記.png', extension: 'png' },
    ]);
    expect([...paths.values()]).toEqual([
      'attachments/some-text-here.txt',
      'attachments/To-tragoudi-mou.mp3',
      'attachments/Privet-mir.ogg',
      'attachments/Cafe-deja-vu.pdf',
      'attachments/File.png',
    ]);
    for (const path of paths.values()) expect(encodeURIComponent(path.slice('attachments/'.length))).toBe(path.slice('attachments/'.length));
  });

  it('takes a dot inside a name as part of it, and keeps the file its extension', () => {
    const paths = attachmentPaths([
      { blobId: 'a', name: 'TUS feat. Remis Xantos - ΜΗ ΡΩΤΑΣ ΠΩΣ ΠΕΡΝΑΩ (SCHAU HIN)', extension: 'mp3' },
      { blobId: 'b', name: 'St. Louis', extension: 'webp' },
      { blobId: 'c', name: 'v1.2 notes', extension: 'md' },
      { blobId: 'd', name: 'Holiday.JPEG', extension: 'jpg' },
      { blobId: 'e', name: 'song.opus', extension: 'ogg' },
      { blobId: 'f', name: 'notes.final', extension: 'pdf' },
      { blobId: 'g', name: 'data.xyz', extension: 'bin' },
      { blobId: 'h', name: 'Wait…', extension: 'txt' },
    ]);
    expect([...paths.values()]).toEqual([
      'attachments/TUS-feat.-Remis-Xantos-MI-ROTAS-POS-PERNAO-SCHAU-HIN.mp3',
      'attachments/St.-Louis.webp',
      'attachments/v1.2-notes.md',
      'attachments/Holiday.JPEG',
      'attachments/song.opus',
      'attachments/notes.final.pdf',
      'attachments/data.xyz',
      'attachments/Wait.txt',
    ]);
  });

  it("makes a PDF's links to the print page relative without moving a byte", () => {
    const pdf = new TextEncoder().encode('1 0 obj << /A << /S /URI /URI (app://print/attachments/Receipt.pdf) >> >> endobj /URI(app://print/attachments/x.m4a)');
    const out = relativePdfLinks(pdf, 'app://print');
    expect(out.length).toBe(pdf.length);
    const text = new TextDecoder().decode(out);
    expect(text).toContain('/URI (././././././attachments/Receipt.pdf)');
    expect(text).toContain('/URI(././././././attachments/x.m4a)');
    expect(text).not.toContain('app://print');
    const web = new TextEncoder().encode('/URI (https://example.org/)');
    expect(relativePdfLinks(web, 'app://print')).toBe(web);
  });
});

describe('links between the documents of one export', () => {
  it('goes from one document to another by a path from its own folder, each part escaped', () => {
    expect(entryHref('Trips/Lisbon.html', 'Trips/Porto day.html', 'html', 'app://print')).toBe('Porto%20day.html');
    expect(entryHref('Trips/Spain/Madrid.docx', 'Home/Ταξίδι.docx', 'docx', 'app://print')).toBe('../../Home/%CE%A4%CE%B1%CE%BE%CE%AF%CE%B4%CE%B9.docx');
    expect(entryHref('Lisbon.odt', 'Trips/Porto.odt', 'odt', 'app://print')).toBe('../Trips/Porto.odt');
  });

  it('makes a PDF\'s link relative afterwards, at the length Chromium wrote it, for any depth', () => {
    for (const [from, to] of [
      ['Lisbon.pdf', 'Trips/Porto day.pdf'],
      ['Trips/Lisbon.pdf', 'Porto.pdf'],
      ['A/B/C/D/E/Lisbon.pdf', 'Porto.pdf'],
      ['A/B/Lisbon.pdf', 'A/Porto.pdf'],
    ] as const) {
      const href = entryHref(from, to, 'pdf', 'app://print');
      expect(href.startsWith('app://print/')).toBe(true);
      const pdf = new TextEncoder().encode(`<< /URI (${href}) >> /URI (https://example.org/)`);
      const out = relativeEntryLinks(pdf, from, 'app://print');
      expect(out.length).toBe(pdf.length);
      const written = /\/URI \(([^)]*)\)/.exec(new TextDecoder().decode(out))![1]!;
      const resolved = new URL(written, `file:///export/${from}`).pathname;
      expect(decodeURIComponent(resolved)).toBe(`/export/${to}`);
      expect(new TextDecoder().decode(out)).toContain('/URI (https://example.org/)');
    }
  });
});
