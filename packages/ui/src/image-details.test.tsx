// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';
import type { StoredAttachment } from '@wrenmi/api-contract';
import type { Editor } from '@tiptap/core';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(cleanup);

beforeAll(() => {
  URL.createObjectURL ??= () => 'blob:picture';
  URL.revokeObjectURL ??= () => undefined;
});

const PICTURE = 'a'.repeat(32);

function stored(): readonly [string, StoredAttachment] {
  return [
    PICTURE,
    {
      blobId: PICTURE,
      mediaType: 'image/jpeg',
      byteLength: 40_000,
      createdAt: 1_756_000_000_000,
      storedAs: 'as-supplied',
      metadata: 'unknown',
      name: 'IMG_2034.jpg',
      references: 1,
    },
  ];
}

function bodyWithPicture(lines: readonly string[] = ['🖼']): string {
  const doc = new Y.Doc();
  doc.getXmlFragment('body').insert(
    0,
    lines.map((line) => {
      const paragraph = new Y.XmlElement('paragraph');
      if (line === '🖼') {
        const image = new Y.XmlElement('attachmentImage');
        image.setAttribute('blobId', PICTURE);
        paragraph.insert(0, [image]);
      } else paragraph.insert(0, [new Y.XmlText(line)]);
      return paragraph;
    }),
  );
  return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
}

const editorOf = () => (document.querySelector('.editor-body .ProseMirror') as unknown as { editor: Editor }).editor;

function lines(): string[] {
  const out: string[] = [];
  editorOf().state.doc.forEach((block) => {
    let line = '';
    block.forEach((inline) => {
      line += inline.type.name === 'attachmentImage' ? '🖼' : (inline.text ?? '');
    });
    out.push(line);
  });
  return out;
}

function selectPicture(): void {
  const editor = editorOf();
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === 'attachmentImage') editor.commands.setNodeSelection(pos);
  });
}

const picture = () => document.querySelector<HTMLElement>('.editor-body .inline-image')!;

async function openEntry(backend: FakeBackend, body: readonly string[] = ['🖼']) {
  const user = userEvent.setup();
  backend.seed({ docId: 'e'.repeat(32), title: 'Monday', bodyState: bodyWithPicture(body) });
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(picture()?.querySelector('img')).not.toBeNull());
  return user;
}

async function fromEdit(user: ReturnType<typeof userEvent.setup>, item: string) {
  fireEvent.contextMenu(picture(), { clientX: 10, clientY: 10 });
  const menu = await screen.findByRole('menu', { name: 'Image' });
  await user.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
  await user.click(await screen.findByRole('menuitem', { name: item }));
  return screen.findByRole('dialog', { name: item.replace('…', '') });
}

describe("a picture's title, description and tags", () => {
  it('offers them first under Edit, apart from what changes the file', async () => {
    const user = await openEntry(fakeBackend({ storage: [stored()] }));
    fireEvent.contextMenu(picture(), { clientX: 10, clientY: 10 });
    await user.click(within(await screen.findByRole('menu', { name: 'Image' })).getByRole('menuitem', { name: 'Edit' }));
    const edit = await screen.findByRole('menu', { name: 'Edit' });
    expect([...edit.children].map((el) => (el.tagName === 'HR' ? '—' : el.textContent))).toEqual(['Title and description…', 'Tags…', '—', 'Replace…']);
  });

  it('names the picture with its title, everywhere, and shows title and description on hover', async () => {
    const backend = fakeBackend({ storage: [stored()] });
    const user = await openEntry(backend);
    expect(within(picture()).getByRole('tooltip').textContent).toBe('IMG_2034.jpg');

    const about = await fromEdit(user, 'Title and description…');
    const field = within(about).getByRole('textbox', { name: 'Title (optional)' });
    await user.clear(field);
    await user.type(field, 'Harbour at dawn');
    await user.type(within(about).getByRole('textbox', { name: 'Description (optional)' }), 'The boats going out');
    await user.click(within(about).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/attachments/${PICTURE}/name`)).toEqual({ name: 'Harbour at dawn' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/attachments/${PICTURE}/details`)).toEqual({ description: 'The boats going out' }));
    await waitFor(() => expect(picture().querySelector('img')?.getAttribute('alt')).toBe('Harbour at dawn'));
    await waitFor(() => expect(within(picture()).getByRole('tooltip').textContent).toBe('Harbour at dawnThe boats going out'));
  });

  it('leaves alone what was not changed: a description alone does not rename the picture', async () => {
    const backend = fakeBackend({ storage: [stored()] });
    const user = await openEntry(backend);
    const about = await fromEdit(user, 'Title and description…');
    await user.type(within(about).getByRole('textbox', { name: 'Description (optional)' }), 'Boats');
    await user.click(within(about).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/attachments/${PICTURE}/details`)).toEqual({ description: 'Boats' }));
    expect(backend.calls.some((c) => c.path === `/attachments/${PICTURE}/name`)).toBe(false);
  });

  it('keeps tags of the file', async () => {
    const backend = fakeBackend({ storage: [stored()] });
    const user = await openEntry(backend);
    const tags = await fromEdit(user, 'Tags…');
    await user.type(within(tags).getByRole('textbox'), 'harbour{Enter}');
    await user.click(within(tags).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/attachments/${PICTURE}/details`)).toEqual({ tags: ['harbour'] }));
  });
});

