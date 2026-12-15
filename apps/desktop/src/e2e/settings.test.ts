import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  FIXTURE_PASSWORD,
  SECTIONS,
  bodyField,
  saved,
  STEP,
  chooseOnOpen,
  chooseOnSave,
  close,
  closeSettings,
  confirmWithPassword,
  entryRow,
  keepScreenOnFailure,
  launch,
  gone,
  lock,
  newEntry,
  newNotebook,
  notebookRow,
  openSettings,
  pick,
  ready,
  saysNothingAboutWhichJournal,
  shownKey,
  trashEntry,
  unlock,
  visible,
  windowTitle,
  type Session,
} from './harness.js';

let s: Session;

const filesIn = (dir: string): string[] =>
  (readdirSync(dir, { recursive: true }) as string[]).filter((p) => statSync(join(dir, p)).isFile());

describe.skipIf(!ready)('settings and what they do', () => {
  beforeAll(async () => {
    s = await launch({ fixture: true });
    await unlock(s.page, FIXTURE_PASSWORD);
  }, STEP);
  afterAll(() => close(s));
  beforeEach(() => keepScreenOnFailure(() => s));

  it('opens every section, and the pages reached from them', async () => {
    await saysNothingAboutWhichJournal(s.page);
    for (const section of SECTIONS) {
      await openSettings(s.page, section);
      await saysNothingAboutWhichJournal(s.page);
    }

    await openSettings(s.page, 'Storage');
    await s.page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Files' })
      .click();
    await visible(s.page.getByRole('heading', { name: 'Files' }).first());
    await s.page
      .getByRole('navigation', { name: 'Settings sections' })
      .getByRole('button', { name: 'Versions' })
      .click();
    await visible(s.page.getByRole('heading', { name: 'Versions' }).first());
    await saysNothingAboutWhichJournal(s.page);
    await openSettings(s.page, 'Storage');
    await visible(s.page.getByRole('list', { name: 'What takes the room in this journal' }));
    await saysNothingAboutWhichJournal(s.page);
    const freeUpButton = s.page.getByRole('button', { name: 'Free up space…' });
    await visible(s.page.getByText(/Nothing to free up/));
    expect(await freeUpButton.isDisabled()).toBe(true);
    await closeSettings(s.page);
    await newNotebook(s.page, 'Freed');
    await notebookRow(s.page, 'Freed').click();
    await newEntry(s.page, { title: 'Thrown away to free', body: 'Gone soon.' });
    await trashEntry(s.page, 'Thrown away to free');
    await openSettings(s.page, 'Storage');
    await freeUpButton.click();
    const freeUp = s.page.getByRole('dialog', { name: 'Free up space' });
    await visible(freeUp.getByRole('list', { name: 'Steps' }));
    await freeUp.getByRole('checkbox', { name: /Empty the trash/ }).check();
    const review = freeUp.getByRole('region', { name: 'What will change' });
    for (let step = 0; step < 4 && !(await review.isVisible()); step += 1) {
      await freeUp.getByRole('button', { name: 'Next' }).click();
    }
    await visible(freeUp.getByText(/This cannot be undone/));
    await visible(review.getByText('1 entry in the trash deleted forever'));
    await saysNothingAboutWhichJournal(s.page);
    await freeUp.getByRole('button', { name: 'Back' }).click();
    await gone(review);
    await freeUp.getByRole('button', { name: 'Next' }).click();
    await freeUp.getByRole('button', { name: /^Free / }).click();
    await visible(freeUp.getByText(/1 entry deleted from the trash/));
    await freeUp.getByRole('button', { name: 'Done' }).click();
    await gone(freeUp);

    await openSettings(s.page, 'Maintenance');
    await s.page.getByText('What Wrenmi Journal cannot remove', { exact: true }).click();
    await closeSettings(s.page);
  }, STEP);

  it('finds a setting by the word a person would type, and goes to it', async () => {
    await openSettings(s.page);
    const filter = s.page.getByRole('searchbox', { name: 'Find a setting' });
    await filter.fill('where my photos were taken');
    await visible(s.page.getByRole('list', { name: 'Settings found' }).getByRole('button', { name: /^Image metadata/ }));
    await filter.press('Enter');
    await visible(s.page.getByRole('heading', { name: 'Pictures', level: 2 }));
    await visible(s.page.getByRole('region', { name: 'Image metadata' }));
    expect(await filter.inputValue()).toBe('');
    await filter.fill('qqqq');
    await visible(s.page.getByText('No setting matches “qqqq”.'));
    await filter.press('Escape');
    await visible(s.page.getByRole('heading', { name: 'Settings', level: 1 }));
    const rail = s.page.getByRole('navigation', { name: 'Settings sections' });
    await visible(rail.getByRole('button', { name: 'Pictures', exact: true }));
    await rail.getByRole('button', { name: 'Appearance', exact: true }).click();
    await gone(rail.getByRole('button', { name: 'Pictures', exact: true }));
    await rail.getByRole('link', { name: 'Shortcuts' }).click();
    await visible(s.page.getByRole('heading', { name: 'Look & feel', level: 2 }));
    await visible(s.page.getByRole('region', { name: 'Shortcuts', exact: true }));
    await closeSettings(s.page);
  }, STEP);

  it('keeps a choice across a lock', async () => {
    await openSettings(s.page, 'Look & feel');
    await pick(s.page.getByRole('radio', { name: /^Compact/ }));
    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openSettings(s.page, 'Look & feel');
    expect(await s.page.getByRole('radio', { name: /^Compact/ }).isChecked()).toBe(true);
    await pick(s.page.getByRole('radio', { name: /^Detailed/ }));
  }, STEP);

  it('keeps a style, an accent and a typography across a lock, and unlocks in the theme’s own', async () => {
    const root = (name: string) => s.page.evaluate(
        (key) =>
          (globalThis as unknown as { document: { documentElement: { dataset: Record<string, string | undefined> } } }).document
            .documentElement.dataset[key] ?? null,
        name,
      );
    const radio = (group: string, name: string) =>
      s.page.getByRole('radiogroup', { name: group }).getByRole('radio', { name, exact: true });
    await openSettings(s.page, 'Look & feel');
    expect(await radio('Theme', 'Dusk').isChecked()).toBe(true);
    await pick(radio('Style', 'Classic'));
    await expect.poll(() => root('tint')).toBe('classic');
    expect(await radio('Accent colour', 'Classic blue').isChecked()).toBe(true);
    await pick(radio('Style', 'Fern'));
    await pick(radio('Accent colour', 'Mint'));
    await expect.poll(() => root('accent')).toBe('mint');
    await pick(radio('Typography', 'Bricolage Grotesque'));
    await expect.poll(() => root('typeface')).toBe('bricolage');
    expect(
      await s.page.evaluate(() => (globalThis as unknown as { document: { scrollingElement: { scrollTop: number } } }).document.scrollingElement.scrollTop),
    ).toBe(0);

    await lock(s.page);
    expect([await root('theme'), await root('tint'), await root('accent'), await root('typeface')]).toEqual(['dusk', 'graphite', null, null]);
    await unlock(s.page, FIXTURE_PASSWORD);
    await expect.poll(() => root('tint')).toBe('fern');
    expect(await root('accent')).toBe('mint');
    expect(await root('typeface')).toBe('bricolage');

    await openSettings(s.page, 'Look & feel');
    await pick(radio('Style', 'Dusk'));
    await pick(radio('Accent colour', 'Orchid'));
    await pick(radio('Typography', 'Inter'));
    await closeSettings(s.page);
  }, STEP);

  it('keeps a custom image quality, and a choice for web pictures, across a lock', async () => {
    await openSettings(s.page, 'Pictures');
    const size = s.page.getByRole('region', { name: 'Size' });
    await pick(size.getByRole('radio', { name: /^Custom/ }));
    const quality = size.getByRole('spinbutton', { name: 'Quality (%)' });
    await quality.fill('55');
    await quality.press('Enter');
    const web = s.page.getByRole('region', { name: 'Web pictures' });
    await pick(web.getByRole('radio', { name: /^Never download/ }));

    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openSettings(s.page, 'Pictures');
    expect(await size.getByRole('spinbutton', { name: 'Quality (%)' }).inputValue()).toBe('55');
    expect(await web.getByRole('radio', { name: /^Never download/ }).isChecked()).toBe(true);

    await pick(size.getByRole('radio', { name: /^Balanced/ }));
    await pick(web.getByRole('radio', { name: /^Ask each time/ }));
    await closeSettings(s.page);
  }, STEP);

  it('keeps a shorter time in the trash, and the trash switched off, across a lock', async () => {
    await openSettings(s.page, 'Trash');
    const trash = s.page.getByRole('region', { name: 'Emptying the trash' });
    const days = trash.getByRole('spinbutton', { name: 'Days in the trash' });
    expect(await days.inputValue()).toBe('30');
    await days.fill('7');
    await days.press('Enter');
    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openSettings(s.page, 'Trash');
    expect(await days.inputValue()).toBe('7');

    const toggle = trash.getByRole('switch', { name: /^Empty the trash automatically/ });
    await toggle.click();
    await gone(days);
    await lock(s.page);
    await unlock(s.page, FIXTURE_PASSWORD);
    await openSettings(s.page, 'Trash');
    expect(await toggle.isChecked()).toBe(false);

    await toggle.click();
    await days.fill('30');
    await days.press('Enter');
    await closeSettings(s.page);
  }, STEP);

  it('remembers the container for a limited time after locking, then forgets it', async () => {
    const remembered = s.page.getByRole('textbox', { name: /^Password/ });
    const forgotten = s.page.getByRole('button', { name: /^Open an existing Journal Vault/ });

    await openSettings(s.page, 'Password & locking');
    await pick(s.page.getByRole('radio', { name: /^Remember for a limited time/ }));
    const after = s.page.getByRole('spinbutton', { name: /^Forget after/ });
    await s.page.getByRole('combobox', { name: /^Forget after/ }).selectOption('minutes');
    await after.fill('1');
    await after.press('Enter');
    await closeSettings(s.page);

    await lock(s.page);
    await visible(remembered);
    expect(await forgotten.count()).toBe(0);
    await visible(forgotten, 120_000);

    await unlock(s.page, FIXTURE_PASSWORD);
    await openSettings(s.page, 'Password & locking');
    await pick(s.page.getByRole('radio', { name: /^Remember this container/ }));
    await closeSettings(s.page);
  }, 240_000);

  it('checks the journal, saves a backup with it open, checks the copy, and the copy opens with the same password', async () => {
    const backup = join(s.workspace, 'backup', 'copy');
    mkdirSync(join(s.workspace, 'backup'));
    await chooseOnSave(s, backup);
    await openSettings(s.page, 'Backup');
    await s.page.getByRole('button', { name: /^Select (different )?backup location/ }).click();
    await s.page.getByRole('button', { name: 'Save backup' }).click();
    await confirmWithPassword(s.page, FIXTURE_PASSWORD);
    await visible(s.page.getByText(/^Saved as “copy” and checked\./), 60_000);
    await visible(s.page.getByRole('table', { name: 'Recent backups' }));
    expect(readdirSync(join(s.workspace, 'backup'))).toEqual(['copy']);
    expect(statSync(backup).size).toBe(statSync(s.container).size);
    await visible(s.page.getByText('Last backed up today.'));
    await pick(s.page.getByRole('switch', { name: /^Remind me to back up/ }));
    await visible(s.page.getByRole('spinbutton', { name: 'Days between backups' }));
    await closeSettings(s.page);

    await lock(s.page);
    await s.page.getByRole('button', { name: 'Choose a different file' }).click();
    await chooseOnOpen(s, backup);
    await unlock(s.page, FIXTURE_PASSWORD);
    await visible(entryRow(s.page, 'Walk up the hill'));
    await lock(s.page);
    await s.page.getByRole('button', { name: 'Choose a different file' }).click();
    await chooseOnOpen(s, s.container);
    await unlock(s.page, FIXTURE_PASSWORD);
  }, STEP);

  it('exports a readable copy to a folder, with every entry in it', async () => {
    const folder = join(s.workspace, 'exported');
    mkdirSync(folder);
    await chooseOnOpen(s, folder);
    await openSettings(s.page, 'Export');
    await pick(s.page.getByRole('radio', { name: /^Folder/ }));
    await s.page.getByRole('button', { name: 'Select export folder…' }).click();
    await s.page.getByRole('button', { name: 'Export as folder' }).click();
    await confirmWithPassword(s.page, FIXTURE_PASSWORD);
    await expect.poll(() => filesIn(folder).length, { timeout: 60_000 }).toBeGreaterThan(0);

    const everything = filesIn(folder)
      .map((p) => readFileSync(join(folder, p), 'utf8'))
      .join('\n');
    for (const title of ['Walk up the hill', 'The crash test found something', 'First light']) {
      expect(everything).toContain(title);
    }
  }, STEP);

  it('exports Markdown that keeps an entry\'s formatting and its place', async () => {
    if (await s.page.getByRole('heading', { name: 'Settings', level: 1 }).isVisible()) await closeSettings(s.page);
    await newNotebook(s.page, 'Weather');
    await notebookRow(s.page, 'Weather').click();
    await newEntry(s.page, { title: 'Rain', body: '# Rain\nIt **poured** today.\n- umbrella' });

    const folder = join(s.workspace, 'exported-markdown');
    mkdirSync(folder);
    await chooseOnOpen(s, folder);
    await openSettings(s.page, 'Export');
    await pick(s.page.getByRole('radio', { name: /^Markdown/ }));
    await pick(s.page.getByRole('radio', { name: /^Folder/ }));
    await s.page.getByRole('button', { name: 'Select export folder…' }).click();
    await s.page.getByRole('button', { name: 'Export as folder' }).click();
    await confirmWithPassword(s.page, FIXTURE_PASSWORD);
    await expect.poll(() => filesIn(folder).some((p) => p.includes('Rain')), { timeout: 60_000 }).toBe(true);

    const file = filesIn(folder).find((p) => p.startsWith('entries') && p.includes('Rain')) as string;
    const text = readFileSync(join(folder, file), 'utf8');
    expect(text.replace(/\u00a0/g, ' ')).toContain('\n# Rain\n\nIt **poured** today.\n\n- umbrella\n');
    expect(text).toMatch(/^---\ntitle: "Rain"\n/);
  }, STEP);

  it('exports the whole journal as PDFs, one per entry in a folder per notebook, with nothing in them but the title', async () => {
    if (await s.page.getByRole('button', { name: 'Back to the journal' }).isVisible()) await closeSettings(s.page);
    await newEntry(s.page, { title: 'Pointer to a walk', body: 'See ' });
    await s.page.keyboard.type('[[Walk up');
    await visible(s.page.getByRole('listbox', { name: 'Entries and notebooks to link to' }).getByRole('option', { name: /^Walk up the hill/ }));
    await s.page.keyboard.press('Tab');
    await visible(bodyField(s.page).getByRole('button', { name: 'Walk up the hill, link to an entry' }));
    await saved(s.page);

    const folder = join(s.workspace, 'exported-pdfs');
    mkdirSync(folder);
    await chooseOnOpen(s, folder);
    await openSettings(s.page, 'Export');
    await pick(s.page.getByRole('radio', { name: /^PDF/ }));
    await pick(s.page.getByRole('radio', { name: /^Folder/ }));
    await s.page.getByRole('button', { name: 'Select export folder…' }).click();
    await s.page.getByRole('button', { name: 'Export as folder' }).click();
    await confirmWithPassword(s.page, FIXTURE_PASSWORD);
    await visible(s.page.getByRole('status').filter({ hasText: /^Written: / }), 120_000);

    const written = filesIn(folder);
    expect(written.length).toBeGreaterThan(0);
    expect(written.every((path) => path.endsWith('.pdf'))).toBe(true);
    expect(written.some((path) => /[\\/]/.test(path))).toBe(true);
    for (const path of written) {
      const raw = readFileSync(join(folder, path)).toString('latin1');
      expect(raw.startsWith('%PDF-')).toBe(true);
      expect(raw).not.toMatch(/\/Creator|\/Producer|Chromium|Skia/);
      const dates = /\/CreationDate \(D:(\d{14})Z\)\/ModDate \(D:(\d{14})Z\)/.exec(raw);
      expect(dates).not.toBeNull();
      const utc = (d: string): number =>
        Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8), +d.slice(8, 10), +d.slice(10, 12), +d.slice(12, 14));
      expect(utc(dates![1]!)).toBeLessThanOrEqual(utc(dates![2]!));
      expect(Math.floor(statSync(join(folder, path)).mtimeMs / 1000)).toBe(utc(dates![2]!) / 1000);
    }
    const pointer = written.find((path) => path.endsWith('Pointer to a walk.pdf'))!;
    const walk = written.find((path) => path.endsWith('Walk up the hill.pdf'))!;
    const raw = readFileSync(join(folder, pointer)).toString('latin1');
    expect(raw).not.toContain('app://print');
    const uris = [...raw.matchAll(/\/URI\s*\(([^)]*)\)/g)].map((m) => m[1]!);
    expect(uris.map((uri) => decodeURIComponent(new URL(uri, `file:///export/${pointer}`).pathname))).toContain(`/export/${walk}`);
    await closeSettings(s.page);
    await trashEntry(s.page, 'Pointer to a walk');
  }, STEP);

  it('writes a transfer file that keeps the writing encrypted', async () => {
    const transfer = join(s.workspace, 'transfer', 'moving');
    mkdirSync(join(s.workspace, 'transfer'));
    await chooseOnSave(s, transfer);
    await openSettings(s.page, 'Export');
    await s.page.getByRole('button', { name: /^Select where to save the transfer file/ }).click();
    await s.page.getByRole('button', { name: 'Create transfer file' }).click();
    await confirmWithPassword(s.page, FIXTURE_PASSWORD);
    await expect.poll(() => readdirSync(join(s.workspace, 'transfer')).length, { timeout: 60_000 }).toBe(1);
    const bytes = readFileSync(join(s.workspace, 'transfer', readdirSync(join(s.workspace, 'transfer'))[0]!));
    expect(bytes.length).toBeGreaterThan(0);
    expect(bytes.includes(Buffer.from('Walk up the hill'))).toBe(false);
  }, STEP);

  it('covers the window when it loses focus, once the user asks for it', async () => {
    const cover = s.page.getByTestId('privacy-overlay');
    const blur = () => s.page.evaluate("window.dispatchEvent(new Event('blur'))");
    const focus = () => s.page.evaluate("window.dispatchEvent(new Event('focus'))");

    await openSettings(s.page, 'Privacy');
    await pick(s.page.getByRole('switch', { name: /^Hide journal when I switch apps/ }));
    await closeSettings(s.page);
    await blur();
    await visible(cover);
    await focus();
    await expect.poll(() => cover.count()).toBe(0);
  }, STEP);

  it('changes a keyboard shortcut, keeps it across a lock, and the new key works', async () => {
    await openSettings(s.page, 'Look & feel');
    const row = s.page.getByRole('listitem', { name: 'Lock', exact: true });
    await row.getByRole('button', { name: 'Change the key for Lock' }).click();
    await s.page.keyboard.press('ControlOrMeta+Shift+K');
    await visible(row.getByLabel(shownKey('Mod+Shift+K')));
    await closeSettings(s.page);

    await s.page.keyboard.press('ControlOrMeta+L');
    await visible(s.page.getByRole('button', { name: 'Lock', exact: true }));
    await s.page.keyboard.press('ControlOrMeta+Shift+K');
    await visible(s.page.getByRole('heading', { name: 'Open your journal' }));

    await s.page.keyboard.press('ControlOrMeta+/');
    const locked = s.page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await visible(locked.getByLabel(shownKey('Mod+L')));
    expect(await locked.getByRole('button', { name: 'Change shortcuts' }).count()).toBe(0);
    await s.page.keyboard.press('Escape');

    await unlock(s.page, FIXTURE_PASSWORD);
    await s.page.keyboard.press('ControlOrMeta+/');
    const open = s.page.getByRole('dialog', { name: 'Keyboard shortcuts' });
    await visible(open.getByLabel(shownKey('Mod+Shift+K')));
    await open.getByRole('button', { name: 'Change shortcuts' }).click();
    await s.page.getByRole('listitem', { name: 'Lock', exact: true })
      .getByRole('button', { name: 'Put back the default key for Lock' })
      .click();
    await visible(s.page.getByRole('listitem', { name: 'Lock', exact: true }).getByLabel(shownKey('Mod+L')));
    await closeSettings(s.page);
  }, STEP);

  it('keeps one window title, which the document cannot change', async () => {
    expect(await windowTitle(s)).toBe('Wrenmi Journal');
    await s.page.evaluate("document.title = 'appointment with the lawyer'");
    expect(await windowTitle(s)).toBe('Wrenmi Journal');
  }, STEP);
});

describe.skipIf(!ready)('quitting from the keyboard', () => {
  it('Ctrl+Q quits, with the journal open, as the close button does', async () => {
    const q = await launch({ fixture: true });
    try {
      await unlock(q.page, FIXTURE_PASSWORD);
      const gone = new Promise<void>((resolve) => q.app.on('close', () => resolve()));
      q.page.keyboard.press('ControlOrMeta+Q').catch(() => undefined);
      await gone;
      expect(q.errors).toEqual([]);
    } finally {
      rmSync(q.workspace, { recursive: true, force: true });
    }
  }, STEP);
});
