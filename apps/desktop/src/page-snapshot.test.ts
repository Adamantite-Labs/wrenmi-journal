import { describe, expect, it } from 'vitest';

import { SNAPSHOT_CSP, buildSnapshot, type SnapshotFetch, type SnapshotFetched } from './page-snapshot.js';

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const WOFF2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 9, 9]);

function network(answers: Record<string, SnapshotFetched>): { fetch: SnapshotFetch; asked: string[] } {
  const asked: string[] = [];
  return {
    asked,
    fetch: (url) => {
      asked.push(url);
      return Promise.resolve(answers[url] ?? { ok: false });
    },
  };
}
const css = (text: string): SnapshotFetched => ({ ok: true, bytes: utf8(text), mediaType: 'text/css' });
const png: SnapshotFetched = { ok: true, bytes: PNG, mediaType: 'image/png' };
const PAGE = 'https://news.example/2026/story';

describe('nothing in a snapshot runs', () => {
  it('removes scripts, handlers, frames, objects, forms and script addresses, keeping the words', async () => {
    const { html } = await buildSnapshot(
      '<html><head><script>steal()</script><base href="https://news.example/sub/"><meta http-equiv="refresh" content="0;url=https://evil.example">' +
        '</head><body onload="steal()"><p onclick="steal()" class="lead">Words <b>kept</b></p>' +
        '<a href="javascript:steal()">bad</a><a href="/next">next</a>' +
        '<iframe src="https://evil.example/frame"></iframe><object data="x.swf"><p>inner</p></object>' +
        '<form action="https://evil.example/post"><input name="q"><button formaction="/x">Go</button></form>' +
        '<svg><a xlink:href="javascript:steal()"><text>svg</text></a><animate attributeName="href" to="javascript:steal()"/>' +
        '<foreignObject><div>fo</div></foreignObject><use href="#shape"/></svg>' +
        '<img src="x" onerror="steal()"><template><script>steal()</script></template></body></html>',
      PAGE,
      network({}).fetch,
    );
    expect(html).not.toMatch(/steal|<script|<iframe|<object|<form|<input|<base|refresh|evil\.example|onerror|onload|onclick|javascript:|<animate|foreignobject/i);
    expect(html).toContain('<p class="lead">Words <b>kept</b></p>');
    expect(html).toContain('href="https://news.example/next"');
    expect(html).toContain('<button>Go</button>');
    expect(html).toContain('<use href="#shape" />');
  });

  it('writes its own policy first: no script, no connection, nothing from outside the file', async () => {
    const { html } = await buildSnapshot('<p>x</p>', PAGE, network({}).fetch);
    const policy = html.indexOf(`content="${SNAPSHOT_CSP}"`);
    expect(policy).toBeGreaterThan(-1);
    expect(policy).toBeLessThan(html.indexOf('<p>x</p>'));
    expect(SNAPSHOT_CSP).toContain("script-src 'none'");
    expect(SNAPSHOT_CSP).toContain("default-src 'none'");
  });

  it('shows what the page shows without script: <noscript> pictures, not its scripts', async () => {
    const net = network({ 'https://news.example/real.png': png });
    const { html } = await buildSnapshot(
      '<noscript><img src="/real.png" alt="photo"><script>steal()</script></noscript>',
      PAGE,
      net.fetch,
    );
    expect(html).toContain('alt="photo"');
    expect(html).toContain('src="data:image/png;base64,');
    expect(html).not.toContain('steal');
  });
});

describe('everything it needs is inside it', () => {
  it('embeds linked stylesheets where they were, their imports, and the pictures and fonts they name', async () => {
    const net = network({
      'https://news.example/site.css': css('@import url("theme.css") screen; body { background: url(/bg.png); }'),
      'https://news.example/theme.css': css('@font-face { src: url(fonts/a.woff2); } h1 { color: red }'),
      'https://news.example/bg.png': png,
      'https://news.example/fonts/a.woff2': { ok: true, bytes: WOFF2, mediaType: 'font/woff2' },
    });
    const { html, leftOut } = await buildSnapshot(
      '<head><link rel="stylesheet" href="/site.css"></head><body><h1>T</h1></body>',
      PAGE,
      net.fetch,
    );
    expect(leftOut).toBe(0);
    expect(html).toContain('@media screen {');
    expect(html).toContain('h1 { color: red }');
    expect(html).toMatch(/background: url\("data:image\/png;base64,[^"]+"\)/);
    expect(html).toMatch(/src: url\("data:font\/woff2;base64,[^"]+"\)/);
    expect(html).not.toMatch(/https:\/\/news\.example\/(site|theme)\.css|bg\.png|a\.woff2/);
  });

  it('takes the real picture from a lazy page, and leaves out what could not be fetched rather than its address', async () => {
    const net = network({ 'https://cdn.example/big.png': png });
    const { html, leftOut } = await buildSnapshot(
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://cdn.example/big.png" srcset="https://cdn.example/x 2x">' +
        '<img src="https://cdn.example/gone.png" alt="gone"><div style="background:url(https://cdn.example/gone2.png)">d</div>',
      PAGE,
      net.fetch,
    );
    expect(html).toMatch(/<img src="data:image\/png;base64,[^"]+">/);
    expect(html).toContain('<img alt="gone">');
    expect(html).toContain('<div style="background:none">d</div>');
    expect(html).not.toMatch(/cdn\.example|srcset/);
    expect(leftOut).toBe(2);
  });

  it('refuses bytes that are not what they were asked for', async () => {
    const net = network({
      'https://news.example/site.css': { ok: true, bytes: utf8('<html>'), mediaType: 'text/html' },
      'https://news.example/p.png': { ok: true, bytes: utf8('<html>'), mediaType: 'text/html' },
    });
    const { html, leftOut } = await buildSnapshot('<link rel="stylesheet" href="/site.css"><img src="/p.png">', PAGE, net.fetch);
    expect(html).not.toContain('<html>\n<');
    expect(leftOut).toBe(2);
  });

  it('stops fetching at its budget, and fetches each address once', async () => {
    const answers: Record<string, SnapshotFetched> = {};
    for (let i = 0; i < 10; i += 1) answers[`https://news.example/${String(i)}.png`] = png;
    const net = network(answers);
    const page = Array.from({ length: 10 }, (_, i) => `<img src="/${String(i)}.png"><img src="/${String(i)}.png">`).join('');
    const { embedded, leftOut } = await buildSnapshot(page, PAGE, net.fetch, {
      limits: { maxBytes: 100_000, maxResources: 4, maxImportDepth: 3 },
    });
    expect(net.asked).toHaveLength(4);
    expect(embedded).toBe(4);
    expect(leftOut).toBe(6);
  });
});
