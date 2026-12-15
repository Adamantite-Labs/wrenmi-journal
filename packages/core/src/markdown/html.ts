export interface HtmlConversion {
  readonly markdown: string;
  readonly pictures: number;
}

interface Element {
  readonly tag: string;
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: Node[];
}
type Node = Element | string;

const MAX_DEPTH = 256;

const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'template', 'xmp', 'iframe', 'noembed', 'noframes']);

const FURNITURE = new Set([
  'nav', 'aside', 'footer', 'form', 'button', 'input', 'select', 'option', 'label', 'dialog', 'menu',
  'svg', 'math', 'canvas', 'video', 'audio', 'object', 'embed', 'picture-source', 'map', 'head', 'meta', 'link',
]);

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', ndash: '–', mdash: '—', hellip: '…',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', laquo: '«', raquo: '»', middot: '·', bull: '•', copy: '©',
  reg: '®', trade: '™', deg: '°', times: '×', divide: '÷', euro: '€', pound: '£', yen: '¥', cent: '¢',
  sect: '§', para: '¶', shy: '', zwj: '\u200d', zwnj: '\u200c', thinsp: '\u2009', ensp: '\u2002', emsp: '\u2003',
  prime: '′', Prime: '″', minus: '−', larr: '←', rarr: '→', uarr: '↑', darr: '↓', frac12: '½', frac14: '¼', frac34: '¾',
};

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z][a-z0-9]{1,31});/gi, (whole, name: string) => {
    if (name.startsWith('#')) {
      const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
      if (!Number.isFinite(code) || code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff)) return '\ufffd';
      return String.fromCodePoint(code);
    }
    return ENTITIES[name] ?? whole;
  });
}

function readTree(html: string): Element {
  const root: Element = { tag: '#root', attrs: new Map(), children: [] };
  const open: Element[] = [root];
  const top = (): Element => open[open.length - 1] as Element;
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      top().children.push(decodeEntities(html.slice(i)));
      break;
    }
    if (lt > i) top().children.push(decodeEntities(html.slice(i, lt)));
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4);
      i = end === -1 ? html.length : end + 3;
      continue;
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt);
      i = end === -1 ? html.length : end + 1;
      continue;
    }
    const tag = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt, lt + 64));
    if (tag === null) {
      top().children.push('<');
      i = lt + 1;
      continue;
    }
    let j = lt + tag[0].length;
    let quote: string | null = null;
    while (j < html.length) {
      const ch = html[j] as string;
      if (quote !== null) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
      } else if (ch === '>') {
        break;
      }
      j += 1;
    }
    const name = (tag[2] as string).toLowerCase();
    const inside = html.slice(lt + tag[0].length, j);
    i = j + 1;

    if (tag[1] === '/') {
      for (let k = open.length - 1; k > 0; k -= 1) {
        if ((open[k] as Element).tag === name) {
          open.length = k;
          break;
        }
      }
      continue;
    }

    const element: Element = { tag: name, attrs: readAttributes(inside), children: [] };
    if ((name === 'p' || name === 'li') && top().tag === name) open.pop();
    top().children.push(element);
    if (RAW.has(name)) {
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      i = close === -1 ? html.length : (html.indexOf('>', close) + 1 || html.length);
      continue;
    }
    if (VOID.has(name) || inside.trimEnd().endsWith('/')) continue;
    if (open.length >= MAX_DEPTH) continue;
    open.push(element);
  }
  return root;
}

function readAttributes(inside: string): Map<string, string> {
  const out = new Map<string, string>();
  for (const match of inside.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = (match[1] as string).toLowerCase();
    if (!out.has(key)) out.set(key, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ''));
  }
  return out;
}

function all(node: Element, tag: string, into: Element[] = []): Element[] {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (child.tag === tag) into.push(child);
    all(child, tag, into);
  }
  return into;
}

function allWhere(node: Element, test: (e: Element) => boolean, into: Element[] = []): Element[] {
  for (const child of node.children) {
    if (typeof child === 'string') continue;
    if (test(child)) into.push(child);
    else allWhere(child, test, into);
  }
  return into;
}

function contains(node: Element, test: (e: Element) => boolean): boolean {
  return node.children.some((c) => typeof c !== 'string' && (test(c) || contains(c, test)));
}

function contentOf(root: Element): Element {
  const articles = all(root, 'article');
  if (articles.length === 1) return articles[0] as Element;
  const mains = all(root, 'main');
  if (mains.length === 1) return mains[0] as Element;
  const marked = allWhere(root, (e) => e.attrs.get('role') === 'main' || e.attrs.get('itemprop') === 'articleBody');
  if (marked.length === 1) return marked[0] as Element;
  const bodies = all(root, 'body');
  return bodies.length === 1 ? (bodies[0] as Element) : root;
}

