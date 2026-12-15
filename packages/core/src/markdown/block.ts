import { parseInline, prepareInline, serializeInline, type InlineContext, type InlineResolvers, type InlineWriters } from './inline.js';
import {
  isBlockTex,
  nodesEqual,
  type Align,
  type Block,
  type Callout,
  type InlineNode,
  type KeptAsWritten,
  type KeptReason,
  type ListItem,
  type Paragraph,
  type TableCell,
  type TableRow,
  type TaskItem,
} from './model.js';

export interface Spanned {
  readonly block: Block;
  readonly start: number;
  readonly end: number;
}

function indentOf(line: string): number {
  let col = 0;
  for (const ch of line) {
    if (ch === ' ') col += 1;
    else if (ch === '\t') col += 4 - (col % 4);
    else break;
  }
  return col;
}

function stripColumns(line: string, columns: number): string {
  let col = 0;
  let i = 0;
  while (i < line.length && col < columns) {
    const ch = line[i];
    if (ch === ' ') {
      col += 1;
      i += 1;
    } else if (ch === '\t') {
      const width = 4 - (col % 4);
      if (col + width > columns) return ' '.repeat(col + width - columns) + line.slice(i + 1);
      col += width;
      i += 1;
    } else {
      break;
    }
  }
  return line.slice(i);
}

const isBlank = (line: string): boolean => /^[ \t]*$/.test(line);

const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;
const HR = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
const EMBED = /^ {0,3}!<wrenmi:entry\/([0-9a-f]{32})>[ \t]*$/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const QUOTE = /^ {0,3}>/;
const BULLET = /^( {0,3})([-+*])([ \t]+|$)(.*)$/;
const ORDERED = /^( {0,3})([0-9]{1,9})([.)])([ \t]+|$)(.*)$/;
const MATH_BLOCK = /^ {0,3}\$\$/;
const COMMENT_BLOCK = /^ {0,3}%%/;
const FOOTNOTE_DEF = /^ {0,3}\[\^[^\]]+\]:/;
const REFERENCE_DEF = /^ {0,3}\[[^\]^][^\]]*\]:[ \t]*\S/;
const TABLE_DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const BLOCK_TAGS =
  'address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|search|section|summary|table|tbody|td|tfoot|th|thead|title|tr|track|ul';
const HTML_INTERRUPTING = new RegExp(
  `^ {0,3}(?:<(?:script|pre|style|textarea)(?:\\s|>|$)|<!--|<\\?|<![A-Za-z]|<!\\[CDATA\\[|</?(?:${BLOCK_TAGS})(?:\\s|/?>|$))`,
  'i',
);
const HTML_ALONE = /^ {0,3}<\/?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>[ \t]*$/;

const PLUGIN_FENCE = /^(dataview|dataviewjs|query|tasks|mermaid|chart|tracker|excalidraw|ad-[\w-]+)(\s|$)/i;
const MATH_FENCE = /^(math|latex|tex)(\s|$)/i;

function startsBlock(line: string): boolean {
  return (
    isBlank(line) ||
    FENCE.test(line) ||
    ATX.test(line) ||
    HR.test(line) ||
    QUOTE.test(line) ||
    BULLET.test(line) ||
    ORDERED.test(line) ||
    HTML_INTERRUPTING.test(line) ||
    MATH_BLOCK.test(line) ||
    COMMENT_BLOCK.test(line)
  );
}

function interruptsParagraph(line: string): boolean {
  if (isBlank(line) || FENCE.test(line) || ATX.test(line) || QUOTE.test(line)) return true;
  if (HTML_INTERRUPTING.test(line) || MATH_BLOCK.test(line) || COMMENT_BLOCK.test(line)) return true;
  if (HR.test(line) && !SETEXT.test(line)) return true;
  const bullet = BULLET.exec(line);
  if (bullet !== null && !isBlank(bullet[4] as string)) return true;
  const ordered = ORDERED.exec(line);
  return ordered !== null && ordered[2] === '1' && !isBlank(ordered[5] as string);
}

