// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { DEFAULT_WEB_PICTURES, type WebPictures } from '@wrenmi/api-contract';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openJournal } from './test-nav.js';
import {
  blobOfDataUrl,
  settlePictures,
  sitesOf,
  takePictures,
  type Downloaded,
  type PastedPicture,
  type SettleOptions,
} from './web-paste.js';

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 1, 2, 3]);
const PNG_DATA_URL = `data:image/png;base64,${btoa(String.fromCharCode(...PNG))}`;

afterEach(cleanup);

const counting = () => {
  let n = 0;
  return () => `t${String(++n)}`;
};

describe('what a pasted page’s pictures become', () => {
  it('swaps each picture for a placeholder carrying its address, and contacts nobody', () => {
    const { html, pictures } = takePictures(
      '<p>Look <img src="https://upload.example/a.jpg" alt="A bridge"> here</p>',
      counting(),
    );
    expect(pictures).toEqual([{ token: 't1', src: 'https://upload.example/a.jpg', alt: 'A bridge', inline: null }]);
    expect(html).toContain('<span data-web-picture="" data-src="https://upload.example/a.jpg" data-alt="A bridge" data-pending="t1"></span>');
    expect(html).not.toMatch(/<img/i);
  });

  it('takes the real address from a page that loads its pictures lazily', () => {
    const { pictures } = takePictures(
      `<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" data-src="https://cdn.example/photo.jpg">`,
      counting(),
    );
    expect(pictures[0]).toMatchObject({ src: 'https://cdn.example/photo.jpg', inline: null });
  });

  it('carries a picture that came inside the paste as its bytes', async () => {
    const { pictures } = takePictures(`<img src="${PNG_DATA_URL}" alt="chart">`, counting());
    expect(pictures[0]).toMatchObject({ src: null, alt: 'chart' });
    expect(new Uint8Array(await (pictures[0]!.inline as Blob).arrayBuffer())).toEqual(PNG);
  });

  it('leaves out what has nothing to keep: a relative address, a dead blob, an SVG', () => {
    const { html, pictures } = takePictures(
      '<p><img src="/logo.png"><img src="blob:https://x.example/1"><img src="data:image/svg+xml;base64,PHN2Zz4="></p>',
      counting(),
    );
    expect(pictures).toEqual([]);
    expect(html).toBe('<p></p>');
    expect(blobOfDataUrl('data:image/svg+xml;base64,PHN2Zz4=')).toBeNull();
  });

  it('leaves out the page’s own controls, from any site, and keeps a picture the page hid', () => {
    const { html, pictures } = takePictures(
      '<figure><img src="https://cdn.example/a.jpg" alt="A">' +
        '<a href="#img-1" aria-hidden="true"><button type="button"><svg></svg><span>View image in fullscreen</span></button></a>' +
        '<figcaption>The caption</figcaption></figure>' +
        '<p>Text <span role="button">Share</span><button>Play</button> more</p>' +
        '<span aria-hidden="true"><img src="https://cdn.example/b.jpg"></span>',
      counting(),
    );
    expect(html).not.toMatch(/fullscreen|Share|Play|<button/);
    expect(html).toContain('The caption');
    expect(html).toContain('Text');
    expect(pictures.map((p) => p.src)).toEqual(['https://cdn.example/a.jpg', 'https://cdn.example/b.jpg']);
  });

  it('names the sites, most pictures first', () => {
    expect(sitesOf(['https://b.example/1', 'https://a.example/1', 'https://b.example/2'])).toEqual(['b.example', 'a.example']);
  });
});

function settling(backend: FakeBackend, settings: Partial<WebPictures>, extra: Partial<SettleOptions> = {}) {
  const resolved = new Map<string, string | null>();
  const dropped: string[] = [];
  const asked: unknown[] = [];
  const downloaded: string[][] = [];
  const remembered: string[] = [];
  const options: SettleOptions = {
    transport: backend,
    settings: { ...DEFAULT_WEB_PICTURES, ...settings },
    ask: (question) => {
      asked.push(question);
      return Promise.resolve({ download: true, remember: false });
    },
    remember: (download) => remembered.push(download),
    download: (urls) => {
      downloaded.push([...urls]);
      return Promise.resolve(urls.map((url): Downloaded => ({ url, ok: true, bytes: PNG, mediaType: 'image/png' })));
    },
    resolve: (token, stored) => resolved.set(token, stored?.blobId ?? null),
    drop: (token) => dropped.push(token),
    ...extra,
  };
  return { options, resolved, dropped, asked, downloaded, remembered };
}

