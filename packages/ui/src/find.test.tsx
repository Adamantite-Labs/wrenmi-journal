// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { getSchema } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import * as Y from 'yjs';

import { findMatches } from './find.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openJournal } from './test-nav.js';

afterEach(cleanup);

const schema = getSchema([StarterKit]);
const docOf = (...paragraphs: string[][]) =>
  schema.nodeFromJSON({
    type: 'doc',
    content: paragraphs.map((runs) => ({
      type: 'paragraph',
      content: runs.map((run) =>
        run.startsWith('[') ? { type: 'text', text: run.slice(1, -1), marks: [{ type: 'bold' }] } : { type: 'text', text: run },
      ),
    })),
  });
const found = (doc: ReturnType<typeof docOf>, query: string, mode: 'anywhere' | 'words') =>
  findMatches(doc, query, mode).map((m) => doc.textBetween(m.from, m.to));

describe('the matcher', () => {
  const doc = docOf(['The airplane, then airplanes over the Café.'], ['An air', '[plane]', ' too.']);

  it('finds what is typed anywhere, ignoring capitals and accents, for the find bar', () => {
    expect(found(doc, 'AIRPLANE', 'anywhere')).toEqual(['airplane', 'airplane', 'airplane']);
    expect(found(doc, 'cafe', 'anywhere')).toEqual(['Café']);
    expect(found(doc, '', 'anywhere')).toEqual([]);
  });

  it('matches as the index does for a jump: whole words, a star a prefix, quotes a phrase', () => {
    expect(found(doc, 'airplane', 'words')).toEqual(['airplane', 'airplane']);
    expect(found(doc, 'airplane*', 'words')).toEqual(['airplane', 'airplanes', 'airplane']);
    expect(found(doc, '"then airplanes"', 'words')).toEqual(['then airplanes']);
    expect(found(doc, 'cafe', 'words')).toEqual(['Café']);
    expect(found(doc, 'plane', 'words')).toEqual([]);
  });
});

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
function bodyWith(...lines: string[]): string {
  const doc = new Y.Doc();
  doc.getXmlFragment('body').insert(
    0,
    lines.map((text) => {
      const paragraph = new Y.XmlElement('paragraph');
      paragraph.insert(0, [new Y.XmlText(text)]);
      return paragraph;
    }),
  );
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const id = (n: number) => n.toString(16).padStart(32, 'a');
const writing = () => document.querySelector<HTMLElement>('.editor-body .ProseMirror')!;
const bar = () => screen.queryByRole('search', { name: 'Find in this entry' });

async function withEntry(): Promise<FakeBackend> {
  const backend = fakeBackend();
  backend.seed({ docId: id(1), title: 'Flight', bodyState: bodyWith('The airplane was late.', 'Another airplane, later.') });
  backend.seed({ docId: id(2), title: 'Other', bodyState: bodyWith('Nothing here.') });
  await openJournal(backend);
  await userEvent.click(await screen.findByText('Flight'));
  await waitFor(() => expect(writing().textContent).toContain('airplane'));
  return backend;
}

describe('find in this entry', () => {
  it('opens from the key with the entry focused, counts, steps, and closes on Escape', async () => {
    const backend = await withEntry();
    const saved = backend.countOf('PATCH', `/entries/${id(1)}`) + backend.countOf('PUT', `/entries/${id(1)}/markdown`);
    writing().focus();
    await userEvent.keyboard('{Control>}f{/Control}');

    const find = await screen.findByRole('search', { name: 'Find in this entry' });
    expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
    await userEvent.type(within(find).getByRole('searchbox'), 'airplane');
    expect(within(find).getByRole('status').textContent).toBe('1 of 2');
    expect(document.querySelectorAll('.editor-body .find-hit')).toHaveLength(2);
    await userEvent.keyboard('{Enter}');
    expect(within(find).getByRole('status').textContent).toBe('2 of 2');
    await userEvent.keyboard('{Shift>}{Enter}{/Shift}');
    expect(within(find).getByRole('status').textContent).toBe('1 of 2');

    await userEvent.keyboard('{Escape}');
    expect(bar()).toBeNull();
    expect(document.querySelectorAll('.editor-body .find-hit')).toHaveLength(0);
    expect(
      backend.countOf('PATCH', `/entries/${id(1)}`) + backend.countOf('PUT', `/entries/${id(1)}/markdown`),
    ).toBe(saved);
  });

  it('opens from the toolbar’s magnifier too, and closes from it again', async () => {
    await withEntry();
    const button = screen.getByRole('button', { name: 'Find in this entry' });
    await userEvent.click(button);
    expect(bar()).not.toBeNull();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    await userEvent.click(button);
    expect(bar()).toBeNull();
    expect(button.getAttribute('aria-pressed')).toBe('false');
  });

  it('is off in an entry with no words, from the button and the key, until something is written', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: id(3), title: 'Blank', bodyState: bodyWith('') });
    await openJournal(backend);
    await userEvent.click(await screen.findByText('Blank'));
    const button = await screen.findByRole('button', { name: 'Find in this entry' });
    expect((button as HTMLButtonElement).disabled).toBe(true);

    writing().focus();
    await userEvent.keyboard('{Control>}f{/Control}');
    expect(bar()).toBeNull();

    await userEvent.type(writing(), 'Milk');
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await userEvent.click(button);
    expect(bar()).not.toBeNull();
  });

  it('opens the search window instead when focus is outside the entry, and carries the bar’s words there', async () => {
    await withEntry();
    screen.getByRole('button', { name: 'Search' }).focus();
    await userEvent.keyboard('{Control>}f{/Control}');
    expect(await screen.findByRole('dialog', { name: 'Search' })).toBeTruthy();
    expect(bar()).toBeNull();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull());

    writing().focus();
    await userEvent.keyboard('{Control>}f{/Control}');
    await userEvent.type(within((await screen.findByRole('search', { name: 'Find in this entry' }))).getByRole('searchbox'), 'late');
    await userEvent.keyboard('{Control>}f{/Control}');
    const search = await screen.findByRole('dialog', { name: 'Search' });
    expect((within(search).getByRole('combobox', { name: 'Search' }) as HTMLInputElement).value).toBe('late');
  });
});

describe('opening a search result at its words', () => {
  it('lands on the word, flashing, with the cursor at its start, and Ctrl+F there starts from it', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: id(1), title: 'Flight', bodyState: bodyWith('Some words first.', 'The airplane was late.') });
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const search = await screen.findByRole('dialog', { name: 'Search' });
    await userEvent.type(within(search).getByRole('combobox', { name: 'Search' }), 'airplane');
    await userEvent.click(await within(search).findByRole('option', { name: /^Flight/ }));

    await waitFor(() => expect(document.querySelector('.editor-body .find-flash')?.textContent).toBe('airplane'));
    expect(document.activeElement).toBe(writing());
    const selection = window.getSelection();
    expect(selection?.isCollapsed ?? true).toBe(true);

    await userEvent.keyboard('{Control>}f{/Control}');
    const find = await screen.findByRole('search', { name: 'Find in this entry' });
    expect((within(find).getByRole('searchbox') as HTMLInputElement).value).toBe('airplane');
  });
});
