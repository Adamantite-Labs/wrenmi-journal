import {
  BLOB_ID,
  isAllowedHref,
  isInlineTex,
  isWebPictureSrc,
  normaliseInline,
  sortMarks,
  withMarks,
  type InlineNode,
  type KeptReason,
  type Mark,
  type TextNode,
} from './model.js';

export interface InlineResolvers {
  readonly resolveImage?: (src: string) => string | null;
  readonly resolveEmbed?: (name: string) => string | null;
  readonly notes?: ReadonlySet<string>;
}

const NOTE_REF = /^\[\^([^\]\s]+)\]/;

export type InlineContext = 'paragraph' | 'heading' | 'cell';

export type InlineResult =
  | { readonly ok: true; readonly nodes: InlineNode[] }
  | { readonly ok: false; readonly reason: KeptReason };

const MAX_DELIMITERS = 4_000;

class Refused extends Error {
  constructor(readonly reason: KeptReason) {
    super(reason);
  }
}

const ASCII_PUNCTUATION = /[!-/:-@[-`{-~]/;
const UNICODE_PUNCTUATION = /[\p{P}\p{S}]/u;
const UNICODE_WHITESPACE = /\s/u;
const ALNUM = /[\p{L}\p{N}]/u;

function isWhitespace(ch: string | undefined): boolean {
  return ch === undefined || UNICODE_WHITESPACE.test(ch);
}

function isPunctuation(ch: string | undefined): boolean {
  return ch !== undefined && UNICODE_PUNCTUATION.test(ch);
}

function flanking(before: string | undefined, after: string | undefined): { left: boolean; right: boolean } {
  const left =
    !isWhitespace(after) && (!isPunctuation(after) || isWhitespace(before) || isPunctuation(before));
  const right =
    !isWhitespace(before) && (!isPunctuation(before) || isWhitespace(after) || isPunctuation(after));
  return { left, right };
}

type DelimChar = '*' | '_' | '~' | '=' | '<';

const TAG_MARKS: Readonly<Record<string, Exclude<Mark['type'], 'link' | 'code'>>> = {
  b: 'bold',
  strong: 'bold',
  i: 'italic',
  em: 'italic',
  s: 'strike',
  del: 'strike',
  strike: 'strike',
  mark: 'highlight',
  u: 'underline',
  sup: 'superscript',
  sub: 'subscript',
  ins: 'underline',
};

export const MARK_TAG_NAMES: readonly string[] = Object.keys(TAG_MARKS);

const MARK_TAG = new RegExp(`^<(\\/?)(${MARK_TAG_NAMES.join('|')})>`);

const MARK_TAGS: Readonly<Record<string, string>> = { bold: 'b', italic: 'i', strike: 's', highlight: 'mark', underline: 'u', superscript: 'sup', subscript: 'sub' };

interface TextItem {
  readonly k: 'text';
  readonly s: string;
}

interface DelimItem {
  readonly k: 'delim';
  readonly ch: DelimChar;
  n: number;
  readonly origin: number;
  readonly open: boolean;
  readonly close: boolean;
  readonly raw: string;
  readonly tag?: string;
}

interface AtomItem {
  readonly k: 'atom';
  readonly node: InlineNode;
}

interface WrapItem {
  readonly k: 'wrap';
  readonly mark: Mark;
  readonly items: Item[];
}

type Item = TextItem | DelimItem | AtomItem | WrapItem;

export function parseInline(
  source: string,
  context: InlineContext,
  resolvers: InlineResolvers = {},
): InlineResult {
  try {
    const nodes = flatten(processEmphasis(scan(source, context, resolvers, false)), []);
    return { ok: true, nodes: normaliseInline(nodes) };
  } catch (error) {
    if (error instanceof Refused) return { ok: false, reason: error.reason };
    throw error;
  }
}

function refuseUnsupported(source: string, notes: ReadonlySet<string> | undefined): void {
  const unescaped = source.replace(/\\[\s\S]/g, '  ');
  const outsideCode = unescaped.replace(/(`+)[\s\S]*?\1/g, (m) => ' '.repeat(m.length));
  if (/\$\$/.test(outsideCode)) throw new Refused('math');
  if (/%%/.test(outsideCode)) throw new Refused('comment');
  if (/\^\[/.test(outsideCode)) throw new Refused('footnote');
  for (const ref of outsideCode.matchAll(/\[\^([^\]]*)\]/g)) {
    if (notes === undefined || !notes.has(ref[1] as string)) throw new Refused('footnote');
  }
}

