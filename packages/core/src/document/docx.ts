import type { ExportFile } from '../export/model.js';
import type { Block, InlineNode, Mark } from '../markdown/model.js';
import { isAllowedHref } from '../markdown/model.js';

import { pixelSize, placedSize } from './dimensions.js';
import { ABSENT, DRAWABLE_PICTURES, entryHrefOf, fileOrAudio, linkWords, relativeHref, wikiWords, type DocumentInput } from './model.js';
import { XML_HEAD, utf8Bytes, xml } from './xml.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const EMU_PER_CM = 360000;

export const DOCX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

interface ListUse {
  readonly abstract: 0 | 1;
  readonly start: number;
}

export function entryToDocx(input: DocumentInput): ExportFile[] {
  const writer = new DocxWriter(input);
  const title = input.title.trim();
  const body =
    (title === '' ? '' : para('Title', run(xml(title), []))) + writer.blocks(input.doc.content, 0, { style: 'BodyText', list: null });

  const document =
    XML_HEAD +
    `<w:document xmlns:w="${W}" xmlns:r="${R}" ` +
    'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
    'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
    'xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
    `<w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1021" w:bottom="1134" w:left="1021" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const media = writer.media();
  const footnotes = writer.footnotes();
  const linkRels = writer.links().map(([id, href]) => `<Relationship Id="${id}" Type="${R}/hyperlink" Target="${xml(href)}" TargetMode="External"/>`).join('');
  const rels =
    XML_HEAD +
    `<Relationships xmlns="${REL}">` +
    `<Relationship Id="rStyles" Type="${R}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rNumbering" Type="${R}/numbering" Target="numbering.xml"/>` +
    media.map(([id, path]) => `<Relationship Id="${id}" Type="${R}/image" Target="${path.slice('word/'.length)}"/>`).join('') +
    linkRels +
    (footnotes === null ? '' : `<Relationship Id="rFootnotes" Type="${R}/footnotes" Target="footnotes.xml"/>`) +
    '</Relationships>';

  const extensions = [...new Set(media.map(([, path]) => path.slice(path.lastIndexOf('.') + 1)))];
  const types =
    XML_HEAD +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    extensions.map((ext) => `<Default Extension="${ext}" ContentType="image/${ext === 'jpg' ? 'jpeg' : ext}"/>`).join('') +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>' +
    (footnotes === null ? '' : '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/>') +
    '</Types>';

  return [
    { path: '[Content_Types].xml', bytes: utf8Bytes(types) },
    {
      path: '_rels/.rels',
      bytes: utf8Bytes(
        XML_HEAD + `<Relationships xmlns="${REL}"><Relationship Id="rDocument" Type="${R}/officeDocument" Target="word/document.xml"/></Relationships>`,
      ),
    },
    { path: 'word/document.xml', bytes: utf8Bytes(document) },
    { path: 'word/_rels/document.xml.rels', bytes: utf8Bytes(rels) },
    { path: 'word/styles.xml', bytes: utf8Bytes(STYLES) },
    { path: 'word/numbering.xml', bytes: utf8Bytes(numbering(writer.listUses())) },
    ...(footnotes === null
      ? []
      : [
          { path: 'word/footnotes.xml', bytes: utf8Bytes(footnotes) },
          { path: 'word/_rels/footnotes.xml.rels', bytes: utf8Bytes(XML_HEAD + `<Relationships xmlns="${REL}">${linkRels}</Relationships>`) },
        ]),
    ...media.map(([, path, bytes]) => ({ path, bytes })),
  ];
}

interface Place {
  readonly style: string;
  readonly list: { readonly num: number; readonly level: number } | null;
}

class DocxWriter {
  private readonly uses: ListUse[] = [];
  private readonly pictures = new Map<string, readonly [string, string, Uint8Array]>();
  private readonly hrefs = new Map<string, string>();
  private drawings = 0;
  private readonly notes = new Map<number, string>();

  constructor(private readonly input: DocumentInput) {}

  footnotes(): string | null {
    if (this.notes.size === 0) return null;
    return (
      XML_HEAD +
      `<w:footnotes xmlns:w="${W}" xmlns:r="${R}">` +
      '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
      '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
      [...this.notes.values()].join('') +
      '</w:footnotes>'
    );
  }

  private noteRef(id: string): string {
    const note = this.input.notes?.get(id);
    if (note === undefined) return '';
    const mark = '<w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>';
    if (this.notes.has(note.number)) return `<w:r>${mark}<w:t>${note.number}</w:t></w:r>`;
    const footnote = this.notes.size + 1;
    this.notes.set(note.number, '');
    const body = note.content.length === 0 ? para('FootnoteText', '') : this.blocks(note.content, 1, { style: 'FootnoteText', list: null });
    const withRef = body.replace('</w:pPr>', `</w:pPr><w:r>${mark}<w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>`);
    this.notes.set(note.number, `<w:footnote w:id="${footnote}">${withRef}</w:footnote>`);
    return `<w:r>${mark}<w:footnoteReference w:id="${footnote}"/></w:r>`;
  }

  listUses(): readonly ListUse[] {
    return this.uses;
  }
  media(): (readonly [string, string, Uint8Array])[] {
    return [...this.pictures.values()];
  }
  links(): (readonly [string, string])[] {
    return [...this.hrefs].map(([href, id]) => [id, href] as const);
  }

  blocks(blocks: readonly Block[], depth: number, place: Place): string {
    return blocks.map((block) => this.block(block, depth, place)).join('');
  }

  private block(block: Block, depth: number, place: Place): string {
    switch (block.type) {
      case 'paragraph':
        return para(place.style, this.inline(block.content), place.list);
      case 'heading':
        return para(`Heading${block.attrs.level}`, this.inline(block.content));
      case 'blockquote':
        return this.blocks(block.content, depth, { style: 'Quote', list: null });
      case 'bulletList':
      case 'taskList':
        return this.list(block.content, depth, place, 0, 1);
      case 'orderedList':
        return this.list(block.content, depth, place, 1, Math.max(0, Math.trunc(block.attrs.start)));
      case 'listItem':
      case 'taskItem':
        return this.list([block], depth, place, 0, 1);
      case 'codeBlock':
      case 'keptAsWritten':
        return para('Code', textLines(block.text));
      case 'mathBlock':
        return para('Code', textLines(block.attrs.tex));
      case 'horizontalRule':
        return para('Rule', '');
      case 'table':
        return this.table(block.content, depth);
      case 'tableRow':
      case 'tableCell':
      case 'tableHeader':
        return '';
      case 'callout': {
        const heading = block.attrs.title ?? block.attrs.kind.replace(/^./, (c) => c.toUpperCase());
        return para('CalloutTitle', run(xml(heading), [])) + this.blocks(block.content, depth, { style: 'Callout', list: null });
      }
      case 'entryEmbed': {
        const embed = this.input.embeds.get(block.attrs.docId);
        if (embed === undefined) return para(place.style, run(xml(`[${ABSENT.missingEmbed}]`), []));
        const inner = depth === 0 ? this.blocks(embed.doc.content, depth + 1, { style: 'Callout', list: null }) : '';
        return para('CalloutTitle', run(xml(embed.title), [])) + inner;
      }
    }
  }

  private list(items: readonly Block[], depth: number, place: Place, abstract: 0 | 1, start: number): string {
    const level = place.list === null ? 0 : Math.min(8, place.list.level + 1);
    this.uses.push({ abstract, start });
    const num = this.uses.length;
    return items
      .map((item) => {
        if (item.type !== 'listItem' && item.type !== 'taskItem') return '';
        const [first, ...rest] = item.content;
        const box = item.type === 'taskItem' ? run(xml(item.attrs.checked ? '☒ ' : '☐ '), []) : '';
        const head =
          first?.type === 'paragraph'
            ? para('ListParagraph', box + this.inline(first.content), { num, level })
            : para('ListParagraph', box, { num, level }) + (first === undefined ? '' : this.block(first, depth, { style: 'ListParagraph', list: { num, level } }));
        return head + this.blocks(rest, depth, { style: 'ListContinue', list: { num, level } });
      })
      .join('');
  }

  private table(rows: readonly Block[], depth: number): string {
    const width = Math.max(1, ...rows.map((row) => (row.type === 'tableRow' ? row.content.length : 0)));
    const column = Math.floor(9864 / width);
    const border = '<w:top w:val="single" w:sz="4" w:color="CFCAC3"/><w:left w:val="single" w:sz="4" w:color="CFCAC3"/><w:bottom w:val="single" w:sz="4" w:color="CFCAC3"/><w:right w:val="single" w:sz="4" w:color="CFCAC3"/><w:insideH w:val="single" w:sz="4" w:color="CFCAC3"/><w:insideV w:val="single" w:sz="4" w:color="CFCAC3"/>';
    return (
      `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders>${border}</w:tblBorders><w:tblCellMar><w:left w:w="100" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr>` +
      `<w:tblGrid>${`<w:gridCol w:w="${column}"/>`.repeat(width)}</w:tblGrid>` +
      rows
        .map((row, r) => {
          if (row.type !== 'tableRow') return '';
          const header = r === 0 && row.content.every((cell) => cell.type === 'tableHeader');
          return (
            `<w:tr>${header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}` +
            Array.from({ length: width }, (_, i) => {
              const cell = row.content[i];
              const align = cell?.attrs.align ?? null;
              const style = cell?.type === 'tableHeader' ? 'TableHeading' : 'TableContents';
              const inner = cell === undefined ? para(style, '') : this.blocks(cell.content, depth, { style, list: null });
              const jc = align === null ? '' : `<w:jc w:val="${align === 'left' ? 'start' : align === 'right' ? 'end' : 'center'}"/>`;
              return `<w:tc><w:tcPr><w:tcW w:w="${column}" w:type="dxa"/></w:tcPr>${jc === '' ? inner : inner.replace(/<\/w:pPr>/g, `${jc}</w:pPr>`)}</w:tc>`;
            }).join('') +
            '</w:tr>'
          );
        })
        .join('') +
      '</w:tbl>' +
      para('BodyText', '')
    );
  }

  private inline(nodes: readonly InlineNode[]): string {
    return nodes.map((node) => this.inlineNode(node)).join('');
  }

  private inlineNode(node: InlineNode): string {
    switch (node.type) {
      case 'text':
        return this.text(node.text, node.marks ?? []);
      case 'hardBreak':
        return '<w:r><w:br/></w:r>';
      case 'attachmentImage':
        return this.picture(node.attrs.blobId, node.attrs.alt, node.attrs.width);
      case 'attachmentAudio':
      case 'attachmentFile': {
        const said = fileOrAudio(this.input, node, node.type === 'attachmentFile' ? 'file' : 'audio');
        const words = run(xml(`[${said.words}]`), [{ type: 'italic' }]);
        return said.path === null ? words : this.hyperlink(relativeHref(said.path), words);
      }
      case 'webPicture': {
        const alt = node.attrs.alt?.trim();
        const words = alt === undefined || alt === '' ? ABSENT.webPicture : `${ABSENT.webPicture}: ${alt}`;
        return run(xml(`[${words} — ${node.attrs.src}]`), [{ type: 'italic' }]);
      }
      case 'wrenmiLink': {
        const href = entryHrefOf(this.input, node.attrs);
        const words = linkWords(node.attrs, this.input.linkTitles);
        return href === null ? run(xml(words), []) : this.hyperlink(href, run(xml(words), [{ type: 'link', attrs: { href, title: null } }]));
      }
      case 'wikiLink':
        return run(xml(wikiWords(node.attrs)), []);
      case 'mathInline':
        return run(xml(node.attrs.tex), [{ type: 'code' }]);
      case 'noteRef':
        return this.noteRef(node.attrs.id);
    }
  }

  private text(text: string, marks: readonly Mark[]): string {
    const link = marks.find((mark): mark is Extract<Mark, { type: 'link' }> => mark.type === 'link');
    const runs = text
      .split('\n')
      .map((line) => run(xml(line), marks))
      .join('<w:r><w:br/></w:r>');
    if (link === undefined || !isAllowedHref(link.attrs.href)) return runs;
    return this.hyperlink(link.attrs.href, runs);
  }

  private hyperlink(href: string, runs: string): string {
    let id = this.hrefs.get(href);
    if (id === undefined) {
      id = `rLink${this.hrefs.size + 1}`;
      this.hrefs.set(href, id);
    }
    return `<w:hyperlink r:id="${id}">${runs}</w:hyperlink>`;
  }

  private picture(blobId: string, alt: string | null, widthPx: number | null): string {
    const picture = this.input.pictures.get(blobId);
    if (picture === undefined) return run(xml(`[${ABSENT.missingPicture}]`), [{ type: 'italic' }]);
    const extension = DRAWABLE_PICTURES.get(picture.mediaType);
    if (extension === undefined) return run(xml(`[${ABSENT.undrawablePicture}]`), [{ type: 'italic' }]);
    let entry = this.pictures.get(blobId);
    if (entry === undefined) {
      entry = [`rPic${this.pictures.size + 1}`, `word/media/${blobId}.${extension === 'jpeg' ? 'jpg' : extension}`, picture.bytes];
      this.pictures.set(blobId, entry);
    }
    const { widthCm, heightCm } = placedSize(pixelSize(picture.mediaType, picture.bytes), widthPx);
    const cx = Math.round(widthCm * EMU_PER_CM);
    const cy = Math.round(heightCm * EMU_PER_CM);
    const n = ++this.drawings;
    const description = xml(alt ?? '');
    return (
      '<w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0">' +
      `<wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="Picture ${n}" descr="${description}"/>` +
      '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic>' +
      `<pic:nvPicPr><pic:cNvPr id="${n}" name="Picture ${n}" descr="${description}"/><pic:cNvPicPr/></pic:nvPicPr>` +
      `<pic:blipFill><a:blip r:embed="${entry[0]}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>` +
      '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'
    );
  }
}

