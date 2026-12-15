import type { ExportFile } from '../export/model.js';
import type { Block, InlineNode, Mark } from '../markdown/model.js';
import { isAllowedHref } from '../markdown/model.js';

import { pixelSize, placedSize } from './dimensions.js';
import { ABSENT, DRAWABLE_PICTURES, entryHrefOf, fileOrAudio, linkWords, relativeHref, wikiWords, type DocumentInput } from './model.js';
import { XML_HEAD, utf8Bytes, xml } from './xml.js';

const NS =
  'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
  'xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" ' +
  'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" ' +
  'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" ' +
  'xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" ' +
  'xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" ' +
  'xmlns:xlink="http://www.w3.org/1999/xlink" ' +
  'xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0" ' +
  'office:version="1.3"';

export const ODT_MEDIA_TYPE = 'application/vnd.oasis.opendocument.text';

const MARK_PROPS: Readonly<Record<Exclude<Mark['type'], 'link'>, string>> = {
  bold: 'fo:font-weight="bold"',
  italic: 'fo:font-style="italic"',
  strike: 'style:text-line-through-style="solid"',
  underline: 'style:text-underline-style="solid" style:text-underline-width="auto" style:text-underline-color="font-color"',
  highlight: 'fo:background-color="#fbe9a6"',
  superscript: 'style:text-position="super 58%"',
  subscript: 'style:text-position="sub 58%"',
  code: 'style:font-name="Mono"',
};

export function entryToOdt(input: DocumentInput): ExportFile[] {
  const writer = new OdtWriter(input);
  const title = input.title.trim();
  const body = (title === '' ? '' : `<text:p text:style-name="Title">${xml(title)}</text:p>`) + writer.blocks(input.doc.content, 0, 'Text_20_body');

  const content =
    XML_HEAD +
    `<office:document-content ${NS}>` +
    '<office:font-face-decls><style:font-face style:name="Mono" svg:font-family="\'DejaVu Sans Mono\'" style:font-family-generic="modern" style:font-pitch="fixed"/></office:font-face-decls>' +
    `<office:automatic-styles>${writer.automaticStyles()}</office:automatic-styles>` +
    `<office:body><office:text>${body}</office:text></office:body></office:document-content>`;

  const files: ExportFile[] = [
    { path: 'mimetype', bytes: utf8Bytes(ODT_MEDIA_TYPE), store: true },
    { path: 'content.xml', bytes: utf8Bytes(content) },
    { path: 'styles.xml', bytes: utf8Bytes(STYLES) },
  ];
  const pictureEntries = writer.pictureFiles();
  files.push(...pictureEntries.map(([path, bytes]) => ({ path, bytes })));
  files.push({
    path: 'META-INF/manifest.xml',
    bytes: utf8Bytes(
      XML_HEAD +
        '<manifest:manifest xmlns:manifest="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0" manifest:version="1.3">' +
        `<manifest:file-entry manifest:full-path="/" manifest:version="1.3" manifest:media-type="${ODT_MEDIA_TYPE}"/>` +
        '<manifest:file-entry manifest:full-path="content.xml" manifest:media-type="text/xml"/>' +
        '<manifest:file-entry manifest:full-path="styles.xml" manifest:media-type="text/xml"/>' +
        pictureEntries.map(([path, , mediaType]) => `<manifest:file-entry manifest:full-path="${path}" manifest:media-type="${mediaType}"/>`).join('') +
        '</manifest:manifest>',
    ),
  });
  return files;
}

class OdtWriter {
  private readonly spanStyles = new Map<string, string>();
  private readonly pictures = new Map<string, readonly [string, Uint8Array, string]>();
  private lists = 0;
  private frames = 0;
  private readonly notesPlaced = new Set<number>();

  constructor(private readonly input: DocumentInput) {}

