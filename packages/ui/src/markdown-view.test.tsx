// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';

import { App } from './App.js';
import { DIALECT_EXTENSIONS } from './dialect-nodes.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { looksLikeMarkdown, pasteContent } from './markdown-paste.js';
import { openSettings } from './test-nav.js';

// An editor left open can fire a timer after the test environment is gone.
const made: Editor[] = [];
afterEach(() => {
  cleanup();
  for (const ed of made.splice(0)) ed.destroy();
});

function editor(): Editor {
  const ed = new Editor({ extensions: [StarterKit.configure({ undoRedo: false }), ...DIALECT_EXTENSIONS] });
  made.push(ed);
  return ed;
}

function type(ed: Editor, text: string): void {
  for (const ch of text) {
    const { from, to } = ed.state.selection;
    const handled = ed.view.someProp('handleTextInput', (f) => f(ed.view, from, to, ch, () => ed.state.tr.insertText(ch, from, to)));
    if (handled !== true) ed.view.dispatch(ed.state.tr.insertText(ch, from, to));
  }
}

const json = (ed: Editor) => ed.getJSON().content;

describe('Markdown typed in the normal view formats as it is typed', () => {
  it('**bold**, *italic*, ~~struck~~ and ==highlighted==', () => {
    const ed = editor();
    type(ed, 'a **b** *c* ~~d~~ ==e== ');
    const runs = (json(ed)?.[0]?.content ?? []) as { text?: string; marks?: { type: string }[] }[];
    const marks = runs.flatMap((n) => (n.marks ?? []).map((m) => `${m.type}:${n.text ?? ''}`));
    expect(marks).toEqual(['bold:b', 'italic:c', 'strike:d', 'highlight:e']);
  });

  it('# , > and 1. at the start of a line', () => {
    for (const [typed, node] of [['# ', 'heading'], ['> ', 'blockquote'], ['1. ', 'orderedList'], ['- ', 'bulletList']] as const) {
      const ed = editor();
      type(ed, `${typed}x`);
      expect(json(ed)?.[0]?.type, typed).toBe(node);
    }
  });

  it('- [ ] and - [x] start a task, not a task inside a bullet', () => {
    for (const [typed, checked] of [['- [ ] ', false], ['- [x] ', true]] as const) {
      const ed = editor();
      type(ed, `${typed}buy milk`);
      expect(json(ed)?.[0]).toMatchObject({
        type: 'taskList',
        content: [{ type: 'taskItem', attrs: { checked }, content: [{ type: 'paragraph', content: [{ text: 'buy milk' }] }] }],
      });
    }
  });

  it('[[Name]] becomes a wiki link held by name', () => {
    const ed = editor();
    type(ed, 'see [[Lisbon#Day 3|the third day]]');
    expect(json(ed)?.[0]?.content).toContainEqual({
      type: 'wikiLink',
      attrs: { target: 'Lisbon', heading: 'Day 3', label: 'the third day' },
    });
  });

  it('leaves alone somebody who types none of it', () => {
    const ed = editor();
    type(ed, 'Two plus two = four, and 3 * 4 = 12.');
    expect(json(ed)).toEqual([{ type: 'paragraph', content: [{ type: 'text', text: 'Two plus two = four, and 3 * 4 = 12.' }] }]);
  });
});

