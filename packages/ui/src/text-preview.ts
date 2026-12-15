export const TEXT_LIMIT = 1024 * 1024;

const TEXT_TYPES = new Set([
  'application/json',
  'application/ld+json',
  'application/xml',
  'application/xhtml+xml',
  'application/yaml',
  'application/x-yaml',
  'application/toml',
  'application/javascript',
  'application/x-javascript',
  'application/ecmascript',
  'application/typescript',
  'application/x-sh',
  'application/x-shellscript',
  'application/sql',
  'application/x-subrip',
  'application/x-tex',
  'application/x-latex',
  'image/svg+xml',
]);

const NOT_TEXT_TYPES = new Set(['text/rtf', 'application/rtf']);

const TEXT_EXTENSIONS = new Set([
  'txt', 'text', 'md', 'markdown', 'log',
  'csv', 'tsv', 'json', 'xml', 'yaml', 'yml', 'toml', 'ini', 'cfg', 'conf',
  'srt', 'vtt', 'vcf', 'ics', 'org', 'rst', 'tex',
  'html', 'htm', 'xhtml', 'svg',
  'py', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'sh', 'bash', 'zsh', 'sql', 'css', 'c', 'h', 'cpp', 'hpp',
  'cs', 'java', 'kt', 'go', 'rs', 'rb', 'php', 'pl', 'lua', 'r', 'swift', 'ps1', 'bat',
]);

function extensionOf(name: string | null | undefined): string | null {
  if (typeof name !== 'string') return null;
  return /\.([A-Za-z0-9]{1,10})$/.exec(name.trim())?.[1]?.toLowerCase() ?? null;
}

export function isTextCandidate(mediaType: string, name?: string | null): boolean {
  const type = mediaType.toLowerCase().split(';')[0]?.trim() ?? '';
  if (NOT_TEXT_TYPES.has(type)) return false;
  if (type.startsWith('text/') || TEXT_TYPES.has(type) || type.endsWith('+json') || type.endsWith('+xml')) return true;
  const extension = extensionOf(name);
  return extension !== null && TEXT_EXTENSIONS.has(extension);
}

export const FORMATTED_LIMIT = 256 * 1024;

export function isMarkdown(mediaType: string, name?: string | null): boolean {
  const type = mediaType.toLowerCase().split(';')[0]?.trim() ?? '';
  const extension = extensionOf(name);
  return type === 'text/markdown' || type === 'text/x-markdown' || extension === 'md' || extension === 'markdown';
}