  automaticStyles(): string {
    let out = '';
    for (const [key, name] of this.spanStyles) {
      const props = key.split(',').map((mark) => MARK_PROPS[mark as keyof typeof MARK_PROPS]).join(' ');
      out += `<style:style style:name="${name}" style:family="text"><style:text-properties ${props}/></style:style>`;
    }
    return out;
  }

  pictureFiles(): (readonly [string, Uint8Array, string])[] {
    return [...this.pictures.values()];
  }

  blocks(blocks: readonly Block[], depth: number, style: string): string {
    return blocks.map((block) => this.block(block, depth, style)).join('');
  }

  private block(block: Block, depth: number, style: string): string {
    switch (block.type) {
      case 'paragraph':
        return `<text:p text:style-name="${style}">${this.inline(block.content)}</text:p>`;
      case 'heading':
        return `<text:h text:style-name="Heading_20_${block.attrs.level}" text:outline-level="${block.attrs.level}">${this.inline(block.content)}</text:h>`;
      case 'blockquote':
        return this.blocks(block.content, depth, 'Quotations');
      case 'bulletList':
      case 'taskList':
        return `<text:list text:style-name="Bullets">${this.items(block.content, depth, style, null)}</text:list>`;
      case 'orderedList':
        return `<text:list text:style-name="Numbers">${this.items(block.content, depth, style, block.attrs.start)}</text:list>`;
      case 'listItem':
      case 'taskItem':
        return this.items([block], depth, style, null);
      case 'codeBlock':
      case 'keptAsWritten':
        return `<text:p text:style-name="Preformatted_20_Text">${lines(block.text)}</text:p>`;
      case 'horizontalRule':
        return '<text:p text:style-name="Horizontal_20_Line"/>';
      case 'table':
        return this.table(block.content, depth);
      case 'tableRow':
      case 'tableCell':
      case 'tableHeader':
        return this.table([], depth);
      case 'callout': {
        const heading = block.attrs.title ?? block.attrs.kind.replace(/^./, (c) => c.toUpperCase());
        return `<text:p text:style-name="Callout_20_Title">${xml(heading)}</text:p>${this.blocks(block.content, depth, 'Callout')}`;
      }
      case 'mathBlock':
        return `<text:p text:style-name="Preformatted_20_Text">${lines(block.attrs.tex)}</text:p>`;
      case 'entryEmbed': {
        const embed = this.input.embeds.get(block.attrs.docId);
        if (embed === undefined) return `<text:p text:style-name="${style}">${xml(`[${ABSENT.missingEmbed}]`)}</text:p>`;
        const inner = depth === 0 ? this.blocks(embed.doc.content, depth + 1, 'Callout') : '';
        return `<text:p text:style-name="Callout_20_Title">${xml(embed.title)}</text:p>${inner}`;
      }
    }
  }

  private items(items: readonly Block[], depth: number, style: string, start: number | null): string {
    return items
      .map((item, i) => {
        if (item.type !== 'listItem' && item.type !== 'taskItem') return '';
        const startAt = start !== null && i === 0 && start !== 1 ? ` text:start-value="${Math.trunc(start)}"` : '';
        let content = this.blocks(item.content, depth, style === 'Text_20_body' ? 'List_20_Contents' : style);
        if (item.type === 'taskItem') {
          content = content.replace(/^(<text:p [^>]*>)/, `$1${item.attrs.checked ? '☒' : '☐'} `);
        }
        return `<text:list-item${startAt}>${content}</text:list-item>`;
      })
      .join('');
  }

