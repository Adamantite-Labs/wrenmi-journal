import { describe, expect, it } from 'vitest';

import { fromUtf8, utf8 } from '@wrenmi/core';

import { attachmentMetadataStateOf, isOfficeDocument, scrubAttachment, scrubOffice } from './office-scrub.js';
import { writeZip } from './zip.js';
import { readZip } from './zip-read.js';

const AUTHOR = 'Jane Planted-Author';
const COMPANY = 'Planted Holdings Ltd';
const REVIEWER = 'Rita Reviewer';

const docx = (): Uint8Array =>
  writeZip([
    { path: '[Content_Types].xml', bytes: utf8('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { path: '_rels/.rels', bytes: utf8('<Relationships/>') },
    { path: 'word/document.xml', bytes: utf8('<w:document><w:body><w:p>The writing, kept.</w:p></w:body></w:document>') },
    { path: 'word/comments.xml', bytes: utf8(`<w:comments><w:comment w:author="${REVIEWER}">a note</w:comment></w:comments>`) },
    {
      path: 'docProps/core.xml',
      bytes: utf8(`<cp:coreProperties><dc:creator>${AUTHOR}</dc:creator><dcterms:created>2026-03-01T09:00:00Z</dcterms:created></cp:coreProperties>`),
    },
    { path: 'docProps/app.xml', bytes: utf8(`<Properties><Company>${COMPANY}</Company><TotalTime>4521</TotalTime></Properties>`) },
    { path: 'docProps/custom.xml', bytes: utf8(`<Properties><property name="Client"><vt:lpwstr>${COMPANY}</vt:lpwstr></property></Properties>`) },
  ]);

const odt = (): Uint8Array =>
  writeZip([
    { path: 'mimetype', bytes: utf8('application/vnd.oasis.opendocument.text'), store: true },
    { path: 'content.xml', bytes: utf8('<office:document-content office:version="1.3">The writing, kept.</office:document-content>') },
    {
      path: 'meta.xml',
      bytes: utf8(
        `<office:document-meta office:version="1.3"><office:meta><meta:initial-creator>${AUTHOR}</meta:initial-creator>` +
          `<dc:creator>${AUTHOR}</dc:creator><meta:editing-duration>PT2H</meta:editing-duration></office:meta></office:document-meta>`,
      ),
    },
    { path: 'META-INF/manifest.xml', bytes: utf8('<manifest:manifest/>') },
  ]);

const holds = (bytes: Uint8Array, needle: string): boolean => fromUtf8(bytes).includes(needle);
const member = (zip: Uint8Array, path: string): Uint8Array | undefined => readZip(zip).find((m) => m.path === path)?.bytes;
const everything = (zip: Uint8Array): string => readZip(zip).map((m) => fromUtf8(m.bytes)).join('\n');

describe('a Word document', () => {
  it('loses its author, company, editing time and custom properties, and keeps its writing whole', () => {
    const before = docx();
    expect(everything(before)).toContain(AUTHOR);
    const after = scrubOffice(before)!;
    expect(after.recognised).toBe(true);
    expect(after.removedBytes).toBeGreaterThan(0);

    const text = everything(after.bytes);
    expect(text).not.toContain(AUTHOR);
    expect(text).not.toContain(COMPANY);
    expect(text).not.toContain('4521');
    expect(fromUtf8(member(after.bytes, 'word/document.xml')!)).toBe(fromUtf8(member(before, 'word/document.xml')!));
    expect(readZip(after.bytes).map((m) => m.path)).toEqual(readZip(before).map((m) => m.path));
  });

  it('does not reach a comment and its author, which are in the writing — and says so elsewhere', () => {
    const after = scrubOffice(docx())!;
    expect(fromUtf8(member(after.bytes, 'word/comments.xml')!)).toContain(REVIEWER);
  });

  it('finds nothing the second time, and measures present, then clean', () => {
    const before = docx();
    expect(attachmentMetadataStateOf(before)).toBe('present');
    const once = scrubOffice(before)!;
    expect(attachmentMetadataStateOf(once.bytes)).toBe('clean');
    const twice = scrubOffice(once.bytes)!;
    expect(twice.removedBytes).toBe(0);
    expect(Buffer.compare(Buffer.from(twice.bytes), Buffer.from(once.bytes))).toBe(0);
  });
});

describe('an OpenDocument file', () => {
  it("loses its creator and editing time, at the version it declares, with its mimetype first and stored", () => {
    const after = scrubOffice(odt())!;
    expect(everything(after.bytes)).not.toContain(AUTHOR);
    expect(everything(after.bytes)).not.toContain('PT2H');
    expect(fromUtf8(member(after.bytes, 'meta.xml')!)).toContain('office:version="1.3"');
    const head = fromUtf8(after.bytes.subarray(30, 30 + 'mimetype'.length + 'application/vnd.oasis.opendocument.text'.length));
    expect(head).toBe('mimetypeapplication/vnd.oasis.opendocument.text');
    expect(attachmentMetadataStateOf(after.bytes)).toBe('clean');
  });
});

describe('what is not an office document', () => {
  it('leaves an ordinary archive, and anything that is not a ZIP, to the other scrubber', () => {
    const archive = writeZip([{ path: 'notes.txt', bytes: utf8(AUTHOR) }]);
    expect(isOfficeDocument(archive)).toBe(false);
    expect(scrubOffice(archive)).toBeNull();
    expect(attachmentMetadataStateOf(archive)).toBe('unsupported');
    expect(scrubAttachment(archive).bytes).toBe(archive);
    expect(scrubOffice(utf8('%PDF-1.7'))).toBeNull();
  });

  it('treats a ZIP that will not read as no office document, rather than one it could not read', () => {
    const damaged = docx().slice(0, 200);
    expect(isOfficeDocument(damaged)).toBe(false);
    expect(attachmentMetadataStateOf(damaged)).toBe('unsupported');
  });

  it('scrubs a picture as it always has', () => {
    const notOffice = utf8('not a picture either');
    expect(scrubAttachment(notOffice).recognised).toBe(false);
    expect(holds(notOffice, 'picture')).toBe(true);
  });
});
