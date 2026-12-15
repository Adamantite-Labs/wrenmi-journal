import { describe, expect, it } from 'vitest';

import {
  PICTURES_PER_REQUEST,
  acceptableAddress,
  copiedFrom,
  downloadPicture,
  downloadPictures,
  plainUserAgent,
  sniffPicture,
  type PictureFetch,
} from './web-pictures.js';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13]);
const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 16]);
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');

function serving(bytes: Uint8Array, init: ResponseInit = {}, asked: { url: string; init: RequestInit }[] = []): PictureFetch {
  return (url, request) => {
    asked.push({ url, init: request });
    return Promise.resolve(new Response(bytes as Uint8Array<ArrayBuffer>, { status: 200, ...init }));
  };
}

describe('which addresses may be asked for', () => {
  it('takes https pictures on the open web', () => {
    expect(acceptableAddress('https://upload.wikimedia.org/a/b.jpg')).toBe(true);
    expect(acceptableAddress('https://93.184.216.34/a.png')).toBe(true);
  });

  it('refuses plain http, and every other scheme', () => {
    for (const url of ['http://example.com/a.png', 'ftp://example.com/a.png', 'file:///etc/passwd', 'data:image/png;base64,AA', 'javascript:alert(1)']) {
      expect(acceptableAddress(url), url).toBe(false);
    }
  });

  it('refuses this machine and its network, however the address is written', () => {
    for (const url of [
      'https://localhost/a.png',
      'https://app.localhost/a.png',
      'https://127.0.0.1/a.png',
      'https://0x7f.1/a.png',
      'https://2130706433/a.png',
      'https://10.0.0.1/a.png',
      'https://172.20.1.1/a.png',
      'https://192.168.1.1/admin',
      'https://169.254.169.254/latest/meta-data',
      'https://100.64.0.1/a.png',
      'https://[::1]/a.png',
      'https://[fd00::1]/a.png',
      'https://[fe80::1]/a.png',
      'https://[::ffff:192.168.0.1]/a.png',
      'https://printer.local/a.png',
      'https://nas.lan/a.png',
      'https://router/a.png',
    ]) {
      expect(acceptableAddress(url), url).toBe(false);
    }
  });

  it('refuses an address carrying a name and password', () => {
    expect(acceptableAddress('https://user:secret@example.com/a.png')).toBe(false);
  });
});