  private table(rows: readonly Block[], depth: number): string {
    const width = Math.max(1, ...rows.map((row) => (row.type === 'tableRow' ? row.content.length : 0)));
    const header = rows[0]?.type === 'tableRow' && rows[0].content.every((cell) => cell.type === 'tableHeader');
    const row = (r: Block): string =>
      r.type !== 'tableRow'
        ? ''
        : '<table:table-row>' +
          Array.from({ length: width }, (_, i) => {
            const cell = r.content[i];
            const inner = cell === undefined ? '<text:p/>' : this.blocks(cell.content, depth, cell.type === 'tableHeader' ? 'Table_20_Heading' : 'Table_20_Contents');
            return `<table:table-cell table:style-name="Cell" office:value-type="string">${inner}</table:table-cell>`;
          }).join('') +
          '</table:table-row>';
    const [first, ...rest] = rows;
    return (
      `<table:table table:name="Table${++this.lists}">` +
      `<table:table-column table:number-columns-repeated="${width}"/>` +
      (header && first !== undefined ? `<table:table-header-rows>${row(first)}</table:table-header-rows>${rest.map(row).join('')}` : rows.map(row).join('')) +
      '</table:table>'
    );
  }

  private inline(nodes: readonly InlineNode[]): string {
    return nodes.map((node) => this.inlineNode(node)).join('');
  }

  private inlineNode(node: InlineNode): string {
    switch (node.type) {
      case 'text':
        return this.run(spaced(node.text), node.marks ?? []);
      case 'hardBreak':
        return '<text:line-break/>';
      case 'attachmentImage':
        return this.picture(node.attrs.blobId, node.attrs.alt, node.attrs.width);
      case 'attachmentAudio':
      case 'attachmentFile': {
        const said = fileOrAudio(this.input, node, node.type === 'attachmentFile' ? 'file' : 'audio');
        return said.path === null
          ? xml(`[${said.words}]`)
          : `<text:a xlink:type="simple" xlink:href="${xml(`../${relativeHref(said.path)}`)}">${xml(`[${said.words}]`)}</text:a>`;
      }
      case 'webPicture': {
        const alt = node.attrs.alt?.trim();
        const words = alt === undefined || alt === '' ? ABSENT.webPicture : `${ABSENT.webPicture}: ${alt}`;
        return xml(`[${words} — ${node.attrs.src}]`);
      }
      case 'wrenmiLink': {
        const href = entryHrefOf(this.input, node.attrs);
        const words = xml(linkWords(node.attrs, this.input.linkTitles));
        return href === null ? words : `<text:a xlink:type="simple" xlink:href="${xml(href)}">${words}</text:a>`;
      }
      case 'wikiLink':
        return xml(wikiWords(node.attrs));
      case 'mathInline':
        return this.run(spaced(node.attrs.tex), [{ type: 'code' }]);
      case 'noteRef': {
        const note = this.input.notes?.get(node.attrs.id);
        if (note === undefined) return '';
        if (this.notesPlaced.has(note.number)) return `<text:span text:style-name="Footnote_20_anchor">${note.number}</text:span>`;
        this.notesPlaced.add(note.number);
        const body = note.content.length === 0 ? '<text:p text:style-name="Footnote"/>' : this.blocks(note.content, 1, 'Footnote');
        return (
          `<text:note text:id="ftn${note.number}" text:note-class="footnote">` +
          `<text:note-citation>${note.number}</text:note-citation><text:note-body>${body}</text:note-body></text:note>`
        );
      }
    }
  }

  private run(text: string, marks: readonly Mark[]): string {
    const link = marks.find((mark): mark is Extract<Mark, { type: 'link' }> => mark.type === 'link');
    const styled = marks.filter((mark) => mark.type !== 'link').map((mark) => mark.type);
    let out = text;
    if (styled.length > 0) {
      const key = styled.join(',');
      let name = this.spanStyles.get(key);
      if (name === undefined) {
        name = `T${this.spanStyles.size + 1}`;
        this.spanStyles.set(key, name);
      }
      out = `<text:span text:style-name="${name}">${out}</text:span>`;
    }
    if (link !== undefined && isAllowedHref(link.attrs.href)) {
      out = `<text:a xlink:type="simple" xlink:href="${xml(link.attrs.href)}">${out}</text:a>`;
    }
    return out;
  }

