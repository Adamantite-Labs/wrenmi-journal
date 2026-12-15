export type SnapshotResourceKind = 'style' | 'image' | 'font';

export type SnapshotFetched =
  | { readonly ok: true; readonly bytes: Uint8Array; readonly mediaType: string }
  | { readonly ok: false };

export type SnapshotFetch = (url: string, kind: SnapshotResourceKind) => Promise<SnapshotFetched>;

export interface SnapshotLimits {
  readonly maxBytes: number;
  readonly maxResources: number;
  readonly maxImportDepth: number;
}

export const SNAPSHOT_LIMITS: SnapshotLimits = { maxBytes: 20 * 1024 * 1024, maxResources: 200, maxImportDepth: 3 };

export interface Snapshot {
  readonly html: string;
  readonly embedded: number;
  readonly leftOut: number;
}

export const SNAPSHOT_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline' data:; font-src data:; " +
  "script-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'";

export const SNAPSHOT_MARK = 'Wrenmi Journal page snapshot';

const DROPPED = new Set([
  'script', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'template', 'portal', 'noembed',
  'noframes', 'video', 'audio', 'canvas', 'dialog', 'foreignobject', 'animate', 'animatemotion',
  'animatetransform', 'set', 'select', 'textarea', 'datalist', 'slot', 'xmp', 'plaintext',
]);
const DROPPED_VOID = new Set(['base', 'meta', 'link', 'param', 'source', 'track', 'input', 'keygen', 'embed']);
const UNWRAPPED = new Set(['form', 'fieldset', 'legend', 'html', 'head', 'body']);
const RAW = new Set(['script', 'style', 'textarea', 'title', 'noscript', 'xmp', 'iframe', 'noembed', 'noframes', 'template', 'plaintext']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr', 'param', 'keygen']);
const DROPPED_ATTRIBUTES = new Set([
  'srcset', 'sizes', 'action', 'formaction', 'target', 'ping', 'background', 'poster', 'lowsrc', 'dynsrc',
  'longdesc', 'manifest', 'codebase', 'archive', 'data', 'classid', 'usemap', 'nonce', 'integrity',
  'crossorigin', 'referrerpolicy', 'http-equiv', 'formtarget', 'autofocus', 'contenteditable', 'is',
]);
const INLINE_DATA = /^data:(image\/(png|jpeg|gif|webp|avif|svg\+xml)|font\/[a-z0-9]+|application\/(x-)?font-[a-z0-9]+)[;,]/i;
const LAZY = ['data-src', 'data-original', 'data-lazy-src', 'data-url'] as const;

type Token =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'start'; readonly tag: string; readonly attrs: [string, string][]; readonly selfClosing: boolean }
  | { readonly kind: 'end'; readonly tag: string }
  | { readonly kind: 'raw'; readonly tag: string; readonly attrs: [string, string][]; readonly text: string };

export function tokenise(html: string): Token[] {
  const out: Token[] = [];
  let i = 0;
  while (i < html.length) {
    const lt = html.indexOf('<', i);
    if (lt === -1) {
      out.push({ kind: 'text', text: html.slice(i) });
      break;
    }
    if (lt > i) out.push({ kind: 'text', text: html.slice(i, lt) });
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
      out.push({ kind: 'text', text: '&lt;' });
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
      out.push({ kind: 'end', tag: name });
      continue;
    }
    const attrs = attributesOf(inside);
    if (RAW.has(name)) {
      const close = html.toLowerCase().indexOf(`</${name}`, i);
      const text = html.slice(i, close === -1 ? html.length : close);
      i = close === -1 ? html.length : html.indexOf('>', close) + 1 || html.length;
      out.push({ kind: 'raw', tag: name, attrs, text });
      continue;
    }
    out.push({ kind: 'start', tag: name, attrs, selfClosing: VOID.has(name) || inside.trimEnd().endsWith('/') });
  }
  return out;
}

