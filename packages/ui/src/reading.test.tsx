// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';

afterEach(cleanup);

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

function bodyStateOf(text: string): string {
  const doc = new Y.Doc();
  const paragraph = new Y.XmlElement('paragraph');
  paragraph.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [paragraph]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

const MONDAY = 'a'.repeat(32);
const TUESDAY = 'b'.repeat(32);

const writing = () => document.querySelector<HTMLElement>('.editor .ProseMirror')!;
const title = () => screen.getByRole('textbox', { name: 'Title' }) as HTMLInputElement;
const modes = () => screen.getByRole('group', { name: 'Editing' });
const toggle = () => within(modes()).getByRole('button', { name: 'Reading' });
const edit = () => within(modes()).getByRole('button', { name: 'Edit' });

async function journal(): Promise<{ backend: FakeBackend; user: ReturnType<typeof userEvent.setup> }> {
  const backend = fakeBackend();
  backend.seed({ docId: MONDAY, title: 'Monday', bodyState: bodyStateOf('it rained'), tags: ['weather'] });
  backend.seed({ docId: TUESDAY, title: 'Tuesday', bodyState: bodyStateOf('it cleared') });
  const user = userEvent.setup();
  render(<App transport={backend} />);
  await user.click(await screen.findByText('Monday'));
  await waitFor(() => expect(title().value).toBe('Monday'));
  return { backend, user };
}

describe('reading mode', () => {
  it('locks the writing, the title, the tags and the fields, says so across the entry, and writes nothing', async () => {
    const { backend, user } = await journal();
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    await user.click(toggle());

    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(edit().getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('Reading mode is on')).toBeTruthy();
    await waitFor(() => expect(writing().getAttribute('contenteditable')).toBe('false'));
    expect(title().readOnly).toBe(true);
    expect(screen.queryByRole('toolbar', { name: 'Formatting' })).toBeNull();
    expect(within(screen.getByRole('toolbar', { name: 'Reading' })).getByRole('button', { name: 'Find in this entry' })).toBeTruthy();
    for (const control of document.querySelectorAll<HTMLInputElement | HTMLButtonElement>('fieldset.reading-lock input, fieldset.reading-lock button')) {
      expect(control.closest('fieldset')!.disabled).toBe(true);
    }

    const before = backend.countOf('PATCH', `/entries/${MONDAY}`);
    await user.click(title());
    await user.keyboard('typed into the title');
    await user.click(writing());
    await user.keyboard('typed into the writing');
    expect(title().value).toBe('Monday');
    expect(writing().textContent).toBe('it rained');
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(backend.countOf('PATCH', `/entries/${MONDAY}`)).toBe(before);
  });

  it('holds for the session, entry after entry, and *Enable editing* ends it', async () => {
    const { user } = await journal();
    await user.click(toggle());
    await user.click(screen.getByText('Tuesday'));
    await waitFor(() => expect(title().value).toBe('Tuesday'));
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(writing().getAttribute('contenteditable')).toBe('false'));

    await user.click(screen.getByRole('button', { name: 'Enable editing' }));
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    await waitFor(() => expect(writing().getAttribute('contenteditable')).toBe('true'));
    expect(title().readOnly).toBe(false);
    expect(screen.queryByText('Reading mode is on')).toBeNull();
  });

  it('switches from the key and from Edit, and saves what is on screen before reading', async () => {
    const { backend, user } = await journal();
    await user.click(writing());
    await user.keyboard(' and blew');
    const before = backend.countOf('PATCH', `/entries/${MONDAY}`);
    await user.keyboard('{Control>}{Shift>}E{/Shift}{/Control}');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('Reading mode turned on')).toBeTruthy();
    expect(screen.getByText(/Press Edit or Ctrl\+Shift\+E to write again\./)).toBeTruthy();
    await waitFor(() => expect(backend.countOf('PATCH', `/entries/${MONDAY}`)).toBeGreaterThan(before));

    await user.click(edit());
    expect(screen.queryByText('Reading mode is on')).toBeNull();
    await waitFor(() => expect(writing().getAttribute('contenteditable')).toBe('true'));
    await user.keyboard('{Control>}{Shift>}E{/Shift}{/Control}');
    expect(toggle().getAttribute('aria-pressed')).toBe('true');
    await user.keyboard('{Control>}{Shift>}E{/Shift}{/Control}');
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the Markdown view read-only too', async () => {
    const { user } = await journal();
    await user.click(toggle());
    await user.click(screen.getByRole('button', { name: 'As written' }));
    const markdown = await screen.findByRole('button', { name: 'Formatted' }).then(() =>
      waitFor(() => {
        const host = document.querySelector<HTMLElement>('.markdown-body');
        const content = host?.shadowRoot?.querySelector<HTMLElement>('.cm-content');
        expect(content).toBeTruthy();
        return content!;
      }),
    );
    expect(markdown.getAttribute('contenteditable')).toBe('false');
  });

  it('opens an entry chosen in the search window ready to write in', async () => {
    const { backend, user } = await journal();
    await user.click(screen.getByRole('button', { name: 'Search' }));
    const dialog = await screen.findByRole('dialog', { name: 'Search' });
    await user.type(within(dialog).getByRole('combobox', { name: 'Search' }), 'cleared');
    const row = await waitFor(() => {
      const found = within(within(dialog).getByRole('listbox', { name: 'Results' }))
        .getAllByRole('option')
        .find((option) => option.textContent?.includes('Tuesday'));
      expect(found).toBeTruthy();
      return found!;
    });
    await user.click(row);
    await waitFor(() => expect(title().value).toBe('Tuesday'));
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('Reading mode is on')).toBeNull();
    await waitFor(() => expect(writing().getAttribute('contenteditable')).toBe('true'));
    expect(backend.countOf('PUT', '/pins/')).toBe(0);
  });
});

