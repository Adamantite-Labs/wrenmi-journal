// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { Editor } from '@tiptap/core';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';

afterEach(cleanup);

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyStateOf(text: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const MONDAY = 'a'.repeat(32);
const underlined = (): string[] => [...document.querySelectorAll('.editor .ProseMirror .misspelled')].map((e) => e.textContent ?? '');

async function journal(options: { spellcheck?: boolean } = {}): Promise<{ backend: FakeBackend; user: ReturnType<typeof userEvent.setup> }> {
  const backend = fakeBackend({ writing: { spellcheck: options.spellcheck ?? true } });
  backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('I recieved a letter from Ottoline today.') });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(screen.getByRole('textbox', { name: 'Title' })).toHaveProperty('value', 'Monday'));
  return { backend, user };
}

describe('spellcheck', () => {
  it('underlines what is misspelled, and nothing about it reaches the entry', async () => {
    const { backend } = await journal();
    await waitFor(() => expect(underlined()).toEqual(['recieved', 'Ottoline']), { timeout: 5_000 });
    expect(backend.countOf('PATCH', `/entries/${MONDAY}`)).toBe(0);
  });

  it('offers corrections on the right-click, and one replaces the word', async () => {
    const { user } = await journal();
    await waitFor(() => expect(underlined()).toContain('recieved'), { timeout: 5_000 });
    const word = document.querySelector<HTMLElement>('.editor .ProseMirror .misspelled')!;
    fireEvent.contextMenu(word);
    const menu = await screen.findByRole('menu', { name: 'Writing' });
    await user.click(within(menu).getByRole('menuitem', { name: 'received' }));
    await waitFor(() => expect(document.querySelector('.editor .ProseMirror')?.textContent).toContain('I received a letter'));
  });

  it('keeps a selected misspelled word selected on the right-click, so it can be styled too', async () => {
    const { user } = await journal();
    await waitFor(() => expect(underlined()).toContain('recieved'), { timeout: 5_000 });
    const word = document.querySelector<HTMLElement>('.editor .ProseMirror .misspelled')!;
    const editor = (document.querySelector('.editor-body .ProseMirror') as unknown as { editor: Editor }).editor;
    const text = editor.state.doc.textContent;
    let from = 0;
    editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text?.includes('recieved') === true) from = pos + node.text.indexOf('recieved');
    });
    expect(text).toContain('recieved');
    editor.commands.setTextSelection({ from, to: from + 'recieved'.length });
    fireEvent.contextMenu(word);
    const menu = await screen.findByRole('menu', { name: 'Writing' });
    expect(editor.state.selection.empty).toBe(false);
    expect(within(menu).getByRole('menuitem', { name: 'received' })).toBeTruthy();
    await user.click(within(menu).getByRole('menuitemcheckbox', { name: /^Bold/ }));
    await waitFor(() => expect(document.querySelector('.editor .ProseMirror strong')?.textContent).toBe('recieved'));
  });

  it('adds a word to this journal’s own list, and the underline goes', async () => {
    const { backend, user } = await journal();
    await waitFor(() => expect(underlined()).toContain('Ottoline'), { timeout: 5_000 });
    const name = [...document.querySelectorAll<HTMLElement>('.editor .ProseMirror .misspelled')].find((e) => e.textContent === 'Ottoline')!;
    fireEvent.contextMenu(name);
    const menu = await screen.findByRole('menu', { name: 'Writing' });
    await user.click(within(menu).getByRole('menuitem', { name: 'Add “Ottoline” to dictionary' }));
    await waitFor(() => expect(underlined()).toEqual(['recieved']));
    expect(backend.bodyOf('PATCH', '/spelling')).toEqual({ add: ['Ottoline'] });
  });

  it('draws nothing when it is turned off', async () => {
    await journal({ spellcheck: false });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(underlined()).toEqual([]);
  });

  it('is turned off, given a language, and its added words removed in Settings', async () => {
    const backend = fakeBackend({ writing: { spellcheck: true } });
    await backend.request('PATCH', '/spelling', { add: ['Ottoline'] });
    const user = userEvent.setup();
    await openSettings(backend);
    const card = screen.getByRole('switch', { name: /Check spelling/ }).closest('article')!;
    expect(await within(card).findByText('ottoline')).toBeTruthy();
    await user.click(within(card).getByRole('button', { name: 'Remove ottoline' }));
    await waitFor(() => expect(within(card).getByText(/None yet/)).toBeTruthy());

    await user.selectOptions(within(card).getByRole('combobox', { name: 'Language' }), 'en-US');
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ writing: { spellingLanguage: 'en-US' } }));
    await user.click(within(card).getByRole('switch', { name: /Check spelling/ }));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ writing: { spellcheck: false } }));
  });
});
