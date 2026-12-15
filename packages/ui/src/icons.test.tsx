// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { ICON } from '@wrenmi/api-contract';

import { TagsSettings } from './TagsSettings.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { parseIcon, shapesOf, type EmojiData, type Pack } from './icons.js';
import { SKIN_TONES, withTone } from './IconPicker.js';
import { openBranch, openJournal } from './test-nav.js';
import licence from './icons/LICENCE.md?raw';
import lucideText from './icons/lucide.json?raw';
import phosphorText from './icons/phosphor.json?raw';
import emojiText from './icons/emoji.json?raw';

afterEach(cleanup);

const SHAPES = new Set(['path', 'circle', 'ellipse', 'rect', 'line', 'polyline', 'polygon']);

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

describe('the libraries', () => {
  const packs: [string, string][] = [
    ['lucide.json', lucideText],
    ['phosphor.json', phosphorText],
  ];

  it('holds every pack icon to plain shapes with geometry only', () => {
    for (const [, text] of packs) {
      const pack = JSON.parse(text) as Pack;
      expect(Object.keys(pack.icons).length).toBeGreaterThan(1000);
      for (const [name, icon] of Object.entries(pack.icons)) {
        expect(name).toMatch(/^[a-z0-9-]+$/);
        expect(ICON.test(`lucide:${name}`)).toBe(true);
        for (const [tag, attrs] of icon.s) {
          expect(SHAPES.has(tag)).toBe(true);
          for (const value of Object.values(attrs)) expect(value).toMatch(/^[0-9MmLlHhVvCcSsQqTtAaZz.,\s+-]*$/);
        }
        expect(shapesOf(icon.s)).not.toBeNull();
      }
    }
  });

  it('is the file LICENCE.md names, byte for byte', async () => {
    for (const [name, text] of [...packs, ['emoji.json', emojiText] as [string, string]]) {
      const row = new RegExp(`\\| \`${name.replace('.', '\\.')}\` \\| [0-9]+ \\| \`([0-9a-f]{64})\` \\|`).exec(licence);
      expect(row, name).not.toBeNull();
      expect(await sha256(text)).toBe(row![1]);
    }
  });

  it('stores every emoji as an icon the contract accepts, in every skin tone it takes', () => {
    const data = JSON.parse(emojiText) as EmojiData;
    for (const group of data.groups) {
      for (const [char, name, toned] of group.emojis) {
        expect(name).not.toBe('');
        expect(ICON.test(`emoji:${char}`)).toBe(true);
        if (toned === 1) for (const tone of SKIN_TONES) expect(ICON.test(`emoji:${withTone(char, tone)}`)).toBe(true);
      }
    }
  });

  it('draws nothing a pack could carry besides shapes', () => {
    expect(shapesOf([['script', { d: 'M0 0' }]])).toBeNull();
    expect(shapesOf([['foreignObject', {}]])).toBeNull();
    expect(shapesOf([['path', { d: 'M0 0', onload: 'x' }]])).toBeNull();
    expect(shapesOf([['path', { d: 'url(javascript:x)' }]])).toBeNull();
    expect(shapesOf([['circle', { cx: '1', cy: '1', r: '1' }]])).toHaveLength(1);
  });

  it('reads an icon into its library and name, and nothing that is not one', () => {
    expect(parseIcon('lucide:sun')).toEqual({ library: 'lucide', name: 'sun' });
    expect(parseIcon('emoji:👋🏽')).toEqual({ library: 'emoji', name: '👋🏽' });
    expect(parseIcon('other:sun')).toBeNull();
    expect(parseIcon('emoji:two words')).toBeNull();
    expect(withTone('👋', SKIN_TONES[3])).toBe('👋🏽');
    expect(withTone('☝️', SKIN_TONES[1])).toBe('☝🏻');
  });
});

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });
const picker = () => screen.findByRole('dialog', { name: /^Icon for/ });

async function seedBook(backend: FakeBackend, title: string): Promise<string> {
  return ((await backend.request('POST', '/notebooks', { title, parentId: null })).body as { docId: string }).docId;
}

async function chooseEmoji(name: string): Promise<void> {
  const dialog = await picker();
  await userEvent.type(within(dialog).getByRole('searchbox'), name);
  await userEvent.click(await within(dialog).findByRole('button', { name }));
}

