// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { DateValue, FIELDS_MAP, type EntrySummary, type FieldDefinition } from '@wrenmi/api-contract';

import { App } from './App.js';
import { fakeBackend } from './fake-backend.js';
import { dayText } from './dates.js';
import { PIN_WORDS } from './pin-words.js';
import { bucketed, dayAfter, dayOf, reminderWords, splitDue, untilMidnight } from './Todo.js';

afterEach(cleanup);

const TODO = 'a'.padEnd(32, '1');
const DONE = 'b'.padEnd(32, '2');
const DUE = 'c'.padEnd(32, '3');

const role = (fieldId: string, name: string, type: FieldDefinition['type'], r: 'todo' | 'done' | 'due', position: number): FieldDefinition => ({
  fieldId,
  name,
  type,
  options: [],
  scope: { kind: 'all' },
  role: r,
  position,
  createdAt: 0,
  updatedAt: 0,
});
const ROLE_FIELDS = [role(TODO, 'To-do', 'yesno', 'todo', 0), role(DONE, 'Done', 'yesno', 'done', 1), role(DUE, 'Due', 'date', 'due', 2)];

function bodyStateOf(text: string, values: Record<string, unknown> = {}): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  for (const [id, value] of Object.entries(values)) doc.getMap(FIELDS_MAP).set(id, value);
  return btoa(Array.from(Y.encodeStateAsUpdate(doc), (b) => String.fromCharCode(b)).join(''));
}

const today = dayOf(new Date());
const id = (n: number) => String(n).padStart(32, '0');