function scan(source: string, context: InlineContext, resolvers: InlineResolvers, inLink: boolean): Item[] {
  if (!inLink) refuseUnsupported(source, resolvers.notes);

  const items: Item[] = [];
  let text = '';
  let delimiters = 0;
  const flush = (): void => {
    if (text !== '') items.push({ k: 'text', s: text });
    text = '';
  };
  const atom = (node: InlineNode): void => {
    flush();
    items.push({ k: 'atom', node });
  };

  let i = 0;
  while (i < source.length) {
    const ch = source[i] as string;

    if (ch === '\\') {
      const next = source[i + 1];
      if (next === '\n') {
        atom({ type: 'hardBreak' });
        i += 2;
        continue;
      }
      if (next !== undefined && ASCII_PUNCTUATION.test(next)) {
        text += next;
        i += 2;
        continue;
      }
      text += ch;
      i += 1;
      continue;
    }

    if (ch === '\n') {
      atom({ type: 'hardBreak' });
      i += 1;
      continue;
    }

    if (ch === '`') {
      const run = runLength(source, i, '`');
      const close = findBacktickRun(source, i + run, run);
      if (close === -1) {
        text += '`'.repeat(run);
        i += run;
        continue;
      }
      atom(withMarks(codeSpanContent(source.slice(i + run, close)), [{ type: 'code' }]) as TextNode);
      i = close + run;
      continue;
    }

    if (ch === '$') {
      const math = /^\$(?=\S)([^$\n]*?\S)\$(?!\d)/.exec(source.slice(i));
      if (math !== null && isInlineTex(math[1] as string)) {
        if (inLink) throw new Refused('math');
        atom({ type: 'mathInline', attrs: { tex: math[1] as string } });
        i += math[0].length;
        continue;
      }
    }

    if (ch === '&' && /^&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/.test(source.slice(i))) {
      throw new Refused('html');
    }

    if (ch === '<') {
      const rest = source.slice(i);
      const tag = MARK_TAG.exec(rest);
      if (tag !== null) {
        flush();
        const closing = tag[1] === '/';
        items.push({ k: 'delim', ch: '<', n: 1, origin: 1, open: !closing, close: closing, raw: tag[0], tag: tag[2] as string });
        delimiters += 1;
        i += tag[0].length;
        continue;
      }
      const br = /^<br\s*\/?>/i.exec(rest);
      if (br !== null) {
        if (context === 'paragraph') throw new Refused('html');
        atom({ type: 'hardBreak' });
        i += br[0].length;
        continue;
      }
      const auto = /^<([A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*)>/.exec(rest);
      if (auto !== null) {
        const target = auto[1] as string;
        const entry = ownLink(target);
        if (entry !== null) {
          atom({
            type: 'wrenmiLink',
            attrs: {
              kind: entry[1],
              docId: entry[2],
              ...(entry[3] === undefined ? {} : { anchor: entry[3] }),
            },
          });
        } else if (isAllowedHref(target)) {
          if (inLink) throw new Refused('other');
          atom(withMarks(target, [{ type: 'link', attrs: { href: target, title: null } }]) as TextNode);
        } else {
          throw new Refused('link');
        }
        i += auto[0].length;
        continue;
      }
      const email = /^<([A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*)>/.exec(rest);
      if (email !== null) {
        if (inLink) throw new Refused('other');
        const address = email[1] as string;
        atom(withMarks(address, [{ type: 'link', attrs: { href: `mailto:${address}`, title: null } }]) as TextNode);
        i += email[0].length;
        continue;
      }
      if (/^<[A-Za-z/!?]/.test(rest)) throw new Refused('html');
      text += ch;
      i += 1;
      continue;
    }

    if (ch === '!' && source.startsWith('![[', i)) {
      const end = source.indexOf(']]', i + 3);
      if (end === -1) {
        text += ch;
        i += 1;
        continue;
      }
      const inner = source.slice(i + 3, end);
      if (inner.includes('\n') || inner.includes('[')) throw new Refused('image');
      const [name, size] = splitPipe(inner);
      const blobId = resolvers.resolveEmbed?.(name) ?? null;
      if (blobId === null || !BLOB_ID.test(blobId)) throw new Refused('image');
      const width = size === null ? null : parseWidth(size);
      if (size !== null && width === null) throw new Refused('image');
      atom({ type: 'attachmentImage', attrs: { blobId, alt: null, width } });
      i = end + 2;
      continue;
    }

    if (ch === '!' && source[i + 1] === '[') {
      const link = readLink(source, i + 1);
      if (link === null) {
        text += ch;
        i += 1;
        continue;
      }
      atom(imageNode(link.text, link.destination, link.title, resolvers));
      i = link.end;
      continue;
    }

    if (ch === '[' && source[i + 1] === '^') {
      const ref = NOTE_REF.exec(source.slice(i));
      if (ref !== null && resolvers.notes?.has(ref[1] as string) === true) {
        if (inLink) throw new Refused('footnote');
        atom({ type: 'noteRef', attrs: { id: ref[1] as string } });
        i += ref[0].length;
        continue;
      }
    }

    if (ch === '[' && source[i + 1] === '[') {
      const end = source.indexOf(']]', i + 2);
      const inner = end === -1 ? '' : source.slice(i + 2, end);
      if (end === -1 || inner.includes('\n') || inner.includes('[') || inner.trim() === '') {
        throw new Refused('other');
      }
      if (inLink) throw new Refused('other');
      atom(wikiLink(inner));
      i = end + 2;
      continue;
    }

    if (ch === '[') {
      const link = readLink(source, i);
      if (link === null) {
        const close = matchingBracket(source, i);
        if (close !== -1 && source[close + 1] === '[') throw new Refused('reference');
        text += ch;
        i += 1;
        continue;
      }
      if (inLink) throw new Refused('other');
      const own = ownLink(link.destination);
      if (own !== null && link.title === null) {
        const label = unescape(link.text);
        if (label.trim() === '' || /[[\]\n]/.test(label)) throw new Refused('link');
        atom({
          type: 'wrenmiLink',
          attrs: {
            kind: own[1],
            docId: own[2],
            label,
            ...(own[3] === undefined ? {} : { anchor: own[3] }),
          },
        });
        i = link.end;
        continue;
      }
      if (!isAllowedHref(link.destination)) throw new Refused('link');
      flush();
      const mark: Mark = { type: 'link', attrs: { href: link.destination, title: link.title } };
      items.push({ k: 'wrap', mark, items: processEmphasis(scan(link.text, context, resolvers, true)) });
      i = link.end;
      continue;
    }

    if (ch === '*' || ch === '_' || ch === '~' || ch === '=') {
      const run = runLength(source, i, ch);
      const before = codePointBefore(source, i);
      const after = codePointAt(source, i + run);
      const { left, right } = flanking(before, after);
      let open = left;
      let close = right;
      if (ch === '_') {
        open = left && (!right || isPunctuation(before));
        close = right && (!left || isPunctuation(after));
      }
      if ((ch === '~' || ch === '=') && run !== 2) {
        text += ch.repeat(run);
        i += run;
        continue;
      }
      if (!open && !close) {
        text += ch.repeat(run);
        i += run;
        continue;
      }
      flush();
      items.push({ k: 'delim', ch, n: run, origin: run, open, close, raw: ch });
      delimiters += 1;
      if (delimiters > MAX_DELIMITERS) throw new Refused('other');
      i += run;
      continue;
    }

    text += ch;
    i += 1;
  }
  flush();
  return items;
}

function codePointBefore(source: string, i: number): string | undefined {
  if (i === 0) return undefined;
  const low = source.charCodeAt(i - 1);
  const start = low >= 0xdc00 && low <= 0xdfff && i >= 2 ? i - 2 : i - 1;
  return String.fromCodePoint(source.codePointAt(start) as number);
}

function codePointAt(source: string, i: number): string | undefined {
  return i < source.length ? String.fromCodePoint(source.codePointAt(i) as number) : undefined;
}

function runLength(source: string, at: number, ch: string): number {
  let n = 0;
  while (source[at + n] === ch) n += 1;
  return n;
}

function findBacktickRun(source: string, from: number, length: number): number {
  let i = from;
  while (i < source.length) {
    if (source[i] === '`') {
      const run = runLength(source, i, '`');
      if (run === length) return i;
      i += run;
    } else {
      i += 1;
    }
  }
  return -1;
}

function codeSpanContent(raw: string): string {
  const flat = raw.replace(/\n/g, ' ');
  if (flat.length >= 2 && flat.startsWith(' ') && flat.endsWith(' ') && flat.trim() !== '') {
    return flat.slice(1, -1);
  }
  return flat;
}

function matchingBracket(source: string, open: number): number {
  let depth = 0;
  let i = open;
  while (i < source.length) {
    const ch = source[i];
    if (ch === '\\') {
      i += 2;
      continue;
    }
    if (ch === '`') {
      const run = runLength(source, i, '`');
      const close = findBacktickRun(source, i + run, run);
      i = close === -1 ? i + run : close + run;
      continue;
    }
    if (ch === '[') depth += 1;
    if (ch === ']') {
      depth -= 1;
      if (depth === 0) return i;
    }
    i += 1;
  }
  return -1;
}

interface InlineLink {
  readonly text: string;
  readonly destination: string;
  readonly title: string | null;
  readonly end: number;
}

function readLink(source: string, open: number): InlineLink | null {
  const close = matchingBracket(source, open);
  if (close === -1 || source[close + 1] !== '(') return null;
  let i = close + 2;
  while (source[i] === ' ' || source[i] === '\n') i += 1;

  let destination: string;
  if (source[i] === '<') {
    const end = source.indexOf('>', i);
    if (end === -1) return null;
    destination = source.slice(i + 1, end);
    if (/[\n<]/.test(destination)) return null;
    i = end + 1;
  } else {
    let depth = 0;
    const start = i;
    while (i < source.length) {
      const ch = source[i] as string;
      if (ch === '\\' && i + 1 < source.length && ASCII_PUNCTUATION.test(source[i + 1] as string)) {
        i += 2;
        continue;
      }
      if (/\s/.test(ch) || ch.charCodeAt(0) < 0x20) break;
      if (ch === '(') depth += 1;
      if (ch === ')') {
        if (depth === 0) break;
        depth -= 1;
      }
      i += 1;
    }
    destination = source.slice(start, i);
  }

  let title: string | null = null;
  const beforeTitle = i;
  while (source[i] === ' ' || source[i] === '\n') i += 1;
  const quote = source[i];
  if (i > beforeTitle && (quote === '"' || quote === "'" || quote === '(')) {
    const closer = quote === '(' ? ')' : quote;
    let j = i + 1;
    let raw = '';
    while (j < source.length && source[j] !== closer) {
      if (source[j] === '\\' && j + 1 < source.length) {
        raw += source.slice(j, j + 2);
        j += 2;
        continue;
      }
      raw += source[j];
      j += 1;
    }
    if (j >= source.length) return null;
    title = unescape(raw);
    i = j + 1;
    while (source[i] === ' ' || source[i] === '\n') i += 1;
  }
  if (source[i] !== ')') return null;
  return { text: source.slice(open + 1, close), destination: unescape(destination), title, end: i + 1 };
}

function unescape(raw: string): string {
  return raw.replace(/\\([!-/:-@[-`{-~])/g, '$1');
}

function splitPipe(inner: string): [string, string | null] {
  const bar = inner.lastIndexOf('|');
  return bar === -1 ? [inner, null] : [inner.slice(0, bar), inner.slice(bar + 1)];
}

function parseWidth(raw: string): number | null {
  if (!/^[1-9][0-9]{0,4}$/.test(raw)) return null;
  return Number(raw);
}

function imageNode(
  rawAlt: string,
  destination: string,
  title: string | null,
  resolvers: InlineResolvers,
): InlineNode {
  if (/^wrenmi:(audio|file)\//.test(destination) && /[[\]\n]/.test(rawAlt.replace(/\\[\s\S]/g, ''))) throw new Refused('image');
  const file = /^wrenmi:file\/([0-9a-f]{32})$/.exec(destination);
  if (file !== null) {
    if (title !== null) throw new Refused('image');
    const name = unescape(rawAlt);
    return { type: 'attachmentFile', attrs: { blobId: file[1] as string, name: name === '' ? null : name } };
  }
  const audio = /^wrenmi:audio\/([0-9a-f]{32})$/.exec(destination);
  if (audio !== null) {
    if (title !== null && title !== 'loop') throw new Refused('image');
    const name = unescape(rawAlt);
    return {
      type: 'attachmentAudio',
      attrs: { blobId: audio[1] as string, name: name === '' ? null : name, ...(title === 'loop' ? { loop: true } : {}) },
    };
  }

  if (title !== null && !isWebPictureSrc(title)) throw new Refused('image');
  const from = title ?? undefined;
  if (/[[\]\n]/.test(rawAlt.replace(/\\[\s\S]/g, ''))) throw new Refused('image');
  const [altPart, size] = splitPipe(unescape(rawAlt));
  const width = size === null ? null : parseWidth(size);
  if (size !== null && width === null) throw new Refused('image');
  const alt = altPart === '' ? null : altPart;

  const own = /^wrenmi:([0-9a-f]{32})$/.exec(destination);
  const blobId = own !== null ? (own[1] as string) : (resolvers.resolveImage?.(destination) ?? null);
  if (blobId === null && size === null && isWebPictureSrc(destination)) {
    return { type: 'webPicture', attrs: { src: destination, alt, ...(from === undefined ? {} : { page: from }) } };
  }
  if (blobId === null || !BLOB_ID.test(blobId)) throw new Refused('image');
  return { type: 'attachmentImage', attrs: { blobId, alt, width, ...(from === undefined ? {} : { source: from }) } };
}

function wikiLink(inner: string): InlineNode {
  const [targetPart, label] = splitPipe(inner);
  const hash = targetPart.indexOf('#');
  const target = hash === -1 ? targetPart : targetPart.slice(0, hash);
  const heading = hash === -1 ? null : targetPart.slice(hash + 1);
  return { type: 'wikiLink', attrs: { target, heading, label } };
}

function processEmphasis(input: Item[]): Item[] {
  const items = [...input];
  let i = 0;
  while (i < items.length) {
    const closer = items[i] as Item;
    if (closer.k !== 'delim' || !closer.close || closer.n === 0) {
      i += 1;
      continue;
    }
    let found = -1;
    for (let j = i - 1; j >= 0; j -= 1) {
      const opener = items[j] as Item;
      if (opener.k !== 'delim' || opener.ch !== closer.ch || !opener.open || opener.n === 0) continue;
      if (opener.tag !== closer.tag) continue;
      if (
        (closer.ch === '*' || closer.ch === '_') &&
        (opener.close || closer.open) &&
        (opener.origin + closer.origin) % 3 === 0 &&
        !(opener.origin % 3 === 0 && closer.origin % 3 === 0)
      ) {
        continue;
      }
      found = j;
      break;
    }
    if (found === -1) {
      i += 1;
      continue;
    }

    const opener = items[found] as DelimItem;
    const use = closer.ch === '~' || closer.ch === '=' ? 2 : closer.ch === '<' ? 1 : opener.n >= 2 && closer.n >= 2 ? 2 : 1;
    const mark: Mark =
      closer.ch === '~'
        ? { type: 'strike' }
        : closer.ch === '='
          ? { type: 'highlight' }
          : closer.ch === '<'
            ? { type: TAG_MARKS[closer.tag as string] as Exclude<Mark['type'], 'link' | 'code'> }
            : use === 2
              ? { type: 'bold' }
              : { type: 'italic' };

    const inner = items.slice(found + 1, i);
    opener.n -= use;
    closer.n -= use;
    items.splice(found + 1, i - found - 1, { k: 'wrap', mark, items: inner });
    let closerAt = found + 2;
    if (opener.n === 0) {
      items.splice(found, 1);
      closerAt -= 1;
    }
    if (closer.n === 0) {
      items.splice(closerAt, 1);
      i = closerAt;
    } else {
      i = closerAt;
    }
  }
  return items;
}

function flatten(items: readonly Item[], marks: readonly Mark[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const item of items) {
    switch (item.k) {
      case 'text':
        out.push(withMarks(item.s, marks));
        break;
      case 'delim':
        if (item.n > 0) {
          if (item.ch === '<') throw new Refused('html');
          out.push(withMarks(item.raw.repeat(item.n), marks));
        }
        break;
      case 'atom': {
        const node = item.node;
        if (node.type === 'text') {
          out.push(withMarks(node.text, sortMarks([...marks, ...(node.marks ?? [])])));
        } else if (marks.length > 0 && node.type !== 'hardBreak') {
          throw new Refused('other');
        } else {
          out.push(node);
        }
        break;
      }
      case 'wrap': {
        if (marks.some((m) => m.type === item.mark.type)) {
          throw new Refused('other');
        }
        out.push(...flatten(item.items, [...marks, item.mark]));
        break;
      }
    }
  }
  return out;
}

export interface InlineWriters {
  readonly imageHref?: (blobId: string) => string;
  readonly linkTitle?: (kind: 'entry' | 'notebook', docId: string) => string | null;
  readonly linkSection?: (docId: string, anchor: string) => string | null;
  readonly fileName?: (blobId: string) => string | null;
  readonly noteLabel?: (id: string) => string | null;
}

const OWN_LINK = /^wrenmi:(?:(entry)\/([0-9a-f]{32})(?:#([0-9a-f]{12}))?|(notebook)\/([0-9a-f]{32}))$/;

function ownLink(address: string): [string, 'entry' | 'notebook', string, string | undefined] | null {
  const match = OWN_LINK.exec(address);
  if (match === null) return null;
  return match[1] === 'entry'
    ? [match[0], 'entry', match[2] as string, match[3]]
    : [match[0], 'notebook', match[5] as string, undefined];
}

const DELIMITERS = new Set(['*', '_', '~', '=']);

export type EmphasisStyle = 'star' | 'underscore' | 'html';

export function serializeInline(
  nodes: readonly InlineNode[],
  context: InlineContext,
  writers: InlineWriters = {},
  style: EmphasisStyle = 'star',
): string {
  const normal = prepareInline(nodes, context);
  const plain = normal
    .map((n) => (n.type === 'text' && !(n.marks ?? []).some((m) => m.type === 'code') ? n.text : n.type === 'hardBreak' ? '\n' : 'x'))
    .join('x');
  const dollars = /\$\$/.test(plain) || /\$(?=\S)[^$\n]*?\S\$(?!\d)/.test(plain);
  let out = '';
  const open: Mark[] = [];

  const openMark = (mark: Mark): void => {
    open.push(mark);
    out += opening(mark, style);
  };
  const closeTo = (depth: number): void => {
    while (open.length > depth) out += closing(open.pop() as Mark, style);
  };

  normal.forEach((node, index) => {
    const auto = autolink(node, normal[index - 1], normal[index + 1]);
    if (auto !== null) {
      closeTo(0);
      out += auto;
      return;
    }
    const marks = node.type === 'text' ? sortMarks(node.marks ?? []) : [];
    let keep = 0;
    while (keep < open.length && marks.some((m) => sameMark(m, open[keep] as Mark))) keep += 1;
    const link = marks.find((m) => m.type === 'link');
    if (link !== undefined && !(open[0] !== undefined && sameMark(open[0], link))) keep = 0;
    closeTo(keep);

    if (node.type !== 'text') {
      out += writeAtom(node, context, writers);
      return;
    }
    const reach = (mark: Mark): number => {
      let n = index;
      while (n + 1 < normal.length && (normal[n + 1] as InlineNode).type === 'text' && ((normal[n + 1] as TextNode).marks ?? []).some((m) => sameMark(m, mark))) n += 1;
      return n;
    };
    const opening = marks
      .filter((mark) => !open.some((o) => sameMark(o, mark)))
      .filter((mark) => mark.type !== 'code')
      .sort((a, b) => (a.type === 'link' ? -1 : b.type === 'link' ? 1 : reach(b) - reach(a)));
    for (const mark of opening) openMark(mark);

    const code = marks.some((m) => m.type === 'code');
    if (code) {
      out += codeSpan(node.text);
      return;
    }
    const inLink = open.some((m) => m.type === 'link');
    out += escapeText(node.text, { context, inLink, lineStart: atLineStart(out), followed: index + 1 < normal.length, dollars });
  });
  closeTo(0);
  return out;
}

function autolink(node: InlineNode, previous: InlineNode | undefined, next: InlineNode | undefined): string | null {
  if (node.type !== 'text' || node.marks?.length !== 1) return null;
  const mark = node.marks[0] as Mark;
  if (mark.type !== 'link' || mark.attrs.title !== null) return null;
  const sameLink = (other: InlineNode | undefined): boolean =>
    other?.type === 'text' && (other.marks ?? []).some((m) => m.type === 'link' && m.attrs.href === mark.attrs.href);
  if (sameLink(previous) || sameLink(next)) return null;
  const { href } = mark.attrs;
  if (/[\s<>]/.test(href)) return null;
  if (node.text === href && /^[A-Za-z][A-Za-z0-9+.-]{1,31}:/.test(href)) return `<${href}>`;
  if (href === `mailto:${node.text}` && /^[^\s<>@]+@[^\s<>@]+$/.test(node.text)) return `<${node.text}>`;
  return null;
}

export function prepareInline(nodes: readonly InlineNode[], context: InlineContext): InlineNode[] {
  let content = [...nodes];
  if (context === 'paragraph') {
    while (content.length > 0 && content[content.length - 1]?.type === 'hardBreak') content.pop();
  }
  content = trimLineEdges(content);
  content = liftEdgeSpaces(content);
  return normaliseInline(content);
}

function sameMark(a: Mark, b: Mark): boolean {
  if (a.type !== b.type) return false;
  if (a.type === 'link' && b.type === 'link') return a.attrs.href === b.attrs.href && a.attrs.title === b.attrs.title;
  return true;
}

function opening(mark: Mark, style: EmphasisStyle): string {
  if (style === 'html' && mark.type !== 'link' && mark.type !== 'code') return `<${MARK_TAGS[mark.type] as string}>`;
  switch (mark.type) {
    case 'bold':
      return '**';
    case 'italic':
      return style === 'underscore' ? '_' : '*';
    case 'strike':
      return '~~';
    case 'highlight':
      return '==';
    case 'underline':
      return '<u>';
    case 'superscript':
      return '<sup>';
    case 'subscript':
      return '<sub>';
    case 'link':
      return '[';
    case 'code':
      return '';
  }
}

function closing(mark: Mark, style: EmphasisStyle): string {
  if (style === 'html' && mark.type !== 'link' && mark.type !== 'code') return `</${MARK_TAGS[mark.type] as string}>`;
  switch (mark.type) {
    case 'underline':
      return '</u>';
    case 'superscript':
      return '</sup>';
    case 'subscript':
      return '</sub>';
    case 'link': {
      const href = /[\s()<>]/.test(mark.attrs.href) ? `<${mark.attrs.href}>` : mark.attrs.href;
      const title = mark.attrs.title === null ? '' : ` "${mark.attrs.title.replace(/(["\\])/g, '\\$1')}"`;
      return `](${href}${title})`;
    }
    default:
      return opening(mark, style);
  }
}

