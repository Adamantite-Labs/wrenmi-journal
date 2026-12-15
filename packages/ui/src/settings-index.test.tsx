// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend } from './fake-backend.js';
import { FIND_INDEX, PAGES, findSettings } from './settings-index.js';
import { goTo, openSettings, type Section } from './test-nav.js';

afterEach(cleanup);

const top = (query: string): string | undefined => findSettings(query).results[0]?.entry.title;

describe('finding a setting', () => {
  it.each([
    ['password', 'Password'],
    ['how do I change my password', 'Password'],
    ['autolock', 'Auto-lock'],
    ['lock after 5 minutes', 'Auto-lock'],
    ['gps', 'Image metadata'],
    ['exif', 'Image metadata'],
    ['metadata', 'Image metadata'],
    ['screenshot', 'Screen hiding'],
    ['spellcheck', 'Spelling'],
    ['spelcheck', 'Spelling'],
    ['pasword', 'Password'],
    ['backup', 'Backup'],
    ['corrupt', 'Backup'],
    ['obsidian', 'Import'],
    ['markdown export', 'Readable copy'],
    ['pdf', 'Readable copy'],
    ['move to a new computer', 'Encrypted copy'],
    ['bigger journal', 'Journal size'],
    ['disk space', 'Space used'],
    ['hotkeys', 'Shortcuts'],
    ['versions', 'Earlier versions'],
    ['photos smaller', 'Size'],
    ['recycle bin', 'Emptying the trash'],
    ['dark mode', 'Light or dark'],
    ['accent colour', 'Theme'],
    ['tidy up', 'Re-encryption'],
    ['uninstall', 'This computer'],
    ['delete journal', 'Delete journal'],
  ])('“%s” finds %s first', (query, title) => {
    expect(top(query)).toBe(title);
  });

  it('finds nothing for nonsense, and says when only some words matched', () => {
    expect(findSettings('qwxz').results).toEqual([]);
    expect(findSettings('   ').results).toEqual([]);
    const some = findSettings('password giraffe');
    expect(some.partial).toBe(true);
    expect(some.results[0]?.entry.title).toBe('Password');
  });
});

describe('the index', () => {
  it('names every group each page renders, in the rail and the filter, and nothing that is not there', async () => {
    const backend = fakeBackend();
    await openSettings(backend);
    for (const page of PAGES) {
      if (page.unlisted === true) {
        const title = FIND_INDEX.find((entry) => entry.section === page.id)!.title;
        await userEvent.type(screen.getByRole('searchbox', { name: 'Find a setting' }), `${title}{Enter}`);
      } else {
        await goTo(page.label as Section);
      }
      const content = document.querySelector<HTMLElement>('.settings-content')!;
      await within(content).findByRole('heading', { level: 2, name: page.label });
      const shown = [...content.querySelectorAll('.settings-group[id]')].map((group) => group.id).sort();
      const inOrder = [...content.querySelectorAll('.settings-group[id]')].map((group) => group.id);
      expect(page.parts.map((part) => part.id), page.label).toEqual(page.parent === undefined ? inOrder : []);
      const indexed = FIND_INDEX.filter((entry) => entry.section === page.id && entry.target !== undefined)
        .map((entry) => entry.target!)
        .sort();
      expect(indexed, page.label).toEqual(shown);
      expect(FIND_INDEX.some((entry) => entry.section === page.id), page.label).toBe(true);
    }
  });
});

describe('where the page is', () => {
  it('names the category, not the page listed above, each one press away, a category opening on its first page', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Journal Fields');
    const crumbs = screen.getByRole('navigation', { name: 'Where this page is' });
    expect(within(crumbs).getAllByRole('listitem').map((li) => li.textContent?.replace('›', '').trim())).toEqual([
      'Editor',
      'Journal Fields',
    ]);
    expect(within(crumbs).queryByRole('button', { name: 'Journal Fields' })).toBeNull();
    expect(within(crumbs).getByText('Journal Fields').getAttribute('aria-current')).toBe('page');

    await userEvent.click(within(crumbs).getByRole('button', { name: 'Editor' }));
    await screen.findByRole('heading', { level: 2, name: 'Writing' });

    await goTo('Storage');
    await screen.findByRole('heading', { level: 2, name: 'Storage' });
    const there = screen.getByRole('navigation', { name: 'Where this page is' });
    await userEvent.click(within(there).getByRole('button', { name: 'Storage & Data' }));
    await screen.findByRole('heading', { level: 2, name: 'Storage' });
  });

  it('names the page under Appearance and Advanced too', async () => {
    await openSettings(fakeBackend(), 'Look & feel');
    const crumbs = screen.getByRole('navigation', { name: 'Where this page is' });
    expect(within(crumbs).getAllByRole('listitem').map((li) => li.textContent?.replace('›', '').trim())).toEqual(['Appearance', 'Look & feel']);
    await goTo('Maintenance');
    await screen.findByRole('heading', { level: 2, name: 'Maintenance' });
    const there = screen.getByRole('navigation', { name: 'Where this page is' });
    expect(within(there).getAllByRole('listitem').map((li) => li.textContent?.replace('›', '').trim())).toEqual(['Advanced', 'Maintenance']);
  });
});

describe('the filter', () => {
  it('goes to the setting and lights it up, and Escape clears it without leaving', async () => {
    const backend = fakeBackend();
    await openSettings(backend);
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    const filter = within(rail).getByRole('searchbox', { name: 'Find a setting' });
    await userEvent.type(filter, 'gps');
    const found = within(rail).getByRole('list', { name: 'Settings found' });
    await userEvent.click(within(found).getAllByRole('button')[0]!);
    await screen.findByRole('heading', { level: 2, name: 'Pictures' });
    await waitFor(() => expect(document.getElementById('set-image-metadata')?.classList.contains('attention')).toBe(true));
    expect((filter as HTMLInputElement).value).toBe('');

    await userEvent.type(filter, 'zzzz');
    expect(within(rail).getByRole('status').textContent).toBe('No setting matches “zzzz”.');
    await userEvent.keyboard('{Escape}');
    expect((filter as HTMLInputElement).value).toBe('');
    expect(screen.queryByRole('heading', { level: 1, name: 'Settings' })).not.toBeNull();
  });

  it('Enter takes the first result', async () => {
    const backend = fakeBackend();
    await openSettings(backend);
    await userEvent.type(screen.getByRole('searchbox', { name: 'Find a setting' }), 'auto lock{Enter}');
    await screen.findByRole('heading', { level: 2, name: 'Password & locking' });
  });
});
