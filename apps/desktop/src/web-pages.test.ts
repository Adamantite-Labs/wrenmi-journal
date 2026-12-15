import { describe, expect, it } from 'vitest';

import { decode, downloadPage, footerOf, pageAsPdf, pdfNameOf, sniffFont, snapshotFetch } from './web-pages.js';
import type { PictureFetch } from './web-pictures.js';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

function site(pages: Record<string, { body: Uint8Array; type?: string }>, asked: { url: string; init: RequestInit }[] = []): PictureFetch {
  return (url, init) => {
    asked.push({ url, init });
    const page = pages[url];
    if (page === undefined) return Promise.resolve(new Response(null, { status: 404 }));
    return Promise.resolve(
      new Response(page.body as Uint8Array<ArrayBuffer>, {
        status: 200,
        headers: page.type === undefined ? {} : { 'content-type': page.type },
      }),
    );
  };
}

describe('the page', () => {
  it('is fetched as HTML, sending nothing of the user’s', async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    const got = await downloadPage(
      'https://news.example/a',
      site({ 'https://news.example/a': { body: text('<p>hi</p>'), type: 'text/html; charset=utf-8' } }, asked),
    );
    expect(got).toEqual({ ok: true, url: 'https://news.example/a', html: '<p>hi</p>' });
    expect(asked[0]?.init.credentials).toBe('omit');
    expect(asked[0]?.init.referrerPolicy).toBe('no-referrer');
  });

  it('refuses plain http and this machine’s network before asking anything', async () => {
    const asked: { url: string; init: RequestInit }[] = [];
    for (const address of ['http://news.example/a', 'https://192.168.1.1/', 'https://localhost/x', 'file:///etc/passwd']) {
      expect(await downloadPage(address, site({}, asked))).toEqual({ ok: false, reason: 'address' });
    }
    expect(asked).toHaveLength(0);
  });

  it('says a file is not a page, and reads an unnamed answer by its bytes', async () => {
    const pdf = await downloadPage('https://x.example/a.pdf', site({ 'https://x.example/a.pdf': { body: text('%PDF-1.7'), type: 'application/pdf' } }));
    expect(pdf).toEqual({ ok: false, reason: 'not-a-page' });
    const unnamed = await downloadPage('https://x.example/', site({ 'https://x.example/': { body: text('<!DOCTYPE html><p>x</p>') } }));
    expect(unnamed.ok).toBe(true);
  });

  it('is read in the encoding it names, in its header or its own <meta>', () => {
    const latin = Uint8Array.from([0x63, 0x61, 0x66, 0xe9]);
    expect(decode(latin, 'text/html; charset=ISO-8859-1')).toBe('café');
    const withMeta = new Uint8Array([...text('<meta charset="windows-1252">'), 0xe9]);
    expect(decode(withMeta, 'text/html')).toBe('<meta charset="windows-1252">é');
    expect(decode(text('é'), 'text/html; charset=nonsense')).toBe('é');
  });
});

describe('a snapshot’s resources', () => {
  it('are kept only when their bytes are what they were asked for', async () => {
    const fetch = snapshotFetch(
      site({
        'https://x.example/a.css': { body: text('p{}'), type: 'text/css' },
        'https://x.example/fake.css': { body: text('<!doctype html><p>login</p>'), type: 'text/html' },
        'https://x.example/f.woff2': { body: Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 1]), type: 'font/woff2' },
        'https://x.example/notfont': { body: text('<html>'), type: 'font/woff2' },
        'https://x.example/i.svg': { body: text('<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"/>'), type: 'image/svg+xml' },
        'https://x.example/i.png': { body: text('<html>'), type: 'image/png' },
      }),
    );
    expect((await fetch('https://x.example/a.css', 'style')).ok).toBe(true);
    expect((await fetch('https://x.example/fake.css', 'style')).ok).toBe(false);
    expect(await fetch('https://x.example/f.woff2', 'font')).toMatchObject({ ok: true, mediaType: 'font/woff2' });
    expect((await fetch('https://x.example/notfont', 'font')).ok).toBe(false);
    expect(await fetch('https://x.example/i.svg', 'image')).toMatchObject({ ok: true, mediaType: 'image/svg+xml' });
    expect((await fetch('https://x.example/i.png', 'image')).ok).toBe(false);
    expect(sniffFont(text('OTTO'))).toBe('font/otf');
  });

});

const ARTICLE =
  '<html><head><title>Rivers of the north</title><link rel="stylesheet" href="/s.css"></head><body><nav>Home</nav><article>' +
  '<p>The rivers of the north run cold and clear through the long valleys, fed by snow that lies on the high ground ' +
  'well into the summer months, and every village along them keeps a story about the year the water rose.</p>' +
  '<script>steal()</script></article></body></html>';

describe('a page as a PDF', () => {
  it('draws the page self-contained, with no script, its address and date at the foot, named for its title', async () => {
    const drawn: { html: string; footer: string }[] = [];
    const got = await pageAsPdf('https://x.example/rivers', {
      fetch: site({
        'https://x.example/rivers': { body: text(ARTICLE), type: 'text/html' },
        'https://x.example/s.css': { body: text('p{color:red}'), type: 'text/css' },
      }),
      draw: (html, footer) => {
        drawn.push({ html, footer });
        return Promise.resolve(text('%PDF-1.7'));
      },
      now: new Date('2026-11-04T10:00:00Z'),
    });
    expect(got).toMatchObject({ ok: true, page: { url: 'https://x.example/rivers', title: 'Rivers of the north' } });
    expect(drawn[0]?.html).toContain('p{color:red}');
    expect(drawn[0]?.html).not.toMatch(/steal|<script|s\.css/);
    expect(drawn[0]?.footer).toContain('Saved from https://x.example/rivers on 2026-11-04');
    expect(footerOf('https://x.example/?a=<b>', new Date())).not.toContain('<b>');
    expect(pdfNameOf('A/B: "C"')).toBe('A B C.pdf');
  });

  it('draws nothing for a page with no article, and says why', async () => {
    let drew = false;
    const draw = (): Promise<Uint8Array> => {
      drew = true;
      return Promise.resolve(new Uint8Array());
    };
    const empty = (html: string) =>
      pageAsPdf('https://app.example/', { fetch: site({ 'https://app.example/': { body: text(html), type: 'text/html' } }), draw });
    expect(await empty('<div id="root"></div><script src="/app.js"></script>')).toEqual({ ok: false, reason: 'script' });
    expect(await empty('<p>Sign in to continue</p><input type="password">')).toEqual({ ok: false, reason: 'login' });
    expect(await empty('<p>We use cookies.</p><button>Accept all</button>')).toEqual({ ok: false, reason: 'consent' });
    expect(drew).toBe(false);
  });
});
