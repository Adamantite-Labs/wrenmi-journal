// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend } from './fake-backend.js';
import { goTo, openJournal, openSettings, type Section } from './test-nav.js';

afterEach(cleanup);

const MOVED: ReadonlyArray<{
  readonly was: string;
  readonly section: Section;
  readonly shows: RegExp;
}> = [
  { was: 'Password and keys…', section: 'Password & locking', shows: /^Change password$/ },
  { was: 'If this app disappears…', section: 'Backup', shows: /^Long-term access$/ },
  { was: 'Settings…', section: 'Pictures', shows: /^Image metadata$/ },
  { was: 'What this protects…', section: 'Maintenance', shows: /^What Wrenmi Journal cannot remove$/ },
  { was: 'Take a copy out…', section: 'Export', shows: /^Use your data outside Wrenmi Journal$/ },
  { was: 'Bring another journal in…', section: 'Import', shows: /^Import into this journal$/ },
  { was: 'Manage attachments…', section: 'Storage', shows: /^Files$/ },
  { was: 'Remove this machine’s record…', section: 'Maintenance', shows: /^Clean up this computer$/ },
];

describe('the sidebar', () => {

  it('keeps the seven things the catalogue lists, and the two ways out', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', tags: ['work'] });
    await openJournal(backend);

    for (const name of [
      'Notebooks',
      'Trash',
      'Add New Journal Entry',
      'Add New Notebook',
      'Lock',
      'Settings',
    ]) {
      expect(screen.getByRole('button', { name }), name).toBeTruthy();
    }
    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Filter by tag' })).toBeNull();
    expect(await screen.findByRole('list', { name: 'Notebooks and entries' })).toBeTruthy();
    await screen.findByText(/This journal is \d+% full/);
  });

  it('says nothing about how many journals the container holds', async () => {
    await openJournal(fakeBackend());
    const said = document.body.textContent ?? '';
    expect(said).not.toMatch(/\d+ journals?/);
    expect(said).not.toMatch(/other journals?/i);
  });

  it('hides the tag filter in the trash, and keeps search, which says what it searches', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', tags: ['work'] });
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));

    expect(screen.getByRole('button', { name: 'Search' })).toBeTruthy();
    expect(screen.queryByRole('group', { name: 'Filter by tag' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add New Journal Entry' })).toBeNull();
  });
});

describe('every screen the sidebar used to reach is still reachable', () => {
  for (const { was, section, shows } of MOVED) {
    it(`${was} is now under ${section}`, async () => {
      await openSettings(fakeBackend(), section);
      expect((await screen.findAllByText(shows)).length).toBeGreaterThan(0);
    });
  }
});

