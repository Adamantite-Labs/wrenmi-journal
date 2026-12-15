// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { chipWords, linkText, parseLink } from './entry-link.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openBranch, openJournal } from './test-nav.js';

const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyWithLink(kind: 'entry' | 'notebook', docId: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  const link = new Y.XmlElement('wrenmiLink');
  link.setAttribute('kind', kind);
  link.setAttribute('docId', docId);
  paragraph.insert(0, [new Y.XmlText('see '), link]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

async function seedBook(
  backend: FakeBackend,
  title: string,
  parentId: string | null = null,
): Promise<string> {
  const reply = await backend.request('POST', '/notebooks', { title, parentId });
  return (reply.body as { docId: string }).docId;
}

const tree = () => screen.getByRole('list', { name: 'Notebooks and entries' });
const HERE = 'a'.repeat(32);
const THERE = 'b'.repeat(32);

let copied: Map<string, string>;
beforeEach(() => {
  copied = new Map();
  document.execCommand = vi.fn((command: string) => {
    if (command !== 'copy') return false;
    const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
    Object.defineProperty(event, 'clipboardData', {
      value: { setData: (type: string, value: string) => copied.set(type, value) },
    });
    document.dispatchEvent(event);
    return true;
  });
});
afterEach(cleanup);

describe('the link text', () => {
  it('reads back exactly what it writes', () => {
    const target = { kind: 'notebook' as const, docId: 'c'.repeat(32) };
    expect(linkText(target)).toBe(`wrenmi:notebook/${'c'.repeat(32)}`);
    expect(parseLink(linkText(target))).toEqual(target);
    expect(parseLink(`  ${linkText(target)}\n`)).toEqual(target);
  });

  it('refuses anything that is not exactly one link', () => {
    expect(parseLink(`see wrenmi:entry/${HERE}`)).toBeNull();
    expect(parseLink(`wrenmi:entry/${HERE} and more`)).toBeNull();
    expect(parseLink(`wrenmi:entry/${HERE.slice(1)}`)).toBeNull();
    expect(parseLink(`wrenmi:entry/${'A'.repeat(32)}`)).toBeNull();
    expect(parseLink(`wrenmi:tag/${HERE}`)).toBeNull();
    expect(parseLink(`https://example.com/${HERE}`)).toBeNull();
  });

  it('says what state the target is in, on the chip itself', () => {
    expect(chipWords('entry', { state: 'live', title: '', notebookId: null, path: [] }).label).toBe(
      'Untitled',
    );
    expect(chipWords('entry', { state: 'trashed', title: 'Paris', path: [] }).label).toBe(
      'Paris (in the trash)',
    );
    expect(chipWords('notebook', { state: 'missing' }).label).toBe('Missing notebook');
  });

  it('says a link imported ahead of its target is not imported yet, in its application’s words', () => {
    const entry = { address: 'https://dayone.me/journals/105459909551/2D3749BD4248559880FC91C8493C6376', source: 'Day One', app: 'dayone' as const };
    const journal = { address: 'https://dayone.me/journals/105459909551', source: 'Day One', app: 'dayone' as const };
    expect(chipWords('entry', { state: 'missing' }, entry).label).toBe('Day One entry not imported yet');
    expect(chipWords('notebook', { state: 'missing' }, journal).label).toBe('Day One journal not imported yet');
    expect(chipWords('entry', { state: 'missing' }, entry).hint).toContain(entry.address);
    expect(chipWords('entry', { state: 'live', title: 'Therapy', notebookId: null, path: [] }, entry).label).toBe('Therapy');
  });
});

describe('copying a link', () => {
  it('copies an entry’s link from its row menu, and says so', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday' });
    await openJournal(backend);

    fireEvent.contextMenu(await within(tree()).findByText('Monday'));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Copy link to entry' }));

    expect(copied.get('text/plain')).toBe(`wrenmi:entry/${HERE}`);
    expect(await screen.findByText(/Link to the entry copied/)).toBeTruthy();
  });

  it('puts the harmless item first, where the keyboard lands', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday' });
    await openJournal(backend);

    fireEvent.contextMenu(await within(tree()).findByText('Monday'));
    const items = within(screen.getByRole('menu')).getAllByRole('menuitem');
    expect(items.map((item) => item.textContent)).toEqual(['Copy link to entry', 'Add icon…', 'Bookmark', 'Move to…', 'Move to trash']);
    expect(document.activeElement).toBe(items[0]);
  });

  it('copies a notebook’s link from its row menu', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    await openJournal(backend);

    fireEvent.contextMenu(await within(tree()).findByText('Travel'));
    await userEvent.click(within(await openBranch('More')).getByRole('menuitem', { name: 'Copy link to notebook' }));

    expect(copied.get('text/plain')).toBe(`wrenmi:notebook/${travel}`);
  });

  it('copies the open entry’s link from its own footer', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday' });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    await userEvent.click(await screen.findByRole('button', { name: 'Copy link' }));

    expect(copied.get('text/plain')).toBe(`wrenmi:entry/${HERE}`);
  });
});