function endsInParagraph(lines: readonly string[]): boolean {
  const last = lines[lines.length - 1];
  if (last === undefined || isBlank(last)) return false;
  let fence: { ch: string; len: number } | null = null;
  for (const line of lines) {
    const m = FENCE.exec(line);
    if (fence === null && m !== null) {
      const marker = m[2] as string;
      fence = { ch: marker[0] as string, len: marker.length };
    } else if (fence !== null && new RegExp(`^ {0,3}\\${fence.ch}{${fence.len},}[ \\t]*$`).test(line)) {
      fence = null;
    }
  }
  if (fence !== null) return false;
  return !FENCE.test(last) && !ATX.test(last) && !HR.test(last) && indentOf(last) < 4;
}

export type BlockOptions = InlineResolvers;

export function parseSpanned(lines: readonly string[], options: BlockOptions = {}): Spanned[] {
  const out: Spanned[] = [];
  let i = 0;
  let blanks = 0;
  let seenBlock = false;

  const empties = (count: number, at: number): void => {
    for (let k = 0; k < count; k += 1) out.push({ block: EMPTY_PARAGRAPH, start: at, end: at });
  };

  while (i < lines.length) {
    if (isBlank(lines[i] as string)) {
      blanks += 1;
      i += 1;
      continue;
    }
    empties(seenBlock ? Math.max(0, blanks - 1) : blanks, i);
    blanks = 0;
    const parsed = parseOne(lines, i, options);
    out.push(parsed);
    seenBlock = true;
    i = parsed.end + 1;
  }
  empties(blanks, lines.length - 1);
  return out;
}

export function parseBlocks(lines: readonly string[], options: BlockOptions = {}): Block[] {
  return parseSpanned(lines, options).map((s) => s.block);
}

const EMPTY_PARAGRAPH: Paragraph = { type: 'paragraph', content: [] };

function kept(reason: KeptReason, lines: readonly string[], start: number, end: number): Spanned {
  const block: KeptAsWritten = { type: 'keptAsWritten', attrs: { reason }, text: lines.slice(start, end + 1).join('\n') };
  return { block, start, end };
}

function parseOne(lines: readonly string[], i: number, options: BlockOptions): Spanned {
  const line = lines[i] as string;

  if (indentOf(line) >= 4) return indentedCode(lines, i);

  const fence = FENCE.exec(line);
  if (fence !== null && !((fence[2] as string).startsWith('`') && (fence[3] as string).includes('`'))) {
    return fencedCode(lines, i, fence);
  }

  if (MATH_BLOCK.test(line)) return mathBlock(lines, i);
  if (COMMENT_BLOCK.test(line)) return delimited(lines, i, /%%[ \t]*$/, 'comment');
  if (HTML_INTERRUPTING.test(line) || HTML_ALONE.test(line)) return htmlBlock(lines, i);
  if (FOOTNOTE_DEF.test(line)) return definition(lines, i, 'footnote');
  if (REFERENCE_DEF.test(line)) return definition(lines, i, 'reference');

  const atx = ATX.exec(line);
  if (atx !== null) {
    const content = (atx[2] ?? '').replace(/(^|[ \t]+)#+[ \t]*$/, '').trim();
    const level = (atx[1] as string).length as 1 | 2 | 3 | 4 | 5 | 6;
    return inlineBlock(lines, i, i, content, 'heading', options, (inline) => ({
      type: 'heading',
      attrs: { level },
      content: inline,
    }));
  }

  if (HR.test(line)) return { block: { type: 'horizontalRule' }, start: i, end: i };
  const embed = EMBED.exec(line);
  if (embed !== null) return { block: { type: 'entryEmbed', attrs: { docId: embed[1] as string } }, start: i, end: i };
  if (QUOTE.test(line)) return quote(lines, i, options);
  if (BULLET.test(line) || ORDERED.test(line)) return list(lines, i, options);

  const table = tableAt(lines, i, options);
  if (table !== null) return table;

  return paragraph(lines, i, options);
}

function inlineBlock(
  lines: readonly string[],
  start: number,
  end: number,
  source: string,
  context: InlineContext,
  options: BlockOptions,
  make: (inline: InlineNode[]) => Block,
): Spanned {
  const result = parseInline(source, context, options);
  if (!result.ok) return kept(result.reason, lines, start, end);
  return { block: make(result.nodes), start, end };
}

function paragraph(lines: readonly string[], start: number, options: BlockOptions): Spanned {
  const body: string[] = [(lines[start] as string).trim()];
  let i = start + 1;
  while (i < lines.length) {
    const line = lines[i] as string;
    const setext = SETEXT.exec(line);
    if (setext !== null) {
      const level = (setext[1] as string).startsWith('=') ? 1 : 2;
      return inlineBlock(lines, start, i, body.join('\n'), 'heading', options, (inline) => ({
        type: 'heading',
        attrs: { level },
        content: inline,
      }));
    }
    if (interruptsParagraph(line)) break;
    body.push(line.trim());
    i += 1;
  }
  return inlineBlock(lines, start, i - 1, body.join('\n'), 'paragraph', options, (inline) => ({
    type: 'paragraph',
    content: inline,
  }));
}

function indentedCode(lines: readonly string[], start: number): Spanned {
  let end = start;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (isBlank(line)) continue;
    if (indentOf(line) < 4) break;
    end = i;
  }
  return kept('other', lines, start, end);
}

