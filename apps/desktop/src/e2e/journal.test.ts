import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inflateSync } from 'node:zlib';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  END_OF_LINE,
  END_OF_TEXT,
  FIXTURE_PASSWORD,
  STEP,
  bodyField,
  bodyText,
  chooseOnOpen,
  chooseOnSave,
  close,
  closeSettings,
  entryRow,
  fromMenu,
  trashEntry,
  gone,
  keepScreenOnFailure,
  launch,
  lock,
  newEntry,
  newNotebook,
  notebookRow,
  openEntry,
  openSettings,
  pick,
  ready,
  root,
  running,
  sandboxed,
  saved,
  searchByTag,
  titleField,
  tree,
  unlock,
  visible,
  type Session,
  MOD_INPUT,
  paste,
} from './harness.js';

import { hostilePdf, ordinaryPdf, pagesPdf, wordsInPdf } from './pdf-fixtures.js';
import { VaultSessionManager, readZip, writeZip } from '@wrenmi/api';
import { loadArgon2id } from '@wrenmi/container';
import { documentFrom, utf8 } from '@wrenmi/core';

let s: Session;

describe.skipIf(!ready)('writing in a journal', () => {
  beforeAll(async () => {
    s = await launch({ fixture: true });
  }, STEP);
  afterAll(() => close(s));
  beforeEach(() => keepScreenOnFailure(() => s));

  it('opens the container the user chose, with every entry it already had', async () => {
    await unlock(s.page, FIXTURE_PASSWORD);
    for (const title of ['Walk up the hill', 'The crash test found something', 'First light']) {
      await openEntry(s.page, title);
      expect(await bodyText(s.page)).not.toBe('');
    }
  }, STEP);

  it('writes an entry into a notebook, and keeps it across a lock', async () => {
    await newNotebook(s.page, 'Travel');
    await notebookRow(s.page, 'Travel').click();
    await newEntry(s.page, { title: 'Lisbon', body: 'Tram 28 up the hill.', tags: ['trips'] });

    await lock(s.page);
    expect(await s.page.getByText('Lisbon').count()).toBe(0);
    await unlock(s.page, FIXTURE_PASSWORD);

    await openEntry(s.page, 'Lisbon');
    expect(await bodyText(s.page)).toContain('Tram 28 up the hill.');
    await visible(s.page.getByRole('list', { name: 'Tags on this entry' }).getByText('trips'));
    await visible(s.page.getByRole('navigation', { name: 'Notebook' }).getByText('Travel'));
  }, STEP);

  it('never carries one entry\'s text into another', async () => {
    await newEntry(s.page, { title: 'Porto', body: 'Only about Porto.' });
    await openEntry(s.page, 'Lisbon');
    expect(await bodyText(s.page)).not.toContain('Only about Porto.');
    await openEntry(s.page, 'Porto');
    expect(await bodyText(s.page)).not.toContain('Tram 28');
  }, STEP);

  it('edits an entry, and the edit is what comes back', async () => {
    await openEntry(s.page, 'Porto');
    await titleField(s.page).fill('Porto, again');
    await s.page.getByRole('button', { name: 'Save', exact: true, disabled: true }).waitFor();
    await openEntry(s.page, 'Lisbon');
    await openEntry(s.page, 'Porto, again');
    expect(await bodyText(s.page)).toContain('Only about Porto.');
  }, STEP);

  it('finds an entry by a word in its body, in the search window, and opens it', async () => {
    await s.page.getByRole('button', { name: 'Search' }).click();
    const search = s.page.getByRole('dialog', { name: 'Search' });
    await search.getByRole('combobox', { name: 'Search' }).fill('Tram');
    const results = search.getByRole('group', { name: 'Entries' });
    await visible(results.getByRole('option').filter({ hasText: 'Lisbon' }));
    expect(await results.getByRole('option').filter({ hasText: 'Walk up the hill' }).count()).toBe(0);
    await visible(results.locator('mark', { hasText: /^Tram/ }).first());

    await s.page.keyboard.press('Enter');
    await search.waitFor({ state: 'detached' });
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Lisbon');
    await visible(entryRow(s.page, 'Walk up the hill'));
  }, STEP);

  it('opens a result at its word, flashing, and Ctrl+F there finds in the entry', async () => {
    await visible(bodyField(s.page).locator('[data-find="flash"]', { hasText: /^tram$/i }));
    await s.page.keyboard.press('ControlOrMeta+f');
    const find = s.page.getByRole('search', { name: 'Find in this entry' });
    await expect.poll(() => find.getByRole('searchbox').inputValue()).toBe('Tram');
    await visible(find.getByRole('status').filter({ hasText: /^1 of \d+$/ }));
    await s.page.keyboard.press('Escape');
    await gone(find);
    expect(await bodyField(s.page).locator('[data-find]').count()).toBe(0);
    await s.page.getByRole('button', { name: 'Find in this entry' }).click();
    await visible(find);
    await s.page.keyboard.press('Escape');
    await gone(find);
    await expect.poll(() => s.page.evaluate(() => (globalThis as unknown as { document: { activeElement: { closest(s: string): unknown } | null } }).document.activeElement?.closest('.ProseMirror') != null)).toBe(true);
  }, STEP);

  it('narrows a search by a tag, with no words, and Ctrl+F opens it', async () => {
    await s.page.getByRole('button', { name: 'Search' }).focus();
    await s.page.keyboard.press('ControlOrMeta+f');
    const search = s.page.getByRole('dialog', { name: 'Search' });
    await search.getByRole('button', { name: /^Tags/ }).click();
    const tags = search.getByRole('group', { name: 'Tags' }).getByRole('checkbox');
    await tags.first().check();
    await visible(search.getByText(/entr(y|ies), newest first/));
    await s.page.keyboard.press('Escape');
    await s.page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
  }, STEP);

  it('goes to a tag from search as to any result, the sidebar never filtered from there', async () => {
    const search = s.page.getByRole('dialog', { name: 'Search' });
    const goToTag = async (tag: string) => {
      await s.page.getByRole('button', { name: 'Search', exact: true }).click();
      await search.getByRole('combobox', { name: 'Search' }).fill(tag);
      const row = search.getByRole('group', { name: 'Go to' }).getByRole('option').filter({ has: s.page.getByText(tag, { exact: true }) }).filter({ hasText: 'Tag' });
      await expect.poll(() => row.first().textContent()).toMatch(/entr(y|ies)/);
      await row.first().click();
    };
    await goToTag('personal');
    await search.waitFor({ state: 'detached' });
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Walk up the hill');
    await goToTag('work');
    await visible(search.getByRole('option').filter({ hasText: 'First light' }));
    await visible(search.getByRole('option').filter({ hasText: 'The crash test found something' }));
    await s.page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
  }, STEP);

  it('searches by a tag, reached from a tag on an entry, and leaves the sidebar whole', async () => {
    expect(await s.page.getByRole('group', { name: 'Filter by tag' }).count()).toBe(0);
    const search = await searchByTag(s.page, 'personal', 'Walk up the hill');
    await visible(search.getByRole('group', { name: 'Filters' }).getByRole('button', { name: 'Clear the tags filter' }));
    const found = search.getByRole('group', { name: 'Entries' });
    await visible(found.getByRole('option').filter({ hasText: 'Walk up the hill' }));
    expect(await found.getByRole('option').filter({ hasText: 'Lisbon' }).count()).toBe(0);
    await s.page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });
    await visible(entryRow(s.page, 'Lisbon'));
  }, STEP);

  it('manages a tag from an entry’s menu in Settings › Tags: renamed, coloured across a lock, a merge asked, deleted', async () => {
    const onEntry = () => s.page.getByRole('list', { name: 'Tags on this entry' });
    const chip = (name: string) => onEntry().getByRole('listitem').filter({ hasText: new RegExp(`^${name}`) }).first();
    const tagRow = (name: string) =>
      s.page.getByRole('list', { name: 'Tags' }).getByRole('listitem').filter({ has: s.page.getByTestId('tag-name').getByText(name, { exact: true }) });

    await openEntry(s.page, 'Lisbon');

    await chip('trips').click({ button: 'right' });
    const menu = s.page.getByRole('menu', { name: 'trips' });
    expect(await menu.getByRole('menuitem').allTextContents()).toEqual(['Remove from this entry', 'Show entries with this tag', 'Manage tags…']);
    await menu.getByRole('menuitem', { name: 'Manage tags…' }).click();
    await visible(tagRow('trips'));
    expect(await s.page.getByRole('searchbox', { name: 'Find a tag' }).inputValue()).toBe('trips');

    await tagRow('trips').getByRole('button', { name: 'Rename trips' }).click();
    await s.page.getByRole('textbox', { name: 'New name for the tag trips' }).fill('travel');
    await s.page.keyboard.press('Enter');
    await s.page.getByRole('searchbox', { name: 'Find a tag' }).fill('');
    await visible(tagRow('travel'));
    await tagRow('travel').getByRole('button', { name: 'Colour of travel' }).click();
    await s.page.getByRole('radio', { name: 'Fern' }).click();
    await expect.poll(() => tagRow('travel').getByTestId('tag-name').getAttribute('data-colour')).toBe('fern');

    await tagRow('travel').getByRole('button', { name: 'Rename travel' }).click();
    await s.page.getByRole('textbox', { name: 'New name for the tag travel' }).fill('personal');
    await s.page.keyboard.press('Enter');
    const merge = s.page.getByRole('dialog', { name: 'Merge travel into personal' });
    await visible(merge.getByText('The two cannot be separated again.'));
    await merge.getByRole('button', { name: 'Cancel' }).click();
    await visible(tagRow('travel'));

    await closeSettings(s.page);
    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Lisbon');
    await expect.poll(() => chip('travel').getAttribute('data-colour')).toBe('fern');

    await openSettings(s.page, 'Tags');
    await tagRow('travel').getByRole('button', { name: 'Delete travel' }).click();
    const dialog = s.page.getByRole('dialog', { name: 'Delete the tag travel' });
    await visible(dialog.getByText('It is on 1 entry.'));
    await dialog.getByRole('button', { name: 'Delete tag' }).click();
    await gone(tagRow('travel'));
    await closeSettings(s.page);
    await openEntry(s.page, 'Lisbon');
    expect(await onEntry().getByText('travel', { exact: true }).count()).toBe(0);
    expect(await titleField(s.page).inputValue()).toBe('Lisbon');
  }, STEP);

  it('links one entry to another, and the link opens it', async () => {
    await entryRow(s.page, 'Lisbon').click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Copy link to entry' }).click();
    await openEntry(s.page, 'Porto, again');
    await bodyField(s.page).click();
    await s.page.keyboard.press(END_OF_LINE);
    await paste(s);
    const link = bodyField(s.page).getByRole('button', { name: /^Lisbon, link to an entry$/ });
    await visible(link);
    await saved(s.page);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Porto, again');
    await link.click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Lisbon');
  }, STEP);

  it('trashes an entry, restores it, and deletes one forever', async () => {
    const trash = s.page.getByRole('list', { name: 'Entries in the trash' });
    const library = s.page.getByRole('button', { name: 'Back to the journal', exact: true });

    await openEntry(s.page, 'Porto, again');
    const written = await bodyText(s.page);
    await trashEntry(s.page, 'Porto, again');
    await gone(entryRow(s.page, 'Porto, again'));
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();

    await trash.getByRole('button', { name: /^Porto, again/ }).click();
    const reader = s.page.getByRole('article', { name: 'Porto, again, in the trash' });
    const readBody = reader.getByRole('textbox', { name: 'Text of Porto, again' });
    await visible(readBody);
    expect(await readBody.getAttribute('contenteditable')).toBe('false');
    expect(await s.page.getByRole('textbox', { name: 'Title' }).count()).toBe(0);
    await readBody.click();
    await s.page.keyboard.type('typed in the trash');
    await readBody.click({ button: 'right' });
    expect(await readBody.textContent()).not.toContain('typed in the trash');

    await reader.getByRole('button', { name: 'Restore', exact: true }).click();
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
    await visible(entryRow(s.page, 'Porto, again'));
    await openEntry(s.page, 'Porto, again');
    await expect.poll(() => bodyText(s.page)).toBe(written);

    await trashEntry(s.page, 'Porto, again');
    await gone(entryRow(s.page, 'Porto, again'));
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await trash.getByRole('button', { name: 'Delete Porto, again forever' }).click();
    const asked = s.page.getByRole('alertdialog', { name: 'Delete Porto, again forever' });
    await visible(asked.getByText(/^Frees about/));
    await asked.getByRole('button', { name: 'Delete forever', exact: true }).click();
    await gone(trash.getByRole('button', { name: 'Restore Porto, again' }));
    await library.click();
    await expect.poll(() => entryRow(s.page, 'Porto, again').count()).toBe(0);
  }, STEP);

  it('picks two entries in the trash and deletes both forever from one right-click', async () => {
    const trash = s.page.getByRole('list', { name: 'Entries in the trash' });
    const row = (title: string) => trash.getByRole('button', { name: new RegExp(`^${title}`) });
    await openEntry(s.page, 'Lisbon');
    for (const title of ['Picked one', 'Picked two']) {
      await newEntry(s.page, { title, body: `${title}, to go.` });
      await trashEntry(s.page, title);
    }
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await row('Picked one').click({ modifiers: ['ControlOrMeta'] });
    await row('Picked two').click({ modifiers: ['ControlOrMeta'] });
    await row('Picked two').click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Delete 2 items forever' }).click();
    const asked = s.page.getByRole('alertdialog', { name: 'Delete 2 items forever' });
    await visible(asked.getByText(/^Frees about/));
    await asked.getByRole('button', { name: 'Delete forever', exact: true }).click();
    await gone(row('Picked one'));
    await gone(row('Picked two'));
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
  }, STEP);

  it('renames a notebook, nests one inside it, and deletes it with what it held', async () => {
    const actions = (name: string) =>
      tree(s.page).getByRole('button', { name: `Actions for ${name}`, exact: true });
    const item = (name: string | RegExp) => s.page.getByRole('menuitem', { name });

    await actions('Travel').click();
    await item('Rename').click();
    await s.page.getByRole('textbox', { name: 'New name for Travel' }).fill('Trips');
    await s.page.keyboard.press('Enter');
    await visible(notebookRow(s.page, 'Trips'));

    await actions('Trips').click();
    await fromMenu(s.page, 'New', 'Notebook inside');
    await s.page.getByRole('textbox', { name: 'Name for the new notebook' }).fill('Portugal');
    await s.page.keyboard.press('Enter');
    await visible(notebookRow(s.page, 'Portugal'));

    await actions('Trips').click();
    await item('Delete notebook').click();
    const dialog = s.page.getByRole('dialog');
    await visible(dialog);
    await dialog.getByRole('button', { name: /^(Delete|Move)/ }).last().click();
    await gone(notebookRow(s.page, 'Trips'));
    await expect.poll(() => notebookRow(s.page, 'Portugal').count()).toBe(0);
  }, STEP);

  it('deletes a trashed notebook forever, with what it took', async () => {
    const trash = s.page.getByRole('list', { name: 'Entries in the trash' });
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await trash.getByRole('button', { name: 'Delete Trips and everything in it forever' }).click();
    await s.page.getByRole('alertdialog').getByRole('button', { name: 'Delete forever', exact: true }).click();
    await gone(trash.getByRole('button', { name: 'Restore Trips and everything in it' }));
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
  }, STEP);

  it('unpacks a notebook, keeping what was in it, across a lock', async () => {
    const actions = (name: string) =>
      tree(s.page).getByRole('button', { name: `Actions for ${name}`, exact: true });
    await newNotebook(s.page, 'Wrapper');
    await actions('Wrapper').click();
    await fromMenu(s.page, 'New', 'Notebook inside');
    await s.page.getByRole('textbox', { name: 'Name for the new notebook' }).fill('Kept inside');
    await s.page.keyboard.press('Enter');
    await visible(notebookRow(s.page, 'Kept inside'));

    await actions('Wrapper').click();
    await fromMenu(s.page, 'More', 'Unpack notebook');
    const dialog = s.page.getByRole('dialog', { name: 'Unpack Wrapper' });
    await dialog.getByRole('button', { name: 'Unpack' }).click();
    await gone(notebookRow(s.page, 'Wrapper'));
    await visible(notebookRow(s.page, 'Kept inside'));

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await visible(notebookRow(s.page, 'Kept inside'));
    await expect.poll(() => notebookRow(s.page, 'Wrapper').count()).toBe(0);
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await expect.poll(() => s.page.getByRole('list', { name: 'Entries in the trash' }).getByText('Wrapper').count()).toBe(0);
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
  }, STEP);

  it('moves a notebook from its menu, seeing the place as it will be, puts it back, and the move survives a lock', async () => {
    const actions = (name: string) =>
      tree(s.page).getByRole('button', { name: `Actions for ${name}`, exact: true });
    const left = async (name: string) => (await notebookRow(s.page, name).boundingBox())?.x ?? 0;
    const moveIt = async () => {
      await actions('Moving box').click();
      await s.page.getByRole('menuitem', { name: 'Move to…' }).click();
      const dialog = s.page.getByRole('dialog', { name: 'Move “Moving box”' });
      const list = dialog.getByRole('listbox', { name: 'Move to another notebook' });
      expect(await list.getByRole('option', { name: /^Moving box/ }).isDisabled()).toBe(true);
      await list.getByRole('option', { name: /^New home/ }).click();
      await visible(dialog.getByRole('region', { name: 'After the move' }).getByText('New', { exact: true }));
      await dialog.getByRole('button', { name: 'Move to New home' }).click();
      await gone(dialog);
    };
    await newNotebook(s.page, 'Moving box');
    await newNotebook(s.page, 'New home');
    const top = await left('New home');

    await moveIt();
    await expect.poll(() => left('Moving box')).toBeGreaterThan(top);
    await s.page.getByRole('button', { name: 'Undo' }).click();
    await expect.poll(() => left('Moving box')).toBe(top);

    await moveIt();
    await expect.poll(() => left('Moving box')).toBeGreaterThan(top);
    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await visible(notebookRow(s.page, 'Moving box'));
    expect(await left('Moving box')).toBeGreaterThan(await left('New home'));
  }, STEP);

  it('adds a top-level notebook from a right-click on the Notebooks heading', async () => {
    await s.page.getByRole('heading', { name: /^Notebooks/ }).click({ button: 'right' });
    await s.page.getByRole('menu', { name: 'Notebooks' }).getByRole('menuitem', { name: 'Add new notebook' }).click();
    await s.page.getByRole('textbox', { name: 'Name for the new notebook' }).fill('Archive');
    await s.page.keyboard.press('Enter');
    await visible(notebookRow(s.page, 'Archive'));
  }, STEP);

  it('drags a notebook above another, and the order survives a lock', async () => {
    for (const name of ['Order Alpha', 'Order Omega']) {
      await s.page.getByRole('button', { name: 'Add a notebook at the top level', exact: true }).click();
      await s.page.getByRole('textbox', { name: 'Name for the new notebook' }).fill(name);
      await s.page.keyboard.press('Enter');
      await visible(notebookRow(s.page, name));
    }
    const top = async (name: string) => (await notebookRow(s.page, name).boundingBox())?.y ?? 0;
    expect(await top('Order Alpha')).toBeLessThan(await top('Order Omega'));

    const alphaRow = notebookRow(s.page, 'Order Alpha').locator('xpath=..');
    await notebookRow(s.page, 'Order Omega').dragTo(alphaRow, { targetPosition: { x: 40, y: 2 } });
    await expect.poll(async () => (await top('Order Omega')) < (await top('Order Alpha'))).toBe(true);
    const left = async (name: string) => (await notebookRow(s.page, name).boundingBox())?.x ?? -1;
    expect(await left('Order Omega')).toBe(await left('Order Alpha'));

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await visible(notebookRow(s.page, 'Order Alpha'));
    expect(await top('Order Omega')).toBeLessThan(await top('Order Alpha'));
  }, STEP);

  it('nests notebooks ten deep, each level indented further, every name readable', async () => {
    const actions = (name: string) =>
      tree(s.page).getByRole('button', { name: `Actions for ${name}`, exact: true });
    const made = s.page.getByRole('menuitem', { name: /^New/ });
    const inside = s.page.getByRole('menu', { name: 'New' }).getByRole('menuitem', { name: 'Notebook inside', exact: true });

    await s.page.getByRole('heading', { name: /^Notebooks/ }).click({ button: 'right' });
    await s.page.getByRole('menu', { name: 'Notebooks' }).getByRole('menuitem', { name: 'Add new notebook' }).click();
    await s.page.getByRole('textbox', { name: 'Name for the new notebook' }).fill('Deep 1');
    await s.page.keyboard.press('Enter');
    await visible(notebookRow(s.page, 'Deep 1'));
    for (let level = 2; level <= 10; level += 1) {
      await actions(`Deep ${String(level - 1)}`).click();
      await made.click();
      await inside.click();
      await s.page.getByRole('textbox', { name: 'Name for the new notebook' }).fill(`Deep ${String(level)}`);
      await s.page.keyboard.press('Enter');
      await visible(notebookRow(s.page, `Deep ${String(level)}`));
    }

    await actions('Deep 10').click();
    await visible(s.page.getByRole('menu', { name: 'Deep 10' }));
    await made.click();
    await visible(s.page.getByRole('menu', { name: 'New' }));
    expect(await inside.count()).toBe(0);
    await s.page.keyboard.press('Escape');

    const left = (name: string) =>
      notebookRow(s.page, name).evaluate((row) => row.getBoundingClientRect().left);
    for (let level = 2; level <= 10; level += 1) {
      expect(await left(`Deep ${String(level)}`)).toBeGreaterThan(await left(`Deep ${String(level - 1)}`));
    }
    const name = await notebookRow(s.page, 'Deep 10').evaluate((row) => row.getBoundingClientRect().width);
    expect(name).toBeGreaterThan(40);

    await actions('Deep 1').click();
    await s.page.getByRole('menuitem', { name: 'Delete notebook' }).click();
    const dialog = s.page.getByRole('dialog');
    await visible(dialog);
    await dialog.getByRole('button', { name: /^(Delete|Move)/ }).last().click();
    await gone(notebookRow(s.page, 'Deep 1'));
    await expect.poll(() => notebookRow(s.page, 'Deep 10').count()).toBe(0);
  }, STEP);

  it('pins an entry and a notebook, keeps both across a lock, and goes to each', async () => {
    const pinnedList = s.page.getByRole('list', { name: 'Bookmarks' });
    await openEntry(s.page, 'Walk up the hill');
    await s.page.getByRole('button', { name: 'Bookmark', exact: true }).click();
    await visible(pinnedList.getByRole('button', { name: /^Walk up the hill/ }));

    await tree(s.page).getByRole('button', { name: 'Actions for Archive', exact: true }).click();
    await s.page.getByRole('menuitem', { name: 'Bookmark', exact: true }).click();
    await visible(pinnedList.getByRole('button', { name: /^Archive/ }));

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await visible(pinnedList.getByRole('button', { name: /^Walk up the hill/ }));
    await visible(pinnedList.getByRole('button', { name: /^Archive/ }));

    await pinnedList.getByRole('button', { name: /^Walk up the hill/ }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Walk up the hill');

    await s.page.getByTestId('entry-pin-badge').click();
    await pinnedList.getByRole('button', { name: /^Archive/ }).click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Remove bookmark', exact: true }).click();
    await gone(pinnedList);
  }, STEP);

  it('makes a pin group from the +, pins an entry straight into it, colours it, keeps both across a lock, and deletes the group without unpinning', async () => {
    const pinnedList = s.page.getByRole('list', { name: 'Bookmarks' });
    await openEntry(s.page, 'First light');
    await s.page.getByRole('button', { name: 'Bookmark', exact: true }).click();
    await visible(pinnedList);

    await s.page.getByRole('button', { name: 'Add a group', exact: true }).click();
    await s.page.getByLabel('Name for the new group').fill('By Thursday');
    await s.page.keyboard.press('Enter');
    const group = pinnedList.getByRole('list', { name: 'By Thursday' });
    await visible(pinnedList.getByRole('button', { name: /By Thursday/ }));

    await openEntry(s.page, 'Walk up the hill');
    await s.page.getByRole('button', { name: 'Bookmark in', exact: true }).click();
    await s.page.getByRole('menu', { name: 'Bookmark in' }).getByRole('menuitem', { name: 'By Thursday' }).click();
    await visible(group.getByRole('button', { name: /^Walk up the hill/ }));
    await expect.poll(() => s.page.getByTestId('entry-pin-badge').textContent()).toBe('Bookmarked in By Thursday');

    await pinnedList.getByRole('button', { name: /By Thursday/ }).click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Change colour to' }).click();
    await s.page.getByRole('menuitemradio', { name: 'Fern' }).click();
    await expect.poll(() => pinnedList.getByTestId('pinned-group').getAttribute('data-colour')).toBe('fern');

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await visible(pinnedList.getByRole('list', { name: 'By Thursday' }).getByRole('button', { name: /^Walk up the hill/ }));
    await expect.poll(() => pinnedList.getByTestId('pinned-group').getAttribute('data-colour')).toBe('fern');

    await pinnedList.getByRole('button', { name: /By Thursday/ }).click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: 'Delete group' }).click();
    await gone(pinnedList.getByRole('button', { name: /By Thursday/ }));
    await visible(pinnedList.getByRole('button', { name: /^Walk up the hill/ }));

    for (const title of ['Walk up the hill', 'First light']) {
      await pinnedList.getByRole('button', { name: new RegExp(`^${title}`) }).click({ button: 'right' });
      await s.page.getByRole('menuitem', { name: 'Remove bookmark', exact: true }).click();
    }
    await gone(pinnedList);
  }, STEP);

  it('links with [[ by suggestion, writes a linked entry with Ctrl+click, and embeds one with ![[', async () => {
    await newEntry(s.page, { title: 'Wiki host', body: 'See ' });
    await s.page.keyboard.type('[[Walk up');
    const list = s.page.getByRole('listbox', { name: 'Entries and notebooks to link to' });
    await visible(list.getByRole('option', { name: /^Walk up the hill/ }));
    await s.page.keyboard.press('Tab');
    await gone(list);
    await visible(bodyField(s.page).getByRole('button', { name: 'Walk up the hill, link to an entry' }));
    await s.page.keyboard.type('and [[Walk up the hill|the hike]]');
    await visible(bodyField(s.page).getByRole('button', { name: 'the hike, link to an entry' }));

    await s.page.keyboard.type(' and [[Brand new idea]]');
    const unwritten = bodyField(s.page).getByRole('button', { name: 'Brand new idea, not written yet' });
    await visible(unwritten);
    await unwritten.click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Brand new idea');
    await bodyField(s.page).click();
    await s.page.keyboard.type('Written from a link.');
    await saved(s.page);

    await openEntry(s.page, 'Wiki host');
    await visible(bodyField(s.page).getByRole('button', { name: 'Brand new idea, link to an entry' }));
    await bodyField(s.page).click();
    await s.page.keyboard.press(END_OF_TEXT);
    await s.page.keyboard.press('Enter');
    await s.page.keyboard.type('![[Brand new');
    await visible(s.page.getByRole('listbox', { name: 'Entries to embed' }).getByRole('option', { name: /^Brand new idea/ }));
    await s.page.keyboard.press('Enter');
    const embed = bodyField(s.page).getByRole('group', { name: 'Embedded entry: Brand new idea' });
    await visible(embed);
    await visible(embed.getByText('Written from a link.'));
    expect(await embed.getByRole('textbox').getAttribute('aria-readonly')).toBe('true');
    await saved(s.page);

    for (const title of ['Wiki host', 'Brand new idea']) {
      await trashEntry(s.page, title);
      await gone(entryRow(s.page, title));
    }
  }, STEP);

  it('suggests from the project being written in first, and a name two projects share means this one’s', async () => {
    const actions = (name: string) => tree(s.page).getByRole('button', { name: `Actions for ${name}`, exact: true });
    for (const project of ['Project A', 'Project B']) await newNotebook(s.page, project);
    for (const project of ['Project A', 'Project B']) {
      await notebookRow(s.page, project).click();
      await newEntry(s.page, { title: 'Gorilla', body: `The one in ${project}.` });
    }
    await notebookRow(s.page, 'Project A').click();
    await newEntry(s.page, { title: 'Field notes', body: 'Saw ' });

    await s.page.keyboard.type('[[Gor');
    const list = s.page.getByRole('listbox', { name: 'Entries and notebooks to link to' });
    await expect.poll(() => list.getByRole('option').allTextContents()).toEqual([
      expect.stringMatching(/^GorillaProject A/),
      expect.stringMatching(/^GorillaProject B/),
    ]);
    await s.page.keyboard.type('illa]]');
    const link = bodyField(s.page).getByRole('button', { name: 'Gorilla, link to an entry' });
    await visible(link);
    await expect.poll(() => bodyField(s.page).getByRole('tooltip', { includeHidden: true }).first().textContent()).toBe('Project A / Gorilla');
    await saved(s.page);

    for (const project of ['Project A', 'Project B']) {
      await actions(project).click();
      await s.page.getByRole('menuitem', { name: 'Delete notebook' }).click();
      const dialog = s.page.getByRole('dialog');
      await visible(dialog);
      await dialog.getByRole('button', { name: /^(Delete|Move)/ }).last().click();
      await gone(notebookRow(s.page, project));
    }
  }, STEP);

  it('links to a section with [[Title#, goes to its heading, formats and links selected words, and keeps icons across a lock', async () => {
    await newEntry(s.page, { title: 'Long read', body: 'Intro words.' });
    for (const line of ['## Day two', 'Second day.', '## Day three', 'Third day.']) {
      await s.page.keyboard.press('Enter');
      await s.page.keyboard.type(line);
    }
    await saved(s.page);

    await newEntry(s.page, { title: 'Pointer', body: 'See ' });
    await s.page.keyboard.type('[[Long read#Day th');
    const sections = s.page.getByRole('listbox', { name: 'Sections to link to' });
    await visible(sections.getByRole('option', { name: /^Day three/ }));
    await s.page.keyboard.press('Enter');
    await visible(bodyField(s.page).getByRole('button', { name: 'Long read › Day three, link to an entry' }));
    await saved(s.page);

    await bodyField(s.page).getByRole('button', { name: 'Long read › Day three, link to an entry' }).click({ button: 'right' });
    await s.page.getByRole('menuitem', { name: /^Edit link/ }).click();
    const save = s.page.getByRole('dialog', { name: 'Edit link' }).getByRole('button', { name: 'Save', exact: true });
    await s.page.getByRole('textbox', { name: 'Words the link shows' }).fill('the last day');
    await save.click();
    const chip = bodyField(s.page).getByRole('button', { name: 'the last day, link to an entry' });
    await visible(chip);
    await saved(s.page);

    await chip.click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Long read');
    await expect
      .poll(() =>
        s.page.evaluate(() => {
          type Found = { textContent: string | null } | null;
          const where = (globalThis as unknown as { getSelection(): { anchorNode: { parentElement: { closest(s: string): Found } | null } | null } | null }).getSelection();
          return where?.anchorNode?.parentElement?.closest('h2')?.textContent ?? null;
        }),
      )
      .toBe('Day three');

    await bodyField(s.page).getByText('Intro words.').click({ position: { x: 2, y: 4 } });
    await s.page.keyboard.press('Home');
    for (let i = 0; i < 'Intro'.length; i += 1) await s.page.keyboard.press('Shift+ArrowRight');
    const bar = s.page.getByRole('toolbar', { name: 'Selected text' });
    await visible(bar);
    await bar.getByRole('button', { name: 'Bold' }).click();
    await visible(bodyField(s.page).locator('strong'));
    await bar.getByRole('button', { name: 'Link', exact: true }).click();
    await s.page.getByRole('radio', { name: /Journal link/ }).click();
    await visible(s.page.getByRole('combobox', { name: 'Entry or notebook to link to' }));
    await s.page.getByRole('radio', { name: /Web link/ }).click();
    await s.page.getByRole('textbox', { name: 'Web address' }).fill('example.org');
    await s.page.keyboard.press('Enter');
    await visible(bodyField(s.page).locator('a[href="https://example.org"]'));
    await saved(s.page);

    await bodyField(s.page).getByText('Third day.').click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.type(' Area $\\pi r^2$');
    await visible(bodyField(s.page).locator('math:not([display="block"])'));
    await s.page.keyboard.press('Enter');
    await s.page.keyboard.type('$$ ');
    const source = s.page.getByRole('textbox', { name: 'Formula, as TeX' });
    await visible(source);
    await source.fill('\\frac{1}{2}');
    await source.press('ControlOrMeta+Enter');
    await visible(bodyField(s.page).locator('math[display="block"] mfrac'));
    await saved(s.page);

    await s.page.getByRole('button', { name: 'Add icon', exact: true }).click();
    const picker = s.page.getByRole('dialog', { name: 'Icon for “Long read”' });
    await picker.getByRole('searchbox').fill('sun');
    await picker.getByRole('button', { name: 'sun', exact: true }).click();
    await gone(picker);
    await tree(s.page).getByRole('button', { name: 'Actions for Archive', exact: true }).click();
    await fromMenu(s.page, 'More', 'Add icon…');
    const books = s.page.getByRole('dialog', { name: 'Icon for “Archive”' });
    await books.getByRole('tab', { name: /Lucide/ }).click();
    await books.getByRole('searchbox').fill('archive');
    await books.getByRole('button', { name: 'archive', exact: true }).click();

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await expect.poll(() => entryRow(s.page, 'Long read').locator('[data-icon="emoji"]').textContent()).toBe('☀️');
    await visible(notebookRow(s.page, 'Archive').locator('[data-icon="lucide"]'));

    await tree(s.page).getByRole('button', { name: 'Actions for Archive', exact: true }).click();
    await fromMenu(s.page, 'More', 'Change icon…');
    await s.page.getByRole('button', { name: 'Remove icon' }).click();
    await gone(notebookRow(s.page, 'Archive').locator('[data-icon]'));
    for (const title of ['Pointer', 'Long read']) {
      await trashEntry(s.page, title);
      await gone(entryRow(s.page, title));
    }
  }, STEP);

  it('keeps the text from before a session, and restores it', async () => {
    await newNotebook(s.page, 'Drafts');
    await notebookRow(s.page, 'Drafts').click();
    await newEntry(s.page, { title: 'Second thoughts', body: 'What I first wrote.' });
    await newEntry(s.page, { title: 'Something else', body: 'Elsewhere.' });

    await openEntry(s.page, 'Second thoughts');
    await bodyField(s.page).click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.type(' Then changed my mind.');
    await saved(s.page);

    await s.page.getByRole('button', { name: 'History', exact: true }).click();
    const history = s.page.getByRole('dialog', { name: 'Earlier versions' });
    await visible(history);
    const was = history.getByRole('group', { name: "This version's text" });
    await visible(was.getByText('What I first wrote.', { exact: true }));
    expect(await was.getByTestId('history-removed').count()).toBe(0);
    await expect.poll(() => history.getByRole('group', { name: "The entry's text now" }).getByTestId('history-added').allTextContents()).toEqual([
      ' Then changed my mind.',
    ]);
    await visible(history.getByRole('listitem', { name: 'Today' }));
    await history.getByRole('button', { name: 'Restore this version' }).click();
    await gone(history);
    await expect.poll(() => bodyText(s.page)).toBe('What I first wrote.');

    await s.page.getByRole('button', { name: 'History', exact: true }).click();
    await visible(history.getByText(/Before a restore/));
    await expect.poll(() => history.getByRole('list', { name: 'Versions' }).getByRole('button').count()).toBe(2);
    await history.getByRole('button', { name: 'Close', exact: true }).click();
    await gone(history);

    await newEntry(s.page, { title: 'Long letter', body: Array.from({ length: 40 }, (_, i) => `L${String(i + 1)}`).join('\n') });
    await openEntry(s.page, 'Something else');
    await openEntry(s.page, 'Long letter');
    await bodyField(s.page).getByText('L1', { exact: true }).click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.type(Array.from({ length: 8 }, (_, i) => `\nA${String(i + 1)}`).join(''));
    await saved(s.page);
    await s.page.getByRole('button', { name: 'History', exact: true }).click();
    const left = history.getByRole('group', { name: "This version's text" });
    const right = history.getByRole('group', { name: "The entry's text now" });
    await visible(left.getByText('L12', { exact: true }));
    type Box = { scrollTop: number; children: ArrayLike<{ textContent: string | null; offsetTop: number }> };
    const topOf = (side: typeof left, line: string) =>
      side.evaluate((element, words) => {
        const box = element as unknown as Box;
        const found = Array.from(box.children).find((el) => el.textContent === words)!;
        return found.offsetTop - box.scrollTop;
      }, line);
    await left.evaluate((element) => {
      const box = element as unknown as Box;
      box.scrollTop = Array.from(box.children).find((el) => el.textContent === 'L12')!.offsetTop;
    });
    expect(await topOf(left, 'L12')).toBeLessThan(2);
    await expect.poll(async () => Math.abs((await topOf(right, 'L12')) - (await topOf(left, 'L12'))), { timeout: 10_000 }).toBeLessThan(2);
    await history.getByRole('button', { name: 'Forget all earlier versions' }).click();
    await history.getByRole('button', { name: 'Forget them' }).click();
    await visible(history.getByText('No earlier versions of this entry are kept.'));
    await history.getByRole('button', { name: 'Close', exact: true }).click();
    await gone(history);
    await trashEntry(s.page, 'Long letter');
  }, STEP);

  it('records which words each sitting wrote and how much it deleted, and not the deleted text', async () => {
    const title = 'Written in three sittings';
    const add = async (words: string): Promise<void> => {
      await openEntry(s.page, 'Something else');
      await openEntry(s.page, title);
      await bodyField(s.page).click();
      await s.page.keyboard.press(END_OF_TEXT);
      await s.page.keyboard.type(words);
      await saved(s.page);
    };
    await newEntry(s.page, { title, body: 'First sitting.' });
    await add(' Second one.');
    await add(' Third, zebra');
    for (let i = 0; i < 5; i += 1) await s.page.keyboard.press('Backspace');
    await saved(s.page);
    // Opened and only read: no trace of that sitting.
    await openEntry(s.page, 'Something else');
    await openEntry(s.page, title);
    await s.page.getByRole('button', { name: 'History', exact: true }).click();
    const history = s.page.getByRole('dialog', { name: 'Earlier versions' });
    await history.getByRole('button', { name: 'Forget all earlier versions' }).click();
    await history.getByRole('button', { name: 'Forget them' }).click();
    await visible(history.getByText('No earlier versions of this entry are kept.'));
    await history.getByRole('button', { name: 'Close', exact: true }).click();
    await gone(history);
    await lock(s.page);

    const sessions = new VaultSessionManager(await loadArgon2id());
    const handle = await sessions.unlock(s.container, utf8(FIXTURE_PASSWORD));
    let body: Uint8Array;
    try {
      const entries = sessions.require(handle);
      const row = entries.list().find((e) => e.title === title)!;
      body = entries.get(row.docId)!.bodyState;
    } finally {
      await sessions.lock();
    }
    const doc = documentFrom(body);
    const sittings = [...doc.store.clients.values()].map((parts) => ({
      words: parts.map((part) => ('content' in part ? ((part.content as { str?: string }).str ?? '') : '')).join(''),
      deleted: parts.filter((part) => part.deleted).reduce((sum, part) => sum + part.length, 0),
    }));
    expect(sittings).toHaveLength(3);
    const sitting = (words: string) => sittings.find((one) => one.words.includes(words));
    expect(sitting('First')?.words).not.toContain('Second');
    expect(sitting('Second')?.words).not.toContain('Third');
    // A space typed at the end of a line is replaced as typing goes on, so the count is a few over.
    expect(sitting('Third')?.deleted).toBeGreaterThanOrEqual('zebra'.length);
    expect(sitting('Third')?.deleted).toBeLessThan('zebra'.length + 5);
    expect(Buffer.from(body).includes(' sitting.')).toBe(true);
    expect(Buffer.from(body).includes('zebra')).toBe(false);

    await unlock(s.page, FIXTURE_PASSWORD);
    await trashEntry(s.page, title);
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await s.page.getByRole('button', { name: `Delete ${title} forever` }).click();
    await s.page.getByRole('alertdialog').getByRole('button', { name: 'Delete forever', exact: true }).click();
    await gone(s.page.getByRole('button', { name: `Restore ${title}` }));
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
  }, STEP);

  it('checks spelling inside the journal, reads without changing anything, and history says what changed', async () => {
    await openSettings(s.page, 'Writing');
    const checking = s.page.getByRole('switch', { name: /^Check spelling/ });
    expect(await checking.isChecked()).toBe(false);
    await checking.click();
    await expect.poll(() => checking.isChecked()).toBe(true);
    await closeSettings(s.page);
    const underlined = bodyField(s.page).locator('[data-misspelled]');
    await newEntry(s.page, { title: 'Spelling and reading', body: 'I recieved a letter from Ottoline about the garden.' });
    await saved(s.page);
    await expect.poll(() => underlined.allTextContents(), { timeout: 10_000 }).toEqual(['recieved', 'Ottoline']);

    await underlined.filter({ hasText: 'recieved' }).click({ button: 'right' });
    await s.page.getByRole('menu', { name: 'Writing' }).getByRole('menuitem', { name: 'received', exact: true }).click();
    await expect.poll(() => bodyText(s.page)).toContain('I received a letter');
    await underlined.filter({ hasText: 'Ottoline' }).click({ button: 'right' });
    await s.page.getByRole('menu', { name: 'Writing' }).getByRole('menuitem', { name: 'Add “Ottoline” to dictionary' }).click();
    await expect.poll(() => underlined.count()).toBe(0);
    await saved(s.page);

    await s.page.getByRole('group', { name: 'Editing' }).getByRole('button', { name: 'Reading' }).click();
    await visible(s.page.getByText('Reading mode is on'));
    await bodyField(s.page).click();
    await s.page.keyboard.type(' typed while reading');
    await titleField(s.page).click();
    await s.page.keyboard.type(' and here');
    expect(await bodyText(s.page)).not.toContain('typed while reading');
    expect(await titleField(s.page).inputValue()).toBe('Spelling and reading');

    await trashEntry(s.page, 'Spelling and reading');
    await visible(s.page.getByRole('status').filter({ hasText: 'Switch to editing to change this.' }));
    await visible(entryRow(s.page, 'Spelling and reading'));
    await visible(s.page.getByRole('button', { name: 'History', exact: true, disabled: true }));
    expect(await s.page.locator('span[title="No earlier versions yet"]').getByRole('button', { name: 'History' }).count()).toBe(1);
    await openSettings(s.page);
    await visible(s.page.getByText('Reading mode is off'));
    await closeSettings(s.page);
    await openEntry(s.page, 'Spelling and reading');
    expect(
      await s.page.getByRole('group', { name: 'Editing' }).getByRole('button', { name: 'Reading' }).getAttribute('aria-pressed'),
    ).toBe('false');

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Spelling and reading');
    expect(
      await s.page.getByRole('group', { name: 'Editing' }).getByRole('button', { name: 'Reading' }).getAttribute('aria-pressed'),
    ).toBe('false');
    await s.page.waitForTimeout(1_000);
    expect(await underlined.count()).toBe(0);

    await bodyField(s.page).click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.type(' The roses came up.');
    await saved(s.page);
    await s.page.getByRole('button', { name: 'History', exact: true }).click();
    const history = s.page.getByRole('dialog', { name: 'Earlier versions' });
    await visible(history.getByRole('list', { name: 'Versions' }).getByText('Changed after it: added “The roses came up.”').first());
    await history.getByRole('button', { name: 'Close', exact: true }).click();
    await gone(history);
  }, STEP);

  it('adds a web page to an entry as a PDF, drawn with nothing run and nothing reaching this network, and asks before a link leaves', async () => {
    const heard: string[] = [];
    const beacon = createServer((request, response) => {
      heard.push(request.url ?? '');
      response.end('ok');
    });
    await new Promise<void>((resolve) => beacon.listen(0, '127.0.0.1', resolve));
    const base = `http://127.0.0.1:${String((beacon.address() as AddressInfo).port)}`;
    try {
      await fetch(`${base}/self-check`);
      expect(heard).toEqual(['/self-check']);
      heard.length = 0;

      await s.app.evaluate(({ session }, beaconBase) => {
        const web = session.fromPartition('wrenmi-web-pictures', { cache: false });
        const words =
          'The rivers of the north run cold and clear through the long valleys, fed by snow that lies on the high ' +
          'ground well into the summer months, and every village along them keeps a story about the year the water rose.';
        web.protocol.handle('https', (request) => {
          const url = new URL(request.url);
          if (url.hostname !== 'news.example') return new Response(null, { status: 404 });
          if (url.pathname === '/s.css') return new Response('p { color: rgb(1, 2, 3) }', { headers: { 'content-type': 'text/css' } });
          return new Response(
            `<html><head><title>Rivers of the north</title><link rel="stylesheet" href="/s.css"></head><body><article>` +
              `<p>${words} <a href="https://example.invalid/more">Read more</a></p>` +
              `<img src="${beaconBase}/picture"><iframe src="${beaconBase}/frame"></iframe>` +
              `<script>fetch('${beaconBase}/script')</script></article></body></html>`,
            { headers: { 'content-type': 'text/html; charset=utf-8' } },
          );
        });
      }, base);

      await newEntry(s.page, { title: 'Reading list', body: 'Pages to keep.' });
      await s.page.getByRole('button', { name: 'Attach', exact: true }).click();
      await s.page.getByRole('dialog', { name: 'Attach to this entry' }).getByRole('button', { name: 'Web page' }).click();
      const dialog = s.page.getByRole('dialog', { name: 'Add a web page' });
      const address = dialog.getByRole('textbox', { name: 'Address' });

      await address.fill(`https://127.0.0.1:${base.split(':').at(-1) ?? ''}/`);
      await dialog.getByRole('button', { name: 'Add page' }).click();
      await visible(dialog.getByRole('alert'));
      expect(heard).toEqual([]);

      await address.fill('news.example/rivers');
      await dialog.getByRole('button', { name: 'Add page' }).click();
      await gone(dialog, 60_000);
      const card = bodyField(s.page).getByRole('group', { name: 'File: Rivers of the north.pdf' });
      await visible(card);
      await saved(s.page);

      await card.getByRole('button', { name: 'More for Rivers of the north.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Preview', exact: true }).click();
      const panel = s.page.getByRole('dialog', { name: 'Preview: Rivers of the north.pdf' });
      await visible(panel);
      const insideViewer = (code: string) =>
        s.app.evaluate(async ({ webContents }, script) => {
          const view = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith('wrenmi-pdf://'));
          return view === undefined ? null : ((await view.executeJavaScript(script as string, true)) as unknown);
        }, code);
      await expect.poll(() => insideViewer('document.body.dataset.state'), { timeout: 30_000 }).toBe('shown');
      expect(Number(await insideViewer('document.body.dataset.pages'))).toBeGreaterThanOrEqual(1);
      await expect.poll(() => insideViewer(`document.querySelector('a.pdf-link')?.getAttribute('href') ?? null`)).toBe('https://example.invalid/more');
      await insideViewer(`document.querySelector('a.pdf-link').click()`);
      const asked = s.page.getByRole('dialog', { name: 'Open this link?' });
      await visible(asked.getByText('https://example.invalid/more', { exact: true }));
      await asked.getByRole('button', { name: 'Cancel' }).click();
      await gone(asked);
      await visible(card.getByText('From web', { exact: true }));
      await visible(card.getByRole('button', { name: /news\.example/ }));
      await panel.getByRole('button', { name: 'Close', exact: true }).click();
      await gone(panel);

      expect(heard).toEqual([]);

      await card.getByRole('button', { name: 'More for Rivers of the north.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Edit' }).click();
      await s.page.getByRole('menu', { name: 'Edit' }).getByRole('menuitem', { name: 'Name and description…' }).click();
      const describing = s.page.getByRole('dialog', { name: 'Name and description' });
      await describing.getByRole('textbox', { name: 'Description (optional)' }).fill('The article starts on page two.');
      await describing.getByRole('button', { name: 'Save' }).click();
      await gone(describing);
      await card.getByRole('button', { name: 'More for Rivers of the north.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Edit' }).click();
      await s.page.getByRole('menu', { name: 'Edit' }).getByRole('menuitem', { name: 'Tags…' }).click();
      const tagging = s.page.getByRole('dialog', { name: 'Tags' });
      await tagging.getByRole('textbox').fill('rivers');
      await tagging.getByRole('textbox').press('Enter');
      await tagging.getByRole('button', { name: 'Save' }).click();
      await gone(tagging);

      await lock(s.page);
      await unlock(s.page, FIXTURE_PASSWORD);
      await openEntry(s.page, 'Reading list');
      const back = bodyField(s.page).getByRole('group', { name: 'File: Rivers of the north.pdf' });
      await visible(back);
      await visible(back.getByText('The article starts on page two.'));
      await visible(back.getByLabel('Tags').getByText('rivers'));
      await visible(
        s.page.getByRole('list', { name: 'Tags on this entry' }).getByRole('button', { name: 'Remove tag rivers from Rivers of the north.pdf' }),
      );
      await visible(back.getByText('From web', { exact: true }));
      const kept = bodyField(s.page).getByRole('group', { name: 'File: Rivers of the north.pdf' });
      await kept.getByRole('button', { name: 'More for Rivers of the north.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Remove from entry', exact: true }).click();
      await gone(kept);
      await saved(s.page);

      const three = join(s.workspace, 'Three pages.pdf');
      writeFileSync(three, pagesPdf(['CANARY-PAGE-ONE', 'CANARY-PAGE-TWO', 'CANARY-PAGE-THREE']));
      await bodyField(s.page).click();
      await s.page.locator('label', { hasText: 'Add file…' }).locator('input[type="file"]').setInputFiles(three);
      const threeCard = bodyField(s.page).getByRole('group', { name: 'File: Three pages.pdf' });
      await visible(threeCard, 60_000);
      await saved(s.page);
      await threeCard.getByRole('button', { name: 'More for Three pages.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Edit' }).click();
      await s.page.getByRole('menu', { name: 'Edit' }).getByRole('menuitem', { name: 'Choose pages…' }).click();
      const choosing = s.page.getByRole('dialog', { name: 'Preview: Three pages.pdf' });
      await visible(choosing.getByRole('button', { name: 'Keep selected pages' }));
      await expect.poll(() => insideViewer(`document.querySelectorAll('[role="checkbox"][aria-checked="true"]').length`), { timeout: 30_000 }).toBe(3);
      const keptSaid = () => choosing.getByRole('toolbar', { name: 'Choose pages' }).getByRole('status').textContent();
      await expect.poll(keptSaid, { timeout: 10_000 }).toBe('3 of 3 pages kept');
      await insideViewer(`document.querySelector('[role="checkbox"][aria-label="Page 1"]').click()`);
      await expect.poll(keptSaid, { timeout: 10_000 }).toBe('2 of 3 pages kept');
      await choosing.getByRole('button', { name: 'Keep selected pages' }).click();
      await gone(choosing, 60_000);
      await saved(s.page);

      const out = join(s.workspace, 'kept-pages.pdf');
      await chooseOnSave(s, out);
      await threeCard.getByRole('button', { name: 'More for Three pages.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Download PDF…', exact: true }).click();
      const unencrypted = s.page.getByRole('dialog', { name: 'Download without encryption' });
      await visible(unencrypted);
      await unencrypted.getByRole('button', { name: 'Download', exact: true }).click();
      await expect.poll(() => readdirSync(s.workspace).includes('kept-pages.pdf'), { timeout: 30_000 }).toBe(true);
      const words = wordsInPdf(readFileSync(out), (data) => inflateSync(data));
      expect(words).toContain('CANARY-PAGE-TWO');
      expect(words).toContain('CANARY-PAGE-THREE');
      expect(words).not.toContain('CANARY-PAGE-ONE');
      expect(readFileSync(out).toString('latin1').match(/\/Type\s*\/Page\b/g)).toHaveLength(2);

      await threeCard.getByRole('button', { name: 'More for Three pages.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Remove from entry', exact: true }).click();
      await gone(threeCard);
      await saved(s.page);
    } finally {
      await s.app.evaluate(({ session }) => session.fromPartition('wrenmi-web-pictures', { cache: false }).protocol.unhandle('https'));
      await new Promise<void>((resolve) => beacon.close(() => resolve()));
    }

    await s.app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = (url: string) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    const opened = () => s.app.evaluate(() => [...((globalThis as { opened?: string[] }).opened ?? [])]);
    const body = bodyField(s.page);
    await body.click();
    await s.page.keyboard.press(END_OF_TEXT);
    await s.page.keyboard.press('Enter');
    await body.evaluate((editor, text) => {
      const browser = globalThis as unknown as {
        DataTransfer: new () => { setData(type: string, value: string): void };
        ClipboardEvent: new (type: string, init: Record<string, unknown>) => object;
      };
      const data = new browser.DataTransfer();
      data.setData('text/plain', text);
      (editor as unknown as { dispatchEvent(event: object): boolean }).dispatchEvent(
        new browser.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, 'Read **the source** at [the river page](https://example.invalid/rivers).\n');
    const link = body.locator('a', { hasText: 'the river page' });
    await visible(link);
    expect(await link.evaluate((a) => (globalThis as unknown as { getComputedStyle(e: unknown): { cursor: string } }).getComputedStyle(a).cursor)).toBe('pointer');

    await link.click();
    const question = s.page.getByRole('dialog', { name: 'Open this link?' });
    await visible(question.getByText('https://example.invalid/rivers', { exact: true }));
    await question.getByRole('button', { name: 'Cancel' }).click();
    await gone(question);
    expect(await opened()).toEqual([]);

    await link.click();
    await s.page.getByRole('dialog', { name: 'Open this link?' }).getByRole('button', { name: 'Open link' }).click();
    await expect.poll(opened).toEqual(['https://example.invalid/rivers']);

    await link.click({ modifiers: ['ControlOrMeta'] });
    await expect.poll(opened).toEqual(['https://example.invalid/rivers', 'https://example.invalid/rivers']);
    await expect.poll(() => s.page.getByRole('dialog', { name: 'Open this link?' }).count()).toBe(0);
    await saved(s.page);
  }, STEP);

  it('exports the open entry as a PDF, an OpenDocument file, a Word document and a web page, asking first that it will not be encrypted', async () => {
    const out = join(s.workspace, 'documents');
    mkdirSync(out);
    await newNotebook(s.page, 'Letters');
    await notebookRow(s.page, 'Letters').click();
    await newEntry(s.page, { title: 'A letter home', body: 'Dear Ada, eggs and milk.' });
    const small = join(s.workspace, 'coupe.png');
    const scaled = await s.app.evaluate(
      ({ nativeImage }, from) => nativeImage.createFromPath(from).resize({ width: 32 }).toPNG().toString('base64'),
      join(root, 'fixtures', 'attachments', 'yellow-coupe.png'),
    );
    writeFileSync(small, Buffer.from(scaled, 'base64'));
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add image…' }).locator('input[type="file"]').setInputFiles(small);
    await visible(bodyField(s.page).getByRole('img').first(), 60_000);
    await saved(s.page);

    const exportAs = async (label: string, file: string, said: string, first = false) => {
      await chooseOnSave(s, join(out, file));
      await s.page.getByRole('button', { name: 'Export as…', exact: true }).click();
      await s.page.getByRole('menu', { name: 'Export as' }).getByRole('menuitem', { name: label, exact: true }).click();
      const question = s.page.getByRole('dialog', { name: 'Export without encryption' });
      if (first) {
        await visible(question);
        await question.getByRole('checkbox', { name: /Don.t show this again/ }).check();
        await question.getByRole('button', { name: 'Export', exact: true }).click();
      }
      await visible(s.page.getByText(said, { exact: true }), 60_000);
      expect(await question.count()).toBe(0);
      return readFileSync(join(out, file));
    };

    const pdf = await exportAs('PDF', 'letter.pdf', 'Exported as a PDF', true);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const raw = pdf.toString('latin1');
    expect(raw).not.toMatch(/\/Creator|\/Producer|Chromium|Skia/);
    const dates = /\/CreationDate \(D:(\d{14})Z\)\/ModDate \(D:(\d{14})Z\)/.exec(raw);
    expect(dates).not.toBeNull();
    const modified = dates![2]!;
    const utc = Date.UTC(+modified.slice(0, 4), +modified.slice(4, 6) - 1, +modified.slice(6, 8), +modified.slice(8, 10), +modified.slice(10, 12), +modified.slice(12, 14));
    expect(Math.floor(statSync(join(out, 'letter.pdf')).mtimeMs / 1000)).toBe(utc / 1000);
    const title = Buffer.from('A letter home', 'utf16le').swap16().toString('hex').toUpperCase();
    expect(raw).toContain(`/Title <FEFF${title}>`);
    expect(raw).toMatch(/\/Subtype\s*\/Image/);

    const odt = await exportAs('OpenDocument (.odt)', 'letter.odt', 'Exported as an OpenDocument file');
    expect(odt.subarray(30, 38).toString('latin1')).toBe('mimetype');
    expect(odt.subarray(38, 77).toString('latin1')).toBe('application/vnd.oasis.opendocument.text');
    expect(odt.includes(Buffer.from('Pictures/'))).toBe(true);

    const docx = await exportAs('Word (.docx)', 'letter.docx', 'Exported as a Word document');
    expect(docx.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(docx.includes(Buffer.from('docProps/'))).toBe(false);
    expect(docx.includes(Buffer.from('word/media/'))).toBe(true);

    const html = (await exportAs('Web page (.html)', 'letter.html', 'Exported as a web page')).toString('utf8');
    expect(html).toContain('<h1 class="title">A letter home</h1>');
    expect(html).toContain('Dear Ada, eggs and milk.');
    // The picture is carried in the page itself, in whichever form it was stored.
    expect(html).toMatch(/<img [^>]*src="data:image\/(png|webp);base64,/);

    expect(readdirSync(out).sort()).toEqual(['letter.docx', 'letter.html', 'letter.odt', 'letter.pdf']);
  }, STEP);

  it('adds a numbered note on selected words, tagged, goes to it and back, keeps it across a lock, writes it as a footnote, exports it or leaves it out', async () => {
    await newEntry(s.page, { title: 'Belém', body: 'We ate custard tarts.' });
    await bodyField(s.page).getByText('We ate custard tarts.').click({ position: { x: 2, y: 4 } });
    await s.page.keyboard.press('End');
    await s.page.keyboard.press('ArrowLeft');
    for (let i = 0; i < 'tarts'.length; i += 1) await s.page.keyboard.press('Shift+ArrowLeft');
    const bar = s.page.getByRole('toolbar', { name: 'Selected text' });
    await bar.getByRole('button', { name: 'Add note', exact: true }).click();
    const box = s.page.getByRole('dialog', { name: 'Add note' });
    await visible(box);
    await box.getByRole('textbox', { name: 'Note' }).click();
    await s.page.keyboard.type('From the bakery by the monastery.');
    await box.getByRole('textbox', { name: 'Tags' }).fill('bakeries');
    await s.page.keyboard.press('Enter');
    await visible(box.getByRole('list', { name: 'Tags on this note' }).getByText('bakeries', { exact: true }));
    await box.getByRole('button', { name: 'Add note', exact: true }).click();
    await gone(box);
    const entryTags = s.page.getByRole('list', { name: 'Tags on this entry' });
    await visible(entryTags.getByText('bakeries', { exact: true }));

    const place = bodyField(s.page).getByRole('link', { name: 'Note 1', exact: true });
    await visible(place);
    const notes = s.page.getByRole('region', { name: 'Notes', exact: true });
    await visible(notes.getByText('From the bakery by the monastery.', { exact: true }));
    await saved(s.page);

    await place.click();
    const back = notes.getByRole('button', { name: 'Back to note 1 in the text', exact: true });
    await expect.poll(() => back.evaluate((el) => el === (el.ownerDocument as { activeElement: unknown }).activeElement)).toBe(true);
    await back.click();
    await expect.poll(() => bodyField(s.page).evaluate((el) => el === (el.ownerDocument as { activeElement: unknown }).activeElement)).toBe(true);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Belém');
    await visible(bodyField(s.page).getByRole('link', { name: 'Note 1', exact: true }));
    await visible(notes.getByText('From the bakery by the monastery.', { exact: true }));

    await s.page.getByRole('button', { name: 'As written' }).click();
    await expect
      .poll(async () => (await s.page.getByRole('textbox', { name: 'Entry text as Markdown' }).textContent()) ?? '', { timeout: 30_000 })
      .toContain('We ate custard tarts[^1].');
    expect(await s.page.getByRole('textbox', { name: 'Entry text as Markdown' }).textContent()).toContain('[^1]: From the bakery by the monastery.');
    await s.page.getByRole('button', { name: 'Formatted' }).click();
    await visible(bodyField(s.page));

    const out = join(s.workspace, 'notes-out');
    mkdirSync(out);
    const exportHtml = async (file: string, withNotes: boolean) => {
      await chooseOnSave(s, join(out, file));
      await s.page.getByRole('button', { name: 'Export as…', exact: true }).click();
      const menu = s.page.getByRole('menu', { name: 'Export as' });
      const include = menu.getByRole('menuitemcheckbox', { name: 'Include notes' });
      await expect.poll(() => include.getAttribute('aria-checked')).toBe('true');
      if (!withNotes) {
        await include.click();
        await expect.poll(() => include.getAttribute('aria-checked')).toBe('false');
      }
      await menu.getByRole('menuitem', { name: 'Web page (.html)', exact: true }).click();
      await visible(s.page.getByText('Exported as a web page', { exact: true }).last(), 60_000);
      await expect.poll(() => existsSync(join(out, file))).toBe(true);
      return readFileSync(join(out, file), 'utf8');
    };
    const withNotes = await exportHtml('with.html', true);
    expect(withNotes).toContain('<sup class="note-ref"><a href="#note-1" id="ref-1">[1]</a></sup>');
    expect(withNotes).toContain('From the bakery by the monastery.');
    const without = await exportHtml('without.html', false);
    expect(without).toContain('We ate custard tarts.');
    expect(without).not.toContain('From the bakery');
    expect(without).not.toContain('<sup class="note-ref"');

    const note = notes.getByRole('listitem').filter({ hasText: 'From the bakery' });
    await note.hover();
    await note.getByRole('button', { name: 'Edit note 1', exact: true }).click();
    const editing = s.page.getByRole('dialog', { name: 'Note 1' });
    await editing.getByRole('textbox', { name: 'Note' }).click();
    await s.page.keyboard.press('End');
    await s.page.keyboard.type(' Still warm.');
    await editing.getByRole('button', { name: 'Save', exact: true }).click();
    await gone(editing);
    await visible(notes.getByText('From the bakery by the monastery. Still warm.', { exact: true }));
    await visible(notes.getByRole('list', { name: 'Tags on note 1' }));
    await entryTags.getByRole('button', { name: 'Remove tag bakeries', exact: true }).click();
    await gone(notes.getByRole('list', { name: 'Tags on note 1' }));
    await note.hover();
    await note.getByRole('button', { name: 'Delete note 1', exact: true }).click();
    const asking = s.page.getByRole('dialog', { name: 'Delete note 1' });
    await asking.getByRole('button', { name: 'Delete', exact: true }).click();
    await gone(notes);
    expect(await bodyField(s.page).getByRole('link', { name: 'Note 1' }).count()).toBe(0);
    await saved(s.page);
    const history = s.page.getByRole('button', { name: 'History', exact: true });
    if (await history.isEnabled()) {
      await history.click();
      const versions = s.page.getByRole('dialog', { name: 'Earlier versions' });
      await versions.getByRole('button', { name: 'Forget all earlier versions' }).click();
      await versions.getByRole('button', { name: 'Forget them' }).click();
      await versions.getByRole('button', { name: 'Close', exact: true }).click();
      await gone(versions);
    }
    await trashEntry(s.page, 'Belém');
    await gone(entryRow(s.page, 'Belém'));
    await s.page.getByRole('button', { name: 'Trash', exact: true }).click();
    await s.page.getByRole('list', { name: 'Entries in the trash' }).getByRole('button', { name: 'Delete Belém forever' }).click();
    await s.page.getByRole('alertdialog', { name: 'Delete Belém forever' }).getByRole('button', { name: 'Delete forever', exact: true }).click();
    await gone(s.page.getByRole('list', { name: 'Entries in the trash' }).getByRole('button', { name: 'Restore Belém' }));
    await s.page.getByRole('button', { name: 'Back to the journal', exact: true }).click();
  }, STEP);

  it('makes an entry a to-do, reminds in the window when it is due, ticks it from the list, and keeps it across a lock', async () => {
    const pad = (n: number) => String(n).padStart(2, '0');
    const now = new Date();
    const today = `${String(now.getFullYear())}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    await newNotebook(s.page, 'Errands');
    await notebookRow(s.page, 'Errands').click();
    await newEntry(s.page, { title: 'Buy eggs', body: 'A dozen, free range.' });

    await s.page.getByRole('button', { name: 'Due date', exact: true }).click();
    const strip = s.page.getByRole('group', { name: 'To-do' });
    await visible(strip);
    const calendar = strip.getByRole('dialog', { name: 'Due date' });
    await visible(calendar);
    await expect.poll(() => calendar.evaluate((el) => el.contains(el.ownerDocument.activeElement))).toBe(true);
    await s.page.keyboard.press('Enter');
    await calendar.getByRole('button', { name: 'Done', exact: true }).click();
    await gone(calendar);
    await visible(strip.getByRole('button', { name: /^Due / }));
    await saved(s.page);

    const reminder = s.page.getByRole('status').filter({ hasText: 'due today' });
    await visible(reminder);
    expect(await reminder.textContent()).not.toContain('Buy eggs');

    await s.page.getByRole('button', { name: 'Show them', exact: true }).click();
    await visible(s.page.getByRole('region', { name: 'Today' }).getByRole('button', { name: 'Buy eggs', exact: true }));
    await s.page.getByRole('checkbox', { name: 'Done: Buy eggs', exact: true }).click();
    await expect.poll(() => strip.getByRole('checkbox', { name: 'Done' }).isChecked()).toBe(true);
    await saved(s.page);
    await gone(reminder);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Buy eggs');
    const back = s.page.getByRole('group', { name: 'To-do' });
    await visible(back);
    expect(await back.getByRole('checkbox', { name: 'Done' }).isChecked()).toBe(true);
    await back.getByRole('button', { name: /^Due / }).click();
    const chosen = back.getByRole('dialog', { name: 'Due date' }).getByRole('button', { pressed: true });
    expect(await chosen.count()).toBe(1);
    expect(await chosen.textContent()).toBe(String(Number(today.slice(8))));
    await s.page.keyboard.press('Escape');
    await gone(s.page.getByRole('button', { name: 'Due', exact: true }));
    expect(await s.page.getByText('due today').count()).toBe(0);
  }, STEP);

  it('adds audio as clips, plays each from memory, makes one the main audio beside the title, and keeps it across a lock', async () => {
    await newNotebook(s.page, 'Sounds');
    await notebookRow(s.page, 'Sounds').click();
    await newEntry(s.page, { title: 'Birdsong', body: 'Two recordings from the walk.' });
    const birds = join(s.workspace, 'Birds.mp3');
    const rain = join(s.workspace, 'Rain.m4a');
    writeFileSync(birds, readFileSync(join(root, 'fixtures', 'audio', 'tone.mp3')));
    writeFileSync(rain, readFileSync(join(root, 'fixtures', 'audio', 'tone.m4a')));
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add audio…' }).locator('input[type="file"]').setInputFiles([birds, rain]);

    const birdsClip = bodyField(s.page).getByRole('group', { name: 'Audio: Birds' });
    const rainClip = bodyField(s.page).getByRole('group', { name: 'Audio: Rain' });
    await visible(birdsClip, 60_000);
    await visible(rainClip, 60_000);
    await saved(s.page);

    await expect.poll(() => birdsClip.getByText(/ · 0:01 · /).count(), { timeout: 30_000 }).toBe(1);
    await expect.poll(() => rainClip.getByText(/ · 0:01 · /).count(), { timeout: 30_000 }).toBe(1);
    expect(await s.page.getByRole('button', { name: /main audio/ }).count()).toBe(0);

    await birdsClip.getByRole('button', { name: 'Play Birds', exact: true }).click();
    await visible(birdsClip.getByRole('button', { name: 'Pause Birds', exact: true }));
    await visible(birdsClip.getByRole('button', { name: 'Play Birds', exact: true }), 30_000);

    await birdsClip.getByText('Birds', { exact: true }).click();
    await s.page.evaluate(() => {
      const page = globalThis as unknown as {
        drags: number;
        document: { addEventListener: (type: string, listener: () => void, capture: boolean) => void };
      };
      page.drags = 0;
      page.document.addEventListener('dragstart', () => (page.drags += 1), true);
    });
    const timeline = birdsClip.getByRole('slider', { name: 'Position in Birds' });
    const box = (await timeline.boundingBox())!;
    await s.page.mouse.move(box.x + 4, box.y + box.height / 2);
    await s.page.mouse.down();
    await s.page.mouse.move(box.x + box.width * 0.4, box.y + box.height / 2, { steps: 8 });
    await s.page.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2, { steps: 8 });
    await s.page.mouse.up();
    expect(await s.page.evaluate(() => (globalThis as unknown as { drags: number }).drags)).toBe(0);
    await expect.poll(async () => Number(await timeline.inputValue())).toBeGreaterThan(0.3);
    expect(await bodyField(s.page).getByRole('group', { name: /^Audio: / }).evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')))).toEqual([
      'Audio: Birds',
      'Audio: Rain',
    ]);

    await rainClip.getByRole('button', { name: 'More for Rain', exact: true }).click();
    await s.page.getByRole('menu', { name: 'Audio' }).getByRole('menuitem', { name: 'Make main audio', exact: true }).click();
    const main = s.page.getByRole('button', { name: 'Play main audio, Rain', exact: true });
    await visible(main);
    await saved(s.page);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Birdsong');
    await visible(main, 60_000);
    await expect.poll(() => main.isDisabled(), { timeout: 30_000 }).toBe(false);
    await main.click();
    await visible(bodyField(s.page).getByRole('group', { name: 'Audio: Rain' }).getByRole('button', { name: 'Pause Rain', exact: true }));

    const rainAgain = bodyField(s.page).getByRole('group', { name: 'Audio: Rain' });
    await rainAgain.getByRole('button', { name: 'Pause Rain', exact: true }).click();
    await rainAgain.getByRole('button', { name: 'Repeat Rain', exact: true }).click();
    await expect.poll(() => rainAgain.getByRole('button', { name: 'Repeat Rain', exact: true }).getAttribute('aria-pressed')).toBe('true');
    await saved(s.page);
    await openSettings(s.page, 'Look & feel');
    const autoplay = s.page.getByRole('switch', { name: /Play main audio when an entry opens/ });
    expect(await autoplay.isChecked()).toBe(false);
    await pick(autoplay);
    await closeSettings(s.page);

    await openEntry(s.page, 'Buy eggs');
    await openEntry(s.page, 'Birdsong');
    const playing = s.page.getByRole('button', { name: 'Pause main audio, Rain', exact: true });
    await visible(playing, 30_000);
    const position = bodyField(s.page).getByRole('slider', { name: 'Position in Rain' });
    let furthest = 0;
    await expect
      .poll(
        async () => {
          const now = Number(await position.inputValue());
          const wrapped = furthest > 0.5 && now < furthest - 0.3;
          furthest = Math.max(furthest, now);
          return wrapped && (await playing.count()) === 1;
        },
        { timeout: 30_000, interval: 50 },
      )
      .toBe(true);
    await playing.click();
    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    expect(await s.page.getByRole('button', { name: /^Pause / }).count()).toBe(0);
    await openEntry(s.page, 'Birdsong');
    await visible(s.page.getByRole('button', { name: 'Pause main audio, Rain', exact: true }), 30_000);
    expect(
      await bodyField(s.page).getByRole('button', { name: 'Repeat Rain', exact: true }).getAttribute('aria-pressed'),
    ).toBe('true');
    await s.page.getByRole('button', { name: 'Pause main audio, Rain', exact: true }).click();
    await openSettings(s.page, 'Look & feel');
    await autoplay.dispatchEvent('click');
    await expect.poll(() => autoplay.isChecked()).toBe(false);
    await closeSettings(s.page);

    const audioFiles = readdirSync(s.workspace, { recursive: true, withFileTypes: true })
      .filter((f) => f.isFile() && /\.(mp3|m4a|mp4|aac|ogg|opus|wav|flac|webm)$/i.test(f.name))
      .map((f) => f.name)
      .sort();
    expect(audioFiles).toEqual(['Birds.mp3', 'Rain.m4a']);
  }, STEP);

  it('keeps files on an entry, previews a PDF in a process of its own that a hostile PDF cannot reach out of, and saves copies out', async () => {
    const heard: string[] = [];
    const beacon = createServer((request, response) => {
      heard.push(request.url ?? '');
      response.end('ok');
    });
    await new Promise<void>((resolve) => beacon.listen(0, '127.0.0.1', resolve));
    const port = (beacon.address() as AddressInfo).port;
    const base = `http://127.0.0.1:${String(port)}`;
    try {
      await fetch(`${base}/self-check`);
      expect(heard).toEqual(['/self-check']);
      heard.length = 0;

      await newNotebook(s.page, 'Papers');
      await notebookRow(s.page, 'Papers').click();
      await newEntry(s.page, { title: 'Tax year', body: 'The receipts for the year.' });
      const ordinary = join(s.workspace, 'Receipt.pdf');
      const hostile = join(s.workspace, 'Invoice.pdf');
      const sheet = join(s.workspace, 'Budget.csv');
      writeFileSync(ordinary, ordinaryPdf('CANARY-PDF-F684'));
      writeFileSync(hostile, hostilePdf(base, 'CANARY-PDF-F684'));
      writeFileSync(sheet, 'month,spent\nJanuary,120\n');
      await bodyField(s.page).click();
      await s.page.locator('label', { hasText: 'Add file…' }).locator('input[type="file"]').setInputFiles([ordinary, hostile, sheet]);
      for (const name of ['Receipt.pdf', 'Invoice.pdf', 'Budget.csv']) {
        await visible(bodyField(s.page).getByRole('group', { name: `File: ${name}` }), 60_000);
      }
      await saved(s.page);
      const csv = bodyField(s.page).getByRole('group', { name: 'File: Budget.csv' });
      await csv.getByRole('button', { name: 'Preview Budget.csv', exact: true }).click();
      const asText = s.page.getByRole('dialog', { name: 'Preview: Budget.csv' });
      await expect.poll(() => asText.getByLabel('Text of Budget.csv').textContent()).toBe('month,spent\nJanuary,120\n');
      await asText.getByRole('button', { name: 'Close', exact: true }).click();
      await gone(asText);

      const viewer = () =>
        s.app.evaluate(({ webContents, BrowserWindow }) => {
          const view = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith('wrenmi-pdf://'));
          const main = BrowserWindow.getAllWindows()[0]?.webContents;
          return view === undefined || main === undefined
            ? null
            : { url: view.getURL(), pid: view.getOSProcessId(), mainPid: main.getOSProcessId(), session: view.session === main.session };
        });
      const insideViewer = (code: string) =>
        s.app.evaluate(async ({ webContents }, script) => {
          const view = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith('wrenmi-pdf://'));
          return view === undefined ? null : ((await view.executeJavaScript(script as string, true)) as unknown);
        }, code);

      for (const name of ['Receipt.pdf', 'Invoice.pdf']) {
        const card = bodyField(s.page).getByRole('group', { name: `File: ${name}` });
        await card.getByRole('button', { name: `More for ${name}`, exact: true }).click();
        await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Preview', exact: true }).click();
        const panel = s.page.getByRole('dialog', { name: `Preview: ${name}` });
        await visible(panel);
        await expect.poll(async () => (await viewer())?.url ?? '', { timeout: 30_000 }).toBe('wrenmi-pdf://view/index.html');
        const where = (await viewer())!;
        expect(where.pid).not.toBe(where.mainPid);
        expect(where.session).toBe(false);
        expect(sandboxed(where.pid)).toBe(true);
        expect(sandboxed(where.mainPid)).toBe(true);
        await expect.poll(() => insideViewer('document.body.dataset.state'), { timeout: 30_000 }).toBe('shown');
        expect(await insideViewer('document.body.dataset.pages')).toBe('1');
        expect(await insideViewer('[typeof window.wrenmi, typeof require, typeof process].join()')).toBe('undefined,undefined,undefined');
        expect(await insideViewer(`fetch('${base}/from-the-viewer').then(() => 'reached', () => 'refused')`)).toBe('refused');
        expect(await insideViewer(`fetch('app://wrenmi/index.html').then(() => 'reached', () => 'refused')`)).toBe('refused');
        expect(await insideViewer(`fetch('file:///etc/hostname').then(() => 'reached', () => 'refused')`)).toBe('refused');
        expect(await insideViewer(`document.querySelectorAll('.annotationLayer').length`)).toBe(0);
        if (name === 'Receipt.pdf') {
          await expect.poll(() => insideViewer(`document.querySelectorAll('.textLayer span').length > 0`), { timeout: 30_000 }).toBe(true);
          expect(
            await insideViewer(`navigator.clipboard.writeText('from the viewer').then(() => 'wrote', () => 'refused')`),
          ).toBe('refused');
          const pageWidth = () => insideViewer(`document.querySelector('[role="img"][aria-label^="Page 1 of "]').getBoundingClientRect().width`) as Promise<number>;
          const before = await pageWidth();
          for (let n = 0; n < 3; n += 1) await panel.getByRole('button', { name: 'Zoom in', exact: true }).click();
          await visible(panel.getByText('200%', { exact: true }));
          await expect.poll(pageWidth).toBeCloseTo(before * 2, 0);
          expect(await insideViewer(`document.documentElement.scrollWidth > document.documentElement.clientWidth`)).toBe(true);
        }
        const links = () => insideViewer(`[...document.querySelectorAll('a')].map((a) => a.getAttribute('href')).join(' ')`);
        if (name === 'Invoice.pdf') {
          await expect.poll(links, { timeout: 30_000 }).toBe(`${base}/uri-link ${base}/launch`);
          await insideViewer(`document.querySelector('a.pdf-link').click()`);
          const question = s.page.getByRole('dialog', { name: 'Open this link?' });
          await visible(question.getByText(`${base}/uri-link`, { exact: true }));
          await question.getByRole('button', { name: 'Cancel' }).click();
          await gone(question);
        } else {
          expect(await links()).toBe('');
        }
        await panel.getByRole('button', { name: 'Close', exact: true }).click();
        await gone(panel);
        await expect.poll(async () => await viewer()).toBeNull();
      }
      expect(heard).toEqual([]);

      await openSettings(s.page, 'Privacy');
      await pick(s.page.getByRole('switch', { name: /Ask before saving an unencrypted file/ }));
      await closeSettings(s.page);
      await openEntry(s.page, 'Tax year');
      const copyTo = join(s.workspace, 'out', 'receipt-copy.pdf');
      mkdirSync(join(s.workspace, 'out'));
      await chooseOnSave(s, copyTo);
      const receipt = bodyField(s.page).getByRole('group', { name: 'File: Receipt.pdf' });
      await receipt.getByRole('button', { name: 'More for Receipt.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Download PDF…', exact: true }).click();
      const question = s.page.getByRole('dialog', { name: 'Download without encryption' });
      await visible(question);
      await question.getByRole('button', { name: 'Download', exact: true }).click();
      await visible(s.page.getByText('Downloaded', { exact: true }), 30_000);
      expect(readFileSync(copyTo).equals(readFileSync(ordinary))).toBe(true);

      const fromPreview = join(s.workspace, 'out', 'receipt-from-preview.pdf');
      await chooseOnSave(s, fromPreview);
      await receipt.getByRole('button', { name: 'Preview Receipt.pdf', exact: true }).click();
      const previewing = s.page.getByRole('dialog', { name: 'Preview: Receipt.pdf' });
      await expect.poll(async () => (await viewer())?.url ?? '', { timeout: 30_000 }).toBe('wrenmi-pdf://view/index.html');
      await previewing.getByRole('button', { name: 'Download PDF…', exact: true }).click();
      await visible(question);
      await question.getByRole('button', { name: 'Download', exact: true }).click();
      await expect
        .poll(() => existsSync(fromPreview) && readFileSync(fromPreview).equals(readFileSync(ordinary)), { timeout: 30_000 })
        .toBe(true);
      await visible(s.page.getByText('Downloaded', { exact: true }), 30_000);
      expect(readFileSync(fromPreview).equals(readFileSync(ordinary))).toBe(true);
      await previewing.getByRole('button', { name: 'Close', exact: true }).click();
      await gone(previewing);

      await chooseOnOpen(s, join(s.workspace, 'out'));
      await s.page.getByRole('button', { name: 'Download attachments…', exact: true }).click();
      await visible(question);
      await question.getByRole('button', { name: 'Download', exact: true }).click();
      await visible(s.page.getByText('3 files downloaded', { exact: true }), 30_000);
      expect(readdirSync(join(s.workspace, 'out', 'Tax year attachments')).sort()).toEqual(['Budget.csv', 'Invoice.pdf', 'Receipt.pdf']);
      expect(readFileSync(join(s.workspace, 'out', 'Tax year attachments', 'Invoice.pdf')).equals(readFileSync(hostile))).toBe(true);

      const budget = bodyField(s.page).getByRole('group', { name: 'File: Budget.csv' });
      await budget.getByRole('button', { name: 'More for Budget.csv', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Edit' }).click();
      await s.page.getByRole('menu', { name: 'Edit' }).getByRole('menuitem', { name: 'Name and description…' }).click();
      const renaming = s.page.getByRole('dialog', { name: 'Name and description' });
      await renaming.getByRole('textbox', { name: 'Name' }).fill('Budget για το 2026.csv');
      await renaming.getByRole('button', { name: 'Save' }).click();
      await gone(renaming);
      await visible(bodyField(s.page).getByRole('group', { name: 'File: Budget για το 2026.csv' }));
      await s.page.getByRole('button', { name: 'As written' }).click();
      await expect
        .poll(async () => (await s.page.getByRole('textbox', { name: 'Entry text as Markdown' }).textContent()) ?? '', { timeout: 30_000 })
        .toContain('![Budget για το 2026.csv](wrenmi:file/');
      await s.page.getByRole('button', { name: 'Formatted' }).click();
      await visible(bodyField(s.page));

      const zipAt = join(s.workspace, 'out', 'Tax year.zip');
      await chooseOnSave(s, zipAt);
      await s.page.getByRole('button', { name: 'Export as…' }).click();
      const exportMenu = s.page.getByRole('menu', { name: 'Export as' });
      await exportMenu.getByRole('menuitem', { name: /^PDF/ }).click();
      await s.page.getByRole('menu', { name: 'PDF' }).getByRole('menuitem', { name: /With attachments/ }).click();
      const zipQuestion = s.page.getByRole('dialog', { name: 'Export without encryption' });
      await visible(zipQuestion.getByText(/with its 3 attachments, in a ZIP/));
      await zipQuestion.getByRole('button', { name: 'Export', exact: true }).click();
      await visible(s.page.getByText('Exported as a PDF, with 3 attachments', { exact: true }), 60_000);
      const members = readZip(readFileSync(zipAt));
      expect(members.map((m) => m.path).sort()).toEqual([
        'Tax year.pdf',
        'attachments/Budget-gia-to-2026.csv',
        'attachments/Invoice.pdf',
        'attachments/Receipt.pdf',
      ]);
      expect(Buffer.from(members.find((m) => m.path === 'attachments/Receipt.pdf')!.bytes).equals(readFileSync(ordinary))).toBe(true);
      const pdfText = Buffer.from(members.find((m) => m.path === 'Tax year.pdf')!.bytes).toString('latin1');
      expect(pdfText).toMatch(/\/URI\s*\(\.\/\.\/\.\/\.\/\.\/\.\/attachments\/Receipt\.pdf\)/);
      expect(pdfText).toMatch(/\/URI\s*\(\.\/\.\/\.\/\.\/\.\/\.\/attachments\/Budget-gia-to-2026\.csv\)/);
      expect(pdfText).not.toContain('app://print');

      await receipt.getByRole('button', { name: 'More for Receipt.pdf', exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Preview', exact: true }).click();
      await expect.poll(async () => (await viewer())?.url ?? '', { timeout: 30_000 }).toBe('wrenmi-pdf://view/index.html');
      await expect.poll(() => insideViewer('document.body.dataset.state'), { timeout: 30_000 }).toBe('shown');
      await expect.poll(() => insideViewer(`document.querySelectorAll('.textLayer span').length > 0`), { timeout: 30_000 }).toBe(true);
      const keysInViewer = (keys: readonly string[]) =>
        s.app.evaluate(({ webContents }, [pressed, mod]) => {
          const view = webContents.getAllWebContents().find((wc) => wc.getURL().startsWith('wrenmi-pdf://'))!;
          view.focus();
          for (const keyCode of pressed as string[]) {
            view.sendInputEvent({ type: 'keyDown', keyCode, modifiers: [mod] });
            view.sendInputEvent({ type: 'keyUp', keyCode, modifiers: [mod] });
          }
        }, [keys, MOD_INPUT] as const);
      await s.app.evaluate(({ clipboard }) => clipboard.clear());
      await keysInViewer(['A']);
      await expect.poll(() => insideViewer('String(window.getSelection()).length > 0'), { timeout: 10_000 }).toBe(true);
      await keysInViewer(['C']);
      await expect.poll(() => s.app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 10_000 }).toContain('CANARY-PDF-F684');
      if (process.platform === 'darwin') {
        const marker = await s.app.evaluate(async ({ clipboard }) => {
          const type = 'electron application/osclipboard;format="org.nspasteboard.ConcealedType"';
          const item = (await clipboard.read()).find((one) => one.types.includes(type));
          const held = await item?.getType(type);
          return held instanceof Blob ? [...new Uint8Array(await held.arrayBuffer())] : null;
        });
        expect(marker).toEqual([1]);
        expect(await s.app.evaluate(({ clipboard }) => clipboard.readText())).toContain('CANARY-PDF-F684');
      }
      await keysInViewer(['L']);
      await visible(s.page.getByRole('heading', { name: 'Open your journal' }), 30_000);
      expect(await viewer()).toBeNull();
      expect(await s.app.evaluate(({ clipboard }) => clipboard.readText())).toBe('');
      await unlock(s.page, FIXTURE_PASSWORD);
      await openEntry(s.page, 'Tax year');
      await visible(bodyField(s.page).getByRole('group', { name: 'File: Invoice.pdf' }), 60_000);

      const holding = readdirSync(s.workspace, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => join(f.parentPath, f.name))
        .filter((path) => {
          try {
            return readFileSync(path).includes('CANARY-PDF-F684');
          } catch {
            return false;
          }
        })
        .map((path) => path.slice(s.workspace.length + 1).replaceAll('\\', '/'))
        .sort();
      expect(holding).toEqual(['Invoice.pdf', 'Receipt.pdf', 'out/Tax year attachments/Invoice.pdf', 'out/Tax year attachments/Receipt.pdf', 'out/receipt-copy.pdf', 'out/receipt-from-preview.pdf']);
      expect(heard).toEqual([]);
    } finally {
      await new Promise<void>((resolve) => beacon.close(() => resolve()));
    }
  }, STEP);

  it("removes an office document's details from Files, and says what stays", async () => {
    const contract = join(s.workspace, 'Contract.docx');
    writeFileSync(
      contract,
      writeZip([
        { path: '[Content_Types].xml', bytes: new TextEncoder().encode('<Types/>') },
        { path: 'word/document.xml', bytes: new TextEncoder().encode('<w:document>The terms.</w:document>') },
        {
          path: 'docProps/core.xml',
          bytes: new TextEncoder().encode('<cp:coreProperties><dc:creator>CANARY-AUTHOR-F6110</dc:creator></cp:coreProperties>'),
        },
      ]),
    );
    await newEntry(s.page, { title: 'Signed', body: 'The contract.' });
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add file…' }).locator('input[type="file"]').setInputFiles(contract);
    await visible(bodyField(s.page).getByRole('group', { name: 'File: Contract.docx' }), 60_000);
    await saved(s.page);

    await openSettings(s.page, 'Storage');
    await s.page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Files', exact: true })
      .click();
    const find = s.page.getByRole('searchbox', { name: 'Find attachments by name' });
    await find.fill('Contract');
    await expect.poll(() => s.page.getByRole('checkbox').count(), { timeout: 30_000 }).toBe(1);
    const actions = s.page.getByRole('button', { name: 'Actions for this file' });
    const fileMenu = s.page.getByRole('menu', { name: 'Actions for this file' });
    const scrub = fileMenu.getByRole('menuitem', { name: /Remove metadata/ });
    const editMenu = async () => {
      await actions.click();
      await fileMenu.getByRole('menuitem', { name: 'Edit' }).click();
    };
    await editMenu();
    if (!(await scrub.isDisabled())) {
      expect(await scrub.textContent()).toContain('Comments and tracked changes stay in the document');
      await scrub.click();
      await visible(s.page.getByText(/Metadata removed from 1 file/), 60_000);
      await visible(s.page.getByText(/Comments and tracked changes stay in the document/));
      await editMenu();
    }
    expect(await scrub.isDisabled()).toBe(true);
    expect(await scrub.textContent()).toContain('Nothing left to remove');
    await actions.click();
    await gone(fileMenu);
    await find.fill('');
    await closeSettings(s.page);
  }, STEP);

  it('links to a file in another entry, and the link goes to the file there, across a lock', async () => {
    await openEntry(s.page, 'Signed');
    await bodyField(s.page).getByRole('group', { name: 'File: Contract.docx' }).click({ button: 'right' });
    await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Copy link' }).click();
    await visible(s.page.getByText('Link to the file copied. Paste it into any entry in this journal.'));

    await newEntry(s.page, { title: 'Paperwork', body: 'The signed copy: ' });
    await bodyField(s.page).click();
    await s.page.keyboard.press(END_OF_LINE);
    await paste(s);
    const link = bodyField(s.page).getByRole('button', { name: 'Contract.docx, link to a file' });
    await visible(link);
    await saved(s.page);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Paperwork');
    await link.click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Signed');
    await visible(s.page.getByTestId('link-arrived').getByRole('group', { name: 'File: Contract.docx' }));
  }, STEP);

  it('replaces a file with its edited copy everywhere it appears, and asks first when the kind changes', async () => {
    const docx = (words: string) =>
      writeZip([
        { path: '[Content_Types].xml', bytes: new TextEncoder().encode('<Types/>') },
        { path: 'word/document.xml', bytes: new TextEncoder().encode(`<w:document>${words}</w:document>`) },
      ]);
    const edited = join(s.workspace, 'Contract (signed).docx');
    writeFileSync(edited, docx('The terms, signed.'));
    const sheet = join(s.workspace, 'Budget.xlsx');
    writeFileSync(sheet, writeZip([{ path: '[Content_Types].xml', bytes: new TextEncoder().encode('<Types/>') }]));

    const replace = async (name: string, path: string) => {
      await openEntry(s.page, 'Signed');
      await bodyField(s.page).getByRole('button', { name: `More for ${name}`, exact: true }).click();
      await s.page.getByRole('menu', { name: 'File' }).getByRole('menuitem', { name: 'Edit' }).click();
      await s.page.getByRole('menu', { name: 'Edit' }).getByRole('menuitem', { name: 'Replace…' }).click();
      const dialog = s.page.getByRole('dialog', { name: 'Replace' });
      const chooser = s.page.waitForEvent('filechooser');
      await dialog.getByRole('button', { name: 'Choose file…' }).click();
      await (await chooser).setFiles(path);
      await visible(dialog.getByRole('group', { name: /^New file: / }));
      return dialog;
    };

    const same = await replace('Contract.docx', edited);
    await visible(same.getByRole('group', { name: 'Current file: Contract.docx' }).getByText(/^Added /));
    await same.getByRole('button', { name: 'Replace', exact: true }).click();
    await gone(same, 60_000);
    await visible(bodyField(s.page).getByRole('group', { name: 'File: Contract.docx' }));
    await visible(s.page.getByRole('status').filter({ hasText: 'File replaced' }).filter({ hasText: 'Now holds Contract (signed).docx' }));
    expect(await bodyField(s.page).getByRole('group', { name: /^File: / }).count()).toBe(1);
    await saved(s.page);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Paperwork');
    await bodyField(s.page).getByRole('button', { name: 'Contract.docx, link to a file' }).click();
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Signed');
    await visible(s.page.getByTestId('link-arrived').getByRole('group', { name: 'File: Contract.docx' }));

    const asked = await replace('Contract.docx', sheet);
    await visible(asked.getByRole('note').filter({ hasText: 'This is a document, and Budget.xlsx is a spreadsheet. It will be called Contract.xlsx.' }));
    await asked.getByRole('button', { name: 'Replace', exact: true }).click();
    await gone(asked, 60_000);
    await visible(bodyField(s.page).getByRole('group', { name: 'File: Contract.xlsx' }));
    await saved(s.page);
  }, STEP);

  it('reads a text file where it is, as text and never as a page, formatted, found in and copied from, across a lock, and made an entry', async () => {
    const plan = join(s.workspace, 'Plan.md');
    writeFileSync(plan, '# Plan\r\n\r\nBuy bread. <script>document.title = "ran"</script>\r\nThen more bread.');
    await newEntry(s.page, { title: 'Shopping', body: 'The list.' });
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add file…' }).locator('input[type="file"]').setInputFiles(plan);
    const card = bodyField(s.page).getByRole('group', { name: 'File: Plan.md' });
    await visible(card, 60_000);
    await saved(s.page);

    const open = async () => {
      await card.getByRole('button', { name: 'Preview Plan.md', exact: true }).click();
      const dialog = s.page.getByRole('dialog', { name: 'Preview: Plan.md' });
      await visible(dialog.getByLabel('Text of Plan.md'));
      return dialog;
    };
    const dialog = await open();
    const words = '# Plan\n\nBuy bread. <script>document.title = "ran"</script>\nThen more bread.';
    expect(await dialog.getByLabel('Text of Plan.md').textContent()).toBe(words);
    expect(await dialog.locator('script').count()).toBe(0);
    expect(await s.page.title()).not.toBe('ran');

    await dialog.getByRole('button', { name: 'Formatted', exact: true }).click();
    const formatted = dialog.getByLabel('Formatted Plan.md');
    await visible(formatted.getByRole('heading', { name: 'Plan' }));
    expect(await formatted.locator('script').count()).toBe(0);
    expect(await formatted.textContent()).toContain('<script>');

    await s.page.keyboard.press('ControlOrMeta+f');
    await dialog.getByRole('searchbox', { name: 'Find in file' }).fill('bread');
    await visible(dialog.getByText('1 of 2'));
    await s.page.keyboard.press('Escape');
    await dialog.getByRole('button', { name: 'Copy all' }).click();
    await visible(dialog.getByRole('status').filter({ hasText: 'Copied.' }));
    await s.page.keyboard.press('Escape');
    await gone(dialog);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Shopping');
    const again = await open();
    expect(await again.getByLabel('Text of Plan.md').textContent()).toBe(words);

    await again.getByRole('button', { name: 'Make an entry…', exact: true }).click();
    await s.page.getByRole('dialog', { name: 'New entry from a file' }).getByRole('button', { name: /^Create entry in / }).click();
    await gone(again);
    await expect.poll(() => titleField(s.page).inputValue()).toBe('Plan');
    await visible(bodyField(s.page).getByRole('heading', { name: 'Plan' }));
    await visible(bodyField(s.page).getByText('Then more bread.'));
    await saved(s.page);
    await openEntry(s.page, 'Shopping');
    await visible(card);
  }, STEP);

  it('makes a recording smaller as Opus, and it still plays for as long as it did', async () => {
    const rate = 8_000;
    const samples = rate;
    const wav = Buffer.alloc(44 + samples * 2);
    wav.write('RIFF', 0, 'ascii');
    wav.writeUInt32LE(36 + samples * 2, 4);
    wav.write('WAVEfmt ', 8, 'ascii');
    wav.writeUInt32LE(16, 16);
    wav.writeUInt16LE(1, 20);
    wav.writeUInt16LE(1, 22);
    wav.writeUInt32LE(rate, 24);
    wav.writeUInt32LE(rate * 2, 28);
    wav.writeUInt16LE(2, 32);
    wav.writeUInt16LE(16, 34);
    wav.write('data', 36, 'ascii');
    wav.writeUInt32LE(samples * 2, 40);
    for (let i = 0; i < samples; i++) wav.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 440 * i) / rate) * 12_000), 44 + i * 2);
    const memo = join(s.workspace, 'Memo.wav');
    writeFileSync(memo, wav);

    await newEntry(s.page, { title: 'A voice note', body: 'Recorded on the pier.' });
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add audio…' }).locator('input[type="file"]').setInputFiles(memo);
    const clip = bodyField(s.page).getByRole('group', { name: 'Audio: Memo' });
    await visible(clip, 60_000);
    await expect.poll(() => clip.getByText(/ · 0:01 · /).count(), { timeout: 30_000 }).toBe(1);
    await saved(s.page);

    await clip.getByRole('button', { name: 'More for Memo', exact: true }).click();
    const menu = s.page.getByRole('menu', { name: 'Audio' });
    await menu.getByRole('menuitem', { name: 'Edit' }).click();
    await menu.getByRole('menuitem', { name: 'Reduce file size…' }).click();
    await s.page.getByRole('dialog', { name: 'Reduce file size' }).getByRole('button', { name: 'Speech · mono, 32 kbps' }).click();
    await visible(clip.getByText(/^Saved /), 120_000);
    await expect.poll(() => clip.getByText(/ · 0:01 · /).count(), { timeout: 30_000 }).toBe(1);
    await clip.getByRole('button', { name: 'Play Memo', exact: true }).click();
    await visible(clip.getByRole('button', { name: 'Pause Memo', exact: true }));
    await clip.getByRole('button', { name: 'Pause Memo', exact: true }).click();

    await clip.getByRole('button', { name: 'More for Memo', exact: true }).click();
    await menu.getByRole('menuitem', { name: 'Edit' }).click();
    await visible(menu.getByRole('menuitem', { name: 'Name and description…' }));
    expect(await menu.getByRole('menuitem', { name: 'Reduce file size…' }).count()).toBe(0);
    await s.page.keyboard.press('Escape');
    await saved(s.page);
  }, STEP);

  it('says what to do when a file will not fit, and goes there', async () => {
    const big = join(s.workspace, 'Ledger.csv');
    writeFileSync(big, 'month,spent\n'.repeat(128 * 1024 / 12));
    await newEntry(s.page, { title: 'Accounts', body: 'The ledger.' });
    await bodyField(s.page).click();
    await s.page.locator('label', { hasText: 'Add file…' }).locator('input[type="file"]').setInputFiles(big);
    const refused = s.page.getByRole('status').filter({ hasText: 'Ledger.csv not added' });
    await visible(refused, 60_000);
    await refused.getByRole('button', { name: 'Make the container bigger…' }).click();
    await visible(s.page.getByRole('region', { name: 'Journal size' }));
    await visible(s.page.getByRole('slider', { name: 'New container size' }));
    await closeSettings(s.page);
  }, STEP);

  it('writes in Markdown as typed, as pasted, and in the Markdown view, and back', async () => {
    const body = bodyField(s.page);

    await newEntry(s.page, { title: 'Packing', body: '# Plan' });
    await body.click();
    await s.page.keyboard.press(END_OF_TEXT);
    await s.page.keyboard.press('Enter');
    await s.page.keyboard.type('Pack **light** and ==early== today.');
    await s.page.keyboard.press('Enter');
    await s.page.keyboard.type('- [ ] tickets');
    await saved(s.page);
    await visible(body.getByRole('heading', { name: 'Plan', level: 1 }));
    await visible(body.locator('strong', { hasText: 'light' }));
    await visible(body.locator('mark', { hasText: 'early' }));
    await visible(body.getByRole('checkbox'));

    await s.page.keyboard.press(END_OF_TEXT);
    await s.page.keyboard.press('Enter');
    await s.page.keyboard.press('Enter');
    await body.evaluate((editor, text) => {
      const browser = globalThis as unknown as {
        DataTransfer: new () => { setData(type: string, value: string): void };
        ClipboardEvent: new (type: string, init: Record<string, unknown>) => object;
      };
      const data = new browser.DataTransfer();
      data.setData('text/plain', text);
      (editor as unknown as { dispatchEvent(event: object): boolean }).dispatchEvent(
        new browser.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, '## Pasted\n\n- one\n- two\n');
    await visible(body.getByRole('heading', { name: 'Pasted', level: 2 }));
    await visible(body.getByRole('listitem').filter({ hasText: 'two' }));
    await saved(s.page);

    await s.page.getByRole('button', { name: 'As written' }).click();
    const markdown = s.page.getByRole('textbox', { name: 'Entry text as Markdown' });
    await visible(markdown);
    await gone(body);
    expect(
      await s.page
        .getByTestId('markdown-editor')
        .locator('.cm-editor')
        .evaluate((editor) => (globalThis as unknown as { getComputedStyle(e: unknown): { display: string } }).getComputedStyle(editor).display),
    ).toBe('flex');
    await expect.poll(async () => (await markdown.textContent()) ?? '').toMatch(/# Plan.*\*\*light\*\*.*==early==.*- \[ \] tickets.*## Pasted/s);

    await markdown.click();
    await s.page.keyboard.press(END_OF_TEXT);
    await s.page.keyboard.type('\nAdded in *Markdown*.');
    await saved(s.page);
    await s.page.getByRole('button', { name: 'Formatted' }).click();
    await visible(body.locator('em', { hasText: 'Markdown' }));
    await visible(body.getByRole('heading', { name: 'Plan', level: 1 }));

    await s.page.getByRole('button', { name: 'History', exact: true }).click();
    const history = s.page.getByRole('dialog', { name: 'Earlier versions' });
    await visible(history.getByText(/Before a Markdown edit/));
    await history.getByRole('button', { name: 'Close', exact: true }).click();
    await gone(history);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Packing');
    await expect.poll(() => bodyText(s.page)).toContain('Added in Markdown.');
  }, STEP);

  it('adds a table from the toolbar, and it is a Markdown table', async () => {
    const body = bodyField(s.page);
    await newEntry(s.page, { title: 'Prices', body: 'Fruit:' });
    await body.click();
    await s.page.keyboard.press(END_OF_TEXT);

    await s.page.getByRole('button', { name: 'Add a table' }).click();
    const panel = s.page.getByRole('dialog', { name: 'Add a table' });
    await panel.getByLabel('Columns').fill('2');
    await panel.getByLabel('Rows').fill('2');
    await panel.getByRole('button', { name: 'Add table' }).click();
    await gone(panel);
    await expect.poll(() => body.locator('table th').count()).toBe(2);

    await s.page.keyboard.type('Name');
    await s.page.keyboard.press('Tab');
    await s.page.keyboard.type('Cost');
    await s.page.keyboard.press('Tab');
    await s.page.keyboard.type('apples');
    await s.page.keyboard.press('Tab');
    await s.page.keyboard.type('3');

    await s.page.getByRole('button', { name: 'Table options' }).click();
    await s.page.getByRole('menu', { name: 'Table' }).getByRole('menuitemcheckbox', { name: 'Align column right' }).click();
    await expect.poll(() => body.locator('[data-align="right"]').count()).toBe(2);
    await saved(s.page);

    await s.page.getByRole('button', { name: 'As written' }).click();
    const markdown = s.page.getByRole('textbox', { name: 'Entry text as Markdown' });
    await expect
      .poll(async () => (await markdown.textContent()) ?? '')
      .toMatch(/Fruit:\s*\| Name \| Cost \|\s*\| --- \| ---: \|\s*\| apples \| 3 \|/);
    await s.page.getByRole('button', { name: 'Formatted' }).click();
    await expect.poll(() => body.locator('table td').count()).toBe(2);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Prices');
    await expect.poll(() => body.locator('table th[data-align="right"]').textContent()).toBe('Cost');

    await body.locator('table td').first().click({ button: 'right' });
    const writing = s.page.getByRole('menu', { name: 'Writing' });
    await writing.getByRole('menuitem', { name: 'Table', exact: true }).click();
    await writing.getByRole('menuitem', { name: 'Add row below' }).click();
    await expect.poll(() => body.locator('table tr').count()).toBe(3);
    await body.locator('table td').first().click({ button: 'right' });
    await writing.getByRole('menuitem', { name: 'Table', exact: true }).click();
    await writing.getByRole('menuitem', { name: 'Delete table' }).click();
    await expect.poll(() => body.locator('table').count()).toBe(0);
    await expect.poll(() => bodyText(s.page)).toContain('Fruit:');
  }, STEP);

  it('keeps a pasted page’s own pictures, asks before any download, and never reaches into this network', async () => {
    const body = bodyField(s.page);
    await newEntry(s.page, { title: 'Clipped page', body: 'From the web:' });
    await body.click();
    await s.page.keyboard.press(END_OF_TEXT);

    const html =
      '<p>A chart <img alt="chart" src="data:image/png;base64,' +
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=">' +
      '<a href="#img-1" aria-hidden="true"><button type="button">View image in fullscreen</button></a>' +
      ' near <img alt="local" src="https://127.0.0.1:9/a.png"> and <img alt="far" src="https://example.invalid/b.png"></p>';
    await s.app.evaluate(async ({ clipboard, ClipboardItem }) => {
      clipboard.clear();
      const type = 'electron application/osclipboard;format="chromium/x-source-url"';
      await clipboard.write([new ClipboardItem({ [type]: new Blob(['https://news.example/story']) })]);
    });
    await body.evaluate((editor, pasted) => {
      const browser = globalThis as unknown as {
        DataTransfer: new () => { setData(type: string, value: string): void };
        ClipboardEvent: new (type: string, init: Record<string, unknown>) => object;
      };
      const data = new browser.DataTransfer();
      data.setData('text/html', pasted);
      data.setData('text/plain', 'A chart near and');
      (editor as unknown as { dispatchEvent(event: object): boolean }).dispatchEvent(
        new browser.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }),
      );
    }, html);

    const prompt = s.page.getByRole('dialog', { name: 'Download pictures' });
    await visible(prompt.getByText(/Download 2 pictures\?/));
    await visible(prompt.getByText('news.example', { exact: true }));
    await prompt.getByRole('button', { name: "Don't download" }).click();
    await gone(prompt);

    await visible(body.locator('img[alt="chart"]'));
    expect(await bodyText(s.page)).not.toContain('fullscreen');
    const placeholders = body.locator('[data-web-picture]');
    await expect.poll(() => placeholders.count()).toBe(2);
    await visible(placeholders.filter({ hasText: 'example.invalid' }).filter({ hasText: 'From news.example' }));

    await placeholders.filter({ hasText: '127.0.0.1' }).getByRole('button', { name: 'Download' }).click();
    await visible(s.page.getByText('1 picture could not be downloaded'));
    await expect.poll(() => placeholders.count()).toBe(2);
    await saved(s.page);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Clipped page');
    await visible(body.locator('img[alt="chart"]'));
    await expect.poll(() => body.locator('[data-web-picture]').count()).toBe(2);
  }, STEP);

  it('opens entries in the Markdown view when that is the Writing view', async () => {
    await openSettings(s.page, 'Writing');
    await pick(s.page.getByRole('radiogroup', { name: 'Formatting' }).getByRole('radio', { name: /^Markdown/ }));
    await closeSettings(s.page);
    await openEntry(s.page, 'Second thoughts');
    await visible(s.page.getByRole('textbox', { name: 'Entry text as Markdown' }));
    expect(await s.page.getByRole('button', { name: 'As written' }).getAttribute('aria-pressed')).toBe('true');

    await openSettings(s.page, 'Writing');
    await pick(s.page.getByRole('radiogroup', { name: 'Formatting' }).getByRole('radio', { name: /^Normal/ }));
    await closeSettings(s.page);
    await openEntry(s.page, 'Packing');
    await visible(bodyField(s.page));
  }, STEP);

  it('makes a field, fills it in on an entry, keeps it across a lock, finds it, and deletes it', async () => {
    await openSettings(s.page, 'Journal Fields');
    await s.page.getByRole('button', { name: 'Add field' }).click();
    const form = s.page.getByRole('form', { name: 'New field' });
    await form.getByRole('textbox', { name: 'Name' }).fill('Mood');
    await form.getByRole('combobox', { name: 'Type' }).selectOption('choice');
    await form.getByRole('textbox', { name: 'Choices, one per line' }).fill('serene\nweary');
    await form.getByRole('button', { name: 'Add field' }).click();
    const fieldList = s.page.getByRole('list', { name: 'Fields' });
    await visible(fieldList.getByText('Mood', { exact: true }));
    const rows = fieldList.getByRole('listitem');
    expect(await rows.count()).toBeGreaterThan(1);
    expect(await rows.first().textContent()).not.toContain('Mood');
    await rows.filter({ hasText: 'Mood' }).dragTo(rows.first(), { targetPosition: { x: 40, y: 4 } });
    await expect.poll(() => rows.first().textContent()).toContain('Mood');
    await closeSettings(s.page);
    await openSettings(s.page, 'Journal Fields');
    await expect.poll(() => fieldList.getByRole('listitem').first().textContent()).toContain('Mood');
    await closeSettings(s.page);

    await openEntry(s.page, 'Packing');
    await s.page.getByRole('button', { name: '+ Add field' }).click();
    await s.page.getByRole('group', { name: 'Add a field' }).getByRole('button', { name: 'Mood' }).click();
    const editor = s.page.getByRole('form', { name: 'Mood' });
    await editor.getByRole('combobox', { name: 'Mood' }).selectOption('serene');
    await editor.getByRole('button', { name: 'Done' }).click();
    await saved(s.page);

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openEntry(s.page, 'Packing');
    const chip = s.page.getByRole('list', { name: 'Fields' }).getByRole('button', { name: 'Mood: serene' });
    await visible(chip);
    expect(await chip.textContent()).toBe('serene');

    await openSettings(s.page, 'Journal Fields');
    await s.page.getByRole('list', { name: 'Fields' }).getByRole('listitem').filter({ hasText: 'Mood' }).getByRole('button', { name: 'Edit' }).click();
    const edit = s.page.getByRole('form', { name: 'Edit Mood' });
    await edit.getByRole('checkbox', { name: 'Show the name' }).check();
    await edit.getByRole('button', { name: 'Choose an icon' }).click();
    const picker = s.page.getByRole('dialog', { name: /^Icon for/ });
    await picker.getByRole('searchbox').fill('luggage');
    await picker.getByRole('button', { name: 'luggage', exact: true }).click();
    await edit.getByRole('button', { name: 'Save' }).click();
    await gone(edit);
    await closeSettings(s.page);
    await openEntry(s.page, 'Packing');
    await expect.poll(() => chip.textContent()).toBe('🧳Mood:serene');

    await openEntry(s.page, 'Walk up the hill');
    expect(await s.page.getByRole('button', { name: 'Mood: serene' }).count()).toBe(0);

    await s.page.getByRole('button', { name: 'Search' }).click();
    const search = s.page.getByRole('dialog', { name: 'Search' });
    await search.getByRole('combobox', { name: 'Search' }).fill('serene');
    await visible(search.getByRole('group', { name: 'Entries' }).getByRole('option').filter({ hasText: 'Packing' }));

    await search.getByRole('combobox', { name: 'Search' }).fill('');
    await search.getByRole('button', { name: 'Fields' }).click();
    const menu = search.getByRole('group', { name: 'Fields' });
    await menu.getByRole('checkbox', { name: 'Mood' }).check();
    const results = search.getByRole('group', { name: 'Entries' });
    await visible(results.getByRole('option').filter({ hasText: 'Packing' }));
    expect(await results.getByRole('option').filter({ hasText: 'Walk up the hill' }).count()).toBe(0);
    await menu.getByRole('combobox', { name: 'Mood value' }).selectOption('weary');
    await gone(results.getByRole('option').filter({ hasText: 'Packing' }));
    await menu.getByRole('combobox', { name: 'Mood value' }).selectOption('serene');
    await visible(results.getByRole('option').filter({ hasText: 'Packing' }));
    await s.page.keyboard.press('Escape');
    await s.page.keyboard.press('Escape');
    await search.waitFor({ state: 'detached' });

    await openSettings(s.page, 'Journal Fields');
    const mood = s.page.getByRole('list', { name: 'Fields' }).getByRole('listitem').filter({ hasText: 'Mood' });
    await mood.getByRole('button', { name: 'Delete' }).click();
    const dialog = s.page.getByRole('dialog', { name: 'Delete the field Mood' });
    await visible(dialog.getByText(/1 entry has a value for it/));
    await dialog.getByRole('button', { name: 'Delete field' }).click();
    await gone(mood);
    await closeSettings(s.page);
    await openEntry(s.page, 'Packing');
    expect(await s.page.getByRole('button', { name: 'Mood: serene' }).count()).toBe(0);
  }, STEP);

  it('sorts the entries by name, both ways', async () => {
    const titles = async () => {
      const snapshot = await tree(s.page).ariaSnapshot();
      return snapshot.indexOf('"First light') < snapshot.indexOf('"Walk up the hill') ? ['F', 'W'] : ['W', 'F'];
    };
    const sortBy = async (label: string) => {
      await s.page.getByRole('button', { name: /^Sort entries:/ }).click();
      await s.page.getByRole('menuitemradio', { name: label }).click();
    };
    await sortBy('Name, A to Z');
    await expect.poll(titles).toEqual(['F', 'W']);
    await sortBy('Name, Z to A');
    await expect.poll(titles).toEqual(['W', 'F']);
    await sortBy('Created, newest first');
  }, STEP);
});