function liftEdgeSpaces(nodes: readonly InlineNode[]): InlineNode[] {
  const merged = normaliseInline(nodes);
  const out: InlineNode[] = [];
  const has = (node: InlineNode | undefined, mark: Mark): boolean =>
    node?.type === 'text' && (node.marks ?? []).some((m) => sameMark(m, mark));
  merged.forEach((node, k) => {
    if (node.type !== 'text' || node.marks === undefined || node.marks.some((m) => m.type === 'code')) {
      out.push(node);
      return;
    }
    const [, lead, body, trail] = /^(\s*)([\s\S]*?)(\s*)$/.exec(node.text) as unknown as [string, string, string, string];
    const isEmphasis = (m: Mark): boolean => m.type !== 'link' && m.type !== 'underline';
    const leadMarks = node.marks.filter((m) => !(isEmphasis(m) && !has(merged[k - 1], m)));
    const trailMarks = node.marks.filter((m) => !(isEmphasis(m) && !has(merged[k + 1], m)));
    if (body === '') {
      out.push(withMarks(node.text, leadMarks.filter((m) => trailMarks.some((t) => sameMark(t, m)))));
      return;
    }
    if (lead !== '') out.push(withMarks(lead, leadMarks));
    out.push(withMarks(body, node.marks));
    if (trail !== '') out.push(withMarks(trail, trailMarks));
  });
  return out;
}

