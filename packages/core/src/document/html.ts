import { base64 } from '../export/model.js';
import { isAllowedHref, type Block, type InlineNode, type Mark } from '../markdown/model.js';

import {
  ABSENT,
  DRAWABLE_PICTURES,
  fileOrAudio,
  relativeHref,
  entryHrefOf,
  linkWords,
  notesInOrder,
  wikiWords,
  NOTES_HEADING,
  type DocumentInput,
  type RenderMath,
} from './model.js';

export interface HtmlOptions {
  readonly renderMath?: RenderMath;
  readonly fontFaces?: string;
}

export function escape(text: string): string {
  return text.replace(/[&<>"']/g, (c) => `&${{ '&': 'amp', '<': 'lt', '>': 'gt', '"': 'quot', "'": '#39' }[c] as string};`);
}

const STYLE = `
@page { size: A4; margin: 20mm 18mm; }
html { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
body { margin: 0 auto; max-width: 46rem; padding: 0; color: #1c1b1a; background: #fff;
  font: 11pt/1.55 Inter, "Helvetica Neue", Arial, "Liberation Sans", sans-serif; }
@media screen { body { padding: 2.5rem 1.25rem; } }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.4em 0 0.5em; break-after: avoid; }
h1.title { font-size: 1.9em; margin-top: 0; }
p { margin: 0 0 0.8em; }
img { max-width: 100%; height: auto; break-inside: avoid; }
blockquote { margin: 0 0 0.8em; padding: 0 0 0 1em; border-left: 3px solid #cfcac3; color: #4a4744; }
pre { white-space: pre-wrap; word-break: break-word; background: #f4f2ef; padding: 0.7em 0.9em; border-radius: 4px;
  font: 9.5pt/1.45 "DejaVu Sans Mono", Menlo, Consolas, monospace; }
code { font-family: "DejaVu Sans Mono", Menlo, Consolas, monospace; font-size: 0.92em; background: #f4f2ef; padding: 0 0.2em; border-radius: 3px; }
pre code { background: none; padding: 0; }
table { border-collapse: collapse; margin: 0 0 0.8em; }
th, td { border: 1px solid #cfcac3; padding: 0.3em 0.6em; vertical-align: top; }
th { background: #f4f2ef; }
td p, th p { margin: 0; }
ul.tasks { list-style: none; padding-left: 0.2em; }
ul.tasks > li > .box { display: inline-block; width: 1.3em; }
.callout { border: 1px solid #cfcac3; border-left-width: 4px; border-radius: 4px; padding: 0.6em 0.9em; margin: 0 0 0.8em; }
.callout > .callout-title { font-weight: 600; margin-bottom: 0.3em; }
.embed { border: 1px solid #cfcac3; border-radius: 4px; padding: 0.6em 0.9em; margin: 0 0 0.8em; }
.embed > .embed-title { font-weight: 600; margin-bottom: 0.3em; }
.absent { color: #6b6762; font-style: italic; }
.math-block { margin: 0 0 0.8em; text-align: center; }
sup.note-ref { font-size: 0.75em; line-height: 0; }
sup.note-ref a { text-decoration: none; }
section.notes { margin-top: 2em; border-top: 1px solid #cfcac3; font-size: 0.92em; }
section.notes ol { padding-left: 1.6em; }
section.notes .back { text-decoration: none; margin-right: 0.3em; }
hr { border: 0; border-top: 1px solid #cfcac3; margin: 1.4em 0; }
mark { background: #fbe9a6; }
`;

export function entryToHtml(input: DocumentInput, options: HtmlOptions = {}): string {
  const writer = new HtmlWriter(input, options);
  const body = writer.blocks(input.doc.content, 0) + writer.notes();
  const title = input.title.trim();
  return (
    '<!doctype html>\n<html><head><meta charset="utf-8">' +
    `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; font-src 'self' data:">` +
    '<meta name="viewport" content="width=device-width, initial-scale=1">' +
    `<title>${escape(title)}</title>` +
    `<style>${options.fontFaces ?? ''}${STYLE}</style></head><body>` +
    (title === '' ? '' : `<h1 class="title">${escape(title)}</h1>`) +
    body +
    '</body></html>\n'
  );
}

class HtmlWriter {
  constructor(
    private readonly input: DocumentInput,
    private readonly options: HtmlOptions,
  ) {}

  private readonly placed = new Set<number>();

  blocks(blocks: readonly Block[], depth: number): string {
    return blocks.map((block) => this.block(block, depth)).join('');
  }

  notes(): string {
    const notes = notesInOrder(this.input);
    if (notes.length === 0) return '';
    const items = notes
      .map((note) => `<li id="note-${note.number}"><a class="back" href="#ref-${note.number}">↑</a>${this.blocks(note.content, 1)}</li>`)
      .join('');
    return `<section class="notes"><h2>${escape(NOTES_HEADING)}</h2><ol>${items}</ol></section>`;
  }

  private block(block: Block, depth: number): string {
    switch (block.type) {
      case 'paragraph':
        return `<p>${this.inline(block.content)}</p>`;
      case 'heading':
        return `<h${block.attrs.level}>${this.inline(block.content)}</h${block.attrs.level}>`;
      case 'blockquote':
        return `<blockquote>${this.blocks(block.content, depth)}</blockquote>`;
      case 'bulletList':
        return `<ul>${this.blocks(block.content, depth)}</ul>`;
      case 'orderedList':
        return `<ol${block.attrs.start === 1 ? '' : ` start="${Math.trunc(block.attrs.start)}"`}>${this.blocks(block.content, depth)}</ol>`;
      case 'listItem':
        return `<li>${this.blocks(block.content, depth)}</li>`;
      case 'taskList':
        return `<ul class="tasks">${this.blocks(block.content, depth)}</ul>`;
      case 'taskItem':
        return `<li><span class="box">${block.attrs.checked ? '☒' : '☐'}</span>${this.blocks(block.content, depth)}</li>`;
      case 'codeBlock':
        return `<pre><code>${escape(block.text)}</code></pre>`;
      case 'keptAsWritten':
        return `<pre>${escape(block.text)}</pre>`;
      case 'horizontalRule':
        return '<hr>';
      case 'table':
        return `<table>${this.blocks(block.content, depth)}</table>`;
      case 'tableRow':
        return `<tr>${this.blocks(block.content, depth)}</tr>`;
      case 'tableCell':
      case 'tableHeader': {
        const tag = block.type === 'tableHeader' ? 'th' : 'td';
        const align = block.attrs.align === null ? '' : ` style="text-align:${block.attrs.align}"`;
        return `<${tag}${align}>${this.blocks(block.content, depth)}</${tag}>`;
      }
      case 'callout': {
        const heading = block.attrs.title ?? block.attrs.kind.replace(/^./, (c) => c.toUpperCase());
        return `<div class="callout"><div class="callout-title">${escape(heading)}</div>${this.blocks(block.content, depth)}</div>`;
      }
      case 'mathBlock':
        return `<div class="math-block">${this.math(block.attrs.tex, true)}</div>`;
      case 'entryEmbed': {
        const embed = this.input.embeds.get(block.attrs.docId);
        if (embed === undefined) return `<p class="absent">${escape(ABSENT.missingEmbed)}</p>`;
        const inner = depth === 0 ? this.blocks(embed.doc.content, depth + 1) : '';
        return `<div class="embed"><div class="embed-title">${escape(embed.title)}</div>${inner}</div>`;
      }
    }
  }

  private inline(nodes: readonly InlineNode[]): string {
    return nodes.map((node) => this.inlineNode(node)).join('');
  }

  private inlineNode(node: InlineNode): string {
    switch (node.type) {
      case 'text':
        return marked(escape(node.text), node.marks ?? []);
      case 'hardBreak':
        return '<br>';
      case 'attachmentImage': {
        const picture = this.input.pictures.get(node.attrs.blobId);
        if (picture === undefined) return `<span class="absent">[${escape(ABSENT.missingPicture)}]</span>`;
        const subtype = DRAWABLE_PICTURES.get(picture.mediaType);
        if (subtype === undefined) return `<span class="absent">[${escape(ABSENT.undrawablePicture)}]</span>`;
        const width = node.attrs.width === null ? '' : ` style="width:${Math.max(1, Math.round(node.attrs.width))}px"`;
        return `<img alt="${escape(node.attrs.alt ?? '')}"${width} src="data:image/${subtype};base64,${base64(picture.bytes)}">`;
      }
      case 'attachmentAudio':
      case 'attachmentFile': {
        const said = fileOrAudio(this.input, node, node.type === 'attachmentFile' ? 'file' : 'audio');
        return said.path === null
          ? `<span class="absent">[${escape(said.words)}]</span>`
          : `<a class="attached" href="${escape(relativeHref(said.path))}">[${escape(said.words)}]</a>`;
      }
      case 'webPicture': {
        const alt = node.attrs.alt?.trim();
        const words = alt === undefined || alt === '' ? ABSENT.webPicture : `${ABSENT.webPicture}: ${alt}`;
        return `<span class="absent">[${escape(words)} — ${escape(node.attrs.src)}]</span>`;
      }
      case 'wrenmiLink': {
        const words = escape(linkWords(node.attrs, this.input.linkTitles));
        const href = entryHrefOf(this.input, node.attrs);
        return href === null ? words : `<a class="entry-link" href="${escape(href)}">${words}</a>`;
      }
      case 'wikiLink':
        return escape(wikiWords(node.attrs));
      case 'mathInline':
        return this.math(node.attrs.tex, false);
      case 'noteRef': {
        const note = this.input.notes?.get(node.attrs.id);
        if (note === undefined) return '';
        const first = !this.placed.has(note.number);
        this.placed.add(note.number);
        return `<sup class="note-ref"><a href="#note-${note.number}"${first ? ` id="ref-${note.number}"` : ''}>[${note.number}]</a></sup>`;
      }
    }
  }

  private math(tex: string, display: boolean): string {
    const drawn = this.options.renderMath?.(tex, display) ?? null;
    if (drawn !== null) return drawn;
    return display ? `<pre>${escape(tex)}</pre>` : `<code>${escape(tex)}</code>`;
  }
}

const TAGS: Readonly<Record<Exclude<Mark['type'], 'link'>, string>> = {
  bold: 'strong',
  italic: 'em',
  strike: 's',
  highlight: 'mark',
  underline: 'u',
  superscript: 'sup',
  subscript: 'sub',
  code: 'code',
};

function marked(html: string, marks: readonly Mark[]): string {
  let out = html;
  for (const mark of [...marks].reverse()) {
    if (mark.type === 'link') {
      if (isAllowedHref(mark.attrs.href)) out = `<a href="${escape(mark.attrs.href)}">${out}</a>`;
    } else {
      const tag = TAGS[mark.type];
      out = `<${tag}>${out}</${tag}>`;
    }
  }
  return out;
}