describe('a picture dragged within the writing', () => {
  it('is moved, not added again from the file the browser puts on the drag', async () => {
    const backend = fakeBackend({ storage: [stored()] });
    await openEntry(backend);
    const { view } = editorOf();
    const drop = () => {
      const event = new Event('drop') as DragEvent;
      Object.defineProperty(event, 'dataTransfer', { value: { files: [new File([new Uint8Array(8)], 'image.jpg', { type: 'image/jpeg' })] } });
      return view.someProp('handleDrop', (handle) => handle(view, event, view.state.doc.slice(0, 0), true)) === true;
    };
    const uploads = () => backend.calls.filter((c) => c.method === 'POST' && c.path === '/attachments').length;

    view.dragging = { slice: view.state.doc.slice(0, view.state.doc.content.size), move: true };
    expect(drop()).toBe(false);
    view.dragging = null;
    expect(uploads()).toBe(0);

    expect(drop()).toBe(true);
  });
});

describe('a picture moved', () => {
  it('goes a line at a time with Alt+arrows, on a line of its own, leaving no empty line', async () => {
    await openEntry(fakeBackend({ storage: [stored()] }), ['One.', 'Two.', '🖼']);
    const press = (key: string) => fireEvent.keyDown(editorOf().view.dom, { key, altKey: true });
    selectPicture();
    press('ArrowUp');
    expect(lines()).toEqual(['One.', '🖼', 'Two.']);
    press('ArrowUp');
    expect(lines()).toEqual(['🖼', 'One.', 'Two.']);
    press('ArrowUp');
    expect(lines()).toEqual(['🖼', 'One.', 'Two.']);
    press('ArrowDown');
    expect(lines()).toEqual(['One.', '🖼', 'Two.']);
    expect(editorOf().state.selection.from).toBe(7);
  });

  it('comes out of a line it shares onto its own', async () => {
    await openEntry(fakeBackend({ storage: [stored()] }), ['One.', '🖼']);
    const editor = editorOf();
    editor.chain().setTextSelection(4).insertContent({ type: 'attachmentImage', attrs: { blobId: PICTURE } }).run();
    editor.commands.setNodeSelection(4);
    expect(lines()).toEqual(['One🖼.', '🖼']);
    fireEvent.keyDown(editor.view.dom, { key: 'ArrowUp', altKey: true });
    expect(lines()).toEqual(['🖼', 'One.', '🖼']);
  });

  it('is taken out of the entry from its menu, with its line', async () => {
    const user = await openEntry(fakeBackend({ storage: [stored()] }), ['One.', '🖼', 'Two.']);
    fireEvent.contextMenu(picture(), { clientX: 10, clientY: 10 });
    await user.click(within(await screen.findByRole('menu', { name: 'Image' })).getByRole('menuitem', { name: 'Remove from entry' }));
    expect(lines()).toEqual(['One.', 'Two.']);
  });
});

describe('a picture on the page', () => {
  it('is sized from Size on page, the one in force ticked, without touching the file', async () => {
    const backend = fakeBackend({ storage: [stored()] });
    const user = await openEntry(backend);
    const img = picture().querySelector('img')!;
    Object.defineProperty(img, 'naturalWidth', { value: 2000 });
    Object.defineProperty(img.closest('.ProseMirror')!, 'clientWidth', { value: 800 });
    fireEvent.contextMenu(picture(), { clientX: 10, clientY: 10 });
    await user.click(within(await screen.findByRole('menu', { name: 'Image' })).getByRole('menuitem', { name: 'Size on page' }));
    const sizes = await screen.findByRole('menu', { name: 'Size on page' });
    expect(within(sizes).getByRole('menuitemradio', { name: 'Full size' }).getAttribute('aria-checked')).toBe('true');
    await user.click(within(sizes).getByRole('menuitemradio', { name: 'Medium' }));
    await waitFor(() => expect(picture().querySelector('img')?.style.width).toBe('480px'));
    expect(backend.calls.filter((c) => c.method !== 'GET' && c.path.startsWith('/attachments'))).toEqual([]);
  });

  it('opens on its own at a click, never past its own size, and closes on Escape', async () => {
    const backend = fakeBackend({ storage: [stored()] });
    const user = await openEntry(backend);
    await user.click(picture().querySelector('img')!);
    const viewer = await screen.findByRole('dialog', { name: 'IMG_2034.jpg' });
    expect(within(viewer).getByRole('img').getAttribute('src')).toBe(picture().querySelector('img')?.getAttribute('src'));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