function attributesOf(inside: string): [string, string][] {
  const out: [string, string][] = [];
  const seen = new Set<string>();
  for (const match of inside.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const key = (match[1] as string).toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push([key, decodeAttribute(match[2] ?? match[3] ?? match[4] ?? '')]);
  }
  return out;
}

function decodeAttribute(value: string): string {
  return value.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|amp|lt|gt|quot|apos);/gi, (whole, name: string) => {
    const lower = name.toLowerCase();
    if (lower === 'amp') return '&';
    if (lower === 'lt') return '<';
    if (lower === 'gt') return '>';
    if (lower === 'quot') return '"';
    if (lower === 'apos') return "'";
    const code = lower[1] === 'x' ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10);
    return Number.isFinite(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}

function escapeAttribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function webAddress(raw: string, base: string): string | null {
  const trimmed = raw.trim();
  if (trimmed === '' || /^(data|blob|javascript|vbscript|file|about|mailto|tel):/i.test(trimmed)) return null;
  try {
    const url = new URL(trimmed, base);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

function keptHref(raw: string, base: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('#')) return trimmed;
  if (/^mailto:/i.test(trimmed)) return trimmed;
  try {
    const url = new URL(trimmed, base);
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null;
  } catch {
    return null;
  }
}

function cssReferences(css: string): { readonly imports: string[]; readonly urls: string[] } {
  const imports: string[] = [];
  const urls: string[] = [];
  for (const m of css.matchAll(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?[^;]*;?/gi)) imports.push(m[2] as string);
  for (const m of withoutImports(css).matchAll(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi)) urls.push((m[2] as string).trim());
  return { imports, urls };
}

function withoutImports(css: string): string {
  return css.replace(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?[^;]*;?/gi, '');
}

function importMedia(statement: string): string {
  const m = /@import\s+(?:url\(\s*)?(["']?)[^"')\s;]+\1\s*\)?\s*([^;]*);?/i.exec(statement);
  return (m?.[2] ?? '').trim();
}

function acceptable(kind: SnapshotResourceKind, mediaType: string): boolean {
  if (kind === 'image') return /^image\/(png|jpeg|gif|webp|avif|svg\+xml|x-icon|vnd\.microsoft\.icon|bmp)$/.test(mediaType);
  if (kind === 'font') return /^font\/(woff2?|ttf|otf|sfnt)$|^application\/(font-woff2?|x-font-(ttf|otf))$/.test(mediaType);
  return mediaType === 'text/css';
}

export async function buildSnapshot(
  html: string,
  page: string,
  fetchResource: SnapshotFetch,
  options: { readonly savedAt?: Date; readonly limits?: SnapshotLimits } = {},
): Promise<Snapshot> {
  const limits = options.limits ?? SNAPSHOT_LIMITS;
  const tokens = expandNoscript(tokenise(html));
  let base = page;
  const baseTag = tokens.find((t) => t.kind === 'start' && t.tag === 'base');
  if (baseTag !== undefined && baseTag.kind === 'start') {
    const href = baseTag.attrs.find(([k]) => k === 'href')?.[1];
    const resolved = href === undefined ? null : webAddress(href, page);
    if (resolved !== null) base = resolved;
  }

  const embedded = new Map<string, string>();
  const stylesheets = new Map<string, string>();
  let budget = limits.maxBytes - html.length;
  let fetched = 0;
  let leftOut = 0;
  const failed = new Set<string>();

  const fetchOnce = async (url: string, kind: SnapshotResourceKind): Promise<SnapshotFetched> => {
    if (fetched >= limits.maxResources || budget <= 0) return { ok: false };
    fetched += 1;
    const got = await fetchResource(url, kind).catch((): SnapshotFetched => ({ ok: false }));
    if (!got.ok || !acceptable(kind, got.mediaType)) return { ok: false };
    const cost = kind === 'style' ? got.bytes.byteLength : Math.ceil(got.bytes.byteLength * 4 / 3) + 40;
    if (cost > budget) return { ok: false };
    budget -= cost;
    return got;
  };

  const embedAll = async (urls: readonly string[], kindOf: (url: string) => SnapshotResourceKind): Promise<void> => {
    const queue = [...new Set(urls)].filter((u) => !embedded.has(u) && !failed.has(u));
    const worker = async (): Promise<void> => {
      for (let url = queue.shift(); url !== undefined; url = queue.shift()) {
        const got = await fetchOnce(url, kindOf(url));
        if (got.ok) embedded.set(url, `data:${got.mediaType};base64,${Buffer.from(got.bytes).toString('base64')}`);
        else {
          failed.add(url);
          leftOut += 1;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
  };

  const loadStylesheet = async (url: string, depth: number): Promise<string | null> => {
    if (stylesheets.has(url)) return stylesheets.get(url) as string;
    const got = await fetchOnce(url, 'style');
    if (!got.ok) {
      leftOut += 1;
      return null;
    }
    const text = Buffer.from(got.bytes).toString('utf8');
    const inlined = await inlineImports(text, url, depth + 1);
    stylesheets.set(url, inlined);
    return inlined;
  };

  const inlineImports = async (css: string, sheetUrl: string, depth: number): Promise<string> => {
    const statements = [...css.matchAll(/@import\s+(?:url\(\s*)?(["']?)([^"')\s;]+)\1\s*\)?[^;]*;?/gi)];
    let out = withoutImports(css);
    const prefix: string[] = [];
    for (const statement of statements) {
      const target = webAddress(statement[2] as string, sheetUrl);
      if (target === null || depth > limits.maxImportDepth) continue;
      const imported = await loadStylesheet(target, depth);
      if (imported === null) continue;
      const media = importMedia(statement[0]);
      prefix.push(media === '' ? imported : `@media ${media} {\n${imported}\n}`);
    }
    out = absoluteUrls(out, sheetUrl);
    return [...prefix, out].join('\n');
  };

  const sheetUrls: string[] = [];
  for (const t of tokens) {
    if (t.kind !== 'start' || t.tag !== 'link') continue;
    const rel = (t.attrs.find(([k]) => k === 'rel')?.[1] ?? '').toLowerCase().split(/\s+/);
    const href = t.attrs.find(([k]) => k === 'href')?.[1];
    if (!rel.includes('stylesheet') || rel.includes('alternate') || href === undefined) continue;
    const url = webAddress(href, base);
    if (url !== null) sheetUrls.push(url);
  }
  for (const url of sheetUrls) await loadStylesheet(url, 0);
  const inlineStyles = new Map<Token, string>();
  for (const t of tokens) {
    if (t.kind === 'raw' && t.tag === 'style') inlineStyles.set(t, await inlineImports(t.text, base, 0));
  }

  const pictureUrls: string[] = [];
  for (const t of tokens) {
    if (t.kind !== 'start') continue;
    if (t.tag === 'img' || t.tag === 'image') {
      const src = pictureSource(t.attrs, base);
      if (src !== null) pictureUrls.push(src);
    }
    const style = t.attrs.find(([k]) => k === 'style')?.[1];
    if (style !== undefined) for (const u of cssReferences(style).urls) pictureUrls.push(webAddress(u, base) ?? '');
  }
  const cssUrls: string[] = [];
  for (const css of [...stylesheets.values(), ...inlineStyles.values()]) {
    for (const u of cssReferences(css).urls) {
      const url = webAddress(u, base);
      if (url !== null) cssUrls.push(url);
    }
  }
  await embedAll(pictureUrls.filter((u) => u !== ''), () => 'image');
  await embedAll(cssUrls, (url) => (/\.(woff2?|ttf|otf|eot)(\?|$)/i.test(url) ? 'font' : 'image'));

  const rewriteCss = (css: string): string =>
    withoutImports(css)
      .replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (_whole, _q: string, raw: string) => {
        const trimmed = raw.trim();
        if (trimmed.startsWith('#')) return `url("${trimmed}")`;
        if (INLINE_DATA.test(trimmed)) return `url("${trimmed.replace(/"/g, '%22')}")`;
        const url = webAddress(trimmed, base);
        const data = url === null ? undefined : embedded.get(url);
        return data === undefined ? 'none' : `url("${data}")`;
      })
      .replace(/expression\s*\(/gi, 'invalid(')
      .replace(/-moz-binding\s*:/gi, 'invalid:')
      .replace(/behavior\s*:/gi, 'invalid:')
      .replace(/<\/(style)/gi, '<\\/$1');

  const saved = (options.savedAt ?? new Date()).toISOString();
  const dropping: string[] = [];
  const head: string[] = [];
  const body: string[] = [];
  let into = head;
  let htmlTag: Token | undefined;
  let bodyTag: Token | undefined;
  for (const t of tokens) {
    if (dropping.length > 0) {
      if (t.kind === 'start' && !t.selfClosing && t.tag === dropping[dropping.length - 1]) dropping.push(t.tag);
      else if (t.kind === 'end' && t.tag === dropping[dropping.length - 1]) dropping.pop();
      continue;
    }
    switch (t.kind) {
      case 'text':
        if (into === head && t.text.trim() !== '') into = body;
        into.push(t.text);
        break;
      case 'raw':
        if (t.tag === 'style') {
          into.push(styleElement(rewriteCss(inlineStyles.get(t) ?? ''), t.attrs));
        } else if (t.tag === 'title') {
          head.push(`<title>${t.text.replace(/</g, '&lt;')}</title>`);
        }
        break;
      case 'end':
        if (UNWRAPPED.has(t.tag) || DROPPED_VOID.has(t.tag) || DROPPED.has(t.tag)) break;
        into.push(`</${t.tag}>`);
        break;
      case 'start': {
        if (t.tag === 'html') {
          htmlTag ??= t;
          break;
        }
        if (t.tag === 'body') {
          bodyTag ??= t;
          into = body;
          break;
        }
        if (t.tag === 'link') {
          const href = t.attrs.find(([k]) => k === 'href')?.[1];
          const url = href === undefined ? null : webAddress(href, base);
          const sheet = url === null ? undefined : stylesheets.get(url);
          const rel = (t.attrs.find(([k]) => k === 'rel')?.[1] ?? '').toLowerCase().split(/\s+/);
          if (sheet !== undefined && rel.includes('stylesheet')) into.push(styleElement(rewriteCss(sheet), t.attrs));
          break;
        }
        if (DROPPED.has(t.tag)) {
          if (!t.selfClosing) dropping.push(t.tag);
          break;
        }
        if (DROPPED_VOID.has(t.tag) || UNWRAPPED.has(t.tag)) break;
        if (into === head && !HEAD_ELEMENTS.has(t.tag)) into = body;
        into.push(startTag(t.tag, t.attrs, t.selfClosing, base, embedded, rewriteCss));
        break;
      }
    }
  }

  const keptOn = (t: Token | undefined): string => {
    if (t === undefined || t.kind !== 'start') return '';
    return t.attrs
      .filter(([k]) => k === 'class' || k === 'lang' || k === 'dir' || k === 'style' || k === 'id')
      .map(([k, v]) => ` ${k}="${escapeAttribute(k === 'style' ? rewriteCss(v) : v)}"`)
      .join('');
  };
  const out = [
    '<!doctype html>',
    `<!-- ${SNAPSHOT_MARK}: ${page.replace(/--/g, '%2D%2D').replace(/>/g, '%3E')} saved ${saved} -->`,
    `<html${keptOn(htmlTag)}><head><meta charset="utf-8">`,
    `<meta http-equiv="Content-Security-Policy" content="${SNAPSHOT_CSP}">`,
    '<meta name="referrer" content="no-referrer">',
    head.join(''),
    `</head><body${keptOn(bodyTag)}>`,
    body.join(''),
    '</body></html>',
  ];
  return { html: out.join('\n'), embedded: embedded.size + stylesheets.size, leftOut };
}

const HEAD_ELEMENTS = new Set(['title', 'style', 'meta', 'link', 'base', 'script', 'noscript']);

function styleElement(css: string, attrs: readonly [string, string][]): string {
  const media = attrs.find(([k]) => k === 'media')?.[1];
  return `<style${media === undefined || media === '' ? '' : ` media="${escapeAttribute(media)}"`}>${css}</style>`;
}

function expandNoscript(tokens: Token[]): Token[] {
  const out: Token[] = [];
  for (const t of tokens) {
    if (t.kind === 'raw' && t.tag === 'noscript') out.push(...tokenise(t.text).filter((n) => !(n.kind === 'raw' && n.tag === 'noscript')));
    else out.push(t);
  }
  return out;
}

function pictureSource(attrs: readonly [string, string][], base: string): string | null {
  const get = (name: string): string | undefined => attrs.find(([k]) => k === name)?.[1];
  const src = get('src') ?? get('href') ?? get('xlink:href');
  const direct = src === undefined ? null : webAddress(src, base);
  if (direct !== null && !/^data:/i.test(src ?? '')) {
    const lazy = LAZY.map((name) => get(name)).find((v) => v !== undefined && webAddress(v, base) !== null);
    return lazy === undefined ? direct : webAddress(lazy, base);
  }
  for (const name of LAZY) {
    const value = get(name);
    const url = value === undefined ? null : webAddress(value, base);
    if (url !== null) return url;
  }
  return null;
}

function startTag(
  tag: string,
  attrs: readonly [string, string][],
  selfClosing: boolean,
  base: string,
  embedded: ReadonlyMap<string, string>,
  rewriteCss: (css: string) => string,
): string {
  const kept: string[] = [];
  const picture = tag === 'img' || tag === 'image';
  let pictureWritten = false;
  for (const [key, value] of attrs) {
    if (key.startsWith('on') || DROPPED_ATTRIBUTES.has(key)) continue;
    if (key.startsWith('data-') || key === 'loading' || key === 'decoding' || key === 'fetchpriority') continue;
    if (key === 'style') {
      kept.push(`style="${escapeAttribute(rewriteCss(value))}"`);
      continue;
    }
    if (key === 'href' || key === 'xlink:href' || key === 'src') {
      if (picture) {
        if (pictureWritten) continue;
        const url = pictureSource(attrs, base);
        const data = url === null ? (INLINE_DATA.test(value.trim()) ? value.trim() : undefined) : embedded.get(url);
        if (data !== undefined) kept.push(`${key}="${escapeAttribute(data)}"`);
        pictureWritten = true;
        continue;
      }
      if (key === 'src') continue;
      const href = tag === 'a' || tag === 'area' ? keptHref(value, base) : value.trim().startsWith('#') ? value.trim() : null;
      if (href !== null) kept.push(`${key}="${escapeAttribute(href)}"`);
      continue;
    }
    if (/^\s*(javascript|vbscript|data):/i.test(value) && key !== 'alt' && key !== 'title') continue;
    if (!/^[a-z_:][a-z0-9_.:-]*$/.test(key)) continue;
    kept.push(value === '' ? key : `${key}="${escapeAttribute(value)}"`);
  }
  if (picture && !pictureWritten) {
    const url = pictureSource(attrs, base);
    const data = url === null ? undefined : embedded.get(url);
    if (data !== undefined) kept.push(`src="${escapeAttribute(data)}"`);
  }
  if (tag === 'a') kept.push('rel="noreferrer noopener"');
  return `<${tag}${kept.length === 0 ? '' : ` ${kept.join(' ')}`}${selfClosing && !VOID.has(tag) ? ' /' : ''}>`;
}

function absoluteUrls(css: string, sheetUrl: string): string {
  return css.replace(/url\(\s*(["']?)([^"')]*)\1\s*\)/gi, (whole, _q: string, raw: string) => {
    const trimmed = raw.trim();
    if (trimmed.startsWith('#') || /^data:/i.test(trimmed)) return whole;
    const url = webAddress(trimmed, sheetUrl);
    return url === null ? 'url("")' : `url("${url}")`;
  });
}
