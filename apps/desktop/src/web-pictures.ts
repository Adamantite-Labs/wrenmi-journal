export type PictureRefusal =
  | 'address'
  | 'unreachable'
  | 'timeout'
  | 'too-large'
  | 'not-a-picture';

export type DownloadedPicture =
  | { readonly url: string; readonly ok: true; readonly bytes: Uint8Array; readonly mediaType: string }
  | { readonly url: string; readonly ok: false; readonly reason: PictureRefusal };

export const PICTURES_PER_REQUEST = 100;
export const PICTURE_MAX_BYTES = 25 * 1024 * 1024;
export const PICTURE_TIMEOUT_MS = 20_000;
export const PICTURE_CONCURRENCY = 4;

// Never this computer or its network.
export function acceptableAddress(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (host === '' || host === 'localhost' || host.endsWith('.localhost')) return false;
  if (host.endsWith('.local') || host.endsWith('.internal') || host.endsWith('.lan')) return false;
  if (host.startsWith('[')) return !privateIpv6(host.slice(1, -1));
  if (/^[0-9.]+$/.test(host)) return !privateIpv4(host);
  return host.includes('.');
}

function privateIpv4(host: string): boolean {
  const parts = host.split('.').map(Number);
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    a >= 224
  );
}

function privateIpv6(host: string): boolean {
  const h = host.toLowerCase();
  if (h === '::' || h === '::1') return true;
  if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe8') || h.startsWith('fe9')) return true;
  if (h.startsWith('fea') || h.startsWith('feb') || h.startsWith('ff')) return true;
  const mapped = /^::ffff:([0-9.]+)$/.exec(h);
  if (mapped !== null) return privateIpv4(mapped[1] as string);
  return h.startsWith('::ffff:');
}

export function sniffPicture(bytes: Uint8Array): string | null {
  const at = (i: number): number => bytes[i] ?? -1;
  const ascii = (from: number, text: string): boolean =>
    [...text].every((ch, i) => at(from + i) === ch.charCodeAt(0));
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg';
  if (at(0) === 0x89 && ascii(1, 'PNG\r\n\x1a\n')) return 'image/png';
  if (ascii(0, 'GIF87a') || ascii(0, 'GIF89a')) return 'image/gif';
  if (ascii(0, 'RIFF') && ascii(8, 'WEBP')) return 'image/webp';
  if (ascii(4, 'ftyp') && (ascii(8, 'avif') || ascii(8, 'avis'))) return 'image/avif';
  return null;
}

export type PictureFetch = (url: string, init: RequestInit) => Promise<Response>;

export type Fetched =
  | { readonly ok: true; readonly url: string; readonly bytes: Uint8Array; readonly contentType: string }
  | { readonly ok: false; readonly reason: PictureRefusal };

export async function fetchBounded(
  url: string,
  fetchPicture: PictureFetch,
  limits: { readonly timeoutMs: number; readonly maxBytes: number; readonly accept: string },
): Promise<Fetched> {
  if (!acceptableAddress(url)) return { ok: false, reason: 'address' };
  const abort = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    abort.abort();
  }, limits.timeoutMs);

  try {
    const response = await fetchPicture(url, {
      method: 'GET',
      redirect: 'follow',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      cache: 'no-store',
      headers: { Accept: limits.accept },
      signal: abort.signal,
    });
    if (response.url !== '' && !acceptableAddress(response.url)) return { ok: false, reason: 'address' };
    if (!response.ok || response.body === null) return { ok: false, reason: 'unreachable' };
    const declared = Number(response.headers.get('content-length') ?? NaN);
    if (Number.isFinite(declared) && declared > limits.maxBytes) {
      abort.abort();
      return { ok: false, reason: 'too-large' };
    }

    const reader = response.body.getReader();
    const pieces: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limits.maxBytes) {
        abort.abort();
        return { ok: false, reason: 'too-large' };
      }
      pieces.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const piece of pieces) {
      bytes.set(piece, offset);
      offset += piece.byteLength;
    }
    return {
      ok: true,
      url: response.url === '' ? url : response.url,
      bytes,
      contentType: (response.headers.get('content-type') ?? '').toLowerCase(),
    };
  } catch {
    return { ok: false, reason: timedOut ? 'timeout' : 'unreachable' };
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadPicture(
  url: string,
  fetchPicture: PictureFetch,
  limits: { readonly timeoutMs?: number; readonly maxBytes?: number } = {},
): Promise<DownloadedPicture> {
  const got = await fetchBounded(url, fetchPicture, {
    timeoutMs: limits.timeoutMs ?? PICTURE_TIMEOUT_MS,
    maxBytes: limits.maxBytes ?? PICTURE_MAX_BYTES,
    accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9',
  });
  if (!got.ok) return { url, ok: false, reason: got.reason };
  const mediaType = sniffPicture(got.bytes);
  if (mediaType === null) return { url, ok: false, reason: 'not-a-picture' };
  return { url, ok: true, bytes: got.bytes, mediaType };
}

export async function downloadPictures(
  urls: readonly string[],
  fetchPicture: PictureFetch,
  limits: { readonly timeoutMs?: number; readonly maxBytes?: number; readonly concurrency?: number } = {},
): Promise<DownloadedPicture[]> {
  const distinct = [...new Set(urls)];
  const results = new Map<string, DownloadedPicture>();
  const queue = distinct.slice(0, PICTURES_PER_REQUEST);
  for (const url of distinct.slice(PICTURES_PER_REQUEST)) {
    results.set(url, { url, ok: false, reason: 'address' });
  }
  const worker = async (): Promise<void> => {
    for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
      results.set(next, await downloadPicture(next, fetchPicture, limits));
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(limits.concurrency ?? PICTURE_CONCURRENCY, queue.length) }, worker),
  );
  return urls.map((url) => results.get(url) as DownloadedPicture);
}

export function plainUserAgent(agent: string): string {
  return agent
    .replace(/(\(KHTML, like Gecko\)) .*?(?=Chrome\/)/, '$1 ')
    .replace(/\s+Electron\/\S+/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

export async function copiedFrom(read: (format: string) => Promise<Uint8Array>): Promise<string | null> {
  const page = (raw: string): string | null => {
    const first = raw.replace(/\0/g, '').trim().split(/\r?\n/)[0]?.trim() ?? '';
    return first.length <= 2048 && /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(first) ? first : null;
  };
  const tryRead = async (format: string): Promise<string> => {
    try {
      return textOf(await read(format));
    } catch {
      return '';
    }
  };
  for (const format of ['chromium/x-source-url', 'org.chromium.source-url', 'text/x-moz-url-priv']) {
    const found = page(await tryRead(format));
    if (found !== null) return found;
  }
  const header = /^SourceURL:(.*)$/m.exec((await tryRead('HTML Format')).slice(0, 4096));
  return header === null ? null : page(header[1] as string);
}

function textOf(bytes: Uint8Array): string {
  const wide = bytes.length >= 4 && bytes[1] === 0 && bytes[3] === 0;
  return new TextDecoder(wide ? 'utf-16le' : 'utf-8').decode(bytes);
}
