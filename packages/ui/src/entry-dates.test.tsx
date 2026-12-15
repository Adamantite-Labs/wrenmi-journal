// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { dateTimeText } from './dates.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { goTo, openJournal, openSettings } from './test-nav.js';

afterEach(cleanup);

const DOC = 'a'.repeat(32);

const line =
  (text: string) =>
  (_: string, el: Element | null): boolean =>
    el?.parentElement?.classList.contains('dates') === true &&
    `${el.firstChild?.textContent ?? ''}${el.querySelector('.date-button')?.textContent ?? ''}` === text;

const MADE = new Date(2022, 2, 7, 9, 15, 0).getTime();
const EDITED = new Date(2022, 2, 11, 17, 42, 0).getTime();

async function openDatedEntry(backend: FakeBackend): Promise<void> {
  backend.seed({ docId: DOC, title: 'Monday', createdAt: MADE, updatedAt: EDITED });
  await openJournal(backend);
  await userEvent.click(await screen.findByRole('button', { name: /^Monday/ }));
  await waitFor(() => {
    expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Monday');
  });
}

describe('the two dates an entry carries', () => {
  it('shows when it was created and when it was last edited', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);

    expect(screen.getByText(line(`Created ${dateTimeText(MADE)}`))).toBeTruthy();
    expect(screen.getByText(line(`Last edited ${dateTimeText(EDITED)}`))).toBeTruthy();
  });

  it('keeps both on screen while the entry is unsaved, saving and saved', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), '!');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Unsaved changes'));
    expect(screen.getByText(line(`Created ${dateTimeText(MADE)}`))).toBeTruthy();
    expect(screen.getByText(line(`Last edited ${dateTimeText(EDITED)}`))).toBeTruthy();

    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(''));
    expect(screen.getByText(line(`Created ${dateTimeText(MADE)}`))).toBeTruthy();
  });

  it('moves the last-edited date when the entry is written', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), '!');
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe(''));

    const row = backend.row(DOC);
    expect(row?.updatedAt).toBeGreaterThan(EDITED);
    expect(row?.createdAt).toBe(MADE);
    expect(
      screen.getByText(line(`Last edited ${dateTimeText(row?.updatedAt ?? 0)}`)),
    ).toBeTruthy();
  });
});

describe('the dates as the journal says to write them', () => {
  it('writes them day first and on a 24-hour clock once chosen', async () => {
    const backend = fakeBackend({ view: { dateFormat: 'dmy', timeFormat: 'h23' } });
    await openDatedEntry(backend);
    expect(await screen.findByText(line('Created 07/03/2022, 09:15'))).toBeTruthy();
    expect(screen.getByText(line('Last edited 11/03/2022, 17:42'))).toBeTruthy();
  });

  it('is chosen under Appearance, and kept', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Look & feel');
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Date' })).getByRole('radio', { name: 'Year first' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { dateFormat: 'ymd' } }));
    await userEvent.click(within(screen.getByRole('radiogroup', { name: 'Time' })).getByRole('radio', { name: '12-hour' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { timeFormat: 'h12' } }));
  });
});

