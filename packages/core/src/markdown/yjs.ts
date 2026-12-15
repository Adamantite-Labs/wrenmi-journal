import * as Y from 'yjs';

import {
  ANCHOR,
  KEPT_REASONS,
  MARKS,
  NOTE_ID,
  isBlockTex,
  isInlineTex,
  isWebPictureSrc,
  normaliseInline,
  sortMarks,
  withMarks,
  type Align,
  type Block,
  type Doc,
  type InlineNode,
  type KeptReason,
  type Mark,
  type MarkName,
  type Paragraph,
  type TableCell,
} from './model.js';

const LINK_DEFAULTS = { target: '_blank', rel: 'noopener noreferrer nofollow', class: null } as const;

export function writeFragment(fragment: Y.XmlFragment, doc: Doc): void {
  const elements = doc.content.map(blockElement);
  if (elements.length > 0) fragment.insert(0, elements);
}

function element(name: string, attrs: Record<string, unknown>, children: (Y.XmlElement | Y.XmlText)[]): Y.XmlElement {
  const el = new Y.XmlElement(name);
  for (const [key, value] of Object.entries(attrs)) {
    if (value !== null && value !== undefined) el.setAttribute(key, value as string);
  }
  if (children.length > 0) el.insert(0, children);
  return el;
}

export function blockElement(block: Block): Y.XmlElement {
  switch (block.type) {
    case 'paragraph':
      return element('paragraph', {}, inlineChildren(block.content));
    case 'heading':
      return element(
        'heading',
        { level: block.attrs.level, ...(block.attrs.anchor === undefined ? {} : { anchor: block.attrs.anchor }) },
        inlineChildren(block.content),
      );
    case 'blockquote':
      return element('blockquote', {}, block.content.map(blockElement));
    case 'bulletList':
    case 'taskList':
      return element(block.type, {}, block.content.map(blockElement));
    case 'orderedList':
      return element('orderedList', { start: block.attrs.start }, block.content.map(blockElement));
    case 'listItem':
      return element('listItem', {}, block.content.map(blockElement));
    case 'taskItem':
      return element('taskItem', { checked: block.attrs.checked }, block.content.map(blockElement));
    case 'codeBlock':
      return element('codeBlock', { language: block.attrs.language }, textChildren(block.text));
    case 'keptAsWritten':
      return element('keptAsWritten', { reason: block.attrs.reason }, textChildren(block.text));
    case 'mathBlock':
      return element('mathBlock', { tex: block.attrs.tex }, []);
    case 'horizontalRule':
      return element('horizontalRule', {}, []);
    case 'entryEmbed':
      return element('entryEmbed', { docId: block.attrs.docId }, []);
    case 'table':
      return element('table', {}, block.content.map(blockElement));
    case 'tableRow':
      return element('tableRow', {}, block.content.map(blockElement));
    case 'tableCell':
    case 'tableHeader':
      return element(block.type, { colspan: 1, rowspan: 1, align: block.attrs.align }, block.content.map(blockElement));
    case 'callout':
      return element(
        'callout',
        { kind: block.attrs.kind, title: block.attrs.title, fold: block.attrs.fold },
        block.content.map(blockElement),
      );
  }
}

function textChildren(text: string): Y.XmlText[] {
  if (text === '') return [];
  const node = new Y.XmlText();
  node.insert(0, text);
  return [node];
}

function markAttributes(marks: readonly Mark[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const mark of marks) {
    out[mark.type] = mark.type === 'link' ? { href: mark.attrs.href, ...LINK_DEFAULTS, title: mark.attrs.title } : {};
  }
  return out;
}