  private picture(blobId: string, alt: string | null, widthPx: number | null): string {
    const picture = this.input.pictures.get(blobId);
    if (picture === undefined) return xml(`[${ABSENT.missingPicture}]`);
    const extension = DRAWABLE_PICTURES.get(picture.mediaType);
    if (extension === undefined) return xml(`[${ABSENT.undrawablePicture}]`);
    const path = `Pictures/${blobId}.${extension === 'jpeg' ? 'jpg' : extension}`;
    this.pictures.set(blobId, [path, picture.bytes, picture.mediaType]);
    const { widthCm, heightCm } = placedSize(pixelSize(picture.mediaType, picture.bytes), widthPx);
    return (
      `<draw:frame draw:name="Picture${++this.frames}" text:anchor-type="as-char" svg:width="${widthCm.toFixed(3)}cm" svg:height="${heightCm.toFixed(3)}cm">` +
      `<draw:image xlink:href="${path}" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/>` +
      (alt === null || alt.trim() === '' ? '' : `<svg:desc>${xml(alt)}</svg:desc>`) +
      '</draw:frame>'
    );
  }
}

function spaced(text: string): string {
  return xml(text)
    .replace(/\t/g, '<text:tab/>')
    .replace(/ {2,}/g, (run) => ` <text:s text:c="${run.length - 1}"/>`)
    .replace(/^ /, '<text:s/>');
}

function lines(text: string): string {
  return text
    .split('\n')
    .map((line) => spaced(line))
    .join('<text:line-break/>');
}

