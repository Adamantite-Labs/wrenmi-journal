import type { CreateAttachmentResponse, VaultUsageResponse, WebPictures } from '@wrenmi/api-contract';
import { resolvedOptimisation } from '@wrenmi/api-contract';

import { base64Of } from './base64.js';
import { optimiseImage } from './optimise.js';
import { ApiCallError, call, type Transport } from './transport.js';
import { siteOf, webPictureSrc } from './web-picture.js';

export interface PastedPicture {
  readonly token: string;
  readonly src: string | null;
  readonly alt: string | null;
  readonly inline: Blob | null;
}

const LAZY_ATTRIBUTES = ['data-src', 'data-original', 'data-lazy-src', 'data-url'] as const;

export function takePictures(
  html: string,
  newToken: () => string = () => crypto.randomUUID(),
): { readonly html: string; readonly pictures: readonly PastedPicture[] } {
  if (!/<img\b|<button\b|aria-hidden/i.test(html)) return { html, pictures: [] };
  const page = new DOMParser().parseFromString(html, 'text/html');
  const pictures: PastedPicture[] = [];

  for (const control of Array.from(page.querySelectorAll('button, [role="button"]'))) control.remove();
  for (const hidden of Array.from(page.querySelectorAll('[aria-hidden="true"]'))) {
    if (hidden.querySelector('img') === null && hidden.tagName !== 'IMG') hidden.remove();
  }

  for (const img of Array.from(page.querySelectorAll('img'))) {
    const raw = img.getAttribute('src');
    const alt = img.getAttribute('alt')?.trim() || null;
    let src = webPictureSrc(raw);
    let inline: Blob | null = null;
    if (src === null || raw?.startsWith('data:') === true) {
      const lazy = LAZY_ATTRIBUTES.map((name) => webPictureSrc(img.getAttribute(name))).find((s) => s !== null);
      if (lazy !== undefined) src = lazy;
      else if (raw !== null) inline = blobOfDataUrl(raw);
    }
    if (src === null && inline === null) {
      img.remove();
      continue;
    }
    const token = newToken();
    pictures.push({ token, src, alt, inline });

    const placeholder = page.createElement('span');
    placeholder.setAttribute('data-web-picture', '');
    if (src !== null) placeholder.setAttribute('data-src', src);
    if (alt !== null) placeholder.setAttribute('data-alt', alt);
    placeholder.setAttribute('data-pending', token);
    img.replaceWith(placeholder);
  }
  return { html: page.body.innerHTML, pictures };
}

export function blobOfDataUrl(url: string): Blob | null {
  const match = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([a-z0-9+/=\s]+)$/i.exec(url);
  if (match === null) return null;
  try {
    const bytes = Uint8Array.from(atob((match[2] as string).replace(/\s+/g, '')), (c) => c.charCodeAt(0));
    return bytes.byteLength === 0 ? null : new Blob([bytes], { type: (match[1] as string).toLowerCase() });
  } catch {
    return null;
  }
}

export interface WebPicturesQuestion {
  readonly page: string | null;
  readonly count: number;
  readonly sites: readonly string[];
  readonly headroomBytes: number | null;
}

export interface WebPicturesAnswer {
  readonly download: boolean;
  readonly remember: boolean;
}

export type Downloaded =
  | { readonly url: string; readonly ok: true; readonly bytes: Uint8Array; readonly mediaType: string }
  | { readonly url: string; readonly ok: false; readonly reason: string };

export interface WebPicturesReport {
  readonly added: number;
  readonly addedBytes: number;
  readonly notDownloaded: number;
  readonly failed: number;
  readonly noRoom: number;
  readonly noRoomBytes: number;
  readonly cannotDownload: boolean;
}

export interface SettleOptions {
  readonly transport: Transport;
  readonly settings: WebPictures;
  readonly ask: (question: WebPicturesQuestion) => Promise<WebPicturesAnswer>;
  readonly remember?: ((download: 'always' | 'never') => void) | undefined;
  readonly download: ((urls: readonly string[]) => Promise<readonly Downloaded[]>) | undefined;
  readonly resolve: (
    token: string,
    stored: { readonly blobId: string; readonly alt: string | null; readonly source: string | null } | null,
    page: string | null,
  ) => void;
  readonly pageOf?: (() => Promise<string | null>) | undefined;
  readonly drop: (token: string) => void;
  readonly onReport?: ((report: WebPicturesReport) => void) | undefined;
  readonly alreadyAgreed?: boolean;
}