const web = (token: string, src = `https://site.example/${token}.png`): PastedPicture => ({ token, src, alt: null, inline: null });

describe('who is asked, and what is downloaded', () => {
  it('asks once per paste when the vault says to ask, naming how many and from where', async () => {
    const backend = fakeBackend();
    const run = settling(backend, { download: 'ask' });
    await settlePictures([web('a'), web('b', 'https://other.example/b.png'), web('c')], run.options);
    expect(run.asked).toEqual([
      { page: null, count: 3, sites: ['site.example', 'other.example'], headroomBytes: expect.any(Number) as number },
    ]);
    expect(run.downloaded).toHaveLength(1);
  });

  it('downloads nothing and stores nothing when the answer is no, and every picture keeps its address', async () => {
    const backend = fakeBackend();
    const run = settling(backend, { download: 'ask' }, {
      ask: () => Promise.resolve({ download: false, remember: false }),
    });
    const report = await settlePictures([web('a'), web('b')], run.options);
    expect(run.downloaded).toEqual([]);
    expect(backend.calls.filter((c) => c.method === 'POST' && c.path === '/attachments')).toEqual([]);
    expect([...run.resolved.values()]).toEqual([null, null]);
    expect(report).toMatchObject({ added: 0, notDownloaded: 2 });
  });

  it('makes the answer the setting when told not to ask again, both ways', async () => {
    for (const download of [true, false]) {
      const run = settling(fakeBackend(), { download: 'ask' }, {
        ask: () => Promise.resolve({ download, remember: true }),
      });
      await settlePictures([web('a')], run.options);
      expect(run.remembered).toEqual([download ? 'always' : 'never']);
    }
  });

  it('does not ask when the vault says always', async () => {
    const run = settling(fakeBackend(), { download: 'always' });
    const report = await settlePictures([web('a')], run.options);
    expect(run.asked).toEqual([]);
    expect(report.added).toBe(1);
  });

  it('neither asks nor downloads when the vault says never', async () => {
    const run = settling(fakeBackend(), { download: 'never' });
    const report = await settlePictures([web('a')], run.options);
    expect(run.asked).toEqual([]);
    expect(run.downloaded).toEqual([]);
    expect(report.notDownloaded).toBe(1);
  });

  it('takes a press of Download as the yes, whatever the setting', async () => {
    const run = settling(fakeBackend(), { download: 'never' }, { alreadyAgreed: true });
    expect((await settlePictures([web('a')], run.options)).added).toBe(1);
    expect(run.asked).toEqual([]);
  });

  it('never offers a plain http picture, which the host would refuse', async () => {
    const run = settling(fakeBackend(), { download: 'always' });
    const report = await settlePictures([web('a', 'http://site.example/a.png')], run.options);
    expect(run.downloaded).toEqual([]);
    expect(report.notDownloaded).toBe(1);
  });

  it('keeps every picture as its address when this build cannot download', async () => {
    const run = settling(fakeBackend(), { download: 'always' }, { download: undefined });
    const report = await settlePictures([web('a')], run.options);
    expect(run.asked).toEqual([]);
    expect(report).toMatchObject({ notDownloaded: 1, cannotDownload: true });
  });

  it('stores a picture that came inside the paste without asking anybody or contacting anything', async () => {
    const backend = fakeBackend();
    const run = settling(backend, { download: 'ask' });
    const report = await settlePictures([{ token: 'a', src: null, alt: 'chart', inline: new Blob([PNG], { type: 'image/png' }) }], run.options);
    expect(run.asked).toEqual([]);
    expect(run.downloaded).toEqual([]);
    expect(report.added).toBe(1);
  });

  it('stores a web page’s picture without its metadata', async () => {
    const backend = fakeBackend();
    await settlePictures([web('a')], settling(backend, { download: 'always' }).options);
    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({ metadataPolicy: 'remove', mediaType: 'image/png' });
  });

  it('keeps a picture the site would not give as its address, and counts it', async () => {
    const run = settling(fakeBackend(), { download: 'always' }, {
      download: (urls) => Promise.resolve(urls.map((url): Downloaded => ({ url, ok: false, reason: 'unreachable' }))),
    });
    const report = await settlePictures([web('a')], run.options);
    expect(run.resolved.get('a')).toBeNull();
    expect(report).toMatchObject({ added: 0, failed: 1 });
  });
});