describe('a link in an entry', () => {
  it('becomes a chip when pasted, carrying the target’s name', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday' });
    backend.seed({ docId: THERE, title: 'Lisbon, day 3' });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    const prose = await waitFor(() => {
      const found = document.querySelector('.ProseMirror');
      if (found === null) throw new Error('no editor yet');
      return found;
    });
    fireEvent.paste(prose, {
      clipboardData: {
        files: [],
        types: ['text/plain'],
        getData: (type: string) => (type === 'text/plain' ? `wrenmi:entry/${THERE}` : ''),
      },
    });

    expect(await screen.findByRole('button', { name: /^Lisbon, day 3, link to an entry$/ })).toBeTruthy();
  });

  it('draws the target’s name as it is now, not as it was', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('notebook', travel) });
    await backend.request('PATCH', `/notebooks/${travel}`, { title: 'Journeys' });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    expect(await screen.findByRole('button', { name: /^Journeys, link to a notebook$/ })).toBeTruthy();
  });

  it('describes itself by the path to its target', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const portugal = await seedBook(backend, 'Portugal', travel);
    backend.seed({ docId: THERE, title: 'Lisbon, day 3', notebookId: portugal });
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('entry', THERE) });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    const chip = await screen.findByRole('button', { name: /^Lisbon, day 3, link/ });
    await waitFor(() =>
      expect(chip.getAttribute('aria-describedby')).not.toBeNull(),
    );
    const hint = document.getElementById(chip.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent).toBe('Travel / Portugal / Lisbon, day 3');
    expect(hint?.getAttribute('role')).toBe('tooltip');
    expect(chip.querySelector('svg')).toBeNull();
  });

  it('describes a notebook by the notebooks above it', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const portugal = await seedBook(backend, 'Portugal', travel);
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('notebook', portugal) });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    expect(await screen.findByRole('tooltip', { name: 'Travel / Portugal' })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Portugal, link/ }).querySelector('svg')).not.toBeNull();
  });

  it('says so when the target is in the trash', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('entry', THERE) });
    backend.seed({ docId: THERE, title: 'Paris', deletedAt: Date.now() });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    expect(await screen.findByRole('button', { name: /^Paris \(in the trash\)/ })).toBeTruthy();
  });

  it('keeps nothing of a target that is gone — not even its name', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('entry', THERE) });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    const chip = await screen.findByRole('button', { name: /^Missing entry/ });
    expect(chip.getAttribute('aria-disabled')).toBe('true');
  });
});

describe('following a link', () => {
  it('opens the entry it points at', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('entry', THERE) });
    backend.seed({ docId: THERE, title: 'Lisbon, day 3' });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    await userEvent.click(await screen.findByRole('button', { name: /^Lisbon, day 3, link/ }));

    await waitFor(() =>
      expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe(
        'Lisbon, day 3',
      ),
    );
  });

  it('opens a folded notebook, makes it where new entries go, and picks it out', async () => {
    const backend = fakeBackend();
    const travel = await seedBook(backend, 'Travel');
    const portugal = await seedBook(backend, 'Portugal', travel);
    backend.seed({ docId: THERE, title: 'Lisbon, day 3', notebookId: portugal });
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('notebook', portugal) });
    await openJournal(backend);

    await userEvent.click(await screen.findByRole('button', { name: 'Collapse Travel' }));
    expect(within(tree()).queryByText('Portugal')).toBeNull();

    await userEvent.click(within(tree()).getByText('Monday'));
    await userEvent.click(await screen.findByRole('button', { name: /^Portugal, link/ }));

    const row = await within(tree()).findByText('Portugal');
    expect(await within(tree()).findByText('Lisbon, day 3')).toBeTruthy();
    expect(row.closest('button')?.getAttribute('aria-current')).toBe('true');
    await waitFor(() => expect(row.closest('.tree-book')?.classList.contains('revealed')).toBe(true));
  });

  it('shows a trashed entry in the trash, read-only and never in the editor', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: HERE, title: 'Monday', bodyState: bodyWithLink('entry', THERE) });
    backend.seed({ docId: THERE, title: 'Paris', deletedAt: Date.now() });
    await openJournal(backend);

    await userEvent.click(await within(tree()).findByText('Monday'));
    await userEvent.click(await screen.findByRole('button', { name: /^Paris \(in the trash\)/ }));

    const trash = await screen.findByRole('list', { name: 'Entries in the trash' });
    const row = await within(trash).findByText('Paris');
    await waitFor(() => expect(row.closest('li')?.classList.contains('revealed')).toBe(true));
    await screen.findByRole('article', { name: 'Paris, in the trash' });
    expect(screen.queryByRole('textbox', { name: 'Title' })).toBeNull();
  });
});