export async function settlePictures(pictures: readonly PastedPicture[], options: SettleOptions): Promise<WebPicturesReport> {
  const page = webPictureSrc((await options.pageOf?.().catch(() => null)) ?? null);
  const keep = (picture: PastedPicture): void => options.resolve(picture.token, null, page);
  let added = 0;
  let addedBytes = 0;
  let notDownloaded = 0;
  let failed = 0;
  let noRoom = 0;
  let noRoomBytes = 0;
  let cannotDownload = false;

  const store = async (picture: PastedPicture, bytes: Blob): Promise<boolean> => {
    const prepared = await prepare(bytes, options.settings);
    const usage = await call<VaultUsageResponse>(options.transport, 'GET', '/vault/usage').catch(() => null);
    if (
      usage !== null &&
      (prepared.bytes.byteLength > usage.maxAttachmentBytes || prepared.bytes.byteLength > usage.headroomBytes)
    ) {
      noRoom += 1;
      noRoomBytes += prepared.bytes.byteLength;
      return false;
    }
    try {
      const stored = await call<CreateAttachmentResponse>(options.transport, 'POST', '/attachments', {
        mediaType: prepared.mediaType,
        data: base64Of(prepared.bytes),
        metadataPolicy: 'remove',
        storedAs: prepared.optimised ? options.settings.preset : 'as-supplied',
        ...(picture.alt === null || picture.alt === undefined || picture.alt.trim() === '' ? {} : { name: picture.alt }),
      });
      options.resolve(picture.token, { blobId: stored.blobId, alt: picture.alt, source: page ?? picture.src }, page);
      added += 1;
      addedBytes += stored.byteLength;
      return true;
    } catch (error) {
      if (error instanceof ApiCallError && (error.status === 413 || error.status === 507)) {
        noRoom += 1;
        noRoomBytes += prepared.bytes.byteLength;
      } else {
        failed += 1;
      }
      return false;
    }
  };

  for (const picture of pictures) {
    if (picture.inline === null) continue;
    if (!(await store(picture, picture.inline))) {
      if (picture.src === null) options.drop(picture.token);
      else keep(picture);
    }
  }

  const plain = pictures.filter((p) => p.inline === null && p.src !== null && !p.src.startsWith('https:'));
  notDownloaded += plain.length;
  for (const picture of plain) keep(picture);

  const web = pictures.filter((p) => p.inline === null && p.src?.startsWith('https:') === true);
  if (web.length > 0) {
    const urls = [...new Set(web.map((p) => p.src as string))];
    let agreed = options.alreadyAgreed === true || options.settings.download === 'always';
    if (options.download === undefined) {
      cannotDownload = true;
      agreed = false;
    } else if (!agreed && options.settings.download === 'ask') {
      const usage = await call<VaultUsageResponse>(options.transport, 'GET', '/vault/usage').catch(() => null);
      const answer = await options.ask({
        page,
        count: urls.length,
        sites: sitesOf(urls),
        headroomBytes: usage?.headroomBytes ?? null,
      });
      agreed = answer.download;
      if (answer.remember) options.remember?.(answer.download ? 'always' : 'never');
    }

    if (!agreed || options.download === undefined) {
      notDownloaded += web.length;
      for (const picture of web) keep(picture);
    } else {
      const got = await options.download(urls).catch(() => [] as readonly Downloaded[]);
      const byUrl = new Map(got.map((g) => [g.url, g]));
      for (const picture of web) {
        const answer = byUrl.get(picture.src as string);
        if (answer === undefined || !answer.ok) {
          failed += 1;
          keep(picture);
          continue;
        }
        if (!(await store(picture, new Blob([answer.bytes as Uint8Array<ArrayBuffer>], { type: answer.mediaType })))) {
          keep(picture);
        }
      }
    }
  }

  const report: WebPicturesReport = { added, addedBytes, notDownloaded, failed, noRoom, noRoomBytes, cannotDownload };
  options.onReport?.(report);
  return report;
}

export { siteOf };

export function sitesOf(urls: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const url of urls) {
    let host: string;
    try {
      host = new URL(url).hostname;
    } catch {
      continue;
    }
    counts.set(host, (counts.get(host) ?? 0) + 1);
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([host]) => host);
}

async function prepare(
  picture: Blob,
  settings: WebPictures,
): Promise<{ readonly bytes: Uint8Array<ArrayBuffer>; readonly mediaType: string; readonly optimised: boolean }> {
  if (picture.type !== 'image/gif') {
    const result = await optimiseImage(picture, resolvedOptimisation(settings));
    if (typeof result !== 'string') return { bytes: result.bytes, mediaType: result.mediaType, optimised: true };
  }
  return { bytes: new Uint8Array(await picture.arrayBuffer()), mediaType: picture.type, optimised: false };
}
