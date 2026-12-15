import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Locator } from 'playwright-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';

import {
  FIXTURE_PASSWORD,
  STEP,
  close,
  chooseOnOpen,
  chooseOnSave,
  closeSettings,
  gone,
  keepScreenOnFailure,
  launch,
  lock,
  openSettings,
  pick,
  ready,
  root,
  saysNothingAboutWhichJournal,
  unlock,
  visible,
  type Session,
} from './harness.js';

const PIN = '135790';
const RENEWED = 'a password chosen after recovery';
const softwareKey = existsSync(join(root, 'packages', 'container', 'build', 'Release', 'wrenmi_fido2_test.node'));
const SWAP = join(root, 'build', 'e2e-key-swap');
const plug = (which: 'first' | 'second'): void => writeFileSync(SWAP, which);
let s: Session;

describe.skipIf(!ready || !softwareKey)('security keys', () => {
  beforeAll(async () => {
    mkdirSync(join(root, 'build'), { recursive: true });
    plug('first');
    s = await launch({ fixture: true, env: { WRENMI_TEST_SECURITY_KEY: `pin=${PIN},swap=${SWAP}` } });
  }, STEP);
  afterAll(async () => {
    await close(s);
    rmSync(SWAP, { force: true });
  });
  beforeEach(() => keepScreenOnFailure(() => s));

  it('adds the key plugged in, with its PIN, and lists it', async () => {
    const page = s.page;
    await unlock(page, FIXTURE_PASSWORD);
    await openSettings(page, 'Keys & recovery');
    const group = page.getByRole('region', { name: 'Security keys' });
    await visible(group);
    await visible(group.getByText(/^No security keys\./));

    await group.getByRole('button', { name: /^Add (a security|another) key$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a security key' });
    await visible(dialog.getByRole('heading', { name: 'Security key found' }));
    await dialog.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await visible(dialog.getByText(/The key is ready/));
    await dialog.getByRole('textbox', { name: /^Name/ }).fill('Office');
    await dialog.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await dialog.getByRole('button', { name: 'Add key' }).click();
    const shown = page.getByRole('dialog', { name: 'Your recovery words' });
    await visible(shown);
    await shown.getByRole('button', { name: 'Choose another way' }).click();
    await gone(shown);
    await visible(dialog.getByRole('group', { name: 'If this key is lost' }));
    await dialog.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await dialog.getByRole('radio', { name: /^No way back/ }).check();
    expect(await dialog.getByRole('button', { name: 'Add key' }).isDisabled()).toBe(true);
    await dialog.getByRole('checkbox', { name: 'Losing this key loses this journal' }).check();
    await dialog.getByRole('button', { name: 'Add key' }).click();

    const list = group.getByRole('list', { name: 'Your security keys' });
    await visible(list);
    expect(await list.getByRole('listitem').count()).toBe(1);
    await visible(group.getByText('If you lose this key, this journal cannot be opened.'));
    await saysNothingAboutWhichJournal(page);
  }, STEP);

  it('keeps it through a lock; the door opens it only with the key chosen, its PIN and a touch', async () => {
    const page = s.page;
    await closeSettings(page);
    await lock(page);
    const choose = page.getByRole('button', { name: /^Open an existing Journal Vault/ });
    const password = page.getByRole('textbox', { name: /^Password/ });
    await choose.or(password).first().waitFor({ state: 'visible', timeout: 30_000 });
    if (await choose.isVisible()) await choose.click();

    await password.fill(FIXTURE_PASSWORD);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await visible(page.getByText('Did not open.'), 60_000);
    expect(await page.getByRole('textbox', { name: /^Key PIN/ }).count()).toBe(0);

    await page.getByRole('checkbox', { name: 'Use a security key' }).check();
    await password.fill(FIXTURE_PASSWORD);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const door = page.getByRole('dialog', { name: 'Open with your security key' });
    await visible(door.getByRole('heading', { name: 'Security key found' }));
    await door.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await door.getByRole('button', { name: 'Continue' }).click();
    await visible(page.getByRole('button', { name: 'Lock', exact: true }), 60_000);

    await openSettings(page, 'Keys & recovery');
    const list = page.getByRole('region', { name: 'Security keys' }).getByRole('list', { name: 'Your security keys' });
    await visible(list);
    expect(await list.getByRole('listitem').count()).toBe(1);
    await visible(list.getByText('Office', { exact: true }));
  }, STEP);

  it('still locks after inactivity while the window asks the key how it is', async () => {
    const page = s.page;
    const setIdle = async (value: string, unit: 'seconds' | 'minutes'): Promise<void> => {
      const field = page.getByRole('spinbutton', { name: 'Lock after inactivity' });
      await page.getByRole('combobox', { name: 'Lock after inactivity, unit' }).selectOption(unit);
      await field.fill(value);
      await field.press('Enter');
    };
    await openSettings(page, 'Password & locking');
    await setIdle('30', 'seconds');
    await closeSettings(page);

    const since = Date.now();
    await visible(page.getByRole('heading', { name: 'Open your journal' }), 90_000);
    expect(Date.now() - since).toBeGreaterThan(20_000);

    const choose = page.getByRole('button', { name: /^Open an existing Journal Vault/ });
    const password = page.getByRole('textbox', { name: /^Password/ });
    await choose.or(password).first().waitFor({ state: 'visible', timeout: 30_000 });
    if (await choose.isVisible()) await choose.click();
    await page.getByRole('checkbox', { name: 'Use a security key' }).check();
    await password.fill(FIXTURE_PASSWORD);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const door = page.getByRole('dialog', { name: 'Open with your security key' });
    await door.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await door.getByRole('button', { name: 'Continue' }).click();
    await visible(page.getByRole('button', { name: 'Lock', exact: true }), 60_000);

    await openSettings(page, 'Password & locking');
    await setIdle('5', 'minutes');
    await openSettings(page, 'Keys & recovery');
  }, STEP);

  it('adds a second key: the first confirms, then the second is plugged in, and the door opens with it alone', async () => {
    const page = s.page;
    const group = page.getByRole('region', { name: 'Security keys' });
    await group.getByRole('button', { name: 'Add another key' }).click();
    const confirm = page.getByRole('dialog', { name: 'Add another key' });
    await visible(confirm.getByText(/Step 1 of 2/));
    await confirm.getByRole('textbox', { name: /^Name for the new key/ }).fill('Safe at home');
    await confirm.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await confirm.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await confirm.getByRole('button', { name: 'Continue' }).click();

    const next = page.getByRole('dialog', { name: 'Add another key' });
    await visible(next.getByText(/This key is already one of this journal’s keys/), 60_000);
    await visible(next.getByText(/Step 2 of 2 · Unplug the key you just used/));
    plug('second');
    await visible(next.getByRole('heading', { name: 'Security key found' }), 30_000);
    await next.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await next.getByRole('button', { name: 'Continue' }).click();
    const list = group.getByRole('list', { name: 'Your security keys' });
    await expect.poll(() => list.getByRole('listitem').count(), { timeout: 60_000 }).toBe(2);
    await visible(list.getByText('Safe at home', { exact: true }));

    await closeSettings(page);
    await lock(page);
    const choose = page.getByRole('button', { name: /^Open an existing Journal Vault/ });
    const password = page.getByRole('textbox', { name: /^Password/ });
    await choose.or(password).first().waitFor({ state: 'visible', timeout: 30_000 });
    if (await choose.isVisible()) await choose.click();
    await page.getByRole('checkbox', { name: 'Use a security key' }).check();
    await password.fill(FIXTURE_PASSWORD);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const door = page.getByRole('dialog', { name: 'Open with your security key' });
    await door.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await door.getByRole('button', { name: 'Continue' }).click();
    await visible(page.getByRole('button', { name: 'Lock', exact: true }), 60_000);

    await openSettings(page, 'Keys & recovery');
    await list.getByRole('listitem').filter({ hasText: 'Safe at home' }).getByRole('button', { name: 'Remove' }).click();
    const removing = page.getByRole('dialog', { name: 'Remove this security key' });
    await removing.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await removing.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await removing.getByRole('button', { name: 'Remove key' }).click();
    await expect.poll(() => list.getByRole('listitem').count(), { timeout: 60_000 }).toBe(1);
    plug('first');
  }, STEP);

  it('removes it with the password', async () => {
    const page = s.page;
    const group = page.getByRole('region', { name: 'Security keys' });
    await group.getByRole('button', { name: 'Remove' }).click();
    const dialog = page.getByRole('dialog', { name: 'Remove this security key' });
    await visible(dialog.getByText(/plug in any one of this/));
    await dialog.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await dialog.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await dialog.getByRole('button', { name: 'Remove key' }).click();
    await visible(group.getByText(/^No security keys\./));
  }, STEP);

  it('makes recovery words, opens the journal with them, and sets a new password', async () => {
    const page = s.page;
    const group = page.getByRole('region', { name: 'Recovery words' });
    await group.getByRole('button', { name: 'Make recovery words' }).click();
    const shown = page.getByRole('dialog', { name: 'Your recovery words' });
    await visible(shown);
    await shown.getByRole('button', { name: 'Cancel' }).click();
    await gone(shown);
    await visible(group.getByText('If you forget your password, this journal cannot be opened.'));

    await group.getByRole('button', { name: 'Make recovery words' }).click();
    await visible(shown);
    const words = (await shown.getByRole('listitem').allTextContents()).map((w) => w.replace(/^\d+/, '').trim());
    expect(words).toHaveLength(24);
    await typeBack(shown, words, 'Next');
    const box = page.getByRole('dialog', { name: 'Make recovery words' });
    await box.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await box.getByRole('button', { name: 'Keep the words' }).click();
    await visible(group.getByText('This journal has recovery words.'), 60_000);

    await closeSettings(page);
    await lock(page);
    const choose = page.getByRole('button', { name: /^Open an existing Journal Vault/ });
    const recover = page.getByRole('button', { name: /Use your recovery words/ });
    await choose.or(recover).first().waitFor({ state: 'visible', timeout: 30_000 });
    if (await choose.isVisible()) await choose.click();
    await recover.click();
    await page.getByRole('textbox', { name: 'Recovery words' }).fill(words.join(' '));
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    await visible(page.getByRole('heading', { name: 'Choose a new password' }), 60_000);
    await page.getByRole('textbox', { name: /^New password/ }).fill(RENEWED);
    await page.getByRole('textbox', { name: /^Confirm new password/ }).fill(RENEWED);
    await page.getByRole('button', { name: 'Set new password' }).click();
    await page.getByRole('button', { name: 'Make new recovery words' }).click();
    const renewed = page.getByRole('dialog', { name: 'Your recovery words' });
    await visible(renewed, 60_000);
    const fresh = (await renewed.getByRole('listitem').allTextContents()).map((w) => w.replace(/^\d+/, '').trim());
    expect(fresh).not.toEqual(words);
    await typeBack(renewed, fresh);
    await visible(page.getByRole('button', { name: 'Lock', exact: true }), 60_000);

    await lock(page);
    await unlock(page, RENEWED);
  }, STEP);

  it('warns when removing the words leaves one key as the only other way in', async () => {
    const page = s.page;
    await openSettings(page, 'Keys & recovery');
    const keys = page.getByRole('region', { name: 'Security keys' });
    const words = page.getByRole('region', { name: 'Recovery words' });
    await visible(words.getByText('This journal has recovery words.'));
    await keys.getByRole('button', { name: /^Add (a security|another) key$/ }).click();
    const adding = page.getByRole('dialog', { name: 'Add a security key' });
    await adding.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await adding.getByRole('button', { name: 'Continue' }).click();
    await visible(adding.getByText(/The key is ready/));
    expect(await adding.getByRole('group', { name: 'If this key is lost' }).count()).toBe(0);
    await adding.getByRole('textbox', { name: /^Journal password/ }).fill(RENEWED);
    await adding.getByRole('button', { name: 'Add key' }).click();
    await visible(keys.getByText('One key. If it is lost, your recovery words open this journal.'));

    await words.getByRole('button', { name: 'Remove' }).click();
    const removing = page.getByRole('dialog', { name: 'Remove recovery words' });
    await removing.getByRole('textbox', { name: /^Journal password/ }).fill(RENEWED);
    await removing.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await visible(removing.getByText(/^Your one security key will be the only other way in/));
    await removing.getByRole('button', { name: 'Remove words' }).click();
    await visible(keys.getByText('If you lose this key, this journal cannot be opened.'), 60_000);

    await keys.getByRole('button', { name: 'Remove' }).click();
    const off = page.getByRole('dialog', { name: 'Remove this security key' });
    await off.getByRole('textbox', { name: /^Journal password/ }).fill(RENEWED);
    await off.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await off.getByRole('button', { name: 'Remove key' }).click();
    await visible(keys.getByText(/^No security keys\./), 60_000);
  }, STEP);
});

async function typeBack(shown: Locator, words: readonly string[], last = 'Done'): Promise<void> {
  await shown.getByRole('button', { name: 'Next' }).click();
  const fields = shown.getByRole('textbox');
  for (let i = 0; i < 3; i += 1) {
    const field = fields.nth(i);
    const n = Number(/Word (\d+)/.exec((await field.locator('xpath=ancestor::label').textContent()) ?? '')![1]);
    await field.fill(words[n - 1]!);
  }
  await shown.getByRole('button', { name: last }).click();
  await gone(shown);
}

describe.skipIf(!ready || !softwareKey)('a container made with a security key', () => {
  let c: Session;
  const SAME = 'one password for both journals';
  beforeAll(async () => {
    c = await launch({ env: { WRENMI_TEST_SECURITY_KEY: `pin=${PIN}` } });
  }, STEP);
  afterAll(() => close(c));
  beforeEach(() => keepScreenOnFailure(() => c));

  it('checks the key before anything is made, and one password opens one journal alone and the other with the key', async () => {
    const page = c.page;
    const made = join(c.home, 'with-key');
    await chooseOnSave(c, made);
    await chooseOnOpen(c, made);
    await page.getByRole('button', { name: /^Start a new journal/ }).click();
    await page.getByRole('slider', { name: 'Journal Vault size' }).fill('0');
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Select save location…' }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();

    await page.getByRole('textbox', { name: /^Password/ }).fill(SAME);
    await page.getByRole('textbox', { name: /^Confirm password/ }).fill(SAME);
    await page.getByRole('button', { name: /^\+? ?Add another journal/ }).click();
    await page.getByRole('textbox', { name: /^Password/ }).last().fill(SAME);
    await page.getByRole('textbox', { name: /^Confirm password/ }).last().fill(SAME);
    await visible(page.getByText(/^Each journal needs its own password/));
    await page.getByRole('switch', { name: /^Security key/ }).last().click();
    const setup = page.getByRole('dialog', { name: 'Set up a security key' });
    await visible(setup.getByRole('heading', { name: 'Security key found' }));
    await setup.getByRole('textbox', { name: /^Key PIN/ }).fill('000000');
    await setup.getByRole('button', { name: 'Continue' }).click();
    await visible(setup.getByRole('alert'));
    expect(existsSync(made)).toBe(false);
    await setup.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await setup.getByRole('textbox', { name: /^Enter a key name/ }).fill('Office');
    await setup.getByRole('button', { name: 'Continue' }).click();
    await gone(setup);
    await visible(page.getByText(/^Office \(/));
    const wordsBox = page.getByRole('switch', { name: /^Recovery words/ }).first();
    await wordsBox.click();
    const shown = page.getByRole('dialog', { name: /^Recovery words for Journal 1$/ });
    await visible(shown);
    const words = (await shown.getByRole('listitem').allTextContents()).map((w) => w.replace(/^\d+/, '').trim());
    expect(words).toHaveLength(24);
    await typeBack(shown, words);
    await gone(shown);
    expect(await wordsBox.isChecked()).toBe(true);
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await page.getByRole('button', { name: 'Continue', exact: true }).click();
    await visible(page.getByText('Yes, “Office”', { exact: true }));

    await pick(page.getByRole('checkbox', { name: /^I have saved/ }));
    await page.getByRole('button', { name: 'Create Journal Vault' }).click();
    await visible(page.getByRole('heading', { name: 'Journal Vault created' }), 300_000);
    expect(await page.getByRole('dialog', { name: /^Recovery words for/ }).count()).toBe(0);
    await page.getByRole('button', { name: 'Open Journal' }).click();

    await unlock(page, SAME);
    await openSettings(page, 'Keys & recovery');
    const keysGroup = page.getByRole('region', { name: 'Security keys' });
    await visible(keysGroup.getByText(/^No security keys\./));
    await keysGroup.getByRole('button', { name: /^Add (a security|another) key$/ }).click();
    const adding = page.getByRole('dialog', { name: 'Add a security key' });
    await visible(adding.getByRole('heading', { name: 'Security key found' }));
    await adding.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await adding.getByRole('button', { name: 'Continue' }).click();
    await adding.getByRole('textbox', { name: /^Journal password/ }).fill(SAME);
    await adding.getByRole('button', { name: 'Add key' }).click();
    await visible(adding.getByText(/^That password with this key already opens another journal/), 60_000);
    await adding.getByRole('button', { name: 'Cancel' }).click();
    await visible(keysGroup.getByText(/^No security keys\./));
    await closeSettings(page);
    await lock(page);

    await page.getByRole('checkbox', { name: 'Use a security key' }).check();
    await page.getByRole('textbox', { name: /^Password/ }).fill(SAME);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const door = page.getByRole('dialog', { name: 'Open with your security key' });
    await door.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await door.getByRole('button', { name: 'Continue' }).click();
    await visible(page.getByRole('button', { name: 'Lock', exact: true }), 60_000);
    await openSettings(page, 'Keys & recovery');
    const list = page.getByRole('region', { name: 'Security keys' }).getByRole('list', { name: 'Your security keys' });
    await visible(list);
    expect(await list.getByRole('listitem').count()).toBe(1);
  }, 600_000);
});

describe.skipIf(!ready || !softwareKey)('a key that opens with a touch alone', () => {
  let t: Session;
  beforeAll(async () => {
    t = await launch({ fixture: true, env: { WRENMI_TEST_SECURITY_KEY: `pin=${PIN},optional,touch=900` } });
  }, STEP);
  afterAll(() => close(t));
  beforeEach(() => keepScreenOnFailure(() => t));

  it("shows each step as the key reaches it, switches to a touch alone, and opens with no PIN", async () => {
    const page = t.page;
    await unlock(page, FIXTURE_PASSWORD);
    await openSettings(page, 'Keys & recovery');
    const group = page.getByRole('region', { name: 'Security keys' });
    await group.getByRole('button', { name: /^Add (a security|another) key$/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Add a security key' });
    await visible(dialog.getByRole('heading', { name: 'Security key found' }));
    await dialog.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await dialog.getByRole('button', { name: 'Continue' }).click();
    await visible(dialog.getByRole('heading', { name: 'Touch 1 of 2' }));
    await visible(dialog.getByRole('heading', { name: 'Touch 2 of 2' }));
    await visible(dialog.getByText(/The key is ready/), 30_000);
    await dialog.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await dialog.getByRole('radio', { name: /^No way back/ }).check();
    await dialog.getByRole('checkbox', { name: 'Losing this key loses this journal' }).check();
    await dialog.getByRole('button', { name: 'Add key' }).click();
    await visible(group.getByRole('list', { name: 'Your security keys' }));

    await group.getByRole('checkbox', { name: /^Open with a touch alone/ }).click();
    const change = page.getByRole('dialog', { name: 'Open with a touch alone' });
    await change.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await change.getByRole('textbox', { name: /^Key PIN/ }).fill(PIN);
    await change.getByRole('button', { name: 'Change' }).click();
    await visible(change.getByRole('heading', { name: 'Touch 2 of 2' }), 30_000);
    await visible(page.getByRole('status').filter({ hasText: /^This key now opens with a touch alone/ }), 30_000);
    expect(await group.getByRole('checkbox', { name: /^Open with a touch alone/ }).isChecked()).toBe(true);

    await closeSettings(page);
    await lock(page);
    const choose = page.getByRole('button', { name: /^Open an existing Journal Vault/ });
    const password = page.getByRole('textbox', { name: /^Password/ });
    await choose.or(password).first().waitFor({ state: 'visible', timeout: 30_000 });
    if (await choose.isVisible()) await choose.click();
    await page.getByRole('checkbox', { name: 'Use a security key' }).check();
    await password.fill(FIXTURE_PASSWORD);
    await page.getByRole('button', { name: 'Open', exact: true }).click();
    const door = page.getByRole('dialog', { name: 'Open with your security key' });
    await visible(door.getByRole('textbox', { name: /^Key PIN/ }));
    await door.getByRole('button', { name: 'Continue' }).click();
    await visible(door.getByRole('heading', { name: 'Now touch your key' }));
    await visible(page.getByRole('button', { name: 'Lock', exact: true }), 60_000);

    await openSettings(page, 'Keys & recovery');
    await page.getByRole('region', { name: 'Recovery words' }).getByRole('button', { name: 'Make recovery words' }).click();
    const shown = page.getByRole('dialog', { name: 'Your recovery words' });
    await visible(shown);
    const words = (await shown.getByRole('listitem').allTextContents()).map((w) => w.replace(/^\d+/, '').trim());
    await typeBack(shown, words, 'Next');
    const box = page.getByRole('dialog', { name: 'Make recovery words' });
    expect(await box.getByRole('textbox', { name: /^Key PIN/ }).count()).toBe(0);
    await box.getByRole('textbox', { name: /^Journal password/ }).fill(FIXTURE_PASSWORD);
    await box.getByRole('button', { name: 'Keep the words' }).click();
    await visible(box.getByRole('heading', { name: 'Now touch your key' }));
    await visible(page.getByRole('region', { name: 'Recovery words' }).getByText('This journal has recovery words.'), 30_000);
  }, 300_000);
});

describe.skipIf(!ready || process.platform === 'win32')('a security key that stops answering', () => {
  it(
    'holds up nothing else: the journal is read, locks, opens again and quits',
    async () => {
      const pipe = join(root, 'build', 'e2e-stuck-key');
      rmSync(pipe, { force: true });
      mkdirSync(join(root, 'build'), { recursive: true });
      execFileSync('mkfifo', [pipe]);
      let stuck: Session | undefined;
      keepScreenOnFailure(() => stuck);
      try {
        stuck = await launch({ fixture: true, env: { WRENMI_TEST_STUCK_KEY: pipe } });
        const { page } = stuck;
        await unlock(page, FIXTURE_PASSWORD);
        for (let visits = 0; visits < 3; visits += 1) {
          await openSettings(page, 'Keys & recovery');
          await visible(page.getByRole('region', { name: 'Security keys' }));
          await openSettings(page, 'Storage');
          await visible(page.getByRole('list', { name: /^What takes the room/ }), 3_000);
        }
        await closeSettings(page);
        await page.getByRole('button', { name: 'Lock', exact: true }).click();
        await visible(page.getByRole('heading', { name: 'Open your journal' }), 3_000);
        await unlock(page, FIXTURE_PASSWORD);
        const quit = performance.now();
        await close(stuck);
        stuck = undefined;
        expect(performance.now() - quit, 'quits without waiting for the key').toBeLessThan(10_000);
      } finally {
        await close(stuck);
        rmSync(pipe, { force: true });
      }
    },
    STEP,
  );
});