function isFurniture(element: Element): boolean {
  if (FURNITURE.has(element.tag)) return true;
  const role = element.attrs.get('role') ?? '';
  if (['navigation', 'banner', 'contentinfo', 'complementary', 'search', 'button', 'menu', 'menubar', 'toolbar', 'dialog'].includes(role)) {
    return true;
  }
  const hidden =
    element.attrs.has('hidden') ||
    element.attrs.get('aria-hidden') === 'true' ||
    /display\s*:\s*none/i.test(element.attrs.get('style') ?? '');
  if (hidden) return element.tag !== 'img' && !contains(element, (e) => e.tag === 'img');
  if (element.tag === 'header') return !contains(element, (e) => /^h[1-6]$/.test(e.tag));
  return false;
}

function escapeText(text: string): string {
  return text
    .replace(/([\\`*_[\]<|$])/g, '\\$1')
    .replace(/(~~|==|%%)/g, (pair) => `\\${pair[0] as string}${pair[1] as string}`)
    .replace(/!(?=\\\[)/g, '\\!');
}

function escapeLineStart(line: string): string {
  return line
    .replace(/^(\s*)([-+]|\d+[.)])(\s)/, (_w, space: string, mark: string, after: string) =>
      `${space}${mark.replace(/([-+.)])$/, '\\$1')}${after}`,
    )
    .replace(/^(\s*)([#>])/, '$1\\$2');
}

interface Context {
  readonly linked: boolean;
  readonly table: boolean;
}

const BLOCKS = new Set([
  'p', 'div', 'section', 'article', 'main', 'body', 'figure', 'figcaption', 'address', 'details', 'summary', 'center',
  'header', 'hgroup', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'hr', 'dl', 'dt', 'dd',
  '#root', 'html', 'picture',
]);

class Writer {
  pictures = 0;
  constructor(private readonly page: string | undefined) {}

  blocks(node: Element): string[] {
    const out: string[] = [];
    let inline: Node[] = [];
    const flush = (): void => {
      const text = this.paragraph(inline);
      if (text !== '') out.push(text);
      inline = [];
    };
    for (const child of node.children) {
      if (typeof child === 'string' || !BLOCKS.has(child.tag) || isFurniture(child)) {
        if (typeof child !== 'string' && isFurniture(child)) continue;
        inline.push(child);
        continue;
      }
      flush();
      out.push(...this.block(child));
    }
    flush();
    return out;
  }

  private block(element: Element): string[] {
    const tag = element.tag;
    const heading = /^h([1-6])$/.exec(tag);
    if (heading !== null) {
      const text = this.inline(element.children, { linked: false, table: false }).replace(/\n/g, ' ').trim();
      return text === '' ? [] : [`${'#'.repeat(Number(heading[1]))} ${text}`];
    }
    if (tag === 'hr') return ['---'];
    if (tag === 'pre') {
      const code = textOf(element).replace(/\n+$/, '');
      if (code.trim() === '') return [];
      let fence = '```';
      while (code.includes(fence)) fence += '`';
      return [`${fence}\n${code}\n${fence}`];
    }
    if (tag === 'blockquote') {
      const inner = this.blocks(element).join('\n\n');
      return inner === '' ? [] : [inner.split('\n').map((l) => (l === '' ? '>' : `> ${l}`)).join('\n')];
    }
    if (tag === 'ul' || tag === 'ol') return this.list(element, tag === 'ol');
    if (tag === 'table') return this.table(element);
    if (tag === 'dl') {
      return element.children.flatMap((c) => (typeof c === 'string' || isFurniture(c) ? [] : this.blocks({ ...c, tag: 'div' })));
    }
    return this.blocks(element);
  }

  private list(element: Element, ordered: boolean): string[] {
    const items = element.children.filter((c): c is Element => typeof c !== 'string' && c.tag === 'li' && !isFurniture(c));
    if (items.length === 0) return this.blocks(element);
    const start = Number(element.attrs.get('start') ?? '1');
    const lines = items.map((item, n) => {
      const marker = ordered ? `${String((Number.isInteger(start) ? start : 1) + n)}.` : '-';
      const pad = ' '.repeat(marker.length + 1);
      const body = this.blocks(item);
      if (body.length === 0) return `${marker} `;
      const [first, ...rest] = body;
      const head = `${marker} ${(first as string).split('\n').join(`\n${pad}`)}`;
      return [head, ...rest.map((b) => b.split('\n').map((l) => (l === '' ? '' : pad + l)).join('\n'))].join('\n');
    });
    return [lines.join('\n')];
  }

  private table(element: Element): string[] {
    const rows = all(element, 'tr').filter((r) => !isFurniture(r));
    const cells = rows
      .map((row) =>
        row.children
          .filter((c): c is Element => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th'))
          .map((cell) => this.inline(cell.children, { linked: false, table: true }).replace(/\n/g, ' ').trim()),
      )
      .filter((r) => r.length > 0);
    if (cells.length === 0) return this.blocks(element);
    const width = Math.max(...cells.map((r) => r.length));
    if (width === 1) return cells.map((r) => r[0] as string).filter((t) => t !== '');
    const row = (r: string[]): string => `| ${Array.from({ length: width }, (_, k) => r[k] ?? '').join(' | ')} |`;
    const [head, ...body] = cells as [string[], ...string[][]];
    return [[row(head), `| ${Array(width).fill('---').join(' | ')} |`, ...body.map(row)].join('\n')];
  }

  private paragraph(nodes: Node[]): string {
    const text = this.inline(nodes, { linked: false, table: false });
    return text
      .split('\n')
      .map((l) => escapeLineStart(l.trim()))
      .filter((l, k, lines) => l !== '' || (k > 0 && k < lines.length - 1))
      .join('\n')
      .trim();
  }

  private inline(nodes: readonly Node[], context: Context): string {
    let out = '';
    for (const node of nodes) {
      if (typeof node === 'string') {
        out += escapeText(node.replace(/[\s\u00a0]+/g, (run) => (run.includes('\u00a0') && run.trim() === '' && run.length === 1 ? '\u00a0' : ' ')));
        continue;
      }
      if (isFurniture(node)) continue;
      out += this.element(node, context);
    }
    return out.replace(/ {2,}/g, ' ');
  }

  private element(node: Element, context: Context): string {
    const wrap = (mark: string): string => {
      const inner = this.inline(node.children, context);
      const trimmed = inner.trim();
      if (trimmed === '' || inner.includes('\n')) return inner;
      const lead = inner.startsWith(' ') ? ' ' : '';
      const trail = inner.endsWith(' ') ? ' ' : '';
      return `${lead}${mark}${trimmed}${mark}${trail}`;
    };
    switch (node.tag) {
      case 'br':
        return context.table ? ' ' : '\n';
      case 'strong':
      case 'b':
        return wrap('**');
      case 'em':
      case 'i':
      case 'cite':
      case 'dfn':
        return wrap('*');
      case 's':
      case 'del':
      case 'strike':
        return wrap('~~');
      case 'mark':
        return wrap('==');
      case 'code':
      case 'kbd':
      case 'samp': {
        const code = textOf(node).replace(/\s+/g, ' ');
        if (code.trim() === '') return code;
        let fence = '`';
        while (code.includes(fence)) fence += '`';
        const pad = code.startsWith('`') || code.endsWith('`') ? ' ' : '';
        return `${fence}${pad}${code}${pad}${fence}`;
      }
      case 'a': {
        const pictures = all(node, 'img').map((img) => this.picture(img)).join('');
        const words = this.inline(withoutPictures(node).children, { ...context, linked: true }).trim();
        const href = (node.attrs.get('href') ?? '').trim();
        const gap = pictures !== '' && words !== '' ? ' ' : '';
        if (context.linked || words === '' || !/^(https?:|mailto:)/i.test(href) || /[\s<>]/.test(href)) {
          return `${pictures}${gap}${words}`;
        }
        return `${pictures}${gap}[${words}](${href.replace(/([()\\])/g, '\\$1')})`;
      }
      case 'img':
        return this.picture(node);
      default:
        return BLOCKS.has(node.tag) ? ` ${this.inline(node.children, context)} ` : this.inline(node.children, context);
    }
  }

  private picture(node: Element): string {
    const src = (node.attrs.get('src') ?? '').trim();
    const alt = (node.attrs.get('alt') ?? '').replace(/\s+/g, ' ').trim().replace(/([\\[\]|])/g, '\\$1');
    if (/^:\/[0-9a-f]{32}$/.test(src)) {
      this.pictures += 1;
      return `![${alt}](${src})`;
    }
    if (/^https?:\/\/[^\s/?#]+[^\s]*$/i.test(src) && src.length <= 2048 && !/[()<>"]/.test(src)) {
      this.pictures += 1;
      const page = this.page !== undefined && !/["\\]/.test(this.page) ? ` "${this.page}"` : '';
      return `![${alt}](${src}${page})`;
    }
    return '';
  }
}

function withoutPictures(node: Element): Element {
  return {
    ...node,
    children: node.children
      .filter((c) => typeof c === 'string' || c.tag !== 'img')
      .map((c) => (typeof c === 'string' ? c : withoutPictures(c))),
  };
}

function textOf(node: Node): string {
  if (typeof node === 'string') return node;
  if (node.tag === 'br') return '\n';
  return node.children.map(textOf).join('');
}

export function htmlToMarkdown(html: string, options: { readonly page?: string | undefined } = {}): HtmlConversion {
  const writer = new Writer(options.page);
  const blocks = writer.blocks(contentOf(readTree(html)));
  return { markdown: blocks.join('\n\n'), pictures: writer.pictures };
}