function fencedCode(lines: readonly string[], start: number, fence: RegExpExecArray): Spanned {
  const indent = (fence[1] as string).length;
  const marker = fence[2] as string;
  const info = (fence[3] as string).trim();
  const closer = new RegExp(`^ {0,3}\\${marker[0] as string}{${marker.length},}[ \\t]*$`);
  const content: string[] = [];
  let end = lines.length - 1;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (closer.test(line)) {
      end = i;
      break;
    }
    content.push(stripColumns(line, indent));
  }
  if (PLUGIN_FENCE.test(info)) return kept('plugin', lines, start, end);
  if (MATH_FENCE.test(info)) return kept('math', lines, start, end);
  if (/[\\&]/.test(info)) return kept('other', lines, start, end);
  return {
    block: { type: 'codeBlock', attrs: { language: info === '' ? null : info }, text: content.join('\n') },
    start,
    end,
  };
}

function mathBlock(lines: readonly string[], start: number): Spanned {
  const spanned = delimited(lines, start, /\$\$[ \t]*$/, 'math');
  const raw = (spanned.block as KeptAsWritten).text;
  const inner = /^[ \t]*\$\$([\s\S]*)\$\$[ \t]*$/.exec(raw);
  if (inner === null) return spanned;
  const between = (inner[1] as string).replace(/^[ \t]*\n/, '').replace(/\n[ \t]*$/, '');
  const clean = between.includes('\n') ? between : between.trim();
  if (!isBlockTex(clean)) return spanned;
  return { block: { type: 'mathBlock', attrs: { tex: clean } }, start: spanned.start, end: spanned.end };
}

function delimited(lines: readonly string[], start: number, closer: RegExp, reason: KeptReason): Spanned {
  const first = (lines[start] as string).trim();
  if (first.length > 2 && closer.test(first.slice(2))) return kept(reason, lines, start, start);
  for (let i = start + 1; i < lines.length; i += 1) {
    if (closer.test(lines[i] as string)) return kept(reason, lines, start, i);
  }
  return kept(reason, lines, start, lines.length - 1);
}

function htmlBlock(lines: readonly string[], start: number): Spanned {
  const first = lines[start] as string;
  const special = /^ {0,3}<(script|pre|style|textarea)(?:\s|>|$)/i.exec(first);
  const ends: RegExp | null = special !== null
    ? new RegExp(`</${special[1] as string}>`, 'i')
    : /^ {0,3}<!--/.test(first)
      ? /-->/
      : /^ {0,3}<\?/.test(first)
        ? /\?>/
        : null;
  for (let i = start; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (ends !== null) {
      if (ends.test(i === start ? line.slice(line.indexOf('<') + 1) : line)) return kept('html', lines, start, i);
      continue;
    }
    if (i > start && isBlank(line)) return kept('html', lines, start, i - 1);
  }
  return kept('html', lines, start, lastNonBlank(lines, start, lines.length - 1));
}

