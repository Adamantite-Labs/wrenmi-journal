// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import type { FieldDefinition, ImportPreviewResponse } from '@wrenmi/api-contract';

import { base64Of, bytesOf } from './base64.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { fieldValuesIn, inScope, setValueInDoc, valueWords } from './fields.js';
import * as Y from 'yjs';
import { ImportReview } from './ImportReview.js';
import { openJournal, openSettings } from './test-nav.js';
import type { Transport } from './transport.js';

afterEach(cleanup);

const DOC = 'a'.repeat(32);
const MOOD = 'f1'.repeat(16);
const PLACE = 'f2'.repeat(16);

const field = (over: Partial<FieldDefinition> & Pick<FieldDefinition, 'fieldId' | 'name' | 'type'>): FieldDefinition => ({
  options: [],
  scope: { kind: 'all' },
  position: 0,
  createdAt: 1,
  updatedAt: 1,
  ...over,
});

const valuesStored = (backend: FakeBackend): Record<string, unknown> => fieldValuesIn(bytesOf(backend.row(DOC)!.bodyState));

async function openEntry(backend: FakeBackend): Promise<void> {
  backend.seed({ docId: DOC, title: 'Monday' });
  await openJournal(backend);
  await userEvent.click(await screen.findByRole('button', { name: /^Monday/ }));
  await waitFor(() => expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Monday'));
}

describe('Settings › Fields', () => {
  it('adds a choice field, and says why a second of the same name is refused', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Journal Fields');
    await userEvent.click(await screen.findByRole('button', { name: 'Add field' }));
    const form = screen.getByRole('form', { name: 'New field' });
    await userEvent.type(within(form).getByRole('textbox', { name: 'Name' }), 'Mood');
    await userEvent.selectOptions(within(form).getByRole('combobox', { name: 'Type' }), 'choice');
    await userEvent.type(within(form).getByRole('textbox', { name: 'Choices, one per line' }), 'calm{Enter}tired');
    await userEvent.click(within(form).getByRole('button', { name: 'Add field' }));

    const list = await screen.findByRole('list', { name: 'Fields' });
    await waitFor(() => expect(within(list).getByText('Mood')).toBeTruthy());
    expect(within(list).getByText(/Choice from a list: calm, tired · Every notebook/)).toBeTruthy();
    expect(backend.bodyOf('POST', '/fields')).toEqual({
      name: 'Mood',
      type: 'choice',
      options: ['calm', 'tired'],
      scope: { kind: 'all' },
      showName: false,
      icon: null,
    });

    await userEvent.click(screen.getByRole('button', { name: 'Add field' }));
    const again = screen.getByRole('form', { name: 'New field' });
    await userEvent.type(within(again).getByRole('textbox', { name: 'Name' }), 'mood');
    await userEvent.click(within(again).getByRole('button', { name: 'Add field' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Another field already has that name.');
  });

  it('reorders, and deletes only after saying how many entries hold a value', async () => {
    const backend = fakeBackend({
      fields: [field({ fieldId: MOOD, name: 'Mood', type: 'text', position: 0 }), field({ fieldId: PLACE, name: 'Place', type: 'place', position: 1 })],
    });
    backend.seed({ docId: DOC, title: 'Monday' });
    await openSettings(backend, 'Journal Fields');
    const list = await screen.findByRole('list', { name: 'Fields' });
    await userEvent.click(within(list).getByRole('button', { name: 'Move Place up' }));
    await waitFor(() => expect(backend.bodyOf('PUT', '/fields/order')).toEqual({ fieldIds: [PLACE, MOOD] }));

    await userEvent.click(within(list).getAllByRole('button', { name: 'Delete' })[1]!);
    const dialog = await screen.findByRole('dialog', { name: 'Delete the field Mood' });
    expect(within(dialog).getByText('No entry has a value for it.')).toBeTruthy();
    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete field' }));
    await waitFor(() => expect(within(list).queryByText('Mood')).toBeNull());
  });

  it('keeps the delete dialog open, its buttons off, until the field is gone', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Mood', type: 'text', position: 0 })] });
    let release = (): void => undefined;
    const held: Transport = {
      request: (method, path, body) =>
        method === 'DELETE' && path.startsWith('/fields/')
          ? new Promise((resolve) => {
              release = () => resolve(backend.request(method, path, body));
            })
          : backend.request(method, path, body),
    };
    await openSettings(held, 'Journal Fields');
    const list = await screen.findByRole('list', { name: 'Fields' });
    await userEvent.click(within(list).getByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete the field Mood' });
    const [cancel, confirm] = within(dialog).getAllByRole('button');
    await userEvent.click(confirm!);

    await waitFor(() => expect(confirm).toHaveProperty('disabled', true));
    expect(cancel).toHaveProperty('disabled', true);
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Delete the field Mood' })).toBe(dialog);
    expect(within(list).getByText('Mood')).toBeTruthy();

    release();
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Delete the field Mood' })).toBeNull());
    expect(within(list).queryByText('Mood')).toBeNull();
  });
});

describe('a refused change, said where it was made', () => {
  it('says in the form why the type cannot change, and again in a toast at the corner', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Mood', type: 'text', position: 0 })] });
    const doc = new Y.Doc();
    setValueInDoc(doc, MOOD, 'calm');
    backend.seed({ docId: DOC, title: 'Monday', bodyState: base64Of(Y.encodeStateAsUpdate(doc)) });
    await openSettings(backend, 'Journal Fields');
    const list = await screen.findByRole('list', { name: 'Fields' });
    await userEvent.click(within(list).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit Mood' });
    await userEvent.selectOptions(within(form).getByRole('combobox', { name: 'Type' }), 'number');
    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));

    const said = await within(form).findByRole('alert');
    expect(said.textContent).toMatch(/type can.t change/);
    expect(screen.getAllByRole('alert')).toHaveLength(1);
    const toast = document.querySelector('.toast.bad.corner');
    expect(toast?.getAttribute('role')).toBe('status');
    expect(toast?.textContent).toContain(said.textContent ?? '');

    await userEvent.click(within(form).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(document.querySelector('.toast.corner')).toBeNull());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('how a field is shown on an entry', () => {
  it('shows a value alone, or with the field’s icon and name before it, as the field is set', async () => {
    const backend = fakeBackend({
      fields: [
        field({ fieldId: MOOD, name: 'Mood', type: 'text', position: 0 }),
        field({ fieldId: PLACE, name: 'Energy', type: 'number', position: 1, showName: true, icon: 'emoji:⚡' }),
      ],
    });
    const doc = new Y.Doc();
    setValueInDoc(doc, MOOD, 'calm');
    setValueInDoc(doc, PLACE, 7);
    backend.seed({ docId: DOC, title: 'Monday', bodyState: base64Of(Y.encodeStateAsUpdate(doc)) });
    await openJournal(backend);
    await userEvent.click(await screen.findByRole('button', { name: /^Monday/ }));
    const row = screen.getByRole('list', { name: 'Fields' });
    const mood = await within(row).findByRole('button', { name: 'Mood: calm' });
    expect(mood.textContent).toBe('calm');
    const energy = within(row).getByRole('button', { name: 'Energy: 7' });
    expect(energy.textContent).toBe('⚡Energy:7');
    expect(energy.querySelector('.mark-icon')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('sets both from the field’s form, and shows what an entry will look like before saving', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Mood', type: 'text', position: 0 })] });
    await openSettings(backend, 'Journal Fields');
    const list = await screen.findByRole('list', { name: 'Fields' });
    await userEvent.click(within(list).getByRole('button', { name: 'Edit' }));
    const form = screen.getByRole('form', { name: 'Edit Mood' });
    await userEvent.click(within(form).getByRole('checkbox', { name: 'Show the name' }));
    expect(within(form).getByText('Mood:')).toBeTruthy();

    await userEvent.click(within(form).getByRole('button', { name: 'Choose an icon' }));
    const picker = await screen.findByRole('dialog', { name: /^Icon for/ });
    await userEvent.type(within(picker).getByRole('searchbox'), 'luggage');
    await userEvent.click(await within(picker).findByRole('button', { name: 'luggage' }));
    expect(within(form).getByRole('button', { name: 'Change the icon' }).textContent).toBe('🧳');

    await userEvent.click(within(form).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.bodyOf('PATCH', `/fields/${MOOD}`)).toMatchObject({ showName: true, icon: 'emoji:🧳' }));
    await waitFor(() => expect(within(list).getByText('Mood').querySelector('.mark-icon')?.textContent).toBe('🧳'));
  });
});

describe('Settings › Journal Fields, dragged', () => {
  it('moves a field by dragging its row onto another, before or after it by where it is dropped', async () => {
    const TODO = 'f3'.repeat(16);
    const backend = fakeBackend({
      fields: [
        field({ fieldId: MOOD, name: 'Mood', type: 'text', position: 0 }),
        field({ fieldId: PLACE, name: 'Place', type: 'place', position: 1 }),
        field({ fieldId: TODO, name: 'To-do', type: 'yesno', position: 2 }),
      ],
    });
    await openSettings(backend, 'Journal Fields');
    const list = await screen.findByRole('list', { name: 'Fields' });
    const row = (name: string): HTMLElement => within(list).getByText(name).closest('li')!;
    const transfer = { setData: () => undefined, effectAllowed: '', dropEffect: '' };
    const at = (kind: 'dragOver' | 'drop', el: HTMLElement, clientY: number): void => {
      const event = createEvent[kind](el, { dataTransfer: transfer });
      Object.defineProperty(event, 'clientY', { value: clientY });
      fireEvent(el, event);
    };
    const box = (top: number) => () => ({ top, height: 40, bottom: top + 40, left: 0, right: 400, width: 400, x: 0, y: top, toJSON: () => ({}) });
    row('To-do').getBoundingClientRect = box(80);
    row('Place').getBoundingClientRect = box(40);

    fireEvent.dragStart(row('Mood'), { dataTransfer: transfer });
    at('dragOver', row('To-do'), 110);
    at('drop', row('To-do'), 110);
    await waitFor(() => expect(backend.bodyOf('PUT', '/fields/order')).toEqual({ fieldIds: [PLACE, TODO, MOOD] }));
    await waitFor(() => expect(within(list).getAllByRole('listitem').map((li) => li.querySelector('.choice-label')?.textContent)).toEqual(['Place', 'To-do', 'Mood']));

    row('Place').getBoundingClientRect = box(0);
    fireEvent.dragStart(row('To-do'), { dataTransfer: transfer });
    at('drop', row('Place'), 5);
    await waitFor(() => expect(backend.bodyOf('PUT', '/fields/order')).toEqual({ fieldIds: [TODO, PLACE, MOOD] }));
  });
});

describe('an entry’s fields', () => {
  it('fills in a field from *Add field*, shows it in words, and saves it in the entry', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Mood', type: 'choice', options: ['calm', 'tired'] })] });
    await openEntry(backend);
    await userEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Add a field' })).getByRole('button', { name: 'Mood' }));
    const editor = screen.getByRole('form', { name: 'Mood' });
    await userEvent.selectOptions(within(editor).getByRole('combobox', { name: 'Mood' }), 'tired');
    await userEvent.click(within(editor).getByRole('button', { name: 'Done' }));

    expect(screen.getByRole('button', { name: 'Mood: tired' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(valuesStored(backend)).toEqual({ [MOOD]: 'tired' }));
    expect(backend.bodyOf('PATCH', `/entries/${DOC}`)).toMatchObject({ fields: { [MOOD]: 'tired' } });

    await userEvent.click(screen.getByRole('button', { name: 'Mood: tired' }));
    await userEvent.click(within(screen.getByRole('form', { name: 'Mood' })).getByRole('button', { name: 'Remove' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(valuesStored(backend)).toEqual({}));
  });

  it('keeps a place through the Markdown view, where the write carries it', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: PLACE, name: 'Place', type: 'place' })] });
    await openEntry(backend);
    await userEvent.click(screen.getByRole('button', { name: 'As written' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'As written' }).getAttribute('aria-pressed')).toBe('true'));
    await userEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Add a field' })).getByRole('button', { name: 'Place' }));
    const editor = screen.getByRole('form', { name: 'Place' });
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Name' }), 'Belém');
    await userEvent.type(within(editor).getByRole('textbox', { name: 'Town or city' }), 'Lisbon');
    await userEvent.click(within(editor).getByRole('button', { name: 'Done' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(valuesStored(backend)).toEqual({ [PLACE]: { name: 'Belém', locality: 'Lisbon' } }));
    expect(backend.bodyOf('PUT', `/entries/${DOC}/markdown`)).toMatchObject({ fields: { [PLACE]: { name: 'Belém', locality: 'Lisbon' } } });
    expect(screen.getByRole('button', { name: 'Place: Belém, Lisbon' })).toBeTruthy();
  });

  it('takes a number with a fraction, and shows it as written', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Score', type: 'number' })] });
    await openEntry(backend);
    await userEvent.click(screen.getByRole('button', { name: '+ Add field' }));
    await userEvent.click(within(screen.getByRole('group', { name: 'Add a field' })).getByRole('button', { name: 'Score' }));
    const editor = screen.getByRole('form', { name: 'Score' });
    await userEvent.type(within(editor).getByRole('spinbutton', { name: 'Score' }), '12.5');
    await userEvent.click(within(editor).getByRole('button', { name: 'Done' }));
    expect(screen.getByRole('button', { name: 'Score: 12.5' })).toBeTruthy();
  });
});

describe('what the row says', () => {
  it('says a value in words, and draws one that does not fit its type as text', () => {
    expect(valueWords({ name: 'Starred', type: 'yesno' }, true)).toBe('Starred');
    expect(valueWords({ name: 'Starred', type: 'yesno' }, false)).toBe('Not starred');
    expect(valueWords({ name: 'Score', type: 'rating' }, 3)).toBe('★★★☆☆');
    expect(valueWords({ name: 'Weather', type: 'weather' }, { temperatureC: 15.7, conditions: 'Cloudy' })).toBe('15.7 °C, Cloudy');
    expect(valueWords({ name: 'Score', type: 'rating' }, 'five')).toBe('five');
    expect(valueWords(null, { name: 'x' })).toBe('{"name":"x"}');
  });

  it('offers a scoped field in its notebooks and the notebooks inside them, and nowhere else', () => {
    const tree = [
      { docId: 'a1'.repeat(16), title: 'Travel', parentId: null, createdAt: 1, updatedAt: 1, role: null },
      { docId: 'a2'.repeat(16), title: 'Lisbon', parentId: 'a1'.repeat(16), createdAt: 1, updatedAt: 1, role: null },
      { docId: 'a3'.repeat(16), title: 'Work', parentId: null, createdAt: 1, updatedAt: 1, role: null },
    ];
    const scoped: Pick<FieldDefinition, 'scope'> = { scope: { kind: 'notebooks', notebookIds: ['a1'.repeat(16)] } };
    expect(inScope(scoped, 'a2'.repeat(16), tree)).toBe(true);
    expect(inScope(scoped, 'a3'.repeat(16), tree)).toBe(false);
    expect(inScope({ scope: { kind: 'all' } }, null, tree)).toBe(true);
  });
});

describe('filtering a search by a field', () => {
  it('finds entries with a field, then with one value of it', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Mood', type: 'choice', options: ['calm', 'tired'] })] });
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const search = await screen.findByRole('dialog', { name: 'Search' });
    await userEvent.click(within(search).getByRole('button', { name: 'Fields' }));
    const menu = within(search).getByRole('group', { name: 'Fields' });
    await userEvent.click(within(menu).getByRole('checkbox', { name: 'Mood' }));
    await waitFor(() => expect(lastSearch(backend)).toContain(`field=${MOOD}`));
    await userEvent.selectOptions(within(menu).getByRole('combobox', { name: 'Mood value' }), 'tired');
    await waitFor(() => expect(lastSearch(backend)).toContain(`field=${MOOD}%3Atired`));
    expect(within(search).getByRole('button', { name: 'Mood: tired' })).toBeTruthy();
  });

  it('shows no earlier results under a search that failed, so a failed filter never looks unfiltered', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Mood', type: 'text' })] });
    backend.seed({ docId: DOC, title: 'Monday rain' });
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const search = await screen.findByRole('dialog', { name: 'Search' });
    await userEvent.type(within(search).getByRole('combobox', { name: 'Search' }), 'Monday');
    await within(search).findByRole('option', { name: /^Monday rain/ });

    backend.failNext('GET', '/entries/search');
    await userEvent.click(within(search).getByRole('button', { name: 'Fields' }));
    await userEvent.click(within(within(search).getByRole('group', { name: 'Fields' })).getByRole('checkbox', { name: 'Mood' }));
    await within(search).findByText('Search could not run just now.');
    expect(within(search).queryByRole('option', { name: /^Monday rain/ })).toBeNull();
  });

  it('finds by a field in the fake backend as the real one does: any value, one value folded', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: PLACE, name: 'Place', type: 'place' })] });
    backend.seed({ docId: DOC, title: 'Trip' });
    backend.seed({ docId: 'b'.repeat(32), title: 'Home' });
    await backend.request('PATCH', `/entries/${DOC}`, { fields: { [PLACE]: { name: 'Belém', locality: 'Lisbon' } } });
    const titles = async (query: string): Promise<string[]> =>
      ((await backend.request('GET', `/entries/search?${query}`)).body as { hits: { title: string }[] }).hits.map((h) => h.title);
    expect(await titles(`field=${PLACE}`)).toEqual(['Trip']);
    expect(await titles(`field=${PLACE}%3A%20LISBON`)).toEqual(['Trip']);
    expect(await titles(`field=${PLACE}%3APorto`)).toEqual([]);
  });

  it('offers no Fields filter in a journal with no fields', async () => {
    const backend = fakeBackend();
    await openJournal(backend);
    await userEvent.click(screen.getByRole('button', { name: 'Search' }));
    const search = await screen.findByRole('dialog', { name: 'Search' });
    await within(search).findByRole('button', { name: /^Tags/ });
    expect(within(search).queryByRole('button', { name: 'Fields' })).toBeNull();
  });
});