function inlineChildren(nodes: readonly InlineNode[]): (Y.XmlElement | Y.XmlText)[] {
  const out: (Y.XmlElement | Y.XmlText)[] = [];
  let run: { insert: string; attributes: Record<string, unknown> }[] = [];
  const flush = (): void => {
    if (run.length === 0) return;
    const text = new Y.XmlText();
    text.applyDelta(run);
    out.push(text);
    run = [];
  };
  for (const node of normaliseInline(nodes)) {
    switch (node.type) {
      case 'text':
        run.push({ insert: node.text, attributes: markAttributes(node.marks ?? []) });
        break;
      case 'hardBreak':
        flush();
        out.push(element('hardBreak', {}, []));
        break;
      case 'attachmentImage':
        flush();
        out.push(element('attachmentImage', { ...node.attrs }, []));
        break;
      case 'attachmentFile':
        flush();
        out.push(element('attachmentFile', { blobId: node.attrs.blobId, name: node.attrs.name }, []));
        break;
      case 'attachmentAudio':
        flush();
        out.push(element('attachmentAudio', { blobId: node.attrs.blobId, name: node.attrs.name, ...(node.attrs.loop === true ? { loop: true } : {}) }, []));
        break;
      case 'wrenmiLink':
        flush();
        out.push(element('wrenmiLink', { ...node.attrs }, []));
        break;
      case 'wikiLink':
        flush();
        out.push(element('wikiLink', { ...node.attrs }, []));
        break;
      case 'webPicture':
        flush();
        out.push(element('webPicture', { ...node.attrs }, []));
        break;
      case 'mathInline':
        flush();
        out.push(element('mathInline', { tex: node.attrs.tex }, []));
        break;
      case 'noteRef':
        flush();
        out.push(element('noteRef', { id: node.attrs.id }, []));
        break;
    }
  }
  flush();
  return out;
}

export interface ReadReport {
  readonly unknown: string[];
}

export function readFragment(fragment: Y.XmlFragment): { doc: Doc; report: ReadReport } {
  const unknown = new Set<string>();
  const content = blocksOf(fragment.toArray(), unknown);
  return { doc: { type: 'doc', content }, report: { unknown: [...unknown].sort() } };
}

type YNode = Y.XmlElement | Y.XmlText | Y.XmlHook;

function str(el: Y.XmlElement, key: string): string | null {
  const value = el.getAttribute(key) as unknown;
  return typeof value === 'string' ? value : null;
}

function blocksOf(children: readonly YNode[], unknown: Set<string>): Block[] {
  const out: Block[] = [];
  for (const child of children) {
    if (!(child instanceof Y.XmlElement)) {
      if (child instanceof Y.XmlText && child.length > 0) {
        unknown.add('#text');
        out.push({ type: 'paragraph', content: textRuns(child, unknown) });
      }
      continue;
    }
    out.push(blockOf(child, unknown));
  }
  return out;
}

export function readBlock(el: Y.XmlElement, unknown: Set<string>): Block {
  return blockOf(el, unknown);
}

function blockOf(el: Y.XmlElement, unknown: Set<string>): Block {
  const kids = el.toArray();
  switch (el.nodeName) {
    case 'paragraph':
      return { type: 'paragraph', content: inlineOf(kids, unknown) };
    case 'heading': {
      const level = Number(el.getAttribute('level') as unknown);
      const safe = (level >= 1 && level <= 6 ? level : 1) as 1 | 2 | 3 | 4 | 5 | 6;
      const anchor = el.getAttribute('anchor') as unknown;
      const attrs = typeof anchor === 'string' && ANCHOR.test(anchor) ? { level: safe, anchor } : { level: safe };
      return { type: 'heading', attrs, content: inlineOf(kids, unknown) };
    }
    case 'blockquote':
      return { type: 'blockquote', content: blocksOf(kids, unknown) };
    case 'bulletList':
      return { type: 'bulletList', content: itemsOf(kids, unknown, 'listItem') };
    case 'orderedList': {
      const start = Number(el.getAttribute('start') as unknown);
      return {
        type: 'orderedList',
        attrs: { start: Number.isInteger(start) && start >= 0 ? start : 1 },
        content: itemsOf(kids, unknown, 'listItem'),
      };
    }
    case 'taskList':
      return { type: 'taskList', content: itemsOf(kids, unknown, 'taskItem') };
    case 'listItem':
    case 'taskItem': {
      unknown.add(`${el.nodeName} outside a list`);
      return { type: 'paragraph', content: inlineOf([], unknown) };
    }
    case 'codeBlock':
      return { type: 'codeBlock', attrs: { language: str(el, 'language') }, text: plainText(kids) };
    case 'keptAsWritten': {
      const reason = str(el, 'reason');
      const safe: KeptReason = (KEPT_REASONS as readonly string[]).includes(reason ?? '') ? (reason as KeptReason) : 'other';
      return { type: 'keptAsWritten', attrs: { reason: safe }, text: plainText(kids) };
    }
    case 'horizontalRule':
      return { type: 'horizontalRule' };
    case 'mathBlock': {
      const tex = str(el, 'tex') ?? '';
      return isBlockTex(tex) ? { type: 'mathBlock', attrs: { tex } } : { type: 'keptAsWritten', attrs: { reason: 'math' }, text: `$$\n${tex}\n$$` };
    }
    case 'entryEmbed': {
      const docId = str(el, 'docId');
      if (docId !== null && /^[0-9a-f]{32}$/.test(docId)) return { type: 'entryEmbed', attrs: { docId } };
      unknown.add('entryEmbed without a target');
      return { type: 'paragraph', content: [] };
    }
    case 'table':
      return {
        type: 'table',
        content: kids
          .filter((k): k is Y.XmlElement => k instanceof Y.XmlElement && k.nodeName === 'tableRow')
          .map((row) => ({ type: 'tableRow' as const, content: cellsOf(row, unknown) })),
      };
    case 'callout': {
      const fold = str(el, 'fold');
      return {
        type: 'callout',
        attrs: {
          kind: str(el, 'kind') ?? 'note',
          title: str(el, 'title'),
          fold: fold === '+' || fold === '-' ? fold : null,
        },
        content: blocksOf(kids, unknown),
      };
    }
    default:
      unknown.add(el.nodeName);
      return { type: 'keptAsWritten', attrs: { reason: 'other' }, text: el.toArray().map(textOfAny).join('') };
  }
}