function trimLineEdges(nodes: readonly InlineNode[]): InlineNode[] {
  const out = [...nodes];
  const trim = (index: number, side: 'start' | 'end'): void => {
    for (let k = index; k >= 0 && k < out.length; k += side === 'start' ? 1 : -1) {
      const node = out[k] as InlineNode;
      if (node.type !== 'text') return;
      const text = side === 'start' ? node.text.replace(/^\s+/, '') : node.text.replace(/\s+$/, '');
      out[k] = withMarks(text, node.marks ?? []);
      if (text !== '') return;
    }
  };
  trim(0, 'start');
  trim(out.length - 1, 'end');
  out.forEach((node, k) => {
    if (node.type !== 'hardBreak') return;
    trim(k - 1, 'end');
    trim(k + 1, 'start');
  });
  return out;
}

function atLineStart(out: string): boolean {
  return out === '' || out.endsWith('\n');
}

function writeAtom(node: InlineNode, context: InlineContext, writers: InlineWriters): string {
  switch (node.type) {
    case 'hardBreak':
      return context === 'paragraph' ? '\n' : '<br>';
    case 'attachmentImage': {
      const alt = (node.attrs.alt ?? '').replace(/([\\[\]|])/g, '\\$1');
      const size = node.attrs.width === null ? '' : `|${node.attrs.width}`;
      const href = writers.imageHref?.(node.attrs.blobId) ?? `wrenmi:${node.attrs.blobId}`;
      const target = /[\s()<>]/.test(href) ? `<${href}>` : href;
      return `![${alt}${size}](${target}${titleOf(node.attrs.source)})`;
    }
    case 'attachmentAudio': {
      const name = (writers.fileName?.(node.attrs.blobId) ?? node.attrs.name ?? '').replace(/([\\[\]|])/g, '\\$1');
      const href = writers.imageHref?.(node.attrs.blobId) ?? `wrenmi:audio/${node.attrs.blobId}`;
      const target = /[\s()<>]/.test(href) ? `<${href}>` : href;
      return `![${name}](${target}${node.attrs.loop === true ? ' "loop"' : ''})`;
    }
    case 'attachmentFile': {
      const name = (writers.fileName?.(node.attrs.blobId) ?? node.attrs.name ?? '').replace(/([\\[\]|])/g, '\\$1');
      const href = writers.imageHref?.(node.attrs.blobId) ?? `wrenmi:file/${node.attrs.blobId}`;
      const target = /[\s()<>]/.test(href) ? `<${href}>` : href;
      return `![${name}](${target})`;
    }
    case 'wrenmiLink': {
      const title = writers.linkTitle?.(node.attrs.kind, node.attrs.docId) ?? null;
      const label = node.attrs.label;
      const { anchor } = node.attrs;
      if (title !== null) {
        const section = anchor === undefined ? null : (writers.linkSection?.(node.attrs.docId, anchor) ?? null);
        const part = section === null || /[[\]|#\n\r]/.test(section) || section.trim() === '' ? '' : `#${section}`;
        return label === undefined ? `[[${title}${part}]]` : `[[${title}${part}|${label}]]`;
      }
      const to = `wrenmi:${node.attrs.kind}/${node.attrs.docId}${anchor === undefined ? '' : `#${anchor}`}`;
      if (label === undefined) return `<${to}>`;
      return `[${label}](${to})`;
    }
    case 'webPicture': {
      const alt = (node.attrs.alt ?? '').replace(/([\\[\]|])/g, '\\$1');
      const target = /[\s()<>]/.test(node.attrs.src) ? `<${node.attrs.src}>` : node.attrs.src;
      return `![${alt}](${target}${titleOf(node.attrs.page)})`;
    }
    case 'mathInline':
      return `$${node.attrs.tex}$`;
    case 'noteRef': {
      const label = writers.noteLabel === undefined ? node.attrs.id : writers.noteLabel(node.attrs.id);
      return label === null ? '' : `[^${label}]`;
    }
    case 'wikiLink': {
      const heading = node.attrs.heading === null ? '' : `#${node.attrs.heading}`;
      const label = node.attrs.label === null ? '' : `|${node.attrs.label}`;
      return `[[${node.attrs.target}${heading}${label}]]`;
    }
    case 'text':
      return node.text;
  }
}

function titleOf(source: string | undefined): string {
  return source === undefined ? '' : ` "${source.replace(/(["\\])/g, '\\$1')}"`;
}

function codeSpan(text: string): string {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ') && text.trim() !== '');
  return pad ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

interface EscapeContext {
  readonly context: InlineContext;
  readonly inLink: boolean;
  readonly lineStart: boolean;
  readonly followed: boolean;
  readonly dollars: boolean;
}

function escapeText(text: string, { context, inLink, lineStart, followed, dollars }: EscapeContext): string {
  let out = '';
  const chars = [...text];
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i] as string;
    const before = i === 0 ? '!' : (chars[i - 1] as string);
    const startOfLine = i === 0 ? lineStart : chars[i - 1] === '\n';

    if (ch === '\\') {
      const next = chars[i + 1];
      const needs = next === undefined || next === '\n' || ASCII_PUNCTUATION.test(next);
      out += needs ? '\\\\' : '\\';
      continue;
    }
    if (ch === '`') {
      out += '\\`';
      continue;
    }
    if (DELIMITERS.has(ch)) {
      let run = 1;
      while (chars[i + run] === ch) run += 1;
      const after = i + run >= chars.length ? '!' : (chars[i + run] as string);
      const { left, right } = flanking(before, after);
      let active = left || right;
      if (ch === '_' && ALNUM.test(before) && ALNUM.test(after)) active = false;
      const atEdge = i === 0 || i + run >= chars.length;
      if ((ch === '~' || ch === '=') && run !== 2 && !atEdge) active = false;
      if (startOfLine && blockStartAt(chars, i)) active = true;
      const piece = ch.repeat(run);
      out += active ? `\\${ch}`.repeat(run) : piece;
      i += run - 1;
      continue;
    }
    const beforeNode = followed && i === chars.length - 1;
    if ((ch === '[' || ch === ']' || ch === '!') && beforeNode) {
      out += `\\${ch}`;
      continue;
    }
    if (ch === '[') {
      const next = chars[i + 1];
      const opensSomething =
        inLink || next === '[' || next === '^' || next === '!' || closesIntoLink(chars, i) || (startOfLine && definitionAt(chars, i));
      out += opensSomething ? '\\[' : '[';
      continue;
    }
    if (ch === ']') {
      const next = chars[i + 1];
      out += inLink || next === '(' || next === '[' || next === ':' ? '\\]' : ']';
      continue;
    }
    if (ch === '!' && chars[i + 1] === '[') {
      out += '\\!';
      continue;
    }
    if (ch === '^' && chars[i + 1] === '[') {
      out += '\\^';
      continue;
    }
    if (ch === '<' && /[A-Za-z/!?]/.test(chars[i + 1] ?? '')) {
      out += '\\<';
      continue;
    }
    if (ch === '&' && /^&(#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6}|[A-Za-z][A-Za-z0-9]{1,31});/.test(chars.slice(i).join(''))) {
      out += '\\&';
      continue;
    }
    if (ch === '$' && dollars) {
      out += '\\$';
      continue;
    }
    if (ch === '%' && chars[i + 1] === '%') {
      out += '\\%';
      continue;
    }
    if (startOfLine && context === 'paragraph' && blockStartAt(chars, i)) {
      out += `\\${ch}`;
      continue;
    }
    if (startOfLine && context === 'paragraph' && /[0-9]/.test(ch)) {
      const m = /^([0-9]{1,9})([.)])(\s|$)/.exec(chars.slice(i).join(''));
      if (m !== null) {
        out += `${m[1]}\\${m[2]}`;
        i += (m[1] as string).length;
        continue;
      }
    }
    out += ch;
  }
  return out;
}