describe('which answers are pictures', () => {
  it('knows a picture by its bytes', () => {
    expect(sniffPicture(PNG)).toBe('image/png');
    expect(sniffPicture(JPEG)).toBe('image/jpeg');
    expect(sniffPicture(new TextEncoder().encode('GIF89a...'))).toBe('image/gif');
    expect(sniffPicture(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp');
    expect(sniffPicture(new TextEncoder().encode('\0\0\0\x1cftypavif'))).toBe('image/avif');
  });

  it('refuses SVG, HTML and anything else, whatever the server calls it', async () => {
    expect(sniffPicture(SVG)).toBeNull();
    const got = await downloadPicture(
      'https://example.com/a.png',
      serving(new TextEncoder().encode('<html>not found</html>'), { headers: { 'content-type': 'image/png' } }),
    );
    expect(got).toEqual({ url: 'https://example.com/a.png', ok: false, reason: 'not-a-picture' });
  });

  it('answers the type the bytes prove, not the one the server claims', async () => {
    const got = await downloadPicture(
      'https://example.com/a.gif',
      serving(PNG, { headers: { 'content-type': 'image/gif' } }),
    );
    expect(got).toMatchObject({ ok: true, mediaType: 'image/png' });
  });
});

describe('a download', () => {
  it('asks for no cookies and names no page', async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    await downloadPicture('https://example.com/a.png', serving(PNG, {}, asked));
    expect(asked[0]?.init).toMatchObject({ credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store' });
  });

  it('never asks for an address it refuses', async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    const got = await downloadPicture('https://192.168.1.1/a.png', serving(PNG, {}, asked));
    expect(got).toMatchObject({ ok: false, reason: 'address' });
    expect(asked).toEqual([]);
  });

  it('refuses a picture that was redirected somewhere it may not go', async () => {
    const redirected: PictureFetch = () => {
      const response = new Response(PNG as Uint8Array<ArrayBuffer>, { status: 200 });
      Object.defineProperty(response, 'url', { value: 'https://10.0.0.1/a.png' });
      return Promise.resolve(response);
    };
    expect(await downloadPicture('https://example.com/a.png', redirected)).toMatchObject({ ok: false, reason: 'address' });
  });

  it('stops at the size limit, whatever the header said', async () => {
    const big = new Uint8Array(2048);
    big.set(PNG);
    expect(await downloadPicture('https://example.com/a.png', serving(big), { maxBytes: 1024 })).toMatchObject({
      ok: false,
      reason: 'too-large',
    });
    expect(
      await downloadPicture('https://example.com/a.png', serving(PNG, { headers: { 'content-length': '999999' } }), { maxBytes: 1024 }),
    ).toMatchObject({ ok: false, reason: 'too-large' });
  });

  it('gives up on a site that does not answer in time', async () => {
    const silent: PictureFetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    expect(await downloadPicture('https://example.com/a.png', silent, { timeoutMs: 20 })).toMatchObject({
      ok: false,
      reason: 'timeout',
    });
  });

  it('says a site was unreachable when it answered with an error', async () => {
    expect(await downloadPicture('https://example.com/a.png', serving(PNG, { status: 404 }))).toMatchObject({
      ok: false,
      reason: 'unreachable',
    });
    const failing: PictureFetch = () => Promise.reject(new Error('ENOTFOUND'));
    expect(await downloadPicture('https://example.com/a.png', failing)).toMatchObject({ ok: false, reason: 'unreachable' });
  });
});

describe('a page of pictures', () => {
  it('fetches each address once and answers in the order asked', async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    const urls = ['https://a.example/1.png', 'https://b.example/2.png', 'https://a.example/1.png'];
    const got = await downloadPictures(urls, serving(PNG, {}, asked));
    expect(got.map((g) => g.url)).toEqual(urls);
    expect(asked.map((a) => a.url).sort()).toEqual(['https://a.example/1.png', 'https://b.example/2.png']);
  });

  it(`asks for no more than ${String(PICTURES_PER_REQUEST)} at once`, async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    const urls = Array.from({ length: PICTURES_PER_REQUEST + 5 }, (_, i) => `https://example.com/${String(i)}.png`);
    const got = await downloadPictures(urls, serving(PNG, {}, asked));
    expect(asked).toHaveLength(PICTURES_PER_REQUEST);
    expect(got.filter((g) => !g.ok)).toHaveLength(5);
  });
});

describe('which page a paste came from', () => {
  const utf8 = (text: string) => new TextEncoder().encode(text);
  const utf16 = (text: string) => Uint8Array.from(Buffer.from(text, 'utf16le'));
  const clipboard = (formats: Record<string, Uint8Array>) =>
    [(format: string) => Promise.resolve(formats[format] ?? new Uint8Array())] as const;

  it('reads what Chromium and Electron leave, on Linux and on macOS', async () => {
    expect(await copiedFrom(...clipboard({ 'text/html': utf8('<p>x</p>'), 'chromium/x-source-url': utf8('https://news.example/story') }))).toBe(
      'https://news.example/story',
    );
    expect(await copiedFrom(...clipboard({ 'org.chromium.source-url': utf8('https://blog.example/a') }))).toBe('https://blog.example/a');
  });

  it('reads what Firefox leaves, in UTF-16', async () => {
    expect(await copiedFrom(...clipboard({ 'text/x-moz-url-priv': utf16('https://shop.example/item?id=4') }))).toBe(
      'https://shop.example/item?id=4',
    );
  });

  it('reads the SourceURL line Windows puts in HTML Format', async () => {
    const html = 'Version:0.9\r\nStartHTML:000000105\r\nSourceURL:https://wiki.example/Page\r\n<html>…';
    expect(await copiedFrom(...clipboard({ 'HTML Format': utf8(html) }))).toBe('https://wiki.example/Page');
  });

  it('answers nothing for a copy that names no web page, or names something else', async () => {
    expect(await copiedFrom(...clipboard({ 'text/plain': utf8('hello') }))).toBeNull();
    expect(await copiedFrom(...clipboard({ 'chromium/x-source-url': utf8('file:///home/me/notes.html') }))).toBeNull();
    expect(await copiedFrom(...clipboard({ 'chromium/x-source-url': utf8('javascript:alert(1)') }))).toBeNull();
  });
});

describe('the user agent a site sees', () => {
  it('names Chromium and not this application or Electron', () => {
    const electron =
      'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Wrenmi Journal/0.0.0 Chrome/140.0.7339.41 Electron/43.4.1 Safari/537.36';
    const plain = plainUserAgent(electron);
    expect(plain).toBe('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.7339.41 Safari/537.36');
    expect(plain).not.toMatch(/wrenmi|electron/i);
  });
});
