import { markdown, web } from '@wrenmi/core';

import { buildSnapshot, type SnapshotFetch } from './page-snapshot.js';
import { fetchBounded, sniffPicture, type PictureFetch, type PictureRefusal } from './web-pictures.js';

export type PageRefusal =
  | PictureRefusal
  | 'not-a-page'
  | 'script'
  | 'login'
  | 'consent'
  | 'failed';

export type DownloadedPage =
  | { readonly ok: true; readonly url: string; readonly html: string }
  | { readonly ok: false; readonly reason: PageRefusal };

export const PAGE_MAX_BYTES = 8 * 1024 * 1024;
export const PAGE_TIMEOUT_MS = 30_000;
export const RESOURCE_MAX_BYTES = 8 * 1024 * 1024;
export const RESOURCE_TIMEOUT_MS = 20_000;

export async function downloadPage(address: string, fetchPage: PictureFetch): Promise<DownloadedPage> {
  const got = await fetchBounded(address, fetchPage, {
    timeoutMs: PAGE_TIMEOUT_MS,
    maxBytes: PAGE_MAX_BYTES,
    accept: 'text/html,application/xhtml+xml;q=0.9',
  });
  if (!got.ok) return got;
  const declared = got.contentType.split(';')[0]?.trim() ?? '';
  const html = declared === 'text/html' || declared === 'application/xhtml+xml';
  if (!html && (declared !== '' || !looksLikeHtml(got.bytes))) return { ok: false, reason: 'not-a-page' };
  return { ok: true, url: got.url, html: decode(got.bytes, got.contentType) };
}

function looksLikeHtml(bytes: Uint8Array): boolean {
  const start = new TextDecoder('utf-8').decode(bytes.subarray(0, 1024)).trimStart().toLowerCase();
  return start.startsWith('<!doctype html') || start.startsWith('<html') || start.startsWith('<head') || start.startsWith('<body');
}

export function decode(bytes: Uint8Array, contentType: string): string {
  const fromHeader = /charset\s*=\s*"?([\w.:-]+)/i.exec(contentType)?.[1];
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 4096));
  const fromMeta = /<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i.exec(head)?.[1];
  for (const label of [fromHeader, fromMeta, 'utf-8']) {
    if (label === undefined) continue;
    try {
      return new TextDecoder(label).decode(bytes);
    } catch { /* ignored */ }
  }
  return new TextDecoder('utf-8').decode(bytes);
}

export function sniffFont(bytes: Uint8Array): string | null {
  const ascii = (text: string): boolean => [...text].every((ch, i) => bytes[i] === ch.charCodeAt(0));
  if (ascii('wOF2')) return 'font/woff2';
  if (ascii('wOFF')) return 'font/woff';
  if (ascii('OTTO')) return 'font/otf';
  if ((bytes[0] === 0 && bytes[1] === 1 && bytes[2] === 0 && bytes[3] === 0) || ascii('true')) return 'font/ttf';
  return null;
}

export function snapshotFetch(fetchResource: PictureFetch): SnapshotFetch {
  return async (url, kind) => {
    const got = await fetchBounded(url, fetchResource, {
      timeoutMs: RESOURCE_TIMEOUT_MS,
      maxBytes: RESOURCE_MAX_BYTES,
      accept: kind === 'style' ? 'text/css,*/*;q=0.1' : kind === 'font' ? 'font/woff2,font/woff,*/*;q=0.1' : 'image/*,*/*;q=0.1',
    });
    if (!got.ok) return { ok: false };
    if (kind === 'style') {
      const declared = got.contentType.split(';')[0]?.trim() ?? '';
      if (declared !== 'text/css' && (declared !== '' || looksLikeHtml(got.bytes))) return { ok: false };
      return { ok: true, bytes: new TextEncoder().encode(decode(got.bytes, got.contentType)), mediaType: 'text/css' };
    }
    if (kind === 'font') {
      const font = sniffFont(got.bytes);
      return font === null ? { ok: false } : { ok: true, bytes: got.bytes, mediaType: font };
    }
    const picture = sniffPicture(got.bytes) ?? sniffOtherPicture(got.bytes);
    return picture === null ? { ok: false } : { ok: true, bytes: got.bytes, mediaType: picture };
  };
}

function sniffOtherPicture(bytes: Uint8Array): string | null {
  if (bytes[0] === 0 && bytes[1] === 0 && bytes[2] === 1 && bytes[3] === 0) return 'image/x-icon';
  if (bytes[0] === 0x42 && bytes[1] === 0x4d) return 'image/bmp';
  const start = new TextDecoder('utf-8').decode(bytes.subarray(0, 512)).trimStart();
  if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*(<!doctype svg[^>]*>\s*)?<svg[\s>]/i.test(start)) return 'image/svg+xml';
  return null;
}

export interface PagePdf {
  readonly url: string;
  readonly title: string;
  readonly pdf: Uint8Array;
}

export function pdfNameOf(title: string): string {
  const safe = [...title]
    .map((ch) => (ch.charCodeAt(0) < 0x20 || '\\/:*?"<>|'.includes(ch) ? ' ' : ch))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 150);
  return `${safe === '' ? 'Web page' : safe}.pdf`;
}

export function footerOf(address: string, savedAt: Date): string {
  const escape = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const day = savedAt.toISOString().slice(0, 10);
  return (
    '<div style="font-size:7px;width:100%;margin:0 10mm;color:#555;font-family:sans-serif;display:flex;gap:8px">' +
    `<span style="flex:1;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Saved from ${escape(address)} on ${day}</span>` +
    '<span><span class="pageNumber"></span> / <span class="totalPages"></span></span></div>'
  );
}

export async function pageAsPdf(
  address: string,
  options: {
    readonly fetch: PictureFetch;
    readonly draw: (html: string, footer: string) => Promise<Uint8Array>;
    readonly now?: Date;
  },
): Promise<{ readonly ok: true; readonly page: PagePdf } | { readonly ok: false; readonly reason: PageRefusal }> {
  const page = await downloadPage(address, options.fetch);
  if (!page.ok) return page;
  const article = markdown.htmlToMarkdown(page.html).markdown;
  if (web.articleWords(article) < web.ARTICLE_MIN_WORDS) return { ok: false, reason: web.emptyPageReason(page.html) };
  const now = options.now ?? new Date();
  const snapshot = await buildSnapshot(page.html, page.url, snapshotFetch(options.fetch), { savedAt: now });
  let pdf: Uint8Array;
  try {
    pdf = await options.draw(snapshot.html, footerOf(page.url, now));
  } catch {
    return { ok: false, reason: 'failed' };
  }
  return { ok: true, page: { url: page.url, title: web.pageTitleOf(page.html, page.url), pdf } };
}