function itemsOf<T extends 'listItem' | 'taskItem'>(kids: readonly YNode[], unknown: Set<string>, name: T) {
  const items: (T extends 'listItem' ? { type: 'listItem'; content: Block[] } : { type: 'taskItem'; attrs: { checked: boolean }; content: Block[] })[] = [];
  for (const kid of kids) {
    if (!(kid instanceof Y.XmlElement) || kid.nodeName !== name) {
      unknown.add(`${kid instanceof Y.XmlElement ? kid.nodeName : '#text'} in a list`);
      continue;
    }
    let content = blocksOf(kid.toArray(), unknown);
    if (content.length === 0 || (content[0] as Block).type !== 'paragraph') {
      content = [{ type: 'paragraph', content: [] } as Paragraph, ...content];
    }
    const item =
      name === 'taskItem'
        ? { type: 'taskItem', attrs: { checked: kid.getAttribute('checked') === (true as unknown as string) }, content }
        : { type: 'listItem', content };
    items.push(item as (typeof items)[number]);
  }
  return items;
}

function cellsOf(row: Y.XmlElement, unknown: Set<string>): TableCell[] {
  const cells: TableCell[] = [];
  for (const kid of row.toArray()) {
    if (!(kid instanceof Y.XmlElement) || (kid.nodeName !== 'tableCell' && kid.nodeName !== 'tableHeader')) continue;
    const colspan = Number(kid.getAttribute('colspan') ?? 1);
    const rowspan = Number(kid.getAttribute('rowspan') ?? 1);
    if (colspan !== 1 || rowspan !== 1) unknown.add('merged table cell');
    const align = str(kid, 'align');
    const blocks = blocksOf(kid.toArray(), unknown);
    const inline: InlineNode[] = [];
    blocks.forEach((block, k) => {
      if (k > 0) inline.push({ type: 'hardBreak' });
      if (block.type === 'paragraph' || block.type === 'heading') inline.push(...block.content);
      else unknown.add(`${block.type} in a table cell`);
    });
    cells.push({
      type: kid.nodeName,
      attrs: { align: align === 'left' || align === 'center' || align === 'right' ? (align as Align) : null },
      content: [{ type: 'paragraph', content: inline }],
    });
  }
  return cells;
}