function blockStartAt(chars: readonly string[], i: number): boolean {
  const line = chars.slice(i, nextNewline(chars, i)).join('');
  return (
    /^#{1,6}(\s|$)/.test(line) ||
    /^>/.test(line) ||
    /^[-+*](\s|$)/.test(line) ||
    /^([-*_])(\s*\1){2,}\s*$/.test(line) ||
    /^=+\s*$/.test(line) ||
    /^-+\s*$/.test(line) ||
    /^(`{3,}|~{3,})/.test(line) ||
    /^\|/.test(line)
  );
}

function nextNewline(chars: readonly string[], i: number): number {
  for (let j = i; j < chars.length; j += 1) if (chars[j] === '\n') return j;
  return chars.length;
}

function closesIntoLink(chars: readonly string[], i: number): boolean {
  let depth = 0;
  for (let j = i; j < chars.length; j += 1) {
    if (chars[j] === '\\') {
      j += 1;
      continue;
    }
    if (chars[j] === '[') depth += 1;
    if (chars[j] === ']') {
      depth -= 1;
      if (depth === 0) return chars[j + 1] === '(' || chars[j + 1] === '[';
    }
  }
  return false;
}

function definitionAt(chars: readonly string[], i: number): boolean {
  return /^\[[^\]]+\]:/.test(chars.slice(i, nextNewline(chars, i)).join(''));
}