function definition(lines: readonly string[], start: number, reason: KeptReason): Spanned {
  let end = start;
  for (let i = start + 1; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (isBlank(line)) {
      if (i + 1 < lines.length && indentOf(lines[i + 1] as string) >= 4 && reason === 'footnote') continue;
      break;
    }
    if (indentOf(line) >= 4 || (!startsBlock(line) && !FOOTNOTE_DEF.test(line) && !REFERENCE_DEF.test(line))) {
      end = i;
      continue;
    }
    break;
  }
  return kept(reason, lines, start, end);
}

function lastNonBlank(lines: readonly string[], from: number, to: number): number {
  let end = to;
  while (end > from && isBlank(lines[end] as string)) end -= 1;
  return end;
}

function quote(lines: readonly string[], start: number, options: BlockOptions): Spanned {
  const inner: string[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i] as string;
    const m = /^ {0,3}>( ?)/.exec(line);
    if (m !== null) {
      inner.push(line.slice(m[0].length));
      i += 1;
      continue;
    }
    if (!isBlank(line) && endsInParagraph(inner) && !startsBlock(line) && !TABLE_DELIM.test(line)) {
      inner.push(line);
      i += 1;
      continue;
    }
    break;
  }
  const end = i - 1;

  const head = /^\[!([A-Za-z][\w-]*)\]([+-])?(?:[ \t]+(.*?))?[ \t]*$/.exec(inner[0] ?? '');
  if (head !== null) {
    const content = parseBlocks(inner.slice(1), options);
    const callout: Callout = {
      type: 'callout',
      attrs: {
        kind: head[1] as string,
        title: head[3] === undefined || head[3] === '' ? null : head[3],
        fold: (head[2] as '+' | '-' | undefined) ?? null,
      },
      content,
    };
    return { block: callout, start, end };
  }

  const content = parseBlocks(inner, options);
  return { block: { type: 'blockquote', content: content.length === 0 ? [EMPTY_PARAGRAPH] : content }, start, end };
}

interface Marker {
  readonly ordered: boolean;
  readonly symbol: string;
  readonly number: number;
  readonly offset: number;
  readonly first: string;
}

function markerAt(line: string): Marker | null {
  const bullet = BULLET.exec(line);
  const ordered = bullet === null ? ORDERED.exec(line) : null;
  const m = bullet ?? ordered;
  if (m === null || HR.test(line)) return null;
  const indent = (m[1] as string).length;
  const markerWidth = bullet !== null ? 1 : (m[2] as string).length + 1;
  const gap = bullet !== null ? (m[3] as string) : (m[4] as string);
  const rest = bullet !== null ? (m[4] as string) : (m[5] as string);
  const gapColumns = indentOf(' '.repeat(indent + markerWidth) + gap + 'x') - indent - markerWidth;
  let offset: number;
  let first: string;
  if (isBlank(rest)) {
    offset = indent + markerWidth + 1;
    first = '';
  } else if (gapColumns >= 5) {
    offset = indent + markerWidth + 1;
    first = ' '.repeat(gapColumns - 1) + rest;
  } else {
    offset = indent + markerWidth + gapColumns;
    first = rest;
  }
  return {
    ordered: bullet === null,
    symbol: bullet !== null ? (m[2] as string) : (m[3] as string),
    number: bullet !== null ? 0 : Number(m[2]),
    offset,
    first,
  };
}

const TASK = /^\[([ xX])\](?:[ \t]+|$)/;

