import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Locator } from 'playwright-core';

import {
  FIXTURE_PASSWORD,
  STEP,
  bodyField,
  close,
  entryRow,
  keepScreenOnFailure,
  launch,
  notebookRow,
  ready,
  saved,
  titleField,
  until,
  lookAtOffer,
  recoveryOffer,
  stopLookingAtOffer,
  visible,
  type Session,
} from './harness.js';

let s: Session;

const holdsFocus = (locator: Locator): Promise<boolean> =>
  locator.evaluate((element) => element === (element.ownerDocument as { activeElement: unknown }).activeElement).catch(() => false);

async function focused(locator: Locator, what: string): Promise<void> {
  await until(() => holdsFocus(locator), what, 10_000).catch(async () => {
    const instead = await s.page.evaluate(() => {
      const active = (globalThis as unknown as { document: { activeElement: { outerHTML: string } | null } }).document.activeElement;
      return active === null ? 'nothing' : active.outerHTML.slice(0, 200);
    });
    throw new Error(`expected focus on ${what}, but it is on: ${instead}`);
  });
}

const press = (key: string): Promise<void> => s.page.keyboard.press(key);

const OPERATED = new Set([
  'button', 'link', 'textbox', 'searchbox', 'combobox', 'checkbox', 'radio', 'switch', 'slider',
  'spinbutton', 'menuitem', 'menuitemradio', 'menuitemcheckbox', 'tab', 'option', 'treeitem', 'listbox',
]);

async function unnamed(): Promise<string[]> {
  const cdp = await s.page.context().newCDPSession(s.page);
  try {
    const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as {
      nodes: { ignored?: boolean; role?: { value?: string }; name?: { value?: string }; properties?: { name: string; value: { value?: unknown } }[] }[];
    };
    return nodes
      .filter((n) => n.ignored !== true && OPERATED.has(String(n.role?.value)))
      .filter((n) => !(n.properties ?? []).some((p) => p.name === 'hidden' && p.value.value === true))
      .filter((n) => String(n.name?.value ?? '').trim() === '')
      .map((n) => String(n.role?.value));
  } finally {
    await cdp.detach();
  }
}
const rowButton = (title: string): Locator => entryRow(s.page, title);
const writing = (): Locator => bodyField(s.page);