describe('days and groups', () => {
  it('works in local days, and finds the next midnight', () => {
    expect(dayOf(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
    expect(dayAfter('2026-12-30', 3)).toBe('2027-01-02');
    expect(untilMidnight(new Date(2026, 0, 5, 23, 0, 0))).toBe(60 * 60 * 1000);
  });

  it('sorts open to-dos by when, leaves done ones and plain entries out, and the reminder counts without naming', () => {
    const entry = (n: number, title: string, todo: EntrySummary['todo']): EntrySummary => ({
      docId: id(n),
      title,
      excerpt: '',
      thumbnail: null,
      createdAt: 0,
      updatedAt: 0,
      tags: [],
      notebookId: null,
      todo,
    });
    const groups = bucketed(
      [
        entry(1, 'Late', { done: false, due: '2026-11-01' }),
        entry(2, 'Now', { done: false, due: '2026-11-05' }),
        entry(3, 'Soon', { done: false, due: '2026-11-11' }),
        entry(4, 'Next month', { done: false, due: '2026-12-01' }),
        entry(5, 'Whenever', { done: false, due: null }),
        entry(6, 'Finished', { done: true, due: '2026-11-01' }),
        entry(7, 'Not a to-do', null),
      ],
      '2026-11-05',
    );
    expect(Object.fromEntries(Object.entries(groups).map(([k, v]) => [k, v.map((e) => e.title)]))).toEqual({
      overdue: ['Late'],
      today: ['Now'],
      week: ['Soon'],
      later: ['Next month'],
      undated: ['Whenever'],
    });
    expect(reminderWords(groups)).toBe('1 to-do is due today, and 1 is overdue.');
    expect(reminderWords({ ...groups, today: [] })).toBe('1 to-do is overdue.');
    expect(reminderWords({ ...groups, overdue: [], today: [] })).toBeNull();
  });
});

describe('making an entry a to-do', () => {
  it('makes the fields on first asking from Due date, then edits Done and Due on the strip and never in the fields row', async () => {
    const backend = fakeBackend();
    backend.seed({ docId: id(1), title: 'Buy eggs', bodyState: bodyStateOf('a dozen') });
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await user.click(await screen.findByText('Buy eggs'));
    await user.click(await screen.findByRole('button', { name: 'Due date' }));

    const strip = await screen.findByRole('group', { name: 'To-do' });
    expect(backend.countOf('POST', '/fields/roles')).toBe(1);
    const picker = await within(strip).findByRole('dialog', { name: 'Due date' });
    await user.click(within(picker).getByRole('button', { pressed: false, name: dayText(today) }));
    await user.click(within(picker).getByRole('button', { name: 'Add time' }));
    fireEvent.change(within(picker).getByLabelText('Time'), { target: { value: '18:30' } });
    await user.click(within(picker).getByRole('button', { name: 'Done' }));
    expect(within(strip).getByRole('button', { name: /^Due / }).textContent).toContain(dayText(today, { year: false }));
    await user.click(within(strip).getByRole('checkbox', { name: 'Done' }));
    await waitFor(() => expect(backend.countOf('PATCH', `/entries/${id(1)}`)).toBeGreaterThan(0), { timeout: 3_000 });
    await waitFor(() => expect(JSON.stringify(backend.bodyOf('PATCH', `/entries/${id(1)}`))).toContain(`${today}T18:30`), { timeout: 3_000 });
    const row = screen.queryByRole('list', { name: 'Fields' });
    expect(row === null ? [] : within(row).queryAllByRole('button').map((b) => b.textContent)).not.toContain('Yes');

    expect(screen.queryAllByRole('button', { name: 'Due date' }).filter((b) => !b.classList.contains('due-chip'))).toEqual([]);
    await user.click(within(strip).getByRole('button', { name: 'Remove due date' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Due date' }).classList.contains('head-due')).toBe(true));
  });
});

describe('the Due section and the reminder', () => {
  function journal() {
    const backend = fakeBackend({ fields: ROLE_FIELDS });
    backend.seed({ docId: id(1), title: 'File the return', bodyState: bodyStateOf('x', { [TODO]: true, [DUE]: dayAfter(today, -2) }) });
    backend.seed({ docId: id(2), title: 'Buy eggs', bodyState: bodyStateOf('x', { [TODO]: true, [DUE]: today }) });
    backend.seed({ docId: id(3), title: 'Paint the fence', bodyState: bodyStateOf('x', { [TODO]: true }) });
    backend.seed({ docId: id(4), title: 'Done already', bodyState: bodyStateOf('x', { [TODO]: true, [DONE]: true, [DUE]: today }) });
    backend.seed({ docId: id(5), title: 'A walk', bodyState: bodyStateOf('x') });
    return backend;
  }

  it('reminds in the window with a number, never a title, and shows the groups on asking', async () => {
    const user = userEvent.setup();
    render(<App transport={journal()} />);
    const reminder = await screen.findByText('1 to-do is due today, and 1 is overdue.');
    expect(reminder.closest('[role="status"]')?.textContent).not.toMatch(/eggs|return/);
    await user.click(screen.getByRole('button', { name: 'Show them' }));
    expect(within(screen.getByRole('region', { name: 'Overdue' })).getByRole('button', { name: 'File the return' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Today' })).getByRole('button', { name: 'Buy eggs' })).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'No date' })).getByRole('button', { name: 'Paint the fence' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Done already' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'A walk' })?.closest('.due-list') ?? null).toBeNull();
  });

  it('ticks one done from the list, and it leaves the list and the count', async () => {
    const backend = journal();
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await screen.findByText('1 to-do is due today, and 1 is overdue.');
    await user.click(screen.getByRole('button', { name: 'Show them' }));
    await user.click(screen.getByRole('checkbox', { name: 'Done: Buy eggs' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', `/entries/${id(2)}`)).toMatchObject({ fields: { [DONE]: true } }));
    expect(await screen.findByText('1 to-do is overdue.')).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('checkbox', { name: 'Done: Buy eggs' })).toBeNull());
  });

  it('puts the reminder away until tomorrow, and keeps the section', async () => {
    const user = userEvent.setup();
    render(<App transport={journal()} />);
    await screen.findByText('1 to-do is due today, and 1 is overdue.');
    await user.click(screen.getByRole('button', { name: 'Put the reminder away until tomorrow' }));
    expect(screen.queryByText('1 to-do is due today, and 1 is overdue.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Due' }).textContent).toBe('Due');
  });

  it('ticks the open entry through the editor, so its own next save keeps the tick', async () => {
    const backend = journal();
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await screen.findByText('1 to-do is due today, and 1 is overdue.');
    await user.click(screen.getByRole('button', { name: 'Show them' }));
    await user.click(screen.getByRole('button', { name: 'Buy eggs' }));
    const strip = await screen.findByRole('group', { name: 'To-do' });
    expect(within(strip).getByRole('checkbox', { name: 'Done' })).toHaveProperty('checked', false);

    await user.click(screen.getByRole('checkbox', { name: 'Done: Buy eggs' }));
    await waitFor(() => expect(within(strip).getByRole('checkbox', { name: 'Done' })).toHaveProperty('checked', true));
    await waitFor(() => expect(backend.bodyOf('PATCH', `/entries/${id(2)}`)).toMatchObject({ fields: { [DONE]: true } }), { timeout: 3_000 });
  });

  it('has no Due section while nothing is left to do', async () => {
    const backend = fakeBackend({ fields: ROLE_FIELDS });
    backend.seed({ docId: id(4), title: 'Done already', bodyState: bodyStateOf('x', { [TODO]: true, [DONE]: true, [DUE]: today }) });
    backend.seed({ docId: id(5), title: 'A walk', bodyState: bodyStateOf('x') });
    render(<App transport={backend} />);
    await screen.findByText('A walk');
    expect(screen.queryByRole('button', { name: 'Due' })).toBeNull();
  });

  it('is not in the trash, nor are the bookmarks, and both are back with the journal', async () => {
    const backend = journal();
    await backend.request('PUT', `/pins/${id(5)}`);
    const user = userEvent.setup();
    render(<App transport={backend} />);
    await screen.findByRole('button', { name: 'Due' });
    await screen.findByRole('list', { name: PIN_WORDS.Pinned });
    await user.click(screen.getByRole('button', { name: 'Trash' }));
    await screen.findByRole('button', { name: 'Back to the journal' });
    expect(screen.queryByRole('button', { name: 'Due' })).toBeNull();
    expect(screen.queryByText('1 to-do is due today, and 1 is overdue.')).toBeNull();
    expect(screen.queryByRole('list', { name: PIN_WORDS.Pinned })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Back to the journal' }));
    expect(await screen.findByRole('button', { name: 'Due' })).toBeTruthy();
    expect(await screen.findByRole('list', { name: PIN_WORDS.Pinned })).toBeTruthy();
  });

  it('opens a to-do from the list', async () => {
    const user = userEvent.setup();
    render(<App transport={journal()} />);
    await screen.findByText('1 to-do is due today, and 1 is overdue.');
    await user.click(screen.getByRole('button', { name: 'Show them' }));
    await user.click(screen.getByRole('button', { name: 'Paint the fence' }));
    await waitFor(() => expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Paint the fence'));
  });
});

describe('a time on a due date (2026-11-11)', () => {
  const todo = (docId: string, due: string | null): EntrySummary =>
    ({ docId, title: docId, todo: { done: false, due } }) as unknown as EntrySummary;

  it('is a day or a day and a time on the clock, and nothing else', () => {
    for (const ok of ['2026-10-15', '2026-10-15T18:30', '2026-10-15T00:00', '2026-10-15T23:59']) expect(DateValue.safeParse(ok).success).toBe(true);
    for (const bad of ['2026-10-15T24:00', '2026-10-15T18:60', '2026-10-15T18', '2026-10-15 18:30', '2026-10-15T18:30:00']) expect(DateValue.safeParse(bad).success).toBe(false);
  });

  it('keeps the day and the time apart, and a day alone has no time', () => {
    expect(splitDue('2026-10-15')).toEqual({ day: '2026-10-15', time: null });
    expect(splitDue('2026-10-15T18:30')).toEqual({ day: '2026-10-15', time: '18:30' });
  });

  it('is due all day without a time, and overdue once a time today has passed', () => {
    const today = '2026-10-15';
    const all = [todo('allDay', today), todo('morning', `${today}T09:00`), todo('evening', `${today}T18:30`)];
    const at = (now: string) => {
      const out = bucketed(all, today, now);
      return { today: out.today.map((e) => e.docId), overdue: out.overdue.map((e) => e.docId) };
    };
    expect(at('08:00')).toEqual({ today: ['allDay', 'morning', 'evening'], overdue: [] });
    expect(at('12:00')).toEqual({ today: ['allDay', 'evening'], overdue: ['morning'] });
    expect(at('23:59')).toEqual({ today: ['allDay'], overdue: ['morning', 'evening'] });
  });
});