function para(style: string, runs: string, list: { readonly num: number; readonly level: number } | null = null): string {
  const numbered = list !== null && style === 'ListParagraph' ? `<w:numPr><w:ilvl w:val="${list.level}"/><w:numId w:val="${list.num}"/></w:numPr>` : '';
  const indent = list !== null && style !== 'ListParagraph' ? `<w:ind w:left="${720 * (list.level + 1)}"/>` : '';
  return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${numbered}${indent}</w:pPr>${runs}</w:p>`;
}

const RUN_PROPS: Readonly<Record<Exclude<Mark['type'], 'link'>, string>> = {
  bold: '<w:b/>',
  italic: '<w:i/>',
  strike: '<w:strike/>',
  underline: '<w:u w:val="single"/>',
  highlight: '<w:highlight w:val="yellow"/>',
  superscript: '<w:vertAlign w:val="superscript"/>',
  subscript: '<w:vertAlign w:val="subscript"/>',
  code: '<w:rStyle w:val="CodeChar"/>',
};
/** Schema order. Word rejects any other. */
const RUN_ORDER: readonly Exclude<Mark['type'], 'link'>[] = ['code', 'bold', 'italic', 'strike', 'highlight', 'underline', 'superscript', 'subscript'];

function run(escaped: string, marks: readonly Mark[]): string {
  const present = new Set(marks.map((mark) => mark.type));
  let props = RUN_ORDER.filter((mark) => present.has(mark))
    .map((mark) => RUN_PROPS[mark])
    .join('');
  if (present.has('superscript') && present.has('subscript')) props = props.replace('<w:vertAlign w:val="subscript"/>', '');
  if (present.has('link')) props = '<w:rStyle w:val="Hyperlink"/>' + props.replace('<w:rStyle w:val="CodeChar"/>', '');
  if (escaped === '') return '';
  return `<w:r>${props === '' ? '' : `<w:rPr>${props}</w:rPr>`}<w:t xml:space="preserve">${escaped}</w:t></w:r>`;
}

function textLines(text: string): string {
  return text
    .split('\n')
    .map((line) => `<w:r><w:t xml:space="preserve">${xml(line)}</w:t></w:r>`)
    .join('<w:r><w:br/></w:r>');
}

function numbering(uses: readonly ListUse[]): string {
  const bullets = ['•', '◦', '▪'];
  const formats = ['decimal', 'lowerLetter', 'lowerRoman'];
  const level = (abstract: 0 | 1, i: number): string =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="1"/>` +
    (abstract === 0
      ? `<w:numFmt w:val="bullet"/><w:lvlText w:val="${bullets[i % 3]}"/>`
      : `<w:numFmt w:val="${formats[i % 3]}"/><w:lvlText w:val="%${i + 1}."/>`) +
    `<w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${720 * (i + 1)}" w:hanging="360"/></w:pPr></w:lvl>`;
  const abstracts = ([0, 1] as const)
    .map((a) => `<w:abstractNum w:abstractNumId="${a}"><w:multiLevelType w:val="hybridMultilevel"/>${Array.from({ length: 9 }, (_, i) => level(a, i)).join('')}</w:abstractNum>`)
    .join('');
  const nums = uses
    .map(
      (use, i) =>
        `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${use.abstract}"/>` +
        `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="${use.start}"/></w:lvlOverride>` +
        Array.from({ length: 8 }, (_, l) => `<w:lvlOverride w:ilvl="${l + 1}"><w:startOverride w:val="1"/></w:lvlOverride>`).join('') +
        '</w:num>',
    )
    .join('');
  return XML_HEAD + `<w:numbering xmlns:w="${W}">${abstracts}${nums}</w:numbering>`;
}

