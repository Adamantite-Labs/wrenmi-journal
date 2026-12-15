import { copyFileSync, mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  chooseOnOpen,
  chooseOnSave,
  close,
  launch,
  lock,
  openSettings,
  pick,
  ready,
  root,
  SECTIONS,
  unlock,
  visible,
  lookAtOffer,
  recoveryOffer,
  stopLookingAtOffer,
  type Session,
} from '../e2e/harness.js';
import { Catalogue } from './capture.js';

const OUT = join(root, 'build', 'screen-catalogue');
const PASSWORDS = {
  catalogue: 'wrenmi-catalogue-journal-do-not-use-for-real-data',
  nearlyEmpty: 'wrenmi-catalogue-nearly-empty-do-not-use',
  empty: 'wrenmi-catalogue-empty-do-not-use',
};
const RUN = 3_600_000;

const catalogue = new Catalogue(OUT);
const failures: string[] = [];
let made = '';
let s: Session | undefined;

async function state(id: string, flow: string, what: string, how: string, reach: () => Promise<void>, options: { full?: boolean; fromScreen?: boolean } = {}): Promise<void> {
  try {
    await reach();
    await catalogue.shot(id, flow, what, how, options);
  } catch (error) {
    failures.push(`${id}: ${error instanceof Error ? error.message.split('\n')[0] : String(error)}`);
    mkdirSync(join(OUT, 'failures'), { recursive: true });
    await s?.page.screenshot({ path: join(OUT, 'failures', `${id}.png`) }).catch(() => undefined);
    await escape();
  }
}

async function escape(): Promise<void> {
  const p = s!.page;
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  for (let tries = 0; tries < 3; tries += 1) {
    const open = p.getByRole('dialog').or(p.getByRole('alertdialog'));
    if ((await open.count()) === 0) return;
    const shut = open.last().getByRole('button', { name: /^(Cancel|Close|Not now|Done|Keep|No)$/ });
    if ((await shut.count()) === 0) return;
    await shut.first().click({ timeout: 2_000 }).catch(() => undefined);
    await p.waitForTimeout(200);
  }
}

async function finishSession(): Promise<void> {
  if (s === undefined) return;
  for (const error of s.errors) failures.push(`console: ${error.slice(0, 300)}`);
  s.errors.length = 0;
  await close(s).catch(() => undefined);
  s = undefined;
}