function inlineOf(kids: readonly YNode[], unknown: Set<string>): InlineNode[] {
  const out: InlineNode[] = [];
  for (const kid of kids) {
    if (kid instanceof Y.XmlText) {
      out.push(...textRuns(kid, unknown));
      continue;
    }
    if (!(kid instanceof Y.XmlElement)) continue;
    switch (kid.nodeName) {
      case 'hardBreak':
        out.push({ type: 'hardBreak' });
        break;
      case 'attachmentImage': {
        const blobId = str(kid, 'blobId');
        if (blobId === null) {
          unknown.add('attachmentImage without a blob id');
          break;
        }
        const width = Number(kid.getAttribute('width') as unknown);
        const source = str(kid, 'source');
        out.push({
          type: 'attachmentImage',
          attrs: {
            blobId,
            alt: str(kid, 'alt'),
            width: Number.isInteger(width) && width > 0 ? width : null,
            ...(source !== null && isWebPictureSrc(source) ? { source } : {}),
          },
        });
        break;
      }
      case 'attachmentFile': {
        const blobId = str(kid, 'blobId');
        if (blobId === null) {
          unknown.add('attachmentFile without a blob id');
          break;
        }
        out.push({ type: 'attachmentFile', attrs: { blobId, name: str(kid, 'name') } });
        break;
      }
      case 'attachmentAudio': {
        const blobId = str(kid, 'blobId');
        if (blobId === null) {
          unknown.add('attachmentAudio without a blob id');
          break;
        }
        const loop = kid.getAttribute('loop') as unknown;
        out.push({ type: 'attachmentAudio', attrs: { blobId, name: str(kid, 'name'), ...(loop === true || loop === 'true' ? { loop: true } : {}) } });
        break;
      }
      case 'wrenmiLink': {
        const kind = str(kid, 'kind');
        const docId = str(kid, 'docId');
        const linked = str(kid, 'blobId');
        if (kind === 'file' && linked !== null && /^[0-9a-f]{32}$/.test(linked)) {
          const label = str(kid, 'label');
          out.push({ type: 'attachmentFile', attrs: { blobId: linked, name: label !== null && label.trim() !== '' ? label : null } });
          break;
        }
        if ((kind === 'entry' || kind === 'notebook') && docId !== null && /^[0-9a-f]{32}$/.test(docId)) {
          const label = str(kid, 'label');
          const usable = label !== null && label.trim() !== '' && !/[[\]\n]/.test(label);
          if (label !== null && !usable) unknown.add('wrenmiLink label that cannot be written');
          const anchor = str(kid, 'anchor');
          out.push({
            type: 'wrenmiLink',
            attrs: { kind, docId, ...(usable ? { label } : {}), ...(anchor !== null && ANCHOR.test(anchor) ? { anchor } : {}) },
          });
        } else {
          unknown.add('wrenmiLink without a target');
        }
        break;
      }
      case 'wikiLink': {
        const target = str(kid, 'target');
        if (target === null) break;
        out.push({ type: 'wikiLink', attrs: { target, heading: str(kid, 'heading'), label: str(kid, 'label') } });
        break;
      }
      case 'mathInline': {
        const tex = str(kid, 'tex') ?? '';
        if (isInlineTex(tex)) out.push({ type: 'mathInline', attrs: { tex } });
        else if (tex !== '') out.push(withMarks(tex, []));
        break;
      }
      case 'noteRef': {
        const id = str(kid, 'id');
        if (id !== null && NOTE_ID.test(id)) out.push({ type: 'noteRef', attrs: { id } });
        else unknown.add('noteRef without an id');
        break;
      }
      case 'webPicture': {
        const src = str(kid, 'src');
        if (src === null || !isWebPictureSrc(src)) {
          unknown.add('webPicture without an address');
          break;
        }
        const page = str(kid, 'page');
        out.push({
          type: 'webPicture',
          attrs: { src, alt: str(kid, 'alt'), ...(page !== null && isWebPictureSrc(page) ? { page } : {}) },
        });
        break;
      }
      default:
        unknown.add(kid.nodeName);
        out.push(withMarks(kid.toArray().map(textOfAny).join(''), []));
    }
  }
  return normaliseInline(out);
}

function textRuns(text: Y.XmlText, unknown: Set<string>): InlineNode[] {
  const out: InlineNode[] = [];
  for (const op of text.toDelta() as { insert?: unknown; attributes?: Record<string, unknown> }[]) {
    if (typeof op.insert !== 'string') continue;
    const marks: Mark[] = [];
    for (const [key, value] of Object.entries(op.attributes ?? {})) {
      const name = key.replace(/--.*$/, '');
      if (!(MARKS as readonly string[]).includes(name)) {
        unknown.add(`mark ${name}`);
        continue;
      }
      if (name === 'link') {
        const attrs = (value ?? {}) as { href?: unknown; title?: unknown };
        if (typeof attrs.href !== 'string') continue;
        marks.push({ type: 'link', attrs: { href: attrs.href, title: typeof attrs.title === 'string' ? attrs.title : null } });
      } else {
        marks.push({ type: name as Exclude<MarkName, 'link'> });
      }
    }
    out.push(withMarks(op.insert, sortMarks(marks)));
  }
  return out;
}

function plainText(kids: readonly YNode[]): string {
  return kids.map(textOfAny).join('');
}

function textOfAny(node: YNode): string {
  if (node instanceof Y.XmlText) {
    return (node.toDelta() as { insert?: unknown }[]).map((op) => (typeof op.insert === 'string' ? op.insert : '')).join('');
  }
  if (node instanceof Y.XmlElement) return node.toArray().map(textOfAny).join('');
  return '';
}