describe('where a picture came from', () => {
  it('asks naming the page first, and keeps the page on what is stored and on what is not', async () => {
    const backend = fakeBackend();
    const sources = new Map<string, unknown>();
    const pages = new Map<string, string | null>();
    const run = settling(backend, { download: 'ask' }, {
      pageOf: () => Promise.resolve('https://news.example/story'),
      ask: (question) => {
        run.asked.push(question);
        return Promise.resolve({ download: true, remember: false });
      },
      download: (urls) =>
        Promise.resolve(
          urls.map((url): Downloaded =>
            url.endsWith('a.png') ? { url, ok: true, bytes: PNG, mediaType: 'image/png' } : { url, ok: false, reason: 'unreachable' },
          ),
        ),
      resolve: (token, stored, page) => {
        sources.set(token, stored?.source ?? null);
        pages.set(token, page);
      },
    });
    await settlePictures([web('a', 'https://bucket.example/a.png'), web('b', 'https://bucket.example/b.png')], run.options);
    expect(run.asked[0]).toMatchObject({ page: 'https://news.example/story', sites: ['bucket.example'] });
    expect(sources.get('a')).toBe('https://news.example/story');
    expect(pages.get('b')).toBe('https://news.example/story');
  });

  it('falls back to the picture’s own address as its source when no page was said', async () => {
    let source: string | null = null;
    const run = settling(fakeBackend(), { download: 'always' }, {
      resolve: (_token, stored) => {
        source = stored?.source ?? null;
      },
    });
    await settlePictures([web('a', 'https://bucket.example/a.png')], run.options);
    expect(source).toBe('https://bucket.example/a.png');
  });
});

describe('room', () => {
  it('adds what fits, keeps the rest as their addresses, and says what they would need', async () => {
    const backend = fakeBackend({ usage: { headroomBytes: 20, maxAttachmentBytes: 20 } });
    const big = new Uint8Array(40);
    big.set(PNG);
    const run = settling(backend, { download: 'always' }, {
      download: (urls) =>
        Promise.resolve(
          urls.map((url): Downloaded => ({ url, ok: true, bytes: url.endsWith('big.png') ? big : PNG, mediaType: 'image/png' })),
        ),
    });
    const report = await settlePictures([web('small'), web('big')], run.options);
    expect(report).toMatchObject({ added: 1, noRoom: 1, noRoomBytes: 40 });
    expect(run.resolved.get('small')).not.toBeNull();
    expect(run.resolved.get('big')).toBeNull();
  });

  it('takes out a picture that came inside the paste and did not fit, since it has no address to keep', async () => {
    const backend = fakeBackend({ usage: { headroomBytes: 5, maxAttachmentBytes: 5 } });
    const run = settling(backend, {});
    const report = await settlePictures([{ token: 'a', src: null, alt: null, inline: new Blob([PNG], { type: 'image/png' }) }], run.options);
    expect(run.dropped).toEqual(['a']);
    expect(report.noRoom).toBe(1);
  });
});