function list(lines: readonly string[], start: number, options: BlockOptions): Spanned {
  const head = markerAt(lines[start] as string) as Marker;
  const items: { lines: string[]; task: boolean | null }[] = [];
  let i = start;
  let end = start;

  while (i < lines.length) {
    const marker = markerAt(lines[i] as string);
    if (marker === null || marker.ordered !== head.ordered || marker.symbol !== head.symbol) break;

    let first = marker.first;
    let task: boolean | null = null;
    const t = TASK.exec(first);
    if (t !== null) {
      task = t[1] !== ' ';
      first = first.slice(t[0].length);
    }
    const body: string[] = [first];
    end = i;
    i += 1;
    let blankRun = 0;
    while (i < lines.length) {
      const line = lines[i] as string;
      if (isBlank(line)) {
        blankRun += 1;
        body.push('');
        i += 1;
        continue;
      }
      if (indentOf(line) >= marker.offset) {
        body.push(stripColumns(line, marker.offset));
        blankRun = 0;
        end = i;
        i += 1;
        continue;
      }
      if (blankRun === 0 && endsInParagraph(body) && !startsBlock(line) && !TABLE_DELIM.test(line)) {
        body.push(line.trim());
        end = i;
        i += 1;
        continue;
      }
      break;
    }
    while (body.length > 1 && body[body.length - 1] === '') body.pop();
    items.push({ lines: body, task });
    i = end + 1;
    while (i < lines.length && isBlank(lines[i] as string)) i += 1;
    const next = i < lines.length ? markerAt(lines[i] as string) : null;
    if (next === null || next.ordered !== head.ordered || next.symbol !== head.symbol) break;
  }

  const tasks = items.filter((item) => item.task !== null).length;
  if (tasks !== 0 && (tasks !== items.length || head.ordered)) return kept('list', lines, start, end);

  const contents: Block[][] = [];
  for (const item of items) {
    let blocks = parseBlocks(item.lines, options);
    if (startsBlank(blocks)) blocks = blocks.slice(1);
    const content = blocks.length === 0 ? [EMPTY_PARAGRAPH] : blocks;
    if ((content[0] as Block).type !== 'paragraph') return kept('list', lines, start, end);
    contents.push(content);
  }

  if (tasks !== 0) {
    const taskItems: TaskItem[] = items.map((item, k) => ({
      type: 'taskItem',
      attrs: { checked: item.task === true },
      content: contents[k] as Block[],
    }));
    return { block: { type: 'taskList', content: taskItems }, start, end };
  }
  const listItems: ListItem[] = contents.map((content) => ({ type: 'listItem', content }));
  if (head.ordered) {
    return { block: { type: 'orderedList', attrs: { start: head.number }, content: listItems }, start, end };
  }
  return { block: { type: 'bulletList', content: listItems }, start, end };
}

function splitRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith('|')) row = row.slice(1);
  if (row.endsWith('|') && !row.endsWith('\\|')) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < row.length; i += 1) {
    const ch = row[i] as string;
    if (ch === '\\' && row[i + 1] === '|') {
      cell += '\\|';
      i += 1;
      continue;
    }
    if (ch === '|') {
      cells.push(cell);
      cell = '';
      continue;
    }
    cell += ch;
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

function tableAt(lines: readonly string[], start: number, options: BlockOptions): Spanned | null {
  const headLine = lines[start] as string;
  const delim = lines[start + 1];
  if (!headLine.includes('|') || delim === undefined || !TABLE_DELIM.test(delim) || !delim.includes('-')) return null;
  const header = splitRow(headLine);
  const aligns = splitRow(delim).map((spec): Align | null => {
    const left = spec.startsWith(':');
    const right = spec.endsWith(':');
    return left && right ? 'center' : right ? 'right' : left ? 'left' : null;
  });
  if (header.length !== aligns.length) return null;

  const rows: string[][] = [header];
  let end = start + 1;
  for (let i = start + 2; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (isBlank(line) || startsBlock(line)) break;
    rows.push(splitRow(line));
    end = i;
  }
  if (rows.some((row) => row.length !== header.length)) return kept('table', lines, start, end);

  const tableRows: TableRow[] = [];
  for (let r = 0; r < rows.length; r += 1) {
    const cells: TableCell[] = [];
    for (let c = 0; c < header.length; c += 1) {
      const source = ((rows[r] as string[])[c] as string).replace(/\\\|/g, '|');
      const inline = parseInline(source, 'cell', options);
      if (!inline.ok) return kept(inline.reason, lines, start, end);
      cells.push({
        type: r === 0 ? 'tableHeader' : 'tableCell',
        attrs: { align: aligns[c] ?? null },
        content: [{ type: 'paragraph', content: inline.nodes }],
      });
    }
    tableRows.push({ type: 'tableRow', content: cells });
  }
  return { block: { type: 'table', content: tableRows }, start, end };
}

export function normaliseDocument(blocks: readonly Block[]): Block[] {
  return blocks.map(normaliseBlock);
}

function normaliseBlock(block: Block): Block {
  switch (block.type) {
    case 'paragraph':
      return { type: 'paragraph', content: prepareInline(block.content, 'paragraph') };
    case 'heading':
      return { ...block, content: prepareInline(block.content, 'heading') };
    case 'blockquote': {
      const content = normaliseDocument(block.content);
      return { type: 'blockquote', content: content.length === 0 ? [EMPTY_PARAGRAPH] : content };
    }
    case 'callout':
      return { ...block, content: normaliseDocument(block.content) };
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return { ...block, content: block.content.map((item) => normaliseItem(item)) } as Block;
    case 'table': {
      const aligns = block.content[0]?.content.map((cell) => cell.attrs.align) ?? [];
      return {
        type: 'table',
        content: block.content.map((row, r) => ({
          type: 'tableRow',
          content: row.content.map((cell, c) => ({
            type: r === 0 ? 'tableHeader' : 'tableCell',
            attrs: { align: aligns[c] ?? null },
            content: [{ type: 'paragraph', content: prepareInline(cell.content[0].content, 'cell') }],
          })),
        })),
      };
    }
    default:
      return block;
  }
}

function startsBlank(content: readonly Block[]): boolean {
  const second = content[1];
  return content.length > 1 && isEmptyParagraph(content[0] as Block) && second?.type === 'paragraph' && !isEmptyParagraph(second);
}

function normaliseItem<T extends ListItem | TaskItem>(item: T): T {
  let content = normaliseDocument(item.content);
  while (content.length > 1 && isEmptyParagraph(content[content.length - 1] as Block)) content = content.slice(0, -1);
  if (startsBlank(content)) content = content.slice(1);
  return { ...item, content };
}

export type WriteOptions = InlineWriters;

export function renderBlocks(blocks: readonly Block[], options: WriteOptions = {}, tight = false, top = false): string[] {
  const DEFAULT: Markers = { bullet: '-', delimiter: '.', rule: '---' };
  const rendered: (string[] | null)[] = blocks.map((block) =>
    isEmptyParagraph(block) || listKind(block) !== null ? null : renderBlock(block, options, DEFAULT),
  );
  const chosen = new Map<number, Markers>();
  blocks.forEach((block, k) => {
    const kind = listKind(block);
    if (kind === null) return;
    const avoid = new Set<string>();
    const previous = neighbour(k, -1);
    if (previous !== -1) {
      const before = chosen.get(previous);
      if (before !== undefined) {
        if (listKind(blocks[previous] as Block) === kind) avoid.add(kind === 'bullet' ? before.bullet : before.delimiter);
      } else {
        for (const marker of markersIn(rendered[previous] as string[], kind)) avoid.add(marker);
      }
    }
    const next = neighbour(k, 1);
    if (next !== -1 && listKind(blocks[next] as Block) === null) {
      const marker = firstMarker(rendered[next] as string[], kind);
      if (marker !== null) avoid.add(marker);
    }
    const bullet = (['-', '*', '+'] as const).find((m) => !avoid.has(m)) ?? '-';
    const delimiter = (['.', ')'] as const).find((m) => !avoid.has(m)) ?? '.';
    chosen.set(k, { ...DEFAULT, bullet, delimiter });
  });

  function neighbour(k: number, step: 1 | -1): number {
    for (let j = k + step; j >= 0 && j < blocks.length; j += step) if (!isEmptyParagraph(blocks[j] as Block)) return j;
    return -1;
  }

  const out: string[] = [];
  let pending = 0;
  let previous: Block | null = null;
  blocks.forEach((block, k) => {
    if (isEmptyParagraph(block)) {
      pending += 1;
      return;
    }
    if (previous !== null) {
      const join = tight && pending === 0 && previous.type === 'paragraph' && canInterrupt(block);
      if (!join) out.push('');
    }
    for (let j = 0; j < pending; j += 1) out.push('');
    pending = 0;
    const lines = chosen.has(k)
      ? renderBlock(block, options, chosen.get(k) as Markers)
      : block.type === 'horizontalRule' && top && out.length === 0
        ? ['***']
        : (rendered[k] as string[]);
    out.push(...lines);
    previous = block;
  });
  for (let k = 0; k < pending; k += 1) out.push('');
  return out;
}

type ListKind = 'bullet' | 'ordered';

function listKind(block: Block): ListKind | null {
  if (block.type === 'bulletList' || block.type === 'taskList') return 'bullet';
  if (block.type === 'orderedList') return 'ordered';
  return null;
}

function markerOf(line: string, kind: ListKind): string | null {
  const m = kind === 'bullet' ? BULLET.exec(line) : ORDERED.exec(line);
  if (m === null || HR.test(line)) return null;
  return kind === 'bullet' ? (m[2] as string) : (m[3] as string);
}

function markersIn(lines: readonly string[], kind: ListKind): Set<string> {
  const found = new Set<string>();
  for (const line of lines) {
    if (indentOf(line) >= 4) continue;
    const marker = markerOf(line, kind);
    if (marker !== null) found.add(marker);
  }
  return found;
}

function firstMarker(lines: readonly string[], kind: ListKind): string | null {
  const first = lines.find((line) => !isBlank(line));
  return first === undefined ? null : markerOf(first, kind);
}

export function isEmptyParagraph(block: Block): boolean {
  return block.type === 'paragraph' && prepareInline(block.content, 'paragraph').length === 0;
}

function canInterrupt(block: Block): boolean {
  if (block.type !== 'bulletList' && block.type !== 'taskList' && block.type !== 'orderedList') return false;
  if (block.type === 'orderedList' && block.attrs.start !== 1) return false;
  const first = block.content[0]?.content[0];
  return first !== undefined && !isEmptyParagraph(first);
}

interface Markers {
  readonly bullet: '-' | '*' | '+';
  readonly delimiter: '.' | ')';
  readonly rule: '---';
}

function renderBlock(block: Block, options: WriteOptions, markers: Markers): string[] {
  switch (block.type) {
    case 'paragraph':
      return paragraphLines(block.content, options);
    case 'heading': {
      let text = inlineText(block.content, 'heading', options);
      text = text.replace(/(^|[ \t])(#+)([ \t]*)$/, (_m, sp: string, hashes: string, tail: string) => `${sp}\\${hashes}${tail}`);
      return [text === '' ? '#'.repeat(block.attrs.level) : `${'#'.repeat(block.attrs.level)} ${text}`];
    }
    case 'blockquote':
      return prefix(renderBlocks(block.content, options), '>');
    case 'callout': {
      const fold = block.attrs.fold ?? '';
      const title = block.attrs.title === null ? '' : ` ${block.attrs.title}`;
      return prefix([`[!${block.attrs.kind}]${fold}${title}`, ...renderBlocks(block.content, options)], '>');
    }
    case 'bulletList':
      return renderList(block.content, () => markers.bullet, null);
    case 'taskList':
      return renderList(block.content, () => markers.bullet, block.content.map((item) => item.attrs.checked));
    case 'orderedList':
      return renderList(block.content, (k) => `${block.attrs.start + k}${markers.delimiter}`, null);
    case 'codeBlock':
      return codeLines(block.attrs.language, block.text);
    case 'horizontalRule':
      return [markers.rule];
    case 'entryEmbed': {
      const title = options.linkTitle?.('entry', block.attrs.docId) ?? null;
      return [title === null ? `!<wrenmi:entry/${block.attrs.docId}>` : `![[${title}]]`];
    }
    case 'table':
      return tableLines(block.content, options);
    case 'keptAsWritten':
      return block.text.split('\n');
    case 'mathBlock':
      return ['$$', ...block.attrs.tex.split('\n'), '$$'];
    case 'listItem':
    case 'taskItem':
    case 'tableRow':
    case 'tableCell':
    case 'tableHeader':
      return renderBlocks(block.content as readonly Block[], options);
  }

  function renderList(items: readonly (ListItem | TaskItem)[], marker: (k: number) => string, checked: readonly boolean[] | null): string[] {
    const rendered = items.map((item) => renderBlocks(normaliseItem(item).content, options, true));
    const loose = rendered.some((lines) => lines.includes(''));
    const out: string[] = [];
    rendered.forEach((lines, k) => {
      if (k > 0 && loose) out.push('');
      const box = checked === null ? '' : checked[k] === true ? '[x] ' : '[ ] ';
      const lead = `${marker(k)} `;
      const pad = ' '.repeat(lead.length);
      const [head = '', ...rest] = lines;
      const first = checked === null && TASK.test(head) ? `\\${head}` : head;
      out.push(`${lead}${box}${first}`.replace(/[ \t]+$/, ''));
      for (const line of rest) out.push(line === '' ? '' : pad + line);
    });
    return out;
  }
}

function prefix(lines: readonly string[], mark: string): string[] {
  return lines.map((line) => (line === '' ? mark : `${mark} ${line}`));
}

function inlineText(nodes: readonly InlineNode[], context: InlineContext, options: WriteOptions): string {
  const expected = textOnly(prepareInline(nodes, context));
  const readsBack = (written: string): boolean => {
    const back = parseInline(written, context);
    return back.ok && nodesEqual(textOnly(back.nodes), expected);
  };
  let written = serializeInline(nodes, context, options, 'star');
  for (const style of ['underscore', 'html'] as const) {
    if (readsBack(written)) break;
    written = serializeInline(nodes, context, options, style);
  }
  return context === 'cell' ? written.replace(/\|/g, '\\|') : written;
}

function textOnly(nodes: readonly InlineNode[]): InlineNode[] {
  return nodes.filter((n) => n.type === 'text' || n.type === 'hardBreak');
}

function paragraphLines(nodes: readonly InlineNode[], options: WriteOptions): string[] {
  const content = [...nodes];
  while (content.length > 0 && content[content.length - 1]?.type === 'hardBreak') content.pop();
  const text = inlineText(content, 'paragraph', options);
  const lines = text.split('\n');
  const written = lines.map((line, k) => (line === '' && k < lines.length - 1 ? '\\' : line));
  return written.map((line, k) => (k > 0 && TABLE_DELIM.test(line) && /\|/.test(written[k - 1] ?? '') ? `\\${line}` : line));
}

function codeLines(language: string | null, text: string): string[] {
  const info = language ?? '';
  const char = info.includes('`') ? '~' : '`';
  let longest = 2;
  for (const line of text.split('\n')) {
    const m = new RegExp(`^ {0,3}(\\${char}+)`).exec(line);
    if (m !== null) longest = Math.max(longest, (m[1] as string).length);
  }
  const fence = char.repeat(longest + 1);
  const body = text === '' ? [] : text.split('\n');
  return [`${fence}${info}`, ...body, fence];
}

function tableLines(rows: readonly TableRow[], options: WriteOptions): string[] {
  const head = rows[0];
  if (head === undefined) return [];
  const row = (r: TableRow): string =>
    `| ${r.content.map((cell) => inlineText(cell.content[0].content, 'cell', options)).join(' | ')} |`.replace(/ {2}\|/g, ' |');
  const delim = `| ${head.content
    .map((cell) => {
      const align = cell.attrs.align;
      return align === 'center' ? ':---:' : align === 'right' ? '---:' : align === 'left' ? ':---' : '---';
    })
    .join(' | ')} |`;
  return [row(head), delim, ...rows.slice(1).map(row)];
}