export function entryFromMarkdown(text: string, name: string): { title: string; markdown: string } {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  const head = /^---\n([\s\S]*?)\n(?:---|\.\.\.)[ \t]*(?:\n|$)/.exec(source);
  const named = name.replace(/\.(md|markdown)$/i, '').trim();
  if (head === null) return { title: named, markdown: source };
  const raw = head[1] as string;
  const titled = /^title:[ \t]*(.+?)[ \t]*$/m.exec(raw)?.[1]?.replace(/^(["'])(.*)\1$/, '$2').trim();
  const body = source.slice(head[0].length).replace(/^\n/, '');
  const fence = raw.includes('```') ? '~~~~' : '```';
  return { title: titled !== undefined && titled !== '' ? titled : named, markdown: `${fence}yaml\n${raw}\n${fence}\n\n${body}` };
}

export function isJson(mediaType: string, name?: string | null): boolean {
  const type = mediaType.toLowerCase().split(';')[0]?.trim() ?? '';
  return type === 'application/json' || type.endsWith('+json') || extensionOf(name) === 'json';
}

export type ReadText =
  | { readonly state: 'text'; readonly text: string; readonly cut: boolean }
  | { readonly state: 'binary' };

function looksBinary(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 8192);
  let control = 0;
  for (const b of sample) {
    if (b === 0) return true;
    if (b < 0x20 && b !== 9 && b !== 10 && b !== 12 && b !== 13 && b !== 27) control += 1;
  }
  return sample.length > 0 && control / sample.length > 0.1;
}

export function readText(bytes: Uint8Array, total = bytes.length): ReadText {
  const cut = total > TEXT_LIMIT;
  const head = bytes.subarray(0, TEXT_LIMIT);
  let encoding = 'utf-8';
  let start = 0;
  if (head[0] === 0xef && head[1] === 0xbb && head[2] === 0xbf) start = 3;
  else if (head[0] === 0xff && head[1] === 0xfe) [encoding, start] = ['utf-16le', 2];
  else if (head[0] === 0xfe && head[1] === 0xff) [encoding, start] = ['utf-16be', 2];
  const body = head.subarray(start);
  if (encoding === 'utf-8' && looksBinary(body)) return { state: 'binary' };
  const text = new TextDecoder(encoding, { ignoreBOM: true }).decode(body, { stream: cut });
  if (encoding !== 'utf-8' && text.includes('\u0000')) return { state: 'binary' };
  return { state: 'text', text, cut };
}

export function headOfBase64(data: string, limit = TEXT_LIMIT): Uint8Array {
  const chars = Math.ceil(limit / 3) * 4;
  const head = data.length > chars ? data.slice(0, chars) : data;
  return Uint8Array.from(atob(head), (c) => c.charCodeAt(0));
}

export function prettyJson(text: string): string | null {
  try {
    JSON.parse(text);
  } catch {
    return null;
  }
  let out = '';
  let depth = 0;
  let i = 0;
  const line = (): string => `\n${'  '.repeat(depth)}`;
  while (i < text.length) {
    const ch = text[i] as string;
    if (ch === '"') {
      let j = i + 1;
      while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i, j + 1);
      i = j + 1;
      continue;
    }
    if (ch === '{' || ch === '[') {
      const close = ch === '{' ? '}' : ']';
      let k = i + 1;
      while (k < text.length && /\s/.test(text[k] as string)) k += 1;
      if (text[k] === close) {
        out += ch + close;
        i = k + 1;
        continue;
      }
      depth += 1;
      out += ch + line();
    } else if (ch === '}' || ch === ']') {
      depth -= 1;
      out += line() + ch;
    } else if (ch === ',') {
      out += `,${line()}`;
    } else if (ch === ':') {
      out += ': ';
    } else if (!/\s/.test(ch)) {
      out += ch;
    }
    i += 1;
  }
  return out;
}

export const INVISIBLE: Readonly<Record<string, string>> = {
  '​': 'zero-width space',
  '‌': 'zero-width non-joiner',
  '‍': 'zero-width joiner',
  '‎': 'left-to-right mark',
  '‏': 'right-to-left mark',
  '؜': 'Arabic letter mark',
  '‪': 'left-to-right embedding',
  '‫': 'right-to-left embedding',
  '‬': 'pop directional formatting',
  '‭': 'left-to-right override',
  '‮': 'right-to-left override',
  '⁠': 'word joiner',
  '⁦': 'left-to-right isolate',
  '⁧': 'right-to-left isolate',
  '⁨': 'first strong isolate',
  '⁩': 'pop directional isolate',
  '﻿': 'zero-width no-break space',
};

export const INVISIBLE_PATTERN = new RegExp(
  `[${Object.keys(INVISIBLE)
    .map((c) => `\\u${(c.codePointAt(0) ?? 0).toString(16).padStart(4, '0')}`)
    .join('')}]`,
  'g',
);

export function codeOf(char: string): string {
  return `U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}`;
}

export function folded(text: string): { readonly text: string; readonly from: Int32Array } {
  let out = '';
  const from: number[] = [];
  let at = 0;
  for (const char of text) {
    const f = char.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
    for (let k = 0; k < f.length; k += 1) from.push(at);
    out += f;
    at += char.length;
  }
  from.push(at);
  return { text: out, from: Int32Array.from(from) };
}

export const MATCH_LIMIT = 5000;

export function findIn(haystack: { readonly text: string; readonly from: Int32Array }, query: string): { from: number; to: number }[] {
  const needle = folded(query).text;
  if (needle.trim() === '') return [];
  const found: { from: number; to: number }[] = [];
  let at = haystack.text.indexOf(needle);
  while (at !== -1 && found.length < MATCH_LIMIT) {
    found.push({ from: haystack.from[at] as number, to: haystack.from[at + needle.length] as number });
    at = haystack.text.indexOf(needle, at + needle.length);
  }
  return found;
}