describe.skipIf(!ready)('the recent-files list', () => {
  let r: Session;
  const xbel = () => join(r.workspace, 'data', 'recently-used.xbel');
  const entry = (path: string) =>
    `  <bookmark href="${pathToFileURL(path).href}" added="2026-10-21T10:00:00Z" modified="2026-10-21T10:00:00Z" visited="2026-10-21T10:00:00Z"/>\n`;
  const plantXbel = () =>
    writeFileSync(
      xbel(),
      '<?xml version="1.0" encoding="UTF-8"?>\n<xbel version="1.0">\n' +
        entry(r.container) +
        entry(join(r.home, 'holiday-photo.jpg')) +
        '</xbel>\n',
    );
  const recentDir = () => join(r.workspace, 'data', 'Microsoft', 'Windows', 'Recent');
  const shortcut = (path: string) => join(recentDir(), `${basename(path)}.lnk`);
  const plantShortcuts = () => {
    mkdirSync(recentDir(), { recursive: true });
    for (const path of [r.container, join(r.home, 'holiday-photo.jpg')]) writeFileSync(shortcut(path), 'shortcut');
  };
  const plant = () => (process.platform === 'win32' ? plantShortcuts() : plantXbel());
  const listed = (path: string) =>
    process.platform === 'win32'
      ? existsSync(shortcut(path))
      : readFileSync(xbel(), 'utf8').includes(pathToFileURL(path).href);

  beforeAll(async () => {
    r = await launch({ fixture: true, ownDataHome: true });
  }, STEP);
  afterAll(async () => {
    if (running(r.mainPid)) await r.app.close();
  });
  beforeEach(() => keepScreenOnFailure(() => r));

  it('takes the container off the list on a lock, and on a quit, and nothing else', async () => {
    await unlock(r.page, FIXTURE_PASSWORD);
    if (process.platform === 'darwin') {
      plant();
      const before = readFileSync(xbel(), 'utf8');
      await openSettings(r.page, 'Maintenance');
      const row = r.page.getByRole('region', { name: 'Recent-files history' });
      await visible(row.getByText('macOS keeps its recent items in a store this application cannot edit safely.', { exact: false }));
      expect(await row.getByText('whenever it locks or quits', { exact: false }).count()).toBe(0);
      await closeSettings(r.page);
      await lock(r.page);
      await unlock(r.page, FIXTURE_PASSWORD);
      await r.app.close();
      expect(readFileSync(xbel(), 'utf8')).toBe(before);
      expect(r.errors, 'the renderer logged errors during this session').toEqual([]);
      rmSync(r.workspace, { recursive: true, force: true });
      return;
    }
    plant();
    await lock(r.page);
    await expect.poll(() => listed(r.container)).toBe(false);
    expect(listed(join(r.home, 'holiday-photo.jpg'))).toBe(true);

    await unlock(r.page, FIXTURE_PASSWORD);
    plant();
    await r.app.close();
    expect(listed(r.container)).toBe(false);
    expect(listed(join(r.home, 'holiday-photo.jpg'))).toBe(true);
    expect(r.errors, 'the renderer logged errors during this session').toEqual([]);
    rmSync(r.workspace, { recursive: true, force: true });
  }, STEP);
});

