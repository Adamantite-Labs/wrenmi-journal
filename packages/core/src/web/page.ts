import { decodeEntities } from '../markdown/html.js';

const MAX_TITLE = 1024;

export function pageTitleOf(html: string, address: string): string {
  const head = html.slice(0, 200_000);
  const meta = (name: string): string | null => {
    for (const tag of head.matchAll(/<meta\b[^>]*>/gi)) {
      const attrs = tag[0];
      const key = /\b(?:property|name)\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]?.toLowerCase();
      if (key !== name) continue;
      const content = /\bcontent\s*=\s*"([^"]*)"|\bcontent\s*=\s*'([^']*)'/i.exec(attrs);
      const value = content?.[1] ?? content?.[2];
      if (value !== undefined && value.trim() !== '') return value;
    }
    return null;
  };
  const candidates = [
    meta('og:title'),
    meta('twitter:title'),
    /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? null,
    /<h1\b[^>]*>([\s\S]*?)<\/h1>/i.exec(html)?.[1]?.replace(/<[^>]*>/g, '') ?? null,
  ];
  for (const candidate of candidates) {
    if (candidate === null) continue;
    const title = decodeEntities(candidate).replace(/\s+/g, ' ').trim();
    if (title !== '') return title.slice(0, MAX_TITLE);
  }
  return /^[a-z][a-z0-9+.-]*:\/\/(?:[^@/?#]*@)?([^/?#:]+)/i.exec(address)?.[1] ?? address.slice(0, MAX_TITLE);
}

export type EmptyPageReason =
  | 'script'
  | 'login'
  | 'consent';

export const ARTICLE_MIN_WORDS = 25;

export function articleWords(markdown: string): number {
  const text = markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\]\([^)]*\)/g, ' ')
    .replace(/[#>*_`|[\]~=-]+/g, ' ');
  return text.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
}

export function emptyPageReason(html: string): EmptyPageReason {
  const visible = html
    .replace(/<(script|style|noscript|template)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .toLowerCase();
  if (/<input\b[^>]*type\s*=\s*["']?password/i.test(html) || /\b(sign in|log in|subscribe to (continue|read)|subscribers only)\b/.test(visible)) {
    return 'login';
  }
  if (/\bcookies?\b/.test(visible) && /\b(accept|consent|agree|reject)\b/.test(visible)) return 'consent';
  return 'script';
}