const lastSearch = (backend: FakeBackend): string =>
  [...backend.calls].reverse().find((c) => c.path.startsWith('/entries/search'))?.path ?? '';

describe('the import review’s Fields step', () => {
  const PREVIEW: ImportPreviewResponse = {
    reviewId: 'ee'.repeat(16),
    source: 'dayone',
    notebooks: [],
    tags: [],
    fields: [
      { id: 'd1'.repeat(16), name: 'Place', type: 'place', options: [], entries: 3, match: null, pins: false },
      { id: 'd2'.repeat(16), name: 'Time zone', type: 'text', options: [], entries: 3, match: null, pins: false },
    ],
    entries: [
      {
        id: 'e1'.repeat(16),
        title: 'A day',
        notebookId: null,
        byteLength: 10,
        alreadyHere: false,
        changed: false,
        hereTitle: null,
        updatedAt: 1,
        hereUpdatedAt: null,
        trashed: false,
      },
    ],
    attachments: [],
    room: { usedBytes: 0, ceilingBytes: 1_000_000, regionBytes: 2_000_000, rotationBytes: 600_000, notebookBytes: 100 },
  };

  it('asks where each detail goes, and sends the choices with the import', async () => {
    const backend = fakeBackend({ fields: [field({ fieldId: MOOD, name: 'Zone', type: 'text' })] });
    const sent: unknown[] = [];
    const transport = {
      request: (method: string, path: string, body?: unknown) => {
        if (path === '/vault/import') {
          sent.push(body);
          return Promise.resolve({ status: 200, body: { entriesWritten: 1 } });
        }
        return backend.request(method, path, body);
      },
    };
    render(
      <ImportReview
        transport={transport as unknown as FakeBackend}
        name="Journal.zip"
        preview={PREVIEW}
        onDone={() => undefined}
        onCancel={() => undefined}
        onGone={() => undefined}
        onFailed={() => undefined}
      />,
    );
    expect(screen.getByText('Step 1 of 2 · Entries')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Next: fields' }));
    const step = screen.getByRole('region', { name: 'Fields' });
    await waitFor(() => expect(within(step).getByRole('option', { name: 'Into my field “Zone”' })).toBeTruthy());
    await userEvent.selectOptions(within(step).getByRole('combobox', { name: 'Where Time zone goes' }), `into:${MOOD}`);
    await userEvent.selectOptions(within(step).getByRole('combobox', { name: 'Where Place goes' }), 'leave');
    expect(within(step).getByRole('note').textContent).toContain('One kind of detail is left out');
    await userEvent.click(screen.getByRole('button', { name: 'Import' }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toMatchObject({
      fields: { ['d1'.repeat(16)]: { kind: 'leave' }, ['d2'.repeat(16)]: { kind: 'into', fieldId: MOOD } },
    });
  });
});