describe('a paste of Markdown', () => {
  it('is recognised by its Markdown, and words are not', () => {
    for (const md of ['# Title', '- one\n- two', '1. first', '> quoted', '```\ncode\n```', '| a | b |', 'some **bold** words', '[a link](https://x.example)', '[[Page]]', '==marked==']) {
      expect(looksLikeMarkdown(md), md).toBe(true);
    }
    for (const words of ['Just a sentence.', 'Prices rose 3% - again.', '2 * 3 = 6', 'email me at a@b.example']) {
      expect(looksLikeMarkdown(words), words).toBe(false);
    }
  });

  it('goes in as the editor’s own nodes, a single paragraph as its words', () => {
    expect(pasteContent([{ type: 'paragraph', content: [{ type: 'text', text: 'b', marks: [{ type: 'bold' }] }] }])).toEqual([
      { type: 'text', text: 'b', marks: [{ type: 'bold' }] },
    ]);
    expect(
      pasteContent([
        { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'T' }] },
        { type: 'codeBlock', attrs: { language: 'js' }, text: 'x()' },
        { type: 'keptAsWritten', attrs: { reason: 'html' }, text: '<div>' },
      ]),
    ).toEqual([
      { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'T' }] },
      { type: 'codeBlock', attrs: { language: 'js' }, content: [{ type: 'text', text: 'x()' }] },
      { type: 'keptAsWritten', attrs: { reason: 'html' }, content: [{ type: 'text', text: '<div>' }] },
    ]);
  });

  it('builds a document the editor accepts', () => {
    const ed = editor();
    ed.commands.insertContent(
      pasteContent([
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'done' }] }] }] },
        { type: 'keptAsWritten', attrs: { reason: 'html' }, text: '<script>x</script>' },
      ]),
    );
    expect(json(ed)?.map((n) => n.type)).toEqual(expect.arrayContaining(['taskList', 'keptAsWritten']));
    expect(ed.view.dom.querySelector('script')).toBeNull();
  });
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyStateOf(...paragraphs: string[]): string {
  const doc = new Y.Doc();
  for (const text of paragraphs) {
    const paragraph = new Y.XmlElement('paragraph');
    paragraph.insert(0, [new Y.XmlText(text)]);
    doc.getXmlFragment('body').push([paragraph]);
  }
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const MONDAY = 'a'.repeat(32);

async function openMonday(backend: FakeBackend) {
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Monday'));
  return user;
}

const markdownSurface = () => document.querySelector('.markdown-body')?.shadowRoot?.querySelector('.cm-content') ?? null;

describe('Aa and M↓', () => {
  it('shows the entry as Markdown and back, and writes nothing when nothing was edited', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained', 'all day') });
    const user = await openMonday(backend);

    expect(screen.getByRole('button', { name: 'Formatted' }).getAttribute('aria-pressed')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'As written' }));
    await waitFor(() => expect(markdownSurface()?.textContent).toContain('it rained'));
    expect(screen.getByRole('button', { name: 'As written' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('textbox', { name: 'Entry text' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Formatted' }));
    await screen.findByRole('textbox', { name: 'Entry text' });
    expect(backend.countOf('PUT', `/entries/${MONDAY}/markdown`)).toBe(0);
    expect(backend.countOf('PATCH', `/entries/${MONDAY}`)).toBe(0);
  });

  it('writes what is typed first, so the Markdown view opens on it', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained') });
    const user = await openMonday(backend);

    const body = within(document.querySelector<HTMLElement>('.editor-body') ?? document.body);
    await user.click(body.getByText('it rained'));
    await user.keyboard(' all day');
    await user.click(screen.getByRole('button', { name: 'As written' }));
    await waitFor(() => expect(markdownSurface()?.textContent).toContain(' all day'));
    expect(markdownSurface()?.textContent).toContain('it rained');
    expect(backend.countOf('PATCH', `/entries/${MONDAY}`)).toBe(1);
  });

  it('opens in the Markdown view when that is the journal’s Writing view', async () => {
    const backend = fakeBackend({ writing: { view: 'markdown' } });
    backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained') });
    await openMonday(backend);
    await waitFor(() => expect(markdownSurface()?.textContent).toContain('it rained'));
    expect(screen.queryByRole('textbox', { name: 'Entry text' })).toBeNull();
  });
});

describe('Writing view, on Settings › General', () => {
  it('is saved in the journal', async () => {
    const backend = fakeBackend();
    const user = userEvent.setup();
    await openSettings(backend, 'Writing');
    await user.click(await screen.findByRole('radio', { name: /^Markdown/ }));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toMatchObject({ writing: { view: 'markdown' } }));
  });
});