describe.skipIf(!ready)('quitting with a copy still on the clipboard', () => {
  let q: Session;
  beforeAll(async () => {
    q = await launch({ fixture: true });
  }, STEP);
  afterAll(async () => {
    if (running(q.mainPid)) await q.app.close();
    rmSync(q.workspace, { recursive: true, force: true });
  });
  beforeEach(() => keepScreenOnFailure(() => q));

  it('clears it before the application is gone, however slowly the clipboard or the window answers', async () => {
    const canary = 'CANARY-COPIED-THEN-QUIT';
    const seen = join(q.workspace, 'clipboard-after-clear.txt');
    await unlock(q.page, FIXTURE_PASSWORD);
    await newNotebook(q.page, 'Copies');
    await notebookRow(q.page, 'Copies').click();
    await newEntry(q.page, { title: 'Copied then quit', body: canary });
    await saved(q.page);
    await bodyField(q.page).click();
    await q.page.evaluate(() => {
      const later = globalThis.setTimeout;
      globalThis.setTimeout = ((run: () => void, ms?: number) => later(run, (ms ?? 0) + 300)) as typeof globalThis.setTimeout;
    });
    await q.page.keyboard.press('ControlOrMeta+A');
    await q.page.keyboard.press('ControlOrMeta+C');
    await expect.poll(() => q.app.evaluate(({ clipboard }) => clipboard.readText())).toContain(canary);

    await q.app.evaluate(({ clipboard }, file) => {
      const { writeFileSync } = process.getBuiltinModule('node:fs');
      const read = clipboard.readText.bind(clipboard);
      const clear = clipboard.clear.bind(clipboard);
      clipboard.readText = async () => {
        await new Promise((resolve) => setTimeout(resolve, 400));
        return read();
      };
      clipboard.clear = () => {
        clear();
        writeFileSync(file, 'cleared');
      };
    }, seen);
    await q.app.close();
    expect(readFileSync(seen, 'utf8')).toBe('cleared');
    await expect.poll(() => running(q.mainPid)).toBe(false);
    expect(q.errors, 'the renderer logged errors during this session').toEqual([]);
  }, STEP);
});