const STYLES =
  XML_HEAD +
  `<w:styles xmlns:w="${W}">` +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Inter" w:hAnsi="Inter" w:eastAsia="Inter" w:cs="Inter"/><w:sz w:val="22"/><w:szCs w:val="22"/></w:rPr></w:rPrDefault>' +
  '<w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="300" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="BodyText"><w:name w:val="Body Text"/><w:basedOn w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/><w:pPr><w:spacing w:after="240"/></w:pPr><w:rPr><w:b/><w:sz w:val="44"/></w:rPr></w:style>' +
  [1, 2, 3, 4, 5, 6]
    .map(
      (level) =>
        `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:basedOn w:val="Normal"/><w:next w:val="BodyText"/>` +
        `<w:pPr><w:keepNext/><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${[36, 30, 26, 24, 22, 22][level - 1]}"/></w:rPr></w:style>`,
    )
    .join('') +
  '<w:style w:type="paragraph" w:styleId="Quote"><w:name w:val="Quote"/><w:basedOn w:val="BodyText"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="12" w:space="8" w:color="CFCAC3"/></w:pBdr><w:ind w:left="454"/></w:pPr><w:rPr><w:color w:val="4A4744"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListParagraph"><w:name w:val="List Paragraph"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="ListContinue"><w:name w:val="List Continue"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Code"><w:name w:val="Code"/><w:basedOn w:val="Normal"/><w:pPr><w:shd w:val="clear" w:color="auto" w:fill="F4F2EF"/><w:spacing w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:rFonts w:ascii="DejaVu Sans Mono" w:hAnsi="DejaVu Sans Mono" w:cs="DejaVu Sans Mono"/><w:sz w:val="19"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Rule"><w:name w:val="Horizontal Line"/><w:basedOn w:val="Normal"/><w:pPr><w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="CFCAC3"/></w:pBdr></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="CalloutTitle"><w:name w:val="Callout Title"/><w:basedOn w:val="BodyText"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="CFCAC3"/></w:pBdr><w:spacing w:after="0"/><w:ind w:left="227"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Callout"><w:name w:val="Callout"/><w:basedOn w:val="BodyText"/><w:pPr><w:pBdr><w:left w:val="single" w:sz="24" w:space="8" w:color="CFCAC3"/></w:pBdr><w:ind w:left="227"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="TableContents"><w:name w:val="Table Contents"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0"/></w:pPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="TableHeading"><w:name w:val="Table Heading"/><w:basedOn w:val="TableContents"/><w:rPr><w:b/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="CodeChar"><w:name w:val="Code Char"/><w:rPr><w:rFonts w:ascii="DejaVu Sans Mono" w:hAnsi="DejaVu Sans Mono" w:cs="DejaVu Sans Mono"/><w:sz w:val="20"/><w:shd w:val="clear" w:color="auto" w:fill="F4F2EF"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="FootnoteText"><w:name w:val="footnote text"/><w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="60" w:line="240" w:lineRule="auto"/></w:pPr><w:rPr><w:sz w:val="18"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>' +
  '<w:style w:type="character" w:styleId="Hyperlink"><w:name w:val="Hyperlink"/><w:rPr><w:color w:val="1F5FAA"/><w:u w:val="single"/></w:rPr></w:style>' +
  '</w:styles>';