describe('reading mode keeps the whole journal as it is', () => {
  const writes = (backend: FakeBackend) =>
    ['POST', 'PUT', 'PATCH', 'DELETE'].reduce((n, method) => n + backend.calls.filter((c) => c.method === method && !c.path.startsWith('/settings')).length, 0);

  it('refuses a change from the sidebar with an orange notice, and its Enable editing ends reading', async () => {
    const { backend, user } = await journal();
    await user.click(toggle());
    const before = writes(backend);

    fireEvent.contextMenu(within(screen.getByRole('list', { name: 'Notebooks and entries' })).getByText('Monday'));
    await user.click(screen.getByRole('menuitem', { name: 'Move to trash' }));
    const notice = await waitFor(() => {
      const found = document.querySelector<HTMLElement>('.toast.warn');
      expect(found).not.toBeNull();
      return found!;
    });
    expect(within(notice).getByText('Reading mode is on')).toBeTruthy();
    expect(within(notice).getByText('Switch to editing to change this.')).toBeTruthy();
    expect(screen.getByText('Monday')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Add New Journal Entry' }));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(writes(backend)).toBe(before);

    await user.click(within(document.querySelector<HTMLElement>('.toast.warn')!).getByRole('button', { name: 'Enable editing' }));
    expect(toggle().getAttribute('aria-pressed')).toBe('false');
    expect(document.querySelector('.toast.warn')).toBeNull();
  });

  it('greys what changes the entry in its head, and keeps the views and the switch', async () => {
    const { user } = await journal();
    await user.click(toggle());
    expect((screen.getByRole('button', { name: 'Bookmark' }) as HTMLButtonElement).closest('fieldset')!.disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Add icon' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'As written' }) as HTMLButtonElement).disabled).toBe(false);
    expect((edit() as HTMLButtonElement).disabled).toBe(false);
  });

  it('offers Copy and Select all on a right-click, and nothing that would change the words', async () => {
    const { user } = await journal();
    await user.click(toggle());
    fireEvent.contextMenu(writing(), { clientX: 40, clientY: 40 });
    const menu = await screen.findByRole('menu', { name: 'Reading' });
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Copy Ctrl+C', 'Select all Ctrl+A']);
    await user.click(within(menu).getByRole('menuitem', { name: /Select all/ }));
    fireEvent.contextMenu(writing(), { clientX: 40, clientY: 40 });
    const again = await screen.findByRole('menu', { name: 'Reading' });
    expect((within(again).getByRole('menuitem', { name: /Copy/ }) as HTMLButtonElement).disabled).toBe(false);
    expect(writing().textContent).toBe('it rained');
  });

  it('is turned off by opening Settings, and says so', async () => {
    const { user } = await journal();
    await user.click(toggle());
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    expect(await screen.findByText('Reading mode is off')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Back to the journal' }));
    await user.click(await screen.findByText('Monday'));
    await waitFor(() => expect(toggle().getAttribute('aria-pressed')).toBe('false'));
  });
});

