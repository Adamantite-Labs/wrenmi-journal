import { describe, expect, it } from 'vitest';

import fixture from '../../../../fixtures/markdown/kitchen-sink.json' with { type: 'json' };

import { documentFrom } from '../crdt/document.js';
import { utf8 } from '../crypto/bytes.js';
import { documentOf, parseMarkdown } from '../markdown/index.js';

import { pixelSize, placedSize } from './dimensions.js';
import { entryToDocx } from './docx.js';
import { entryToHtml } from './html.js';
import { ABSENT, attachedFilesOf, documentFileName, type DocumentInput } from './model.js';
import { entryToOdt } from './odt.js';

const state = Uint8Array.from(atob(fixture.state), (c) => c.charCodeAt(0));
const kitchen = documentOf(documentFrom(state)).doc;
const coupe = Uint8Array.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0x02, 0x80, 0, 0, 0x01, 0xe0, 8, 2, 0, 0, 0,
]);
const PICTURE = '0123456789abcdef0123456789abcdef';
const LINKED = 'fedcba9876543210fedcba9876543210';

function input(overrides: Partial<DocumentInput> = {}): DocumentInput {
  return {
    title: 'Kitchen sink',
    doc: kitchen,
    pictures: new Map([[PICTURE, { mediaType: 'image/png', bytes: coupe }]]),
    embeds: new Map(),
    linkTitles: new Map([[LINKED, 'That long day']]),
    ...overrides,
  };
}

function text(files: readonly { path: string; bytes: Uint8Array }[], path: string): string {
  const file = files.find((f) => f.path === path);
  if (file === undefined) throw new Error(`no ${path}`);
  return new TextDecoder().decode(file.bytes);
}

const hostile = parseMarkdown('<script>alert(1)</script> & "quotes" <b>bold?</b>\n\n```\n</pre><img src=x onerror=alert(1)>\n```\n').doc;