describe.skipIf(!ready)('Wrenmi Journal from the keyboard alone', () => {
  beforeAll(async () => {
    s = await launch({ fixture: true });
  }, STEP);
  afterAll(() => close(s));
  beforeEach(() => keepScreenOnFailure(() => s));

  it('unlocks: Tab to the file, Enter, and the password box has focus; Enter again, and the journal does', async () => {
    const chooser = s.page.getByRole('button', { name: /^Open an existing Journal Vault/ });
    await visible(chooser);
    await press('Tab');
    await focused(chooser, 'the file chooser');
    await press('Enter');
    await focused(s.page.getByRole('textbox', { name: /^Password/ }), 'the password box');
    await s.page.keyboard.type(FIXTURE_PASSWORD);
    lookAtOffer(s.page);
    await press('Enter');
    await visible(s.page.getByRole('button', { name: 'Lock', exact: true }), 60_000);
    await visible(recoveryOffer(s.page));
    expect(await recoveryOffer(s.page).evaluate((d) => d.contains((d.ownerDocument as { activeElement: unknown }).activeElement as never))).toBe(true);
    await press('Escape');
    await recoveryOffer(s.page).waitFor({ state: 'detached' });
    stopLookingAtOffer(s.page);
    await focused(rowButton('Untitled'), 'the first entry in the sidebar');
  }, STEP);

  it('crosses the sidebar with the arrows, and the whole tree is one Tab stop', async () => {
    await press('ArrowDown');
    await focused(rowButton('Walk up the hill'), 'the next entry');
    await press('End');
    await focused(rowButton('First light'), 'the last entry');
    await press('Home');
    await focused(rowButton('Untitled'), 'the first entry');
    await press('ArrowDown');
    await press('ArrowDown');
    await focused(rowButton('The crash test found something'), 'the third entry');
    await press('Tab');
    expect(await s.page.evaluate(() => (globalThis as unknown as { document: { activeElement: { closest(s: string): unknown } } }).document.activeElement.closest('ul.tree'))).toBeNull();
    await press('Shift+Tab');
    await focused(rowButton('The crash test found something'), 'the row it left');
  }, STEP);

  it('opens a row’s menu with Shift+F10, moves in it with the arrows, and Escape gives the row back', async () => {
    await press('Shift+F10');
    const menu = s.page.getByRole('menu');
    await visible(menu);
    const items = menu.getByRole('menuitem');
    await focused(items.first(), 'the menu’s first item');
    await press('ArrowDown');
    await focused(items.nth(1), 'the menu’s second item');
    await press('Escape');
    await until(async () => (await menu.count()) === 0, 'the menu to close');
    await focused(rowButton('The crash test found something'), 'the row the menu belonged to');
  }, STEP);

  it('opens an entry with Enter into its writing, and F6 moves between the sidebar and the writing', async () => {
    await press('ArrowUp');
    await focused(rowButton('Walk up the hill'), 'the entry to open');
    await press('Enter');
    await until(async () => (await titleField(s.page).inputValue()) === 'Walk up the hill', 'the entry to open');
    await focused(writing(), 'the entry’s writing');
    await s.page.keyboard.type(' Typed with the keyboard.');
    await press('F6');
    await focused(rowButton('Walk up the hill'), 'the open entry’s row');
    await press('F6');
    await focused(writing(), 'the writing again');
    await expect.poll(() => writing().textContent()).toContain('Typed with the keyboard.');
  }, STEP);

  it('formats from a toolbar that is one stop between the title and the writing, and every button presses', async () => {
    const toolbar = s.page.getByRole('toolbar', { name: 'Formatting' });
    const format = toolbar.getByRole('button', { name: /^Format/ });
    await press('Shift+Tab');
    await focused(format, 'the toolbar');
    await press('Shift+Tab');
    await focused(titleField(s.page), 'the title');
    await press('Tab');
    await focused(format, 'the toolbar again');
    await press('ArrowRight');
    await focused(toolbar.getByRole('button', { name: 'Bold' }), 'Bold');
    await press('ArrowRight');
    const italic = toolbar.getByRole('button', { name: 'Italic' });
    await focused(italic, 'Italic');
    await press('End');
    await focused(toolbar.getByRole('button', { name: 'Find in this entry' }), 'find in this entry');
    await press('ArrowLeft');
    await focused(toolbar.getByRole('button', { name: 'Attach' }), 'Attach');
    await press('Enter');
    await focused(s.page.getByRole('dialog', { name: 'Attach to this entry' }).getByRole('button', { name: 'Image' }), 'the first tile');
    await press('Escape');
    await focused(toolbar.getByRole('button', { name: 'Attach' }), 'Attach again');
    await press('Home');
    await focused(format, 'the toolbar’s first button');
    await press('Enter');
    await focused(s.page.getByRole('menu', { name: 'Format' }).getByRole('menuitemradio', { checked: true }), 'the line’s style');
    await press('Escape');
    await focused(format, 'Format again');
    await press('Tab');
    await focused(writing(), 'the writing, one stop after the toolbar');
    await press('Shift+Tab');
    await press('ArrowRight');
    await press('ArrowRight');
    await focused(italic, 'Italic again');
    await press('Enter');
    await expect.poll(() => italic.getAttribute('aria-pressed')).toBe('true');
    await focused(writing(), 'the writing, after pressing Italic');
    await s.page.keyboard.type('slanted');
    await expect.poll(() => writing().locator('em').last().textContent()).toBe('slanted');
  }, STEP);

  it('finds an entry with Ctrl+F, the arrows and Enter, and lands in its writing', async () => {
    await press('ControlOrMeta+f');
    await focused(s.page.getByRole('searchbox', { name: 'Find in this entry' }), 'the find bar');
    await press('ControlOrMeta+f');
    const search = s.page.getByRole('combobox', { name: 'Search' });
    await focused(search, 'the search box');
    await s.page.keyboard.type('crash test');
    await visible(s.page.getByRole('option').first());
    await press('Enter');
    await until(async () => (await titleField(s.page).inputValue()) === 'The crash test found something', 'the result to open');
    await focused(writing(), 'the found entry’s writing');
  }, STEP);

  it('ticks a search filter’s box with Enter as well as Space', async () => {
    await press('ControlOrMeta+f');
    await focused(s.page.getByRole('searchbox', { name: 'Find in this entry' }), 'the find bar');
    await press('ControlOrMeta+f');
    const search = s.page.getByRole('combobox', { name: 'Search' });
    await focused(search, 'the search box');
    const tagsChip = s.page.getByRole('group', { name: 'Filters' }).getByRole('button', { name: /^Tags\b/, expanded: false });
    for (let i = 0; i < 20 && !(await holdsFocus(tagsChip)); i += 1) await press('Tab');
    await focused(tagsChip, 'the Tags filter');
    await press('Enter');
    const box = s.page.getByRole('group', { name: 'Tags' }).getByRole('checkbox').first();
    for (let i = 0; i < 10 && !(await holdsFocus(box)); i += 1) await press('Tab');
    await focused(box, 'the first tag’s box');
    await press('Enter');
    await expect.poll(() => box.isChecked()).toBe(true);
    await press('Space');
    await expect.poll(() => box.isChecked()).toBe(false);
    await press('Escape');
    await press('Escape');
    await until(async () => (await search.count()) === 0, 'the search window to close');
  }, STEP);

  it('a dialog takes focus, keeps Tab inside itself, and Escape gives focus back to what opened it', async () => {
    const history = s.page.getByRole('button', { name: 'History' });
    await bodyField(s.page).click();
    await press('End');
    await s.page.keyboard.type(' Noted.');
    await saved(s.page);
    await until(() => history.isEnabled(), 'History to be offered');
    for (let i = 0; i < 12 && !(await holdsFocus(history)); i += 1) await press('Tab');
    await focused(history, 'the History button');
    await press('Enter');
    const dialog = s.page.getByRole('dialog', { name: 'Earlier versions' });
    await visible(dialog);
    const inside = (): Promise<boolean> =>
      dialog.evaluate((d) => d.contains((d.ownerDocument as { activeElement: unknown }).activeElement as never));
    await until(inside, 'focus inside the dialog');
    for (let i = 0; i < 8; i += 1) {
      await press('Tab');
      expect(await inside(), `Tab ${String(i + 1)} left the dialog`).toBe(true);
    }
    for (let i = 0; i < 8; i += 1) {
      await press('Shift+Tab');
      expect(await inside(), `Shift+Tab ${String(i + 1)} left the dialog`).toBe(true);
    }
    await press('Escape');
    await until(async () => (await dialog.count()) === 0, 'the dialog to close');
    await focused(history, 'the History button that opened it');
  }, STEP);

  it('moves an entry to the trash with Ctrl+Delete — never one key alone — and brings it back from the trash with the keyboard', async () => {
    await press('F6');
    await focused(rowButton('The crash test found something'), 'its row');
    await press('Delete');
    await s.page.waitForTimeout(500);
    expect(await rowButton('The crash test found something').count()).toBe(1);
    await press('ControlOrMeta+Delete');
    await until(async () => (await rowButton('The crash test found something').count()) === 0, 'the entry to go to the trash');
    expect(await s.page.evaluate(() => (globalThis as unknown as { document: { activeElement: { closest(s: string): unknown } } }).document.activeElement.closest('ul.tree') !== null)).toBe(true);

    const trash = s.page.getByRole('button', { name: 'Trash', exact: true });
    for (let i = 0; i < 12 && !(await holdsFocus(trash)); i += 1) await press('Tab');
    await focused(trash, 'Trash');
    await press('Enter');
    const restore = s.page.getByRole('button', { name: /^Restore The crash test found something/ });
    await visible(restore);
    for (let i = 0; i < 12 && !(await holdsFocus(restore)); i += 1) await press('Tab');
    await focused(restore, 'the entry’s Restore');
    await press('Enter');
    await until(async () => (await restore.count()) === 0, 'the entry to come back');
  }, STEP);

  it('makes a notebook with Ctrl+Shift+N and an entry in it with Ctrl+N, writes, and tags it, without a mouse', async () => {
    await press('ControlOrMeta+Shift+N');
    const name = s.page.getByRole('textbox', { name: /notebook/i }).first();
    await focused(name, 'the new notebook’s name');
    await s.page.keyboard.type('Keys');
    await press('Enter');
    await visible(s.page.getByRole('button', { name: /^Keys/ }).first());

    await press('ControlOrMeta+n');
    await focused(titleField(s.page), 'the new entry’s title');
    await s.page.keyboard.type('Without a mouse');
    await press('Tab');
    await press('Tab');
    await focused(writing(), 'its writing');
    await s.page.keyboard.type('Every word of this was typed.');
    await press('Enter');
    await s.page.keyboard.type('- [ ] post the letter');
    const todo = writing().getByRole('checkbox').last();
    await visible(todo);
    await press('ControlOrMeta+Enter');
    await expect.poll(() => todo.isChecked()).toBe(true);
    await press('ControlOrMeta+Enter');
    await expect.poll(() => todo.isChecked()).toBe(false);
    const tags = s.page.getByRole('textbox', { name: /tag/i }).last();
    for (let i = 0; i < 6 && !(await holdsFocus(tags)); i += 1) await press('Tab');
    await focused(tags, 'the tag field');
    await s.page.keyboard.type('keyboard');
    await press('Enter');
    await visible(s.page.getByRole('list', { name: 'Tags on this entry' }).getByText('keyboard'));
    await focused(tags, 'the tag field, ready for another');
  }, STEP);

  it('Escape closes a confirmation that has no Escape of its own, deletes nothing, and gives the notebook back', async () => {
    const notebook = notebookRow(s.page, 'Keys');
    await notebook.focus();
    await press('Shift+F10');
    const menu = s.page.getByRole('menu');
    await visible(menu);
    await press('End');
    await focused(menu.getByRole('menuitem', { name: 'Delete notebook' }), 'Delete notebook, the last item');
    await press('Enter');
    const dialog = s.page.getByRole('dialog', { name: /^Delete / });
    await visible(dialog);
    await press('Escape');
    await until(async () => (await dialog.count()) === 0, 'the dialog to close with Escape');
    await focused(notebook, 'the notebook it was opened from');
  }, STEP);

  it('opens Settings with Ctrl+comma, moves through its pages, changes a choice with the arrows, and goes back', async () => {
    await press('ControlOrMeta+,');
    const back = s.page.getByRole('button', { name: 'Back to the journal' });
    await visible(back);
    const data = s.page.getByRole('button', { name: 'Storage & Data', exact: true });
    for (let i = 0; i < 20 && !(await holdsFocus(data)); i += 1) await press('Tab');
    await focused(data, 'the Storage & Data category in the rail');
    await press('Enter');
    const page = s.page.getByRole('button', { name: 'Pictures', exact: true });
    for (let i = 0; i < 10 && !(await holdsFocus(page)); i += 1) await press('Tab');
    await focused(page, 'the Pictures page, after Files in the opened category');
    await press('Enter');
    const remove = s.page.getByRole('radio', { name: /^Remove metadata/ });
    const keep = s.page.getByRole('radio', { name: /^Keep metadata/ });
    for (let i = 0; i < 60 && !(await holdsFocus(keep)) && !(await holdsFocus(remove)); i += 1) await press('Tab');
    // Metadata starts removed, until the journal's owner chooses.
    await focused(remove, 'the chosen metadata choice');
    await press('ArrowUp');
    await expect.poll(() => keep.isChecked()).toBe(true);
    await press('ArrowDown');
    await expect.poll(() => remove.isChecked()).toBe(true);
    await press('Escape');
    await until(async () => (await back.count()) === 0, 'Settings to close with Escape');
  }, STEP);

  it('locks with Ctrl+L, and the password box has focus for the next unlock', async () => {
    await press('ControlOrMeta+l');
    await visible(s.page.getByRole('heading', { name: 'Open your journal' }));
    await focused(s.page.getByRole('textbox', { name: /^Password/ }), 'the password box');
  }, STEP);

  it('names every control a screen reader meets, on every screen these journeys pass through', async () => {
    await s.page.evaluate(() => {
      const doc = (globalThis as unknown as { document: { createElement(t: string): { id: string }; body: { append(e: unknown): void } } }).document;
      const planted = doc.createElement('button');
      planted.id = 'planted-unnamed';
      doc.body.append(planted);
    });
    expect(await unnamed()).toContain('button');
    await s.page.evaluate(() => (globalThis as unknown as { document: { getElementById(id: string): { remove(): void } | null } }).document.getElementById('planted-unnamed')?.remove());
    expect(await unnamed()).toEqual([]);

    const seen: Record<string, string[]> = {};
    const look = async (where: string): Promise<void> => {
      const missing = await unnamed();
      if (missing.length > 0) seen[where] = missing;
    };
    await look('the unlock screen');
    await s.page.keyboard.type(FIXTURE_PASSWORD);
    await press('Enter');
    await visible(s.page.getByRole('button', { name: 'Lock', exact: true }), 60_000);
    await look('the journal');
    const onEntry = (): Promise<boolean> =>
      s.page.evaluate(() => (globalThis as unknown as { document: { activeElement: { hasAttribute(n: string): boolean } | null } }).document.activeElement?.hasAttribute('data-entry') === true);
    for (let i = 0; i < 12 && !(await onEntry()); i += 1) await press('ArrowDown');
    await press('Enter');
    await focused(writing(), 'an entry’s writing');
    await look('an open entry');
    await press('ControlOrMeta+f');
    await visible(s.page.getByRole('search', { name: 'Find in this entry' }));
    await look('the find bar');
    await press('ControlOrMeta+f');
    await visible(s.page.getByRole('combobox', { name: 'Search' }));
    await look('the search window');
    await press('Escape');
    await press('ControlOrMeta+,');
    const rail = s.page.getByRole('navigation', { name: 'Settings sections' });
    await visible(rail);
    const heads = rail.locator('button[aria-expanded]');
    for (let i = 0; i < (await heads.count()); i += 1) {
      await heads.nth(i).focus();
      await press('Enter');
      await look(`Settings, ${(await heads.nth(i).textContent()) ?? ''} open`);
      for (const section of await rail.locator('button:not([aria-expanded])').all()) {
        const name = (await section.textContent()) ?? '';
        await section.focus();
        await press('Enter');
        await s.page.waitForTimeout(300);
        await look(`Settings, ${name}`);
      }
    }
    await press('Escape');
    expect(seen, 'controls with no name a screen reader can say').toEqual({});
  }, STEP);
});