describe('choosing an icon', () => {
  it('gives a notebook an emoji from its menu, drawn in place of its mark, and takes it away again', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Travel');
    await openJournal(backend);
    const row = await within(tree()).findByRole('button', { name: /^Travel/ });
    expect(row.querySelector('.mark-icon')).toBeNull();

    fireEvent.contextMenu(row);
    await userEvent.click(within(await openBranch('More')).getByRole('menuitem', { name: 'Add icon…' }));
    await chooseEmoji('luggage');
    await waitFor(() => expect(within(tree()).getByRole('button', { name: /^Travel/ }).querySelector('.mark-icon.emoji')?.textContent).toBe('🧳'));
    expect(within(tree()).getByRole('button', { name: /^Travel/ }).querySelector('.mark-icon')?.getAttribute('aria-hidden')).toBe('true');

    fireEvent.contextMenu(within(tree()).getByRole('button', { name: /^Travel/ }));
    await userEvent.click(within(await openBranch('More')).getByRole('menuitem', { name: 'Change icon…' }));
    await userEvent.click(within(await picker()).getByRole('button', { name: 'Remove icon' }));
    await waitFor(() => expect(within(tree()).getByRole('button', { name: /^Travel/ }).querySelector('.mark-icon')).toBeNull());
  });

  it('switches libraries along the bottom, and draws a pack icon as shapes', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Travel');
    await openJournal(backend);
    fireEvent.contextMenu(await within(tree()).findByRole('button', { name: /^Travel/ }));
    await userEvent.click(within(await openBranch('More')).getByRole('menuitem', { name: 'Add icon…' }));
    const dialog = await picker();
    expect(within(dialog).getAllByRole('tab').map((tab) => tab.textContent?.replace(/^\P{L}+/u, ''))).toEqual(['Emoji', 'Lucide', 'Phosphor']);
    await userEvent.click(within(dialog).getByRole('tab', { name: 'Lucide' }));
    await userEvent.type(within(dialog).getByRole('searchbox', { name: 'Search Lucide' }), 'sun');
    await userEvent.click(await within(dialog).findByRole('button', { name: 'sun' }));
    await waitFor(() => expect(within(tree()).getByRole('button', { name: /^Travel/ }).querySelector('svg.mark-icon.lucide path')).not.toBeNull());
  });

  it('gives the open entry an icon from its head without writing in it, and the list shows it', async () => {
    const backend = fakeBackend();
    const book = await seedBook(backend, 'Travel');
    backend.seed({ docId: 'a'.repeat(32), title: 'Lisbon', notebookId: book, updatedAt: Date.UTC(2020, 0, 2), createdAt: Date.UTC(2020, 0, 1) });
    await openJournal(backend);
    await userEvent.click(await within(tree()).findByRole('button', { name: /^Lisbon/ }));
    await userEvent.click(await screen.findByRole('button', { name: 'Add icon' }));
    await chooseEmoji('sun');

    await waitFor(() => expect(within(tree()).getByRole('button', { name: /^Lisbon/ }).querySelector('.mark-icon.emoji')?.textContent).toBe('☀️'));
    expect(screen.getByRole('button', { name: 'Change icon' })).toBeTruthy();
    const doc = new Y.Doc();
    Y.applyUpdate(doc, Uint8Array.from(atob(backend.row('a'.repeat(32))!.bodyState), (c) => c.charCodeAt(0)));
    expect(doc.getMap('entry').get('icon')).toBe('emoji:☀️');
    await new Promise((r) => setTimeout(r, 1_000));
    expect(backend.row('a'.repeat(32))!.updatedAt).toBe(Date.UTC(2020, 0, 2));
  });

  it('gives a tag an icon from Settings › Tags, drawn on its chip there', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', tags: ['medicine'] });
    render(<TagsSettings transport={backend} />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add an icon to medicine' }));
    await chooseEmoji('pill');
    await waitFor(() => expect(backend.bodyOf('POST', '/entries/tags/icon')).toEqual({ tag: 'medicine', icon: 'emoji:💊' }));
    await waitFor(() => expect(screen.getByTestId('tag-name').querySelector('.mark-icon')?.textContent).toBe('💊'));
  });

  it('closes on Escape with nothing chosen', async () => {
    const backend = fakeBackend();
    await seedBook(backend, 'Travel');
    await openJournal(backend);
    fireEvent.contextMenu(await within(tree()).findByRole('button', { name: /^Travel/ }));
    await userEvent.click(within(await openBranch('More')).getByRole('menuitem', { name: 'Add icon…' }));
    const dialog = await picker();
    fireEvent.keyDown(within(dialog).getByRole('searchbox'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /^Icon for/ })).toBeNull());
    expect(within(tree()).getByRole('button', { name: /^Travel/ }).querySelector('.mark-icon')).toBeNull();
  });
});