describe('a web page pasted into an entry', () => {
  let downloads: string[][];
  beforeEach(() => {
    downloads = [];
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      pasteSource: vi.fn(() => Promise.resolve('https://news.example/2026/oct/27/story')),
      webPictures: vi.fn(({ urls }: { urls: string[] }) => {
        downloads.push(urls);
        return Promise.resolve(urls.map((url) => ({ url, ok: true, bytes: PNG, mediaType: 'image/png' })));
      }),
    };
  });
  afterEach(() => {
    delete (globalThis as { wrenmi?: unknown }).wrenmi;
  });

  async function pasteIntoAnEntry(backend: FakeBackend, html: string): Promise<void> {
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday' });
    await openJournal(backend);
    await userEvent.click(await screen.findByText('Monday'));
    const prose = await waitFor(() => {
      const found = document.querySelector('.ProseMirror');
      if (found === null) throw new Error('no editor yet');
      return found;
    });
    fireEvent.paste(prose, {
      clipboardData: {
        files: [],
        types: ['text/html', 'text/plain'],
        getData: (type: string) => (type === 'text/html' ? html : type === 'text/plain' ? 'A bridge' : ''),
      },
    });
  }

  it('asks, downloads on yes, and puts the picture in the entry', async () => {
    const backend = fakeBackend();
    await pasteIntoAnEntry(backend, '<p>A bridge <img src="https://upload.example/bridge.jpg" alt="The bridge"></p>');

    const prompt = await screen.findByRole('dialog', { name: 'Download pictures' });
    expect(prompt.textContent).toMatch(/Download 1 picture\?/);
    expect(prompt.textContent).toMatch(/Copied from news\.example.*Downloading contacts upload\.example/s);
    expect(downloads).toEqual([]);

    await userEvent.click(within(prompt).getByRole('button', { name: 'Download' }));
    expect(await screen.findByText('1 picture added')).toBeTruthy();
    expect(downloads).toEqual([['https://upload.example/bridge.jpg']]);
    await waitFor(() => expect(document.querySelector('.web-picture')).toBeNull());

    const opened = vi.spyOn(window, 'open').mockImplementation(() => null);
    const picture = await waitFor(() => {
      const found = document.querySelector('.inline-image');
      if (found === null) throw new Error('no picture yet');
      return found;
    });
    fireEvent.contextMenu(picture);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'View original source (online)' }));
    expect(opened).toHaveBeenCalledWith('https://news.example/2026/oct/27/story', '_blank', 'noopener,noreferrer');
    opened.mockRestore();
  });

  it('keeps the address on screen when the answer is no, with a way to download it later', async () => {
    const backend = fakeBackend();
    await pasteIntoAnEntry(backend, '<p><img src="https://upload.example/bridge.jpg"></p>');
    await userEvent.click(await screen.findByRole('button', { name: "Don't download" }));

    const placeholder = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.web-picture');
      if (found === null) throw new Error('no placeholder');
      return found;
    });
    expect(placeholder.textContent).toMatch(/Picture not downloaded/);
    expect(placeholder.textContent).toMatch(/From news\.example.*Picture at upload\.example/s);
    expect(downloads).toEqual([]);

    const bridge = (globalThis as unknown as { wrenmi: { pasteSource: ReturnType<typeof vi.fn> } }).wrenmi;
    expect(bridge.pasteSource).toHaveBeenCalledTimes(1);
    await userEvent.click(within(placeholder).getByRole('button', { name: 'Download' }));
    expect(await screen.findByText('1 picture added')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: 'Download pictures' })).toBeNull();
    expect(bridge.pasteSource).toHaveBeenCalledTimes(1);
  });

  it('remembers *don’t ask again* in the vault', async () => {
    const backend = fakeBackend();
    await pasteIntoAnEntry(backend, '<p><img src="https://upload.example/bridge.jpg"></p>');
    const prompt = await screen.findByRole('dialog', { name: 'Download pictures' });
    await userEvent.click(within(prompt).getByRole('checkbox', { name: /Don't ask again/ }));
    await userEvent.click(within(prompt).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ webPictures: { download: 'always' } }));
  });

  it('says so in red when the journal has no room for them', async () => {
    const backend = fakeBackend({ usage: { headroomBytes: 4, maxAttachmentBytes: 4 } });
    await backend.request('PATCH', '/settings', { webPictures: { download: 'always' } });
    await pasteIntoAnEntry(backend, '<p><img src="https://upload.example/a.jpg"><img src="https://upload.example/b.jpg"></p>');
    const notice = await screen.findByText(/0 of 2 pictures added: not enough room/);
    expect(notice.closest('.toast')?.className).toMatch(/\bbad\b/);
    expect(document.querySelectorAll('.web-picture')).toHaveLength(2);
  });
});