const page = () => s!.page;
const button = (name: string | RegExp) => page().getByRole('button', { name, exact: typeof name === 'string' });
const row = (title: string) => page().getByRole('button', { name: new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`) }).first();

async function openEntry(title: string): Promise<void> {
  await row(title).scrollIntoViewIfNeeded();
  await row(title).click();
  await visible(page().getByRole('textbox', { name: 'Title', exact: true }));
  await page().waitForTimeout(600);
}

async function confirmPassphrase(): Promise<void> {
  const minted = await page().getByRole('textbox', { name: /^Passphrase( Copy)?$/ }).first().inputValue();
  await page().getByRole('textbox', { name: 'Confirm passphrase' }).fill(minted);
}

async function openJournal(password: string): Promise<void> {
  if (await button('Lock').isVisible().catch(() => false)) await lock(page());
  await unlock(page(), password);
}

describe.skipIf(!ready)('the screen catalogue', () => {
  beforeAll(async () => {
    rmSync(OUT, { recursive: true, force: true });
    mkdirSync(OUT, { recursive: true });
    mkdirSync(join(root, 'build', 'screen-catalogue-work'), { recursive: true });
    made = join(root, 'build', 'screen-catalogue-work', 'catalogue-container');
    rmSync(made, { force: true });
    const script = join(root, 'scripts', 'make-catalogue-journal.mjs');
    const { makeCatalogueJournal } = (await import(script)) as { makeCatalogueJournal: (out: string) => Promise<void> };
    await makeCatalogueJournal(made);
  }, 600_000);

  afterAll(async () => {
    await finishSession();
  });

  it('captures every state, and lists what it could not', async () => {
    s = await launch({ env: { WRENMI_TEST_SECURITY_KEY: 'pin=135790' } });
    catalogue.use(s);
    const created = join(s.home, 'new-container');
    await state('door-no-file', 'first-run', 'The door before any file is chosen', 'First launch, nothing chosen', async () => {
      await visible(button(/^Open an existing Journal Vault/));
    });
    await state('create-container-size', 'first-run', 'New container, step 1: its size and place', 'Create a new container…', async () => {
      await chooseOnSave(s!, created);
      await button(/^Start a new journal/).click();
      await visible(page().getByRole('slider', { name: 'Journal Vault size' }));
    });
    await state('create-container-size-chosen', 'first-run', 'Step 1.1 with a size chosen', 'Slider to its smallest', async () => {
      await page().getByRole('slider', { name: 'Journal Vault size' }).fill('0');
    });
    await state('create-container-place', 'first-run', 'Step 1.2 with a place chosen', 'Continue, then Select save location…', async () => {
      await button('Continue').click();
      await button('Select save location…').click();
      await page().waitForTimeout(500);
    });
    await state('create-container-journals', 'first-run', 'Step 2: the journals and their passwords, empty', 'Continue', async () => {
      await button('Continue').click();
      await visible(page().getByRole('textbox', { name: /^Password/ }).first());
    });
    await state('create-container-weak-password', 'first-run', 'Step 2 with a weak password typed and not matching', 'Type a short password', async () => {
      await page().getByRole('textbox', { name: /^Password/ }).first().fill('cat');
      await page().getByRole('textbox', { name: /^Confirm password/ }).first().fill('dog');
      await page().waitForTimeout(300);
    });
    await state('create-container-two-journals', 'first-run', 'Step 2 with two journals and strong passwords', 'Strong passwords, Add another journal', async () => {
      await page().getByRole('textbox', { name: /^Password/ }).first().fill('correct horse battery staple');
      await page().getByRole('textbox', { name: /^Confirm password/ }).first().fill('correct horse battery staple');
      await button(/Add another journal/).click();
      await page().getByRole('textbox', { name: /^Password/ }).last().fill('a second journal and its own long passphrase');
      await page().getByRole('textbox', { name: /^Confirm password/ }).last().fill('a second journal and its own long passphrase');
    });
    await state('create-container-review', 'first-run', 'Step 3.1: review', 'Continue', async () => {
      await button('Continue').click();
      await visible(page().getByRole('heading', { name: 'Review' }));
    });
    await state('create-container-passwords', 'first-run', 'Step 3.2: the passwords, before the promise is ticked', 'Continue', async () => {
      await button('Continue').click();
      await visible(page().getByRole('checkbox', { name: /^I have saved/ }));
    });
    await state('create-container-progress', 'first-run', 'Creating the container: its progress', 'Tick the promise, Create Journal Vault', async () => {
      await pick(page().getByRole('checkbox', { name: /^I have saved/ }));
      await button('Create Journal Vault').click();
      await visible(page().getByRole('progressbar').first(), 30_000);
    }, { full: false });
    await state('create-container-done', 'first-run', 'The container created', 'Wait for creation to finish', async () => {
      await visible(page().getByRole('heading', { name: 'Journal Vault created' }), 300_000);
    });
    await state('door-file-chosen', 'first-run', 'The door with a file chosen, asking for its password', 'Open Journal', async () => {
      await chooseOnOpen(s!, created);
      await button('Open Journal').click();
      await visible(page().getByRole('textbox', { name: /^Password/ }));
    });
    await state('door-wrong-password', 'first-run', 'The door after a password that opens nothing', 'A wrong password, Open', async () => {
      await page().getByRole('textbox', { name: /^Password/ }).fill('not the password');
      await button('Open').click();
      await visible(page().getByRole('alert').first(), 60_000);
    });
    await state('door-security-key', 'first-run', 'Opening with a security key, step by step', 'Tick Use a security key, a password, Open', async () => {
      await page().getByRole('checkbox', { name: 'Use a security key' }).check();
      await page().getByRole('textbox', { name: /^Password/ }).fill('any password');
      await button('Open').click();
      await visible(page().getByRole('dialog', { name: 'Open with your security key' }).getByRole('heading', { name: 'Security key found' }));
    });
    await page().keyboard.press('Escape');
    await page().getByRole('checkbox', { name: 'Use a security key' }).uncheck().catch(() => undefined);
    await state('recovery-offer', 'first-run', 'A new journal asks once about recovery words', 'The right password', async () => {
      lookAtOffer(page());
      await page().getByRole('textbox', { name: /^Password/ }).fill('correct horse battery staple');
      await button('Open').click();
      await visible(recoveryOffer(page()), 60_000);
    });
    await state('journal-new', 'first-run', 'A new journal on its first day, with the opening entries', 'Not now', async () => {
      await recoveryOffer(page()).getByRole('button', { name: 'Not now' }).click();
      await recoveryOffer(page()).waitFor({ state: 'detached' });
      stopLookingAtOffer(page());
      await visible(button('Lock'));
    });
    await finishSession();

    s = await launch({ env: { WRENMI_TEST_SECURITY_KEY: 'pin=135790' } });
    catalogue.use(s);
    copyFileSync(made, s.container);
    await chooseOnOpen(s, s.container);
    await state('journal-catalogue-start', 'journal', 'The catalogue journal just opened', 'Unlock with its password', async () => {
      await unlock(page(), PASSWORDS.catalogue);
    });

    const entries: [string, string, string][] = [
      ['entry-everything', 'Everything at once', 'Every content element in one entry, its main audio beside the title'],
      ['entry-pictures', 'Pictures of every shape', 'Wide, tall, square, tiny pictures and a photograph'],
      ['entry-recordings', 'Recordings', 'Short and long recordings, and the main audio'],
      ['entry-files', 'Files of every kind', 'PDF, a web page kept as a PDF, Word, OpenDocument, spreadsheet, CSV, text and archive'],
      ['entry-lists', 'Lists, to-dos and a table', 'Nested to-dos and a table'],
      ['entry-maths', 'Maths', 'Formulas in a sentence and on their own'],
      ['entry-embeds', 'Embedded entries', 'Two entries shown inside another'],
      ['entry-long', 'A long entry', 'Forty paragraphs under headings'],
      ['entry-greek', 'Μια μέρα στη θάλασσα', 'Greek text and an emoji icon'],
      ['entry-long-title', 'An entry whose title goes on', 'A title far longer than any title should be'],
      ['entry-no-spaces', 'Supercalifragilisticexpialidociousandthensomemorewithoutanyspaces', 'A title with no spaces'],
      ['entry-fields', 'Walk up the hill', 'Place, weather, mood, steps and a panorama'],
      ['entry-history', 'Draft of a letter', 'An entry with six writing sessions behind it'],
      ['entry-todo-overdue', 'Renew the passport', 'A to-do past its due date'],
      ['entry-todo-done', 'Return the drill', 'A to-do that is done'],
      ['entry-many-tags', 'An entry with many tags', 'Twenty-three tags'],
      ['entry-imported', 'title of the journal goes here', 'An entry imported from Day One, its source named'],
      ['entry-deep', 'The leak, found', 'An entry ten notebooks deep'],
    ];
    for (const [id, title, what] of entries) {
      await state(id, 'entries', what, `Open "${title}" from the sidebar`, () => openEntry(title));
    }

    await state('markdown-view', 'entries', 'The same entry in the Markdown view', 'Everything at once, then M↓', async () => {
      await openEntry('Everything at once');
      await button(/^M↓|Markdown view/).first().click();
      await visible(page().getByRole('textbox', { name: 'Entry text as Markdown' }));
    });
    await state('reading-view', 'entries', 'The reading view', 'Everything at once, the book button', async () => {
      await button(/^Aa|Normal view/).first().click().catch(() => undefined);
      await button(/^Read|Reading view/).first().click();
      await page().waitForTimeout(500);
    });
    await escape();

    await state('history', 'entries', 'History: what each session changed', 'Draft of a letter, then History', async () => {
      await openEntry('Draft of a letter');
      await button('History').click();
      await visible(page().getByRole('dialog').first());
    });
    await escape();
    await state('export-as-menu', 'entries', 'Export as…: the formats', 'Export as… on an open entry', async () => {
      await openEntry('Everything at once');
      await button('Export as…').click();
      await visible(page().getByRole('menu', { name: 'Export as' }));
    }, { full: false });
    await escape();

    await state('find-in-entry', 'search', 'Find in the open entry', 'Ctrl+F with an entry open, then a word', async () => {
      await openEntry('A long entry');
      await page().keyboard.press('ControlOrMeta+f');
      await page().keyboard.type('rain');
      await page().waitForTimeout(500);
    }, { full: false });
    await state('search-empty', 'search', 'Search everything, opened', 'Ctrl+F a second time', async () => {
      await page().keyboard.press('ControlOrMeta+f');
      await visible(page().getByRole('dialog', { name: 'Search' }));
    }, { full: false });
    await state('search-results', 'search', 'Search with results', 'Type "garden"', async () => {
      await page().keyboard.type('garden');
      await page().waitForTimeout(800);
    });
    await state('search-nothing', 'search', 'Search that finds nothing', 'Type a word nothing has', async () => {
      await page().keyboard.press('ControlOrMeta+a');
      await page().keyboard.type('zzqqxx');
      await page().waitForTimeout(800);
    }, { full: false });
    await escape();

    await state('shortcuts', 'journal', 'The keyboard shortcuts sheet', 'Ctrl+/', async () => {
      await page().keyboard.press('ControlOrMeta+/');
      await visible(page().getByRole('dialog', { name: 'Keyboard shortcuts' }));
    });
    await escape();

    await state('trash', 'journal', 'The trash, full', 'Trash in the sidebar', async () => {
      await button('Trash').click();
      await page().waitForTimeout(600);
    });
    await button('Library').click().catch(() => undefined);

    const settingsIds: Record<(typeof SECTIONS)[number], string> = {
      Writing: 'settings-writing',
      'Journal Fields': 'settings-fields',
      Tags: 'settings-tags',
      'Look & feel': 'settings-appearance',
      Pictures: 'settings-pictures',
      'Password & locking': 'settings-password-locking',
      'Keys & recovery': 'settings-security-keys',
      Privacy: 'settings-privacy',
      Storage: 'settings-storage',
      Files: 'settings-files',
      Versions: 'settings-versions',
      Trash: 'settings-trash',
      Backup: 'settings-backup',
      Import: 'settings-import',
      Export: 'settings-export',
      Maintenance: 'settings-advanced',
    };
    for (const section of SECTIONS) {
      await state(settingsIds[section], 'settings', `Settings › ${section}`, `Settings, then ${section}`, () => openSettings(page(), section));
    }
    await state('key-setup', 'settings', 'Adding a security key: the key found, first of the steps', 'Settings › Keys & recovery, then Add a security key', async () => {
      await openSettings(page(), 'Keys & recovery');
      await button('Add a security key').click();
      await visible(page().getByRole('dialog', { name: 'Add a security key' }).getByRole('heading', { name: 'Security key found' }));
    });
    await page().getByRole('dialog', { name: 'Add a security key' }).getByRole('button', { name: 'Cancel' }).click().catch(() => undefined);
    await state('settings-filter', 'settings', 'Finding a setting by a word', 'Settings, then type in Find a setting', async () => {
      await openSettings(page());
      await page().getByRole('searchbox', { name: 'Find a setting' }).fill('photos');
      await visible(page().getByRole('list', { name: 'Settings found' }));
    }, { full: false });
    await page().getByRole('searchbox', { name: 'Find a setting' }).fill('').catch(() => undefined);
    await state('settings-rail-folded', 'settings', 'The rail as Settings opens, every category folded', 'Settings, from the journal', async () => {
      await button('Back to the journal').click();
      await page().getByRole('button', { name: 'Settings', exact: true }).click();
      await visible(page().getByRole('heading', { name: 'Settings', level: 1 }));
    }, { full: false });
    await button('Back to the journal').click().catch(() => undefined);

    await openEntry('Everything at once');
    const menuState = (id: string, what: string, how: string, open: () => Promise<void>): Promise<void> =>
      state(id, 'menus', what, how, async () => {
        await open();
        await visible(page().getByRole('menu').first());
      }, { full: false }).finally(escape);
    await menuState('menu-audio', 'A recording\'s menu', 'More for a recording', () => button('More for Morning by the river.wav').click());
    await menuState('menu-file', 'A file\'s menu', 'More for a file', () => button('More for Receipt (March).pdf').click());
    await menuState('menu-picture', 'A picture\'s menu', 'Right-click a picture in an entry', () =>
      page().getByRole('textbox', { name: 'Entry text', exact: true }).locator('img[src]').first().click({ button: 'right' }),
    );
    await menuState('menu-entry-link', 'A link to another entry\'s menu', 'Right-click a link to an entry', () => button('Five days in Lisbon, link to an entry').click({ button: 'right' }));
    await menuState('menu-notebook', 'A notebook\'s actions', 'Actions for a notebook', () => button('Actions for Travel').click());
    await menuState('menu-sort', 'How the entries are sorted', 'The sort button over the notebooks', () => button(/^Sort entries/).click());
    await menuState('menu-pin', 'A pin\'s menu', 'Right-click a pinned entry', () =>
      page().getByRole('list', { name: 'Bookmarks' }).getByRole('button', { name: /^Draft of a letter/ }).first().click({ button: 'right' }),
    );
    await menuState('menu-trash', 'A trashed entry\'s menu', 'Trash, then right-click an entry in it', async () => {
      await button('Trash').click();
      await page().getByText('Deleted note 1', { exact: true }).first().click({ button: 'right' });
    });
    await button('Library').click().catch(() => undefined);
    await openEntry('Everything at once');
    const tagChip = () => page().getByRole('list', { name: 'Tags on this entry' }).getByText('ideas', { exact: true });
    await menuState('menu-tag', 'A tag\'s menu, from an entry', 'Right-click a tag on an entry', () => tagChip().click({ button: 'right' }));
    await openEntry('Everything at once');
    await menuState('menu-pin-group', 'A pin group\'s menu', 'Right-click a pin group', () => button('Today').click({ button: 'right' }));
    await openEntry('Everything at once');
    await state('selection-bar', 'menus', 'The bar over selected words', 'Double-click a word in an entry', async () => {
      await page().getByRole('textbox', { name: 'Entry text', exact: true }).getByText('A second line of the same paragraph').dblclick();
      await page().waitForTimeout(400);
    }, { full: false });
    await escape();
    await state('menu-editor', 'menus', 'The editor\'s own menu', 'Right-click in the writing', async () => {
      await page().getByRole('textbox', { name: 'Entry text', exact: true }).getByText('A second line of the same paragraph').click({ button: 'right' });
      await visible(page().getByRole('menu').first());
    }, { full: false });
    await escape();
    await openEntry('Everything at once');
    await state('table-options', 'menus', 'A table\'s options', 'Table, with the cursor in a table', async () => {
      await page().getByRole('textbox', { name: 'Entry text', exact: true }).getByText('quinces', { exact: true }).click();
      await page().getByRole('button', { name: 'Table options' }).click();
      await visible(page().getByRole('menu', { name: 'Table' }));
    }, { full: false });
    await escape();

    const dialogState = (id: string, what: string, how: string, open: () => Promise<void>, full = true): Promise<void> =>
      state(id, 'dialogs', what, how, async () => {
        await openEntry('Everything at once');
        await open();
        await visible(page().getByRole('dialog').or(page().getByRole('alertdialog')).first());
        await page().waitForTimeout(300);
      }, { full }).finally(escape);
    await dialogState('icon-picker', 'Choosing an icon', 'Change icon on an entry', () => button('Change icon').click(), false);
    await dialogState('table-add', 'Adding a table', 'Table on the toolbar, outside a table', async () => {
      await page().getByRole('textbox', { name: 'Entry text', exact: true }).getByText('A second line of the same paragraph').click();
      await page().getByRole('button', { name: 'Add a table' }).click();
      await page().getByTestId('table-grid-square').nth(2 * 8 + 3).hover();
    }, false);
    await dialogState('note-add', 'Writing a note on selected words', 'Select words, then Add note on the bar', async () => {
      await page().getByRole('textbox', { name: 'Entry text', exact: true }).getByText('A second line of the same paragraph').dblclick();
      await page().getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Add note', exact: true }).click();
      await page().keyboard.type('Heard from the neighbour, who was there.');
    }, false);
    await state('entry-notes', 'entries', 'A note, numbered, and the list of notes at the foot of the entry', 'Add note on selected words, then scroll to the end', async () => {
      await openEntry('Everything at once');
      await page().getByRole('textbox', { name: 'Entry text', exact: true }).getByText('A second line of the same paragraph').dblclick();
      await page().getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Add note', exact: true }).click();
      await page().keyboard.type('Heard from the neighbour, who was there.');
      await page().getByRole('dialog', { name: 'Add note' }).getByRole('button', { name: 'Add note', exact: true }).click();
      await page().getByRole('region', { name: 'Notes', exact: true }).scrollIntoViewIfNeeded();
      await page().waitForTimeout(300);
    }, { full: false });
    await page().getByRole('region', { name: 'Notes', exact: true }).getByRole('listitem').first().hover();
    await button('Delete note 1').click();
    await page().getByRole('dialog', { name: 'Delete note 1' }).getByRole('button', { name: 'Delete', exact: true }).click();
    await state('edit-dates', 'entries', 'Editing an entry\'s dates, in place', 'Either date under the entry', async () => {
      await openEntry('Everything at once');
      await page().getByRole('button', { name: /^\w{3} \d{1,2}, \d{4}, \d{1,2}:\d{2}\s?[AP]M$/ }).first().click();
      await visible(page().getByText('Created at', { exact: true }).first());
    }, { full: false });
    await button('Cancel').click().catch(() => undefined);
    await dialogState('add-web-page', 'Adding a web page by its address', 'Attach, then Web page', async () => {
      await button('Attach').click();
      await page().getByRole('dialog', { name: 'Attach to this entry' }).getByRole('button', { name: 'Web page' }).click();
      await page().getByRole('dialog').getByRole('textbox').first().fill('https://example.org/an/article');
    }, false);
    await dialogState('link-question', 'The question before a web link opens', 'Press a web link in an entry', () =>
      page().getByRole('textbox', { name: 'Entry text', exact: true }).getByRole('link', { name: 'web link' }).click(),
    false);
    await dialogState('move-dialog', 'Moving an entry: the place as it will be', 'Move to another notebook, then a notebook', async () => {
      await button('Move to another notebook').click();
      await page().getByRole('dialog').getByRole('option').and(page().locator(':enabled')).first().click();
    }, false);
    await dialogState('export-document-question', 'Exporting one entry: said before, not after', 'Export as…, PDF, Document only', async () => {
      await button('Export as…').click();
      await page().getByRole('menu', { name: 'Export as' }).getByRole('menuitem', { name: /^PDF/ }).hover();
      await page().getByRole('menuitem', { name: /^Document only/ }).click();
    }, false);
    await dialogState('file-details', 'A file\'s description and tags', 'More for a file, then its description', async () => {
      await button('More for Receipt (March).pdf').click();
      await page().getByRole('menu').getByRole('menuitem', { name: 'Edit' }).click();
      await page().getByRole('menuitem', { name: 'Description…' }).click();
    }, false);
    await dialogState('replace-file', 'Replace…: a file from the computer in this one\'s place', 'More for a file, then Edit › Replace…', async () => {
      await button('More for Receipt (March).pdf').click();
      await page().getByRole('menu').getByRole('menuitem', { name: 'Edit' }).click();
      await page().getByRole('menuitem', { name: 'Replace…' }).click();
    }, false);
    await state('add-field', 'entries', 'Adding a field to an entry: the choices', '+ Add field on an entry', async () => {
      await openEntry('Everything at once');
      await button('+ Add field').click();
      await visible(page().getByRole('button', { name: /^Manage fields/ }).first());
    }, { full: false });
    await escape();
    await dialogState('export-notebook', 'Exporting one notebook', 'Actions for a notebook, then More, then Export', async () => {
      await button('Actions for Travel').click();
      await page().getByRole('menuitem', { name: /^More/ }).click();
      await page().getByRole('menu', { name: 'More' }).getByRole('menuitem', { name: /^Export/ }).click();
    });
    await state('choose-pages', 'dialogs', 'Choosing which pages of a PDF to keep', 'More for a PDF, then Choose pages…', async () => {
      await openEntry('Files of every kind');
      await button('More for Boiler manual.pdf').click();
      await page().getByRole('menu').getByRole('menuitem', { name: 'Edit' }).click();
      await page().getByRole('menuitem', { name: /^Choose pages/ }).click();
      await page().waitForTimeout(3000);
    }, { full: false, fromScreen: true }).finally(escape);
    await state('pdf-preview', 'dialogs', 'A PDF open in its viewer', 'Press a PDF\'s name', async () => {
      await openEntry('Files of every kind');
      await button('Boiler manual.pdf').click();
      await page().waitForTimeout(2500);
    }, { full: false, fromScreen: true }).finally(escape);
    await state('text-preview', 'dialogs', 'A text file read where it is', 'Press a text file\'s name', async () => {
      await openEntry('Files of every kind');
      await button('Things to remember.txt').click();
      await visible(page().getByRole('dialog', { name: 'Preview: Things to remember.txt' }));
    }, { full: false, fromScreen: true }).finally(escape);

    await state('due-list', 'journal', 'The to-dos that are due', 'Show them under Due', async () => {
      await button('Show them').click();
      await page().waitForTimeout(500);
    });
    await button('Library').click().catch(() => undefined);
    await state('clipboard-notice', 'notices', 'A link copied, and the clipboard to be cleared', 'Copy link on an entry', async () => {
      await openEntry('Walk up the hill');
      await button('Copy link').click();
      await page().waitForTimeout(500);
    }, { full: false });
    await state('privacy-cover', 'notices', 'The cover over the window when it loses focus', 'Hide journal when I switch apps, then leave the window', async () => {
      await openSettings(page(), 'Privacy');
      await pick(page().getByRole('switch', { name: /^Hide journal when I switch apps/ }));
      await button('Back to the journal').click();
      await page().evaluate("window.dispatchEvent(new Event('blur'))");
      await visible(page().getByTestId('privacy-overlay'));
    }, { full: false });
    await page().evaluate("window.dispatchEvent(new Event('focus'))");

    const settingsDialog = (id: string, section: Parameters<typeof openSettings>[1], what: string, how: string, open: () => Promise<void>): Promise<void> =>
      state(id, 'settings-dialogs', what, how, async () => {
        await openSettings(page(), section);
        await open();
        await visible(page().getByRole('dialog').or(page().getByRole('alertdialog')).first());
        await page().waitForTimeout(300);
      }).finally(escape);
    await state('field-editor', 'settings-dialogs', 'Adding a field: its name and type', 'Settings › Fields, Add field', async () => {
      await openSettings(page(), 'Journal Fields');
      await button('Add field').click();
      await page().getByRole('textbox', { name: 'Name' }).last().fill('Mood after');
      await page().getByRole('textbox', { name: 'Name' }).last().scrollIntoViewIfNeeded();
    });
    await settingsDialog('tag-merge', 'Tags', 'Renaming a tag onto another, which merges them', 'Settings › Tags, Rename, then the name of a tag that exists', async () => {
      await page().getByRole('button', { name: 'Rename ideas' }).click();
      await page().getByRole('textbox', { name: 'New name for the tag ideas' }).fill('travel');
      await page().keyboard.press('Enter');
    });
    await settingsDialog('free-up-space', 'Storage', 'Free up space', 'Settings › Storage, Free up space…', () => button('Free up space…').click());
    await state('manage-attachments', 'settings-dialogs', 'Every file in the journal', 'Settings › Storage, Manage attachments…', async () => {
      await openSettings(page(), 'Storage');
      await button('Manage attachments…').click();
      await visible(page().getByRole('heading', { name: 'Files', level: 2 }));
    });
    await state('manage-attachments-more', 'settings-dialogs', 'One file\'s details, from the list', 'More info on a file in Files', async () => {
      await button(/^More info/).first().click();
      await visible(page().getByRole('dialog').first());
    });
    await escape();
    await state('file-preview', 'settings-dialogs', 'A picture looked at from the list', 'Preview in a picture\'s ⋯ menu in Files', async () => {
      await page().getByRole('button', { name: 'Actions for this file' }).first().click();
      await page().getByRole('menu', { name: 'Actions for this file' }).getByRole('menuitem', { name: 'Preview' }).click();
      await visible(page().getByRole('dialog', { name: /^Preview: / }).getByRole('img'));
    });
    await escape();
    await state('change-password', 'settings-dialogs', 'Changing the password: the current one asked in its modal, not sent', 'Settings › Password & locking, the new password typed twice, Change password', async () => {
      await openSettings(page(), 'Password & locking');
      await page().getByLabel('New password', { exact: true }).fill('a new and much longer passphrase');
      await page().getByLabel('Confirm new password', { exact: true }).fill('a new and much longer passphrase');
      await button('Change password').click();
      await page().getByRole('dialog', { name: 'Change your password' }).getByLabel('Journal password', { exact: true }).fill(PASSWORDS.catalogue);
    });
    await page().getByRole('dialog', { name: 'Change your password' }).getByRole('button', { name: 'Cancel' }).click().catch(() => undefined);
    await page().getByLabel('New password', { exact: true }).fill('').catch(() => undefined);
    await page().getByLabel('Confirm new password', { exact: true }).fill('').catch(() => undefined);
    await settingsDialog('leave-machine', 'Maintenance', 'Removing Wrenmi Journal\'s data from this computer', 'Settings › Advanced › This computer, Remove local Wrenmi Journal data…', () => button('Remove local Wrenmi Journal data…').click());
    await state('destroy-journal', 'settings-dialogs', 'Resetting or deleting this journal: Reset, the default', 'Settings › Advanced › Delete journal, Reset or delete journal…', async () => {
      await openSettings(page(), 'Maintenance');
      await button('Reset or delete journal…').click();
      await visible(page().getByRole('region', { name: 'Reset or delete this journal' }));
    });
    await state('erase-journal', 'settings-dialogs', 'Resetting or deleting this journal: Delete completely chosen, its password asked', 'Settings › Advanced › Delete journal, Reset or delete journal…, Delete this journal completely, Delete journal…', async () => {
      await page().getByRole('radio', { name: /^Delete this journal completely/ }).check();
      await button('Delete journal…').click();
      await visible(page().getByRole('dialog', { name: 'Delete this journal completely' }));
    });
    await escape();
    await button('Cancel').click().catch(() => undefined);
    await state('make-bigger', 'settings-dialogs', 'Making the container bigger', 'Settings › Storage, Make the container bigger…', async () => {
      await openSettings(page(), 'Storage');
      await button('Make the container bigger…').click();
      await page().waitForTimeout(500);
    });
    await escape();
    await state('check-journal', 'settings-dialogs', 'A backup, after the journal was checked', 'Settings › Backup, a place, then Save backup', async () => {
      await openSettings(page(), 'Backup');
      await chooseOnSave(s!, join(s!.home, 'backup'));
      await button(/^Select (different )?backup location/).click();
      await button('Save backup').click();
      await visible(page().getByRole('dialog').first(), 120_000);
    });
    await escape();
    await state('export-password', 'settings-dialogs', 'The password asked before an export', 'Settings › Export, a place, then Export', async () => {
      await openSettings(page(), 'Export');
      await chooseOnSave(s!, join(s!.home, 'export.zip'));
      await button(/^Select where to save the ZIP/).click();
      await visible(page().getByText('Ready to save').first());
      await confirmPassphrase();
      await button(/^Export JSON in/).click();
      await visible(page().getByRole('dialog').first());
    });
    await state('export-progress', 'settings-dialogs', 'An export under way, counted', 'The PDF export of the whole journal, its password given', async () => {
      await escape();
      await openSettings(page(), 'Export');
      await pick(page().getByRole('radio', { name: /^PDF/ }));
      await chooseOnSave(s!, join(s!.home, 'export-pdf.zip'));
      await button(/^Select where to save the ZIP/).click();
      await visible(page().getByText('Ready to save').first());
      await confirmPassphrase();
      await button(/^Export PDF/).click();
      await page().getByRole('dialog').getByRole('textbox', { name: /password/i }).fill(PASSWORDS.catalogue);
      await page().getByRole('dialog').getByRole('button', { name: 'Export', exact: true }).click();
      await visible(page().getByRole('alertdialog', { name: 'Exporting your data' }), 60_000);
      for (let i = 0; i < 120; i += 1) {
        const now = Number(await page().getByRole('progressbar').first().getAttribute('aria-valuenow').catch(() => '0'));
        if (now >= 4) break;
        await page().waitForTimeout(250);
      }
    }, { full: false });
    await state('export-done', 'settings-dialogs', 'An export written', 'Wait for the export to finish', async () => {
      await page().getByRole('alertdialog', { name: 'Exporting your data' }).waitFor({ state: 'hidden', timeout: 600_000 });
      await visible(page().getByRole('status').filter({ hasText: /^Written/ }).first(), 60_000);
    });

    await state('import-review', 'import', 'An import\'s review, its first step', 'Settings › Import, Day One, a Day One export', async () => {
      await openSettings(page(), 'Import');
      await page().getByRole('radio', { name: /^Day One/ }).check();
      await chooseOnOpen(s!, join(root, 'fixtures', 'markdown', 'dayone', 'food-links-to-therapy.zip'));
      await button(/^Select (a )?(different )?files?( to import)?…$/).click();
      await visible(page().getByRole('dialog', { name: 'Review import' }), 60_000);
    });
    await state('import-review-fields', 'import', 'The review\'s fields step', 'Next: fields', async () => {
      await page().getByRole('dialog', { name: 'Review import' }).getByRole('button', { name: /^Next/ }).first().click();
      await page().waitForTimeout(500);
    });
    await state('import-done', 'import', 'An import complete, its toast, and what links now wait for', 'Through the review, Import', async () => {
      const review = page().getByRole('dialog', { name: 'Review import' });
      const next = review.getByRole('button', { name: /^Next/ });
      for (let step = 0; step < 3 && (await next.count()) > 0; step += 1) await next.click();
      await review.getByRole('button', { name: /^Import/ }).click();
      await visible(page().getByText('Import complete'), 120_000);
    });
    await state('import-undo-ask', 'import', 'Undoing an import, asked first', 'Undo this import', async () => {
      await page().getByRole('list', { name: 'Recent imports' }).getByRole('button', { name: 'Undo this import' }).first().click();
      await visible(page().getByRole('group', { name: 'Confirm undo' }));
    });
    await state('import-undone', 'import', 'An import undone', 'Delete and undo', async () => {
      await button('Delete and undo').click();
      await visible(page().getByText('Import undone'), 60_000);
    });
    await button('Back to the journal').click().catch(() => undefined);

    await state('entry-new', 'entries', 'A new entry, empty', 'Add New Journal Entry', async () => {
      await button('Add New Journal Entry').click();
      await visible(page().getByRole('textbox', { name: 'Title', exact: true }));
    });
    await state('link-suggest', 'menus', 'Suggestions after [[', 'Type [[ and a few letters in the writing', async () => {
      await page().getByRole('textbox', { name: 'Entry text', exact: true }).click();
      await page().keyboard.type('See [[Lis');
      await page().waitForTimeout(600);
    }, { full: false });
    await escape();
    await state('tag-suggest', 'menus', 'Tag suggestions', 'Type in the Tags field', async () => {
      await page().getByRole('textbox', { name: 'Tags', exact: true }).fill('ga');
      await page().waitForTimeout(500);
    }, { full: false });
    await escape();

    await state('journal-nearly-empty', 'journal', 'A nearly empty journal: the opening entries and one more', 'Lock, then its password', () => openJournal(PASSWORDS.nearlyEmpty));
    await state('journal-empty', 'journal', 'An empty journal', 'Lock, then its password', () => openJournal(PASSWORDS.empty));
    await state('door-locked', 'first-run', 'The door after locking', 'Lock', async () => {
      await lock(page());
    });
    await finishSession();

    catalogue.skip('recovery-words', 'dialogs', 'Recovery words shown once, then three typed back', "Making them changes the catalogue journal's ways in, which the states after it draw; to be captured at the end of the run, once nothing after it depends on the journal as it was.");
    catalogue.skip('room-bar', 'notices', 'The bar that says a journal is nearly full', 'It needs a journal within a few per cent of its ceiling; filling one takes a container made small for the purpose, which the run does not make yet.');
    catalogue.skip('image-details', 'dialogs', "A picture's embedded details, each to edit or remove", 'Details… is offered only on a picture that carries some, and the catalogue journal\'s pictures carry none; it is to be captured once that journal holds a photograph with EXIF.');
    catalogue.skip('reduce-size', 'dialogs', 'Reduce size, for a picture or a recording', 'Opened from Edit › Reduce size… on a picture or a WAV, MP3, M4A or FLAC recording; added 2026-11-12, to be captured with this branch\'s catalogue run.');
    catalogue.skip('image-viewer', 'dialogs', 'A picture on its own, with Actual size', 'Opened by clicking a picture in an entry; added 2026-11-23, to be captured with this branch\'s catalogue run.');
    catalogue.skip('error-boundary', 'notices', 'The screen after the interface itself fails', 'Only a real fault in the renderer draws it, and the run will not plant one in the shipped build.');

    const zip = catalogue.finish(root);
    console.log(`screen catalogue: ${String(catalogue.states.length)} states → ${zip}`);
    expect(failures, 'states that did not come out').toEqual([]);
    expect(catalogue.copyMissing.map((m) => m.text), 'text on screen that no copy review description holds: add it to apps/desktop/src/catalogue/copy/').toEqual([]);
  }, RUN);
});