const STYLES =
  XML_HEAD +
  `<office:document-styles ${NS}>` +
  '<office:font-face-decls>' +
  '<style:font-face style:name="Sans" svg:font-family="Inter, \'Liberation Sans\', Arial" style:font-family-generic="swiss"/>' +
  '<style:font-face style:name="Mono" svg:font-family="\'DejaVu Sans Mono\'" style:font-family-generic="modern" style:font-pitch="fixed"/>' +
  '</office:font-face-decls>' +
  '<office:styles>' +
  '<style:default-style style:family="paragraph"><style:paragraph-properties fo:margin-bottom="0.2cm"/><style:text-properties style:font-name="Sans" fo:font-size="11pt"/></style:default-style>' +
  '<style:style style:name="Standard" style:family="paragraph" style:class="text"/>' +
  '<style:style style:name="Text_20_body" style:display-name="Text body" style:family="paragraph" style:parent-style-name="Standard" style:class="text"><style:paragraph-properties fo:margin-bottom="0.25cm" fo:line-height="140%"/></style:style>' +
  '<style:style style:name="Title" style:family="paragraph" style:parent-style-name="Standard" style:next-style-name="Text_20_body" style:class="chapter"><style:paragraph-properties fo:margin-bottom="0.4cm"/><style:text-properties fo:font-size="22pt" fo:font-weight="bold"/></style:style>' +
  [1, 2, 3, 4, 5, 6]
    .map(
      (level) =>
        `<style:style style:name="Heading_20_${level}" style:display-name="Heading ${level}" style:family="paragraph" style:parent-style-name="Standard" style:next-style-name="Text_20_body" style:default-outline-level="${level}" style:class="text">` +
        `<style:paragraph-properties fo:margin-top="0.4cm" fo:margin-bottom="0.2cm" fo:keep-with-next="always"/><style:text-properties fo:font-size="${[18, 15, 13, 12, 11, 11][level - 1]}pt" fo:font-weight="bold"/></style:style>`,
    )
    .join('') +
  '<style:style style:name="Quotations" style:family="paragraph" style:parent-style-name="Text_20_body" style:class="html"><style:paragraph-properties fo:margin-left="0.8cm" fo:padding-left="0.3cm" fo:border-left="0.06cm solid #cfcac3"/><style:text-properties fo:color="#4a4744"/></style:style>' +
  '<style:style style:name="Footnote" style:family="paragraph" style:parent-style-name="Standard" style:class="extra"><style:paragraph-properties fo:margin-left="0.5cm" fo:text-indent="-0.5cm"/><style:text-properties fo:font-size="9pt"/></style:style>' +
  '<style:style style:name="Footnote_20_anchor" style:display-name="Footnote anchor" style:family="text"><style:text-properties style:text-position="super 58%"/></style:style>' +
  '<style:style style:name="List_20_Contents" style:display-name="List Contents" style:family="paragraph" style:parent-style-name="Text_20_body" style:class="list"/>' +
  '<style:style style:name="Preformatted_20_Text" style:display-name="Preformatted Text" style:family="paragraph" style:parent-style-name="Standard" style:class="html"><style:paragraph-properties fo:background-color="#f4f2ef" fo:padding="0.15cm"/><style:text-properties style:font-name="Mono" fo:font-size="9.5pt"/></style:style>' +
  '<style:style style:name="Horizontal_20_Line" style:display-name="Horizontal Line" style:family="paragraph" style:parent-style-name="Standard" style:class="html"><style:paragraph-properties fo:margin-bottom="0.3cm" fo:padding="0cm" fo:border-bottom="0.03cm solid #cfcac3"/></style:style>' +
  '<style:style style:name="Callout_20_Title" style:display-name="Callout Title" style:family="paragraph" style:parent-style-name="Text_20_body"><style:paragraph-properties fo:margin-left="0.3cm" fo:padding-left="0.3cm" fo:border-left="0.12cm solid #cfcac3" fo:margin-bottom="0cm"/><style:text-properties fo:font-weight="bold"/></style:style>' +
  '<style:style style:name="Callout" style:family="paragraph" style:parent-style-name="Text_20_body"><style:paragraph-properties fo:margin-left="0.3cm" fo:padding-left="0.3cm" fo:border-left="0.12cm solid #cfcac3"/></style:style>' +
  '<style:style style:name="Table_20_Contents" style:display-name="Table Contents" style:family="paragraph" style:parent-style-name="Standard" style:class="extra"/>' +
  '<style:style style:name="Table_20_Heading" style:display-name="Table Heading" style:family="paragraph" style:parent-style-name="Table_20_Contents" style:class="extra"><style:text-properties fo:font-weight="bold"/></style:style>' +
  '<style:style style:name="Cell" style:family="table-cell"><style:table-cell-properties fo:padding="0.1cm" fo:border="0.03cm solid #cfcac3"/></style:style>' +
  '<text:list-style style:name="Bullets">' +
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    .map(
      (level) =>
        `<text:list-level-style-bullet text:level="${level}" text:bullet-char="${['•', '◦', '▪'][(level - 1) % 3]}"><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="listtab" fo:text-indent="-0.5cm" fo:margin-left="${(0.7 * level).toFixed(1)}cm"/></style:list-level-properties></text:list-level-style-bullet>`,
    )
    .join('') +
  '</text:list-style>' +
  '<text:list-style style:name="Numbers">' +
  [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    .map(
      (level) =>
        `<text:list-level-style-number text:level="${level}" style:num-suffix="." style:num-format="${['1', 'a', 'i'][(level - 1) % 3]}"><style:list-level-properties text:list-level-position-and-space-mode="label-alignment"><style:list-level-label-alignment text:label-followed-by="listtab" fo:text-indent="-0.6cm" fo:margin-left="${(0.8 * level).toFixed(1)}cm"/></style:list-level-properties></text:list-level-style-number>`,
    )
    .join('') +
  '</text:list-style>' +
  '</office:styles>' +
  '<office:automatic-styles><style:page-layout style:name="Page"><style:page-layout-properties fo:page-width="21cm" fo:page-height="29.7cm" fo:margin-top="2cm" fo:margin-bottom="2cm" fo:margin-left="1.8cm" fo:margin-right="1.8cm"/></style:page-layout></office:automatic-styles>' +
  '<office:master-styles><style:master-page style:name="Standard" style:page-layout-name="Page"/></office:master-styles>' +
  '</office:document-styles>';
