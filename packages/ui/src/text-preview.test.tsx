// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { FilePreview } from './FilePreview.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

let saved: unknown[];
let copied: string[];
const originalExec = document.execCommand;

beforeEach(() => {
  saved = [];
  copied = [];
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    saveAttachment: (request: unknown) => {
      saved.push(request);
      return Promise.resolve({ outcome: 'written', files: 1, bytes: 10 });
    },
  };
  document.execCommand = vi.fn((command: string) => {
    if (command !== 'copy') return false;
    const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', { value: { setData: (_: string, text: string) => copied.push(text) } });
    document.dispatchEvent(event);
    return true;
  });
});
afterEach(() => {
  cleanup();
  document.execCommand = originalExec;
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

async function store(backend: FakeBackend, mediaType: string, bytes: Uint8Array): Promise<string> {
  const reply = await backend.request('POST', '/attachments', { mediaType, data: toBase64(bytes) });
  return (reply.body as { blobId: string }).blobId;
}

function bodyWith(files: readonly { blobId: string; name: string }[]): string {
  const doc = new Y.Doc();
  const lines = files.map(({ blobId, name }) => {
    const node = new Y.XmlElement('attachmentFile');
    node.setAttribute('blobId', blobId);
    node.setAttribute('name', name);
    const line = new Y.XmlElement('paragraph');
    line.insert(0, [node]);
    return line;
  });
  doc.getXmlFragment('body').insert(0, lines);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

async function entryWith(mediaType: string, name: string, bytes: Uint8Array) {
  const backend = fakeBackend();
  const blobId = await store(backend, mediaType, bytes);
  backend.seed({ docId: 'a'.repeat(32), title: 'Notes', bodyState: bodyWith([{ blobId, name }]) });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await screen.findByRole('button', { name: 'Add New Journal Entry' });
  await user.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByText('Notes'));
  await screen.findByRole('group', { name: `File: ${name}` });
  return { user, backend, blobId };
}

async function preview(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('button', { name: `Preview ${name}` }));
  return screen.findByRole('dialog', { name: `Preview: ${name}` });
}

describe('a text file’s preview', () => {
  it('is offered on the card, by name, eye and menu, and shows the words', async () => {
    const { user, backend, blobId } = await entryWith('text/markdown', 'Plan.md', utf8('# Plan\r\n\r\nBuy *bread*.'));
    expect(backend.calls.filter((c) => c.method === 'GET' && c.path === `/attachments/${blobId}`)).toEqual([]);
    await user.click(screen.getByRole('button', { name: 'More for Plan.md' }));
    expect(await screen.findByRole('menuitem', { name: 'Preview' })).toBeTruthy();
    await user.keyboard('{Escape}');
    const panel = await preview(user, 'Plan.md');
    const text = await within(panel).findByLabelText('Text of Plan.md');
    expect(text.textContent).toBe('# Plan\n\nBuy *bread*.');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Preview: Plan.md' })).toBeNull());
  });

  it('shows a web page and an SVG as their source, never drawn', async () => {
    const page = '<p>hi</p><script>window.ran = true</script><img src="https://example.com/x.png">';
    const { user } = await entryWith('text/html', 'Page.html', utf8(page));
    const panel = await preview(user, 'Page.html');
    const text = await within(panel).findByLabelText('Text of Page.html');
    expect(text.textContent).toBe(page);
    expect(panel.querySelector('script, img, p:not(.hint)')).toBeNull();
    expect((window as { ran?: boolean }).ran).toBeUndefined();
  });

  it('refuses a binary file under a text name, and says why', async () => {
    const { user } = await entryWith('text/plain', 'Photo.txt', Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 13]));
    const panel = await preview(user, 'Photo.txt');
    expect(await within(panel).findByText(/This file is not text, so it is not shown/)).toBeTruthy();
    expect(within(panel).queryByRole('button', { name: 'Copy all' })).toBeNull();
  });

  it('shows the first megabyte of a long file, and says so', async () => {
    const big = new Uint8Array(1024 * 1024 + 4096).fill(0x61);
    const { user } = await entryWith('text/plain', 'Huge.log', big);
    const panel = await preview(user, 'Huge.log');
    await within(panel).findByLabelText('Text of Huge.log');
    expect(panel.querySelector('.text-preview-cut')?.textContent).toMatch(/^Showing the first 1\.0 MB of .+\. Download it to read the rest\.$/);
    expect(within(panel).getByLabelText('Text of Huge.log').textContent?.length).toBe(1024 * 1024);
  });

  it('copies all of it, and finds in it with Ctrl+F', async () => {
    const { user } = await entryWith('text/plain', 'Diary.txt', utf8('Rain. More rain.\nSun, at last; no RAIN.'));
    const panel = await preview(user, 'Diary.txt');
    await within(panel).findByLabelText('Text of Diary.txt');
    await user.click(within(panel).getByRole('button', { name: 'Copy all' }));
    expect(copied).toEqual(['Rain. More rain.\nSun, at last; no RAIN.']);
    expect(within(panel).getByRole('status').textContent).toBe('Copied.');

    await user.keyboard('{Control>}f{/Control}');
    const field = await within(panel).findByRole('searchbox', { name: 'Find in file' });
    await user.type(field, 'rain');
    expect(within(panel).getByText('1 of 3')).toBeTruthy();
    await user.keyboard('{Enter}');
    expect(within(panel).getByText('2 of 3')).toBeTruthy();
    expect(panel.querySelectorAll('mark')).toHaveLength(3);
    expect(panel.querySelector('mark.current')?.textContent).toBe('rain');
    await user.keyboard('{Escape}');
    expect(within(panel).queryByRole('searchbox')).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Preview: Diary.txt' })).toBeTruthy();
  });

  it('downloads, named by its kind, only after the not-encrypted question', async () => {
    const { user, blobId } = await entryWith('text/plain', 'Diary.txt', utf8('words'));
    const panel = await preview(user, 'Diary.txt');
    await user.click(await within(panel).findByRole('button', { name: 'Download text file…' }));
    await screen.findByRole('dialog', { name: 'Download without encryption' });
    expect(saved).toEqual([]);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Download without encryption' })).toBeNull());
    expect(screen.getByRole('dialog', { name: 'Preview: Diary.txt' })).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Download text file…' }));
    await user.click(await screen.findByRole('button', { name: 'Download' }));
    await waitFor(() => expect(saved).toEqual([{ blobId, name: 'Diary.txt' }]));
  });

  it('pretty-prints JSON, and shows it as written on request', async () => {
    const { user } = await entryWith('application/json', 'Data.json', utf8('{"n":12345678901234567890,"a":[1]}'));
    const panel = await preview(user, 'Data.json');
    const text = await within(panel).findByLabelText('Text of Data.json');
    expect(text.textContent).toBe('{\n  "n": 12345678901234567890,\n  "a": [\n    1\n  ]\n}');
    await user.click(within(panel).getByRole('button', { name: 'As written' }));
    expect(within(panel).getByLabelText('Text of Data.json').textContent).toBe('{"n":12345678901234567890,"a":[1]}');
  });

  it('shows the invisible characters that would make a line read otherwise, and keeps them in a copy', async () => {
    const { user } = await entryWith('text/plain', 'Odd.txt', utf8('pay ‮olleh‬ now'));
    const panel = await preview(user, 'Odd.txt');
    await within(panel).findByLabelText('Text of Odd.txt');
    const marks = [...panel.querySelectorAll('.text-mark')].map((m) => m.getAttribute('data-mark'));
    expect(marks).toEqual(['U+202E', 'U+202C']);
    await user.click(within(panel).getByRole('button', { name: 'Copy all' }));
    expect(copied).toEqual(['pay ‮olleh‬ now']);
  });

  it('is offered for a file whose type says nothing, by its name', async () => {
    const { user } = await entryWith('application/octet-stream', 'config.yaml', utf8('a: 1'));
    const panel = await preview(user, 'config.yaml');
    expect((await within(panel).findByLabelText('Text of config.yaml')).textContent).toBe('a: 1');
  });

  it('offers no download where nothing answers one: from Settings, or a link', async () => {
    const backend = fakeBackend();
    const blobId = await store(backend, 'text/plain', utf8('words'));
    render(<FilePreview file={{ blobId, name: 'Diary.txt', mediaType: 'text/plain' }} transport={backend} onClose={() => undefined} />);
    const panel = await screen.findByRole('dialog', { name: 'Preview: Diary.txt' });
    await within(panel).findByLabelText('Text of Diary.txt');
    expect(within(panel).queryByRole('button', { name: /^Download / })).toBeNull();
  });

  it('shows Markdown as written first, then formatted by the vault, front matter apart, and found in as written', async () => {
    const { user, backend } = await entryWith('text/markdown', 'Plan.md', utf8('---\ntitle: Plan\n---\n\nBuy bread.\n\nThen milk.'));
    const panel = await preview(user, 'Plan.md');
    expect((await within(panel).findByLabelText('Text of Plan.md')).textContent).toBe('---\ntitle: Plan\n---\n\nBuy bread.\n\nThen milk.');
    expect(within(panel).getByRole('button', { name: 'As written' }).getAttribute('aria-pressed')).toBe('true');
    expect(backend.countOf('POST', '/markdown/document')).toBe(0);

    await user.click(within(panel).getByRole('button', { name: 'Formatted' }));
    const view = await within(panel).findByLabelText('Formatted Plan.md');
    expect(view.querySelector('.md-front-matter')?.textContent).toBe('title: Plan');
    expect([...view.querySelectorAll('p')].map((p) => p.textContent)).toEqual(['Buy bread.', 'Then milk.']);
    await user.click(within(panel).getByRole('button', { name: 'Find' }));
    await within(panel).findByRole('searchbox', { name: 'Find in file' });
    expect(within(panel).getByLabelText('Text of Plan.md')).toBeTruthy();
    expect(within(panel).getByRole('button', { name: 'Find' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(within(panel).getByRole('button', { name: 'Find' }));
    expect(within(panel).queryByRole('searchbox', { name: 'Find in file' })).toBeNull();
    expect(within(panel).getByRole('button', { name: 'Find' }).getAttribute('aria-pressed')).toBe('false');
    await user.click(within(panel).getByRole('button', { name: 'Find' }));
    await user.keyboard('{Escape}');
    expect(within(panel).queryByRole('searchbox', { name: 'Find in file' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Preview: Plan.md' })).toBe(panel);
    await user.click(within(panel).getByRole('button', { name: 'Formatted' }));
    await user.keyboard('{Control>}f{/Control}');
    await within(panel).findByRole('searchbox', { name: 'Find in file' });
    expect(within(panel).getByLabelText('Text of Plan.md')).toBeTruthy();
    await user.click(within(panel).getByRole('button', { name: 'Formatted' }));
    await within(panel).findByLabelText('Formatted Plan.md');
    expect(backend.countOf('POST', '/markdown/document')).toBe(1);
  });

  it('shows a long Markdown file only as written, and says why', async () => {
    const { user } = await entryWith('text/markdown', 'Long.md', new Uint8Array(300 * 1024).fill(0x61));
    const panel = await preview(user, 'Long.md');
    await within(panel).findByLabelText('Text of Long.md');
    const formatted = within(panel).getByRole('button', { name: 'Formatted' });
    expect(formatted).toHaveProperty('disabled', true);
    expect(formatted.getAttribute('title')).toBe('Shown formatted up to 256 KB');
  });

  it('makes an entry from a Markdown file beside the open one, its front matter kept, and opens it', async () => {
    const { user, backend } = await entryWith('text/markdown', 'notes.md', utf8('---\ntitle: "Shopping list"\n---\n\nBuy bread.'));
    const panel = await preview(user, 'notes.md');
    await within(panel).findByLabelText('Text of notes.md');
    await user.click(within(panel).getByRole('button', { name: 'Make an entry…' }));
    const where = await screen.findByRole('dialog', { name: 'New entry from a file' });
    expect(within(where).getByText('notes.md')).toBeTruthy();
    expect((within(where).getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Shopping list');
    expect(within(where).getByRole('button', { name: /^Create entry in / })).toBeTruthy();
    expect(within(where).queryByRole('option', { name: 'Top level' })).toBeNull();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'New entry from a file' })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'Preview: notes.md' })).toBe(panel);
    await user.click(within(panel).getByRole('button', { name: 'Make an entry…' }));
    const again = await screen.findByRole('dialog', { name: 'New entry from a file' });
    const title = within(again).getByRole('textbox', { name: 'Title' });
    await user.clear(title);
    await user.type(title, 'Groceries');
    expect(within(within(again).getByRole('region', { name: 'It will be in' })).getByText('Groceries')).toBeTruthy();
    await user.click(within(again).getByRole('button', { name: /^Create entry in / }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Preview: notes.md' })).toBeNull());
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe('Groceries'));
    const put = backend.calls.find((c) => c.method === 'PUT' && c.path.endsWith('/markdown'));
    expect((put?.body as { markdown: string }).markdown).toBe('```yaml\ntitle: "Shopping list"\n```\n\nBuy bread.');
    const made = backend.calls.find((c) => c.method === 'POST' && c.path === '/entries');
    expect((made?.body as { title: string }).title).toBe('Groceries');
  });

  it('offers no entry from a file that is not Markdown, or is cut', async () => {
    const { user } = await entryWith('text/plain', 'Diary.txt', utf8('words'));
    const panel = await preview(user, 'Diary.txt');
    await within(panel).findByLabelText('Text of Diary.txt');
    expect(within(panel).queryByRole('button', { name: 'Make an entry…' })).toBeNull();
  });
});