describe('setting the dates by hand', () => {
  it('opens on the date pressed, and says on hover what it edits', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);
    expect(screen.queryByRole('button', { name: 'Edit dates' })).toBeNull();
    await userEvent.click(screen.getByRole('button', { description: 'Edit last edited date' }));
    expect(document.activeElement).toBe(screen.getByLabelText('Last edited at'));
  });

  async function setDates(made: string, edited: string): Promise<void> {
    await userEvent.click(screen.getByRole('button', { description: 'Edit created date' }));
    const created = await screen.findByLabelText('Created at');
    const lastEdited = screen.getByLabelText('Last edited at');
    await userEvent.clear(created);
    await userEvent.type(created, made);
    await userEvent.clear(lastEdited);
    await userEvent.type(lastEdited, edited);
  }

  it('writes both dates, and the journal keeps what it was told', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);

    await setDates('1994-06-11T21:30:00', '1994-06-12T08:00:00');
    await userEvent.click(screen.getByRole('button', { name: 'Set dates' }));

    await waitFor(() =>
      expect(backend.row(DOC)?.createdAt).toBe(new Date(1994, 5, 11, 21, 30, 0).getTime()),
    );
    expect(backend.row(DOC)?.updatedAt).toBe(new Date(1994, 5, 12, 8, 0, 0).getTime());

    await waitFor(() => expect(screen.queryByLabelText('Created at')).toBeNull());
    expect(
      screen.getByText(line(`Created ${dateTimeText(new Date(1994, 5, 11, 21, 30, 0).getTime())}`)),
    ).toBeTruthy();
  });

  it('refuses a pair where the entry was edited before it was created', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);

    await setDates('2024-03-04T09:15:00', '2019-01-01T00:00:00');
    expect(screen.getByRole('button', { name: 'Set dates' })).toHaveProperty('disabled', true);
    expect(
      screen.getByText('An entry cannot have been last edited before it was created.'),
    ).toBeTruthy();

    expect(backend.row(DOC)?.createdAt).toBe(MADE);
    expect(backend.row(DOC)?.updatedAt).toBe(EDITED);
  });

  it('says so when the write fails, and leaves the dates alone', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);

    backend.failNext('PUT', `/entries/${DOC}/dates`);
    await setDates('1994-06-11T21:30:00', '1994-06-12T08:00:00');
    await userEvent.click(screen.getByRole('button', { name: 'Set dates' }));

    expect(await screen.findByText(/That did not save/)).toBeTruthy();
    expect(backend.row(DOC)?.createdAt).toBe(MADE);
    expect(screen.getByLabelText('Created at')).toHaveProperty('value', '1994-06-11T21:30');
  });

  it('writes a pending edit before it dates it', async () => {
    const backend = fakeBackend();
    await openDatedEntry(backend);

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' edited');
    await setDates('1994-06-11T21:30:00', '1994-06-12T08:00:00');
    await userEvent.click(screen.getByRole('button', { name: 'Set dates' }));

    await waitFor(() =>
      expect(backend.row(DOC)?.updatedAt).toBe(new Date(1994, 5, 12, 8, 0, 0).getTime()),
    );
    expect(backend.row(DOC)?.title).toBe('Monday edited');
  });
});

describe('autosave as a setting', () => {
  it('is on in a vault nobody has answered for', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Writing');
    expect(
      screen.getByRole('switch', { name: /^Save automatically/ }),
    ).toHaveProperty('checked', true);
  });

  it('switches off, and the journal stops writing while somebody types', async () => {
    const backend = fakeBackend({ writing: { autosave: false } });
    await openDatedEntry(backend);

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' edited');
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Unsaved changes: autosave is off'),
    );

    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect(screen.getByRole('status').textContent).toBe('Unsaved changes: autosave is off');
    expect(backend.row(DOC)?.title).toBe('Monday');

    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.row(DOC)?.title).toBe('Monday edited'));
  });

  it('still writes when the entry is closed, even with autosave off', async () => {
    const backend = fakeBackend({ writing: { autosave: false } });
    await openDatedEntry(backend);

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), ' edited');
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));

    await waitFor(() => expect(backend.row(DOC)?.title).toBe('Monday edited'));
  });

  it('is written to the vault, and the editor reads it back', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: DOC, title: 'Monday', createdAt: MADE, updatedAt: EDITED });
    await openSettings(backend, 'Writing');

    await userEvent.click(
      screen.getByRole('switch', { name: /^Save automatically/ }),
    );
    await waitFor(() =>
      expect(backend.calls.some((c) => c.method === 'PATCH' && c.path === '/settings')).toBe(true),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Back to the journal' }));
    await userEvent.click(await screen.findByRole('button', { name: /^Monday/ }));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Monday');
    });

    await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), '!');
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('Unsaved changes: autosave is off'),
    );
  });

  it('is under Writing, the page Settings opens on', async () => {
    await openSettings(fakeBackend());
    expect(screen.getByRole('heading', { name: 'Writing', level: 2 })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Saving' })).toBeTruthy();
    await goTo('Maintenance');
    expect(await screen.findByRole('heading', { name: 'Maintenance', level: 2 })).toBeTruthy();
  });
});