describe('entryToHtml', () => {
  const html = entryToHtml(input());

  it('carries the words of every block, with the picture inside the file', () => {
    expect(html).toContain('<h1 class="title">Kitchen sink</h1>');
    expect(html).toMatch(/<img alt="a yellow coupe" style="width:240px" src="data:image\/png;base64,iVBOR/);
    expect(html).toContain('<table>');
    expect(html).toContain('☐');
    expect(html).toContain('<pre><code>');
  });

  it('names nothing to fetch: every src is data, a web picture is its address in words', () => {
    for (const [, src] of html.matchAll(/\bsrc="([^"]*)"/g)) expect(src).toMatch(/^data:image\//);
    expect(html).not.toMatch(/<link\b|<script\b|@import|url\(/i);
    expect(html).toContain(`[${ABSENT.webPicture}: a web picture — https://example.com/logo.png]`);
    expect(html).toContain("default-src 'none'");
  });

  it('turns a link to another entry into its words, and keeps only web and mail links', () => {
    expect(html).toContain('That long day');
    expect(html).not.toContain('wrenmi:');
    for (const [, href] of html.matchAll(/<a href="([^"]*)"/g)) expect(href).toMatch(/^(https?|mailto):/);
  });

  it('lets nothing in an entry become markup', () => {
    const out = entryToHtml(input({ title: '<img src=x onerror=alert(1)>', doc: hostile }));
    expect(out).not.toMatch(/<script>|<img src=x|<b>bold/);
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('says what it does not carry rather than leaving a gap', () => {
    const out = entryToHtml(input({ pictures: new Map() }));
    expect(out).toContain(`[${ABSENT.missingPicture}]`);
    const heic = entryToHtml(input({ pictures: new Map([[PICTURE, { mediaType: 'image/heic', bytes: coupe }]]) }));
    expect(heic).toContain(`[${ABSENT.undrawablePicture}]`);
  });

  it('draws a formula with the renderer it is given, and as its source without one', () => {
    const doc = parseMarkdown('Inline $x^2$ here.\n\n$$\n\\frac{a}{b}\n$$\n').doc;
    expect(entryToHtml(input({ doc }))).toContain('<code>x^2</code>');
    const drawn = entryToHtml(input({ doc }), { renderMath: (tex, display) => `<math data-display="${display}">${tex.length}</math>` });
    expect(drawn).toContain('<math data-display="false">3</math>');
    expect(drawn).toContain('<math data-display="true">');
  });

  it('draws an embedded entry one level deep, and an embed inside it as its title', () => {
    const outer = parseMarkdown(`!<wrenmi:entry/${LINKED}>\n`).doc;
    const inner = parseMarkdown(`The inner words.\n\n!<wrenmi:entry/${LINKED}>\n`).doc;
    const out = entryToHtml(input({ doc: outer, embeds: new Map([[LINKED, { title: 'Inner', doc: inner }]]) }));
    expect(out.match(/The inner words\./g)).toHaveLength(1);
    expect(out.match(/embed-title">Inner/g)).toHaveLength(2);
    expect(entryToHtml(input({ doc: outer }))).toContain(ABSENT.missingEmbed);
  });
});

describe('entryToOdt', () => {
  const files = entryToOdt(input());

  it('is a package: mimetype first and stored, a manifest naming every part', () => {
    expect(files[0]).toMatchObject({ path: 'mimetype', store: true });
    expect(text(files, 'mimetype')).toBe('application/vnd.oasis.opendocument.text');
    const manifest = text(files, 'META-INF/manifest.xml');
    for (const file of files.filter((f) => f.path !== 'mimetype' && f.path !== 'META-INF/manifest.xml')) {
      expect(manifest).toContain(`manifest:full-path="${file.path}"`);
    }
    expect(files.map((f) => f.path)).toContain(`Pictures/${PICTURE}.png`);
  });

  it('carries no metadata part, so no author, generator or date is set', () => {
    expect(files.map((f) => f.path)).not.toContain('meta.xml');
    const all = files.filter((f) => f.path.endsWith('.xml')).map((f) => new TextDecoder().decode(f.bytes)).join('');
    expect(all).not.toMatch(/meta:|dc:date|generator|Wrenmi Journal/i);
  });

  it('carries the words, and nothing an entry holds becomes markup', () => {
    const content = text(files, 'content.xml');
    expect(content).toContain('<text:p text:style-name="Title">Kitchen sink</text:p>');
    expect(content).toContain('That long day');
    const out = text(entryToOdt(input({ title: '<x/>', doc: hostile })), 'content.xml');
    expect(out).not.toMatch(/<script>|<b>|<x\/>/);
  });

  it('drops what XML cannot hold rather than writing a file nobody can open', () => {
    const doc = parseMarkdown('a\u0001b\u0008c\ud800d\n').doc;
    expect(text(entryToOdt(input({ doc })), 'content.xml')).toContain('abcd');
  });
});

describe('entryToDocx', () => {
  const files = entryToDocx(input());

  it('is a package without docProps, so no author, program or date is set', () => {
    const paths = files.map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(['[Content_Types].xml', '_rels/.rels', 'word/document.xml', 'word/styles.xml', 'word/numbering.xml']));
    expect(paths.some((p) => p.startsWith('docProps/'))).toBe(false);
    expect(paths).toContain(`word/media/${PICTURE}.png`);
  });

  it('relates every picture and link it uses, and links only to the web and mail', () => {
    const document = text(files, 'word/document.xml');
    const rels = text(files, 'word/_rels/document.xml.rels');
    for (const [, id] of document.matchAll(/r:(?:embed|id)="([^"]+)"/g)) expect(rels).toContain(`Id="${id}"`);
    for (const [, target] of rels.matchAll(/Target="([^"]+)" TargetMode="External"/g)) expect(target).toMatch(/^(https?|mailto):/);
  });

  it('starts each ordered list from its own number', () => {
    const doc = parseMarkdown('3. three\n4. four\n\npara\n\n1. one\n').doc;
    const numbering = text(entryToDocx(input({ doc })), 'word/numbering.xml');
    expect(numbering).toMatch(/w:numId="1"><w:abstractNumId w:val="1"\/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"\/>/);
    expect(numbering).toMatch(/w:numId="2"><w:abstractNumId w:val="1"\/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"\/>/);
  });

  it('lets nothing an entry holds become markup', () => {
    const out = text(entryToDocx(input({ title: '</w:t><w:b/>', doc: hostile })), 'word/document.xml');
    expect(out).not.toContain('</w:t><w:b/>');
    expect(out).toContain('&lt;/w:t&gt;&lt;w:b/&gt;');
  });
});

describe('picture sizes', () => {
  it('reads a PNG, a GIF and a JPEG header, and places a picture no wider than the page', () => {
    expect(pixelSize('image/png', coupe)).toEqual({ width: 640, height: 480 });
    expect(pixelSize('image/gif', utf8('GIF89a\u0010\u0000\u0008\u0000'))).toEqual({ width: 16, height: 8 });
    const jpeg = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 30, 0, 40, 3, 0, 0, 0]);
    expect(pixelSize('image/jpeg', jpeg)).toEqual({ width: 40, height: 30 });
    expect(placedSize({ width: 4000, height: 2000 }, null)).toEqual({ widthCm: 16, heightCm: 8 });
    expect(placedSize(null, null)).toEqual({ widthCm: 12, heightCm: 9 });
    expect(pixelSize('image/png', utf8('not a png'))).toBeNull();
  });
});

describe('documentFileName', () => {
  it('suggests the title, with nothing a file system reads as structure', () => {
    expect(documentFileName('Letter to the bank', 'pdf')).toBe('Letter to the bank.pdf');
    expect(documentFileName('../../etc/passwd', 'odt')).toBe('etc passwd.odt');
    expect(documentFileName('a\u0000b:c', 'docx')).toBe('a b c.docx');
    expect(documentFileName('   ', 'html')).toBe('Untitled.html');
  });
});

describe('an entry out with its attachments', () => {
  const RECEIPT = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const MEMO = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  const withFiles = parseMarkdown(
    `The receipts: ![Receipt March.pdf](wrenmi:file/${RECEIPT})\n\n- and a memo ![Memo](wrenmi:audio/${MEMO})\n`,
  ).doc;
  const attached = new Map([
    [RECEIPT, 'attachments/Receipt March.pdf'],
    [MEMO, 'attachments/Memo.m4a'],
  ]);

  it('finds every file and recording once, inside a list as at the top', () => {
    expect(attachedFilesOf(withFiles).map((f) => f.blobId)).toEqual([RECEIPT, MEMO]);
  });

  it('links each from the web page by a relative path, and says it is attached', () => {
    const html = entryToHtml(input({ doc: withFiles, attached }));
    expect(html).toContain('<a class="attached" href="attachments/Receipt%20March.pdf">[Attached: Receipt March.pdf]</a>');
    expect(html).toContain('href="attachments/Memo.m4a"');
    expect(html).not.toContain(ABSENT.file);
    expect(entryToHtml(input({ doc: withFiles }))).toContain(`${ABSENT.file}: Receipt March.pdf`);
  });

  it('links from an OpenDocument file one folder up, out of its own package, and from Word beside it', () => {
    const odt = text(entryToOdt(input({ doc: withFiles, attached })), 'content.xml');
    expect(odt).toContain('xlink:href="../attachments/Receipt%20March.pdf"');
    const docx = entryToDocx(input({ doc: withFiles, attached }));
    expect(text(docx, 'word/_rels/document.xml.rels')).toContain('Target="attachments/Receipt%20March.pdf" TargetMode="External"');
    expect(text(docx, 'word/document.xml')).toContain('[Attached: Receipt March.pdf]');
  });

  it('says a renamed file by its new name, attached or not', () => {
    const fileNames = new Map([[RECEIPT, 'Receipt April.pdf']]);
    expect(entryToHtml(input({ doc: withFiles, attached, fileNames }))).toContain('[Attached: Receipt April.pdf]');
    const alone = entryToHtml(input({ doc: withFiles, fileNames }));
    expect(alone).toContain(`${ABSENT.file}: Receipt April.pdf`);
    expect(alone).not.toContain('Receipt March');
    expect(alone).toContain(`${ABSENT.audio}: Memo`);
  });
});

describe('a link to another entry in the same export', () => {
  const doc = parseMarkdown(`See <wrenmi:entry/${LINKED}> and <wrenmi:notebook/${LINKED}>.\n`).doc;
  const linked = input({ doc, entryLinks: new Map([[LINKED, '../Days/That%20long%20day.html']]) });

  it('goes to its document in every format, by its title, and a notebook stays words', () => {
    expect(entryToHtml(linked)).toContain('<a class="entry-link" href="../Days/That%20long%20day.html">That long day</a>');
    expect(text(entryToDocx(linked), 'word/_rels/document.xml.rels')).toContain('Target="../Days/That%20long%20day.html" TargetMode="External"');
    expect(text(entryToOdt(linked), 'content.xml')).toContain('<text:a xlink:type="simple" xlink:href="../Days/That%20long%20day.html">That long day</text:a>');
  });

  it('is its words alone without one', () => {
    expect(entryToHtml(input({ doc }))).not.toContain('class="entry-link"');
  });
});