describe('the settings page', () => {
  it('folds every page into five categories, the open page’s alone open at first, one open at a time', async () => {
    await openSettings(fakeBackend(), 'Look & feel');
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    const heads = within(rail).getAllByRole('button').filter((b) => b.hasAttribute('aria-expanded'));
    expect(heads.map((b) => b.textContent)).toEqual(['Appearance', 'Editor', 'Security & Privacy', 'Storage & Data', 'Advanced']);
    expect(heads.map((b) => b.getAttribute('aria-expanded'))).toEqual(['true', 'false', 'false', 'false', 'false']);
    expect(heads[0]!.classList.contains('holds')).toBe(true);
    await userEvent.click(heads[0]!);

    const opened = async (name: string) => {
      await userEvent.click(within(rail).getByRole('button', { name }));
      const body = document.getElementById(within(rail).getByRole('button', { name }).getAttribute('aria-controls')!)!;
      return [...body.querySelectorAll('button, a')].map((item) => item.textContent);
    };
    expect(await opened('Editor')).toEqual([
      'Writing', 'Saving', 'Spelling', 'Formatting', 'Journal Fields', 'Tags',
    ]);
    expect(await opened('Appearance')).toEqual(['Look & feel', 'Entry list', 'Autoplay', 'Theme', 'Light or dark', 'Date and time', 'Shortcuts']);
    expect(within(rail).getByRole('button', { name: 'Editor' }).getAttribute('aria-expanded')).toBe('false');
    expect(await opened('Security & Privacy')).toEqual([
      'Password & locking', 'Password', 'Auto-lock', 'After locking', 'Keys & recovery', 'Security keys', 'Recovery words',
      'Privacy', 'Screen hiding', 'Web links', 'Unencrypted copies',
    ]);
    expect(await opened('Storage & Data')).toEqual([
      'Storage', 'Space used', 'Journal size', 'Files', 'Pictures', 'Versions', 'Trash',
      'Backup', 'Backup', 'Without Wrenmi Journal',
      'Import',
      'Export', 'Encrypted copy', 'Readable copy',
    ]);
    expect(await opened('Advanced')).toEqual(['Maintenance', 'Re-encryption', 'This computer', 'Delete journal']);
    expect(within(rail).getByRole('link', { name: 'Delete journal' }).classList.contains('danger-link')).toBe(true);
    await userEvent.click(within(rail).getByRole('button', { name: 'Advanced' }));
    expect(within(rail).queryByRole('link')).toBeNull();
  });

  it('goes to a part of a page from the rail, and marks it', async () => {
    await openSettings(fakeBackend());
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    await userEvent.click(within(rail).getByRole('button', { name: 'Security & Privacy' }));
    await userEvent.click(within(rail).getByRole('link', { name: 'After locking' }));
    await screen.findByRole('heading', { name: 'Password & locking', level: 2 });
    expect(within(rail).getByRole('link', { name: 'After locking' }).classList.contains('here')).toBe(true);
  });

  it('opens the category of a setting found with the filter', async () => {
    await openSettings(fakeBackend());
    await userEvent.type(screen.getByRole('searchbox', { name: 'Find a setting' }), 'exif{Enter}');
    await screen.findByRole('heading', { name: 'Pictures', level: 2 });
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(rail).getByRole('button', { name: 'Storage & Data' }).getAttribute('aria-expanded')).toBe('true');
  });

  it('opens on Look & feel, at the entry list, with its category open and a line saying what the page is for', async () => {
    await openSettings(fakeBackend(), 'Look & feel');
    expect(await screen.findByRole('heading', { name: 'Look & feel', level: 2 })).toBeTruthy();
    expect(screen.getByText('How Wrenmi Journal looks, and the keys that work it.')).toBeTruthy();
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(rail).getByRole('button', { name: 'Appearance' }).getAttribute('aria-expanded')).toBe('true');
    expect(within(rail).getByRole('link', { name: 'Entry list' })).toBeTruthy();
    const page = screen.getByRole('region', { name: 'Look & feel' });
    expect(page.textContent).not.toMatch(/encrypt/i);
  });

  it('takes the sidebar’s place, with a Lock of its own', async () => {
    await openSettings(fakeBackend(), 'Look & feel');
    expect(screen.queryByRole('complementary')).toBeNull();
    expect(screen.getAllByRole('button', { name: 'Lock' })).toHaveLength(1);
    await userEvent.click(screen.getByRole('button', { name: 'Back to the journal' }));
    expect(await screen.findAllByRole('button', { name: 'Lock' })).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy();
  });

  it('marks where you are, so the rail is not a list of guesses', async () => {
    await openSettings(fakeBackend());
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    expect(within(rail).getByRole('button', { name: 'Writing' }).getAttribute('aria-current')).toBe('true');
    await goTo('Backup');
    expect(within(rail).getByRole('button', { name: 'Backup' }).getAttribute('aria-current')).toBe('true');
    expect(within(rail).getByRole('button', { name: 'Storage & Data' }).classList.contains('holds')).toBe(true);
    expect(within(rail).queryByRole('button', { name: 'Writing' })).toBeNull();
  });

  it('remembers the page while the journal is on screen', async () => {
    await openSettings(fakeBackend(), 'Export');
    await userEvent.click(screen.getByRole('button', { name: 'Back to the journal' }));
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await userEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByRole('heading', { name: 'Use your data outside Wrenmi Journal' })).toBeTruthy();
  });

  it('keeps backups, export and import on pages of their own', async () => {
    await openSettings(fakeBackend(), 'Backup');
    expect(await screen.findByRole('heading', { name: 'Back up this container' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Without Wrenmi Journal' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Use your data outside Wrenmi Journal' })).toBeNull();
    expect(screen.queryByRole('heading', { name: 'Import into this journal' })).toBeNull();

    await goTo('Export');
    expect(await screen.findByRole('heading', { name: 'Move or copy to another journal' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Use your data outside Wrenmi Journal' })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: 'Back up this container' })).toBeNull();
  });

  it('gives import a page of its own, where the source is chosen first', async () => {
    await openSettings(fakeBackend(), 'Import');
    const page = await screen.findByRole('region', { name: 'Import' });
    const sources = within(page).getByRole('radiogroup', { name: 'Import from' });
    const radios = within(sources).getAllByRole('radio');
    expect(radios.map((r) => [(r as HTMLInputElement).value, (r as HTMLInputElement).disabled])).toEqual([
      ['wrenmi', false],
      ['dayone', false],
      ['markdown', false],
      ['obsidian', false],
      ['joplin', false],
    ]);
    expect((within(sources).getByRole('radio', { name: /^Wrenmi Journal/ }) as HTMLInputElement).checked).toBe(true);
    expect(within(page).getByRole('heading', { name: 'Import into this journal' })).toBeTruthy();

    const combine = within(page).getByText('How to combine two journals');
    expect(combine.closest('details')?.open).toBe(false);
    expect(within(page).getByText(/create a transfer file from/)).toBeTruthy();
  });

  it('keeps destroying a journal off the page holding password changes', async () => {
    await openSettings(fakeBackend(), 'Password & locking');
    expect(screen.queryByRole('heading', { name: /^Reset or delete this journal$/ })).toBeNull();

    await goTo('Maintenance');
    expect(await screen.findByRole('heading', { name: /^Reset or delete this journal$/ })).toBeTruthy();
    expect(screen.queryByRole('heading', { name: /^Change password$/ })).toBeNull();
  });

  it('isolates destruction in its own zone, last on Advanced and last in the rail', async () => {
    await openSettings(fakeBackend(), 'Maintenance');
    const zone = await screen.findByRole('region', { name: 'Delete journal' });
    expect(within(zone).getByRole('button', { name: 'Reset or delete journal…' })).toBeTruthy();
    expect(within(zone).queryByRole('button', { name: /Remove local Wrenmi Journal data/ })).toBeNull();
    expect(within(zone).queryByRole('button', { name: /recent files/ })).toBeNull();
    expect(zone.nextElementSibling?.classList.contains('settings-group') ?? false).toBe(false);
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    const links = within(rail).getAllByRole('link');
    expect(links[links.length - 1]?.textContent).toBe('Delete journal');
  });
});

describe('the trash', () => {
  it('says, where the user can see it, that the trash is not deletion', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday', deletedAt: Date.now() });
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));

    await screen.findByText('Entries here stay in your journal until you delete them forever.');
  });

  it('says nothing when the trash is empty, because there is nothing to warn about', async () => {
    await openJournal(fakeBackend());
    await userEvent.click(screen.getByRole('button', { name: 'Trash' }));
    await screen.findByText('Trash is empty.');
    expect(screen.queryByText(/stay in your journal until/)).toBeNull();
  });
});

describe('the save state', () => {

  it('keeps the writing on screen when a save fails, and says it is not in the file', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: 'a'.repeat(32), title: 'Monday' });
    await openJournal(backend);
    await userEvent.click(await screen.findByRole('button', { name: /^Monday/ }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true));

    backend.failNext('PATCH', `/entries/${'a'.repeat(32)}`);
    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' edited');
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    const said = await screen.findByRole('alert');
    expect(said.textContent).toMatch(/Not saved/);
    expect(said.textContent).toMatch(/still on screen/);
    expect(said.textContent).toMatch(/Press Save to try again/);
    expect((screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement).value).toBe(
      'Monday edited',
    );
  });
});