describe.skipIf(!ready)('a copy the page reports before the clipboard holds it', () => {
  // On a Mac, with a real Cmd+C, the page said it had copied and the main process read the
  // clipboard a millisecond later, when it still held what it held before. Here every read in the
  // 200 ms after the page says a copy is starting answers that way.
  const BEFORE = 'somebody else’s words, on the clipboard before the copy';
  let l: Session;
  beforeAll(async () => {
    l = await launch({ fixture: true });
    await unlock(l.page, FIXTURE_PASSWORD);
    await newNotebook(l.page, 'Late copies');
    await notebookRow(l.page, 'Late copies').click();
    await l.app.evaluate(({ clipboard, ipcMain }, before) => {
      const read = clipboard.readText.bind(clipboard);
      let lateUntil = 0;
      ipcMain.prependListener('wrenmi:copying', () => {
        lateUntil = Date.now() + 200;
      });
      clipboard.readText = (async () => (Date.now() < lateUntil ? before : read())) as typeof clipboard.readText;
    }, BEFORE);
  }, STEP);
  afterAll(async () => {
    if (running(l.mainPid)) await l.app.close();
    rmSync(l.workspace, { recursive: true, force: true });
  });
  beforeEach(() => keepScreenOnFailure(() => l));

  async function copyFromEntry(canary: string): Promise<void> {
    await newEntry(l.page, { title: canary, body: canary });
    await saved(l.page);
    await l.app.evaluate(({ clipboard }, before) => clipboard.writeText(before), BEFORE);
    await bodyField(l.page).click();
    await l.page.keyboard.press('ControlOrMeta+A');
    await l.page.keyboard.press('ControlOrMeta+C');
  }

  it('marks the words, and clears them after thirty seconds', async () => {
    const canary = 'CANARY-COPIED-LATE';
    await copyFromEntry(canary);
    await expect.poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 10_000 }).toContain(canary);
    if (process.platform === 'darwin') {
      const marker = () =>
        l.app.evaluate(async ({ clipboard }) => {
          const type = 'electron application/osclipboard;format="org.nspasteboard.ConcealedType"';
          const item = (await clipboard.read()).find((one) => one.types.includes(type));
          const held = await item?.getType(type);
          return held instanceof Blob ? [...new Uint8Array(await held.arrayBuffer())] : null;
        });
      await expect.poll(marker, { timeout: 10_000 }).toEqual([1]);
    }
    expect(await l.app.evaluate(({ clipboard }) => clipboard.readText())).toContain(canary);
    await expect
      .poll(() => l.app.evaluate(({ clipboard }) => clipboard.readText()), { timeout: 45_000, interval: 1_000 })
      .toBe('');
  }, STEP);

  it('clears them at a quit that comes just after', async () => {
    const canary = 'CANARY-COPIED-LATE-THEN-QUIT';
    const seen = join(l.workspace, 'late-copy-cleared.txt');
    await l.app.evaluate(({ clipboard }, file) => {
      const { writeFileSync } = process.getBuiltinModule('node:fs');
      const clear = clipboard.clear.bind(clipboard);
      clipboard.clear = () => {
        clear();
        writeFileSync(file, 'cleared');
      };
    }, seen);
    await copyFromEntry(canary);
    await new Promise((settle) => setTimeout(settle, 400));
    await l.app.close();
    expect(existsSync(seen) ? readFileSync(seen, 'utf8') : 'never cleared').toBe('cleared');
    await expect.poll(() => running(l.mainPid)).toBe(false);
    expect(l.errors, 'the renderer logged errors during this session').toEqual([]);
  }, STEP);
});
