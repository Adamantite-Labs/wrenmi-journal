// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import * as Y from 'yjs';

import type { StoredAttachment } from '@wrenmi/api-contract';

import { base64Of } from './base64.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openSettings } from './test-nav.js';
import { PAGE_SIZE, arrange } from './ManageAttachments.js';

afterEach(cleanup);

const content = (): HTMLElement => document.querySelector<HTMLElement>('.settings-content')!;

const user = () => userEvent.setup();

function file(
  id: string,
  byteLength: number,
  extra: Partial<StoredAttachment> = {},
): readonly [string, StoredAttachment] {
  return [
    id,
    {
      blobId: id,
      mediaType: 'image/jpeg',
      byteLength,
      createdAt: 1_756_000_000_000,
      storedAs: 'as-supplied',
      metadata: 'unknown',
      name: null,
      references: 0,
      ...extra,
    },
  ];
}

const THREE = [
  file('a'.repeat(32), 2_000_000),
  file('b'.repeat(32), 9_000_000),
  file('c'.repeat(32), 5_000_000, { references: 2 }),
];

async function openManage(backend: FakeBackend) {
  await openSettings(backend, 'Storage');
  await screen.findByRole('heading', { name: 'Space used' });
  await screen.findByText(/stored in this journal|does not contain any images/);
  const manage = screen.queryByRole('button', { name: 'Manage attachments…' });
  if (manage === null) return;
  await userEvent.click(manage);
  await screen.findByRole('heading', { name: 'Files', level: 2 });
  await screen.findByText(/^\d[\d,]* attachments? in this journal$|^No attachments in this journal\.$/);
}

describe('what this journal holds', () => {
  it('lists files largest first, because that is the question being asked', async () => {
    await openManage(fakeBackend({ storage: THREE }));

    const panel = (await screen.findByText(/attachments? in this journal$/)).closest(
      '.manage-attachments',
    ) as HTMLElement;
    const rows = within(panel).getAllByRole('listitem');
    const sizes = rows.map((row) =>
      Number(/([\d.]+)\s*[KM]B/.exec(row.textContent ?? '')?.[1] ?? '0'),
    );

    expect(sizes.length).toBe(3);
    expect([...sizes].sort((a, b) => b - a)).toEqual(sizes);
  });

  it('shows each file as a picture, asked for from the file itself', async () => {
    const PICTURES = [file('d'.repeat(32), 2_000_000), file('e'.repeat(32), 3_000_000)];
    const backend = fakeBackend({ storage: PICTURES });
    await openManage(backend);
    const panel = (await screen.findByText(/attachments? in this journal$/)).closest(
      '.manage-attachments',
    ) as HTMLElement;

    for (const row of within(panel).getAllByRole('listitem')) {
      expect(row.querySelector('label > .file-thumb')).not.toBeNull();
    }
    await waitFor(() => {
      for (const [id] of PICTURES) expect(backend.countOf('GET', `/attachments/${id}`)).toBeGreaterThan(0);
    });
  });

  it('speaks about this journal and never about the container', async () => {
    await openManage(fakeBackend({ storage: THREE }));

    const panel = (await screen.findByText(/attachments? in this journal$/)).closest(
      '.manage-attachments',
    ) as HTMLElement;

    expect(within(panel).queryByText(/container/i)).toBeNull();
    expect(within(panel).queryByText(/all journals/i)).toBeNull();
    expect(within(panel).queryByText(/journals are/i)).toBeNull();
  });

  it('deletes what was selected and reports what came back', async () => {
    const backend = fakeBackend({ storage: THREE });
    await openManage(backend);

    const boxes = await screen.findAllByRole('checkbox');
    await (await user()).click(boxes[0]!);
    await screen.findByText(/up to .* can be freed/);

    await (await user()).click(screen.getByRole('button', { name: 'Delete' }));

    await screen.findByText(/freed\./);
    expect(backend.countOf('POST', '/attachments/delete')).toBe(1);
    expect(backend.countOf('GET', '/attachments')).toBeGreaterThan(1);
  });

  it('deletes a picture an entry still shows, and says how many entries changed', async () => {
    const backend = fakeBackend({ storage: THREE });
    await openManage(backend);

    const rows = await screen.findAllByRole('checkbox');
    await (await user()).click(rows[1]!);
    await (await user()).click(screen.getByRole('button', { name: 'Delete' }));

    await screen.findByText(/Removed from 2 entries/);
    expect(screen.queryByText(/left alone/i)).toBeNull();
  });

  it('warns that entries will lose the picture, before the click', async () => {
    await openManage(fakeBackend({ storage: THREE }));
    await (await user()).click((await screen.findAllByRole('checkbox'))[1]!);

    await screen.findByText(/Deleting removes the\s+attachment from any entries using it/i);
  });

  it('warns before the click that a delete cannot be undone', async () => {
    await openManage(fakeBackend({ storage: THREE }));
    const boxes = await screen.findAllByRole('checkbox');
    await (await user()).click(boxes[0]!);

    await screen.findByText(/These changes cannot be undone/i);
    await screen.findByText(/Reducing size or removing metadata permanently\s+replaces the stored copy/i);
  });

  it('offers no delete button until something is selected', async () => {
    await openManage(fakeBackend({ storage: THREE }));
    await screen.findByText(/Select files to act on several at once/i);
    expect(within(content()).queryByRole('button', { name: /Delete/ })).toBeNull();

    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);
    await screen.findByRole('button', { name: 'Delete' });
  });

  it('removes metadata from a selection and says what changed', async () => {
    const backend = fakeBackend({ storage: THREE });
    await openManage(backend);

    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    await (await user()).click(screen.getByRole('menuitem', { name: /Remove metadata/ }));

    await screen.findByText(/Metadata removed from 1 file/);
    expect(backend.countOf('POST', '/attachments/scrub')).toBe(1);
  });

  it('offers no size reduction for audio, on its row or for a selection, and keeps removing its metadata', async () => {
    const backend = fakeBackend({
      storage: [
        file('a'.repeat(32), 5_000_000, { mediaType: 'audio/mpeg' }),
        file('b'.repeat(32), 3_000_000, { mediaType: 'image/jpeg' }),
      ],
    });
    await openManage(backend);
    const boxes = await screen.findAllByRole('checkbox');

    await (await user()).click(boxes[0]!);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    expect(screen.queryByRole('menuitem', { name: /^(High|Balanced|Maximum)/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: /Remove metadata/ })).toBeTruthy();
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));

    await (await user()).click(screen.getAllByRole('button', { name: 'Actions for this file' })[0]!);
    await (await user()).click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(screen.getByRole('menuitem', { name: 'Replace…' })).toBeTruthy();
    expect(screen.queryByRole('menuitem', { name: /^(High|Balanced|Maximum)/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Remove metadata' })).toBeTruthy();
    await (await user()).keyboard('{Escape}');
    await (await user()).keyboard('{Escape}');

    await (await user()).click(boxes[1]!);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    await (await user()).click((await screen.findAllByRole('menuitem'))[0]!);
    await waitFor(() => expect(backend.countOf('GET', `/attachments/${'b'.repeat(32)}`)).toBeGreaterThan(0));
    expect(backend.countOf('GET', `/attachments/${'a'.repeat(32)}`)).toBe(0);
  });

  it('never tells a user a file it could not read is clean', async () => {
    const backend = fakeBackend({
      storage: [file('e'.repeat(32), 4_000_000, { mediaType: 'audio/mpeg' })],
    });
    await openManage(backend);

    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    await (await user()).click(screen.getByRole('menuitem', { name: /Remove metadata/ }));

    await screen.findByText(/could not be read, so it still carries whatever it came with/);
    expect(screen.queryByText(/Metadata removed from/)).toBeNull();
  });

  it('does not offer to remove metadata from a format it cannot rewrite', async () => {
    const backend = fakeBackend({
      storage: [
        file('e'.repeat(32), 4_000_000, { mediaType: 'image/heic' }),
        file('9'.repeat(32), 3_000_000, { mediaType: 'application/pdf', metadata: 'unsupported' }),
      ],
    });
    await openManage(backend);

    for (const box of await screen.findAllByRole('checkbox')) await (await user()).click(box);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    expect(screen.queryByRole('menuitem', { name: /Remove metadata/ })).toBeNull();
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    await (await user()).click(screen.getAllByRole('button', { name: 'Actions for this file' })[0]!);
    await (await user()).click(screen.getByRole('menuitem', { name: 'Edit' }));
    expect(screen.queryByRole('menuitem', { name: /Remove metadata/ })).toBeNull();
  });

  it('distinguishes a file that was already clean from one it could not read', async () => {
    const backend = fakeBackend({
      storage: [file('f'.repeat(32), 2_000, { mediaType: 'image/jpeg' })],
    });
    await openManage(backend);

    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    await (await user()).click(screen.getByRole('menuitem', { name: /Remove metadata/ }));

    await screen.findByText(/1 had none to remove/);
    expect(screen.queryByText(/could not be read/)).toBeNull();
  });

  it('does not let the three controls read alike', async () => {
    await openManage(fakeBackend({ storage: THREE }));
    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);

    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    const scrub = screen.getByRole('menuitem', { name: /Remove metadata/ });
    const remove = within(content()).getByRole('button', { name: /Delete/ });
    expect(scrub.textContent).not.toMatch(/delete|remove file|smaller|optimis/i);
    expect(remove.textContent).not.toMatch(/metadata/i);
  });

  it('reports what actually landed, and never claims a saving it did not get', async () => {
    const backend = fakeBackend({ storage: THREE });
    await openManage(backend);

    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    await (await user()).click(screen.getByRole('menuitem', { name: /Balanced/ }));

    await screen.findByText(/could not be read, so it was left alone/);
    expect(screen.queryByText(/reduced in size/i)).toBeNull();
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
  });

  it('keeps the three operations verbally distinct where they sit together', async () => {
    await openManage(fakeBackend({ storage: THREE }));
    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);

    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    const scrub = screen.getByRole('menuitem', { name: /Remove metadata/ }).textContent ?? '';
    const remove = within(content()).getByRole('button', { name: /^Delete/ }).textContent ?? '';

    expect(scrub).not.toMatch(/smaller|delete|page|column/i);
    expect(remove).not.toMatch(/metadata|smaller|page|column/i);

    for (const preset of ['High quality', 'Balanced', 'Maximum saving']) {
      const label = screen.getByRole('menuitem', { name: new RegExp(preset) }).textContent ?? '';
      expect(label).not.toMatch(/metadata|delete|page|column/i);
    }
  });

  it('names the operation that is running, not always the delete', async () => {
    const backend = fakeBackend({
      storage: THREE,
      slowRequests: true,
    });
    await openManage(backend);
    await (await user()).click((await screen.findAllByRole('checkbox'))[0]!);
    await (await user()).click(screen.getByRole('button', { name: 'Edit selected' }));
    await (await user()).click(screen.getByRole('menuitem', { name: /Remove metadata/ }));

    await screen.findByRole('progressbar');
    expect(screen.queryByText(/Deleting \d+ of/)).toBeNull();
  });

  it('leads with how many attachments the journal holds', async () => {
    await openManage(
      fakeBackend({
        storage: [...THREE, file('d'.repeat(32), 1_000, { mediaType: 'application/pdf' })],
      }),
    );
    expect(screen.getByText('4 attachments in this journal')).toBeTruthy();
  });
});

describe('a journal with thousands of files', () => {
  const many = (n: number, extra: (i: number) => Partial<StoredAttachment> = () => ({})) =>
    Array.from({ length: n }, (_, i) =>
      file(i.toString(16).padStart(32, '0'), (i + 1) * 1024, extra(i)),
    );
  const panel = () => document.querySelector('.manage-attachments') as HTMLElement;
  const rows = () => within(within(panel()).getByRole('list')).getAllByRole('listitem');

  it('keeps the list off the Storage page, on a page under it in the rail', async () => {
    await openSettings(fakeBackend({ storage: THREE }), 'Storage');
    await screen.findByText(/stored in this journal/);
    expect(document.querySelector('.attachment-list')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Manage attachments…' }));
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    const here = within(rail).getByRole('button', { name: 'Files' });
    expect(here.getAttribute('aria-current')).toBe('true');
    expect(await screen.findByRole('heading', { name: 'Files', level: 2 })).toBeTruthy();
    expect(rows()).toHaveLength(3);

    await userEvent.click(within(rail).getByRole('button', { name: 'Storage' }));
    expect(await screen.findByRole('button', { name: 'Manage attachments…' })).toBeTruthy();
  });

  it('shows fifty at a time, and pages through the rest', async () => {
    await openManage(fakeBackend({ storage: many(120) }));

    expect(rows()).toHaveLength(PAGE_SIZE);
    expect(screen.getByText('1–50 of 120')).toBeTruthy();
    expect(screen.getByText('Page 1 of 3')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Previous' }) as HTMLButtonElement).disabled).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(rows()).toHaveLength(20);
    expect(screen.getByText('101–120 of 120')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('draws no pager for a list that fits on one page', async () => {
    await openManage(fakeBackend({ storage: THREE }));
    expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull();
  });

  it('narrows to the files no entry uses, which are the ones free to delete', async () => {
    await openManage(fakeBackend({ storage: many(60, (i) => ({ references: i % 3 === 0 ? 0 : 1 })) }));

    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Filter' }), 'Not used in any entry');
    expect(screen.getByText('1–20 of 20')).toBeTruthy();
    for (const row of rows()) expect(row.textContent).toContain('not used in any entry');
  });

  it('orders by date as well as by size', async () => {
    await openManage(
      fakeBackend({ storage: many(3, (i) => ({ createdAt: Date.UTC(2020 + i, 0, 15) })) }),
    );
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'Oldest first');
    expect(rows()[0]?.textContent).toContain('2020');
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Sort' }), 'Newest first');
    expect(rows()[0]?.textContent).toContain('2022');
  });

  it('keeps a selection across pages, and selects every match on request', async () => {
    await openManage(fakeBackend({ storage: many(120) }));

    await userEvent.click(screen.getByRole('button', { name: 'Select this page' }));
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    expect(screen.getByText('50 selected')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Select this page' }));
    expect(screen.getByText('100 selected')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Select all 120' }));
    expect(screen.getByText('120 selected')).toBeTruthy();
  });

  it('clears the selection when the filter changes, so nothing hidden is deleted', async () => {
    await openManage(fakeBackend({ storage: many(10, (i) => ({ references: i < 5 ? 0 : 1 })) }));

    await userEvent.click(screen.getByRole('button', { name: 'Select this page' }));
    expect(screen.getByText('10 selected')).toBeTruthy();
    await userEvent.selectOptions(screen.getByRole('combobox', { name: 'Filter' }), 'Not used in any entry');
    expect(screen.queryByText(/^\d+ selected$/)).toBeNull();
  });

  it('arranges without touching the list it was given', () => {
    const files = many(4).map(([, a]) => a);
    const before = files.map((a) => a.blobId);
    expect(arrange(files, 'all', 'largest').map((a) => a.byteLength)).toEqual([4096, 3072, 2048, 1024]);
    expect(files.map((a) => a.blobId)).toEqual(before);
  });
});

describe('one file at a time, and which entries show it', () => {
  const ONE = 'e'.repeat(32);
  const body = (() => {
    const doc = new Y.Doc();
    const image = new Y.XmlElement('attachmentImage');
    image.setAttribute('blobId', ONE);
    doc.getXmlFragment('body').insert(0, [image]);
    return base64Of(Y.encodeStateAsUpdate(doc));
  })();

  const rowMenu = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Actions for this file' }));
    return screen.findByRole('menu', { name: 'Actions for this file' });
  };

  it('offers every operation on a single file from its own menu, grouped as on an entry', async () => {
    await openManage(fakeBackend({ storage: [file(ONE, 3_000_000)] }));
    const menu = await rowMenu();
    const items = (box: HTMLElement) => [...box.children].filter((el) => el.tagName !== 'SPAN' || el.classList.contains('menu-branch')).map((el) => (el.tagName === 'HR' ? '—' : (el.querySelector('[role="menuitem"]') ?? el).textContent));
    expect(items(menu)).toEqual(['Preview', 'Copy link', 'Edit›', 'Details…', '—', 'Delete…']);
    expect(within(menu).getByText('Changes to this attachment cannot be undone.')).toBeTruthy();
    await userEvent.click(within(menu).getByRole('menuitem', { name: 'Edit' }));
    const edit = await screen.findByRole('menu', { name: 'Edit' });
    expect([...edit.children].map((el) => (el.tagName === 'HR' ? '—' : el.textContent))).toEqual([
      'Name and description…',
      'Tags…',
      '—',
      'Reduce file size…',
      'Remove metadata',
      'Replace…',
    ]);
    await userEvent.click(within(edit).getByRole('menuitem', { name: 'Reduce file size…' }));
    const reduce = await screen.findByRole('dialog', { name: 'Reduce file size' });
    expect(within(reduce).getAllByRole('button').map((b) => b.textContent)).toEqual([
      'High quality · up to 3200 px · 92% quality',
      'Balanced · up to 2048 px · 82% quality',
      'Maximum saving · up to 1600 px · 70% quality',
      'Cancel',
    ]);
  });

  it('names and describes a file in one dialog, changing only what was changed', async () => {
    const backend = fakeBackend({ storage: [file(ONE, 3_000_000, { name: 'Harbour.jpg' })] });
    await openManage(backend);
    await rowMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Name and description…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Name and description' });
    expect((within(dialog).getByRole('textbox', { name: 'Name' }) as HTMLInputElement).value).toBe('Harbour.jpg');
    await userEvent.type(within(dialog).getByRole('textbox', { name: 'Description (optional)' }), 'Dawn');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(backend.bodyOf('PUT', `/attachments/${ONE}/details`)).toEqual({ description: 'Dawn' }));
    expect(backend.countOf('PUT', '/name')).toBe(0);
    expect(await screen.findByText('Dawn')).toBeTruthy();
  });

  it('asks before deleting one file from its menu, and deletes only that one', async () => {
    const backend = fakeBackend({ storage: [file(ONE, 3_000_000), file('f'.repeat(32), 1_000_000)] });
    await openManage(backend);
    await userEvent.click(screen.getAllByRole('button', { name: 'Actions for this file' })[0]!);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Delete…' }));

    const dialog = await screen.findByRole('dialog', { name: 'Delete this attachment' });
    expect(within(dialog).getByText('This cannot be undone.')).toBeTruthy();
    expect(backend.countOf('POST', '/attachments/delete')).toBe(0);

    await userEvent.click(within(dialog).getByRole('button', { name: 'Delete attachment' }));
    await screen.findByText(/freed\./);
    expect(backend.bodyOf('POST', '/attachments/delete')).toEqual({ blobIds: [ONE] });
  });

  it('removes metadata from one file without touching the selection', async () => {
    const backend = fakeBackend({ storage: [file(ONE, 3_000_000), file('f'.repeat(32), 1_000_000)] });
    await openManage(backend);
    await userEvent.click(screen.getAllByRole('checkbox')[1]!);

    await userEvent.click(screen.getAllByRole('button', { name: 'Actions for this file' })[0]!);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Edit' }));
    await userEvent.click(screen.getByRole('menuitem', { name: 'Remove metadata' }));

    await waitFor(() => expect(backend.bodyOf('POST', '/attachments/scrub')).toEqual({ blobIds: [ONE] }));
    expect(await screen.findByText('1 selected')).toBeTruthy();
  });

  it('says what the file is, lists the entries using it, and each one leads to its entry', async () => {
    const backend = fakeBackend({ storage: [file(ONE, 3_000_000, { references: 2 })] });
    backend.seed({ docId: 'a'.repeat(32), title: 'Harbour at dawn', bodyState: body });
    backend.seed({ docId: 'b'.repeat(32), title: 'Old note', bodyState: body, deletedAt: Date.now() });
    await openManage(backend);

    await userEvent.click(screen.getByRole('button', { name: /More info/ }));
    const dialog = await screen.findByRole('dialog', { name: 'About this attachment' });
    expect(within(dialog).getByText('JPEG image (image/jpeg)')).toBeTruthy();
    await within(dialog).findByRole('button', { name: 'Harbour at dawn' });
    expect(within(dialog).getByText(/in the trash/)).toBeTruthy();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Harbour at dawn' }));
    expect(await screen.findByDisplayValue('Harbour at dawn')).toBeTruthy();
    expect(screen.queryByRole('navigation', { name: 'Settings sections' })).toBeNull();
  });
});

describe('Preview, from a file’s menu', () => {
  const PIC = 'c'.repeat(32);
  const REC = 'd'.repeat(32);
  const DOC = 'e'.repeat(32);
  beforeAll(() => {
    URL.createObjectURL ??= () => 'blob:preview';
    URL.revokeObjectURL ??= () => undefined;
    HTMLMediaElement.prototype.load = () => undefined;
    HTMLMediaElement.prototype.pause = () => undefined;
    HTMLMediaElement.prototype.canPlayType = (type: string) => (type.startsWith('audio/') ? 'maybe' : '');
  });

  const preview = async (name: string) => {
    const row = screen.getByText(name).closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Actions for this file' }));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Preview' }));
    return screen.findByRole('dialog', { name: `Preview: ${name}` });
  };

  it('shows a picture, and closes with Close or Escape without leaving the page', async () => {
    await openManage(fakeBackend({ storage: [file(PIC, 2_000_000, { name: 'Harbour.jpg' })] }));
    const dialog = await preview('Harbour.jpg');
    expect((await within(dialog).findByRole('img', { name: 'Harbour.jpg' })).getAttribute('src')).toMatch(/^blob:/);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();

    await preview('Harbour.jpg');
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('heading', { name: 'Files', level: 2 })).toBeTruthy();
  });

  it('plays a recording, with where it is and how long', async () => {
    await openManage(fakeBackend({ storage: [file(REC, 1_000_000, { mediaType: 'audio/mpeg', name: 'Interview.mp3' })] }));
    const dialog = await preview('Interview.mp3');
    expect(within(dialog).getByRole('button', { name: 'Play' })).toBeTruthy();
    expect(within(dialog).getByRole('slider', { name: 'Position' })).toBeTruthy();
    expect(within(dialog).getByText('0:00')).toBeTruthy();
  });

  it('is not offered for a file nothing here can show', async () => {
    await openManage(fakeBackend({ storage: [file(DOC, 1_000_000, { mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', name: 'Budget.xlsx' })] }));
    const row = screen.getByText('Budget.xlsx').closest('li')!;
    await userEvent.click(within(row).getByRole('button', { name: 'Actions for this file' }));
    const menu = await screen.findByRole('menu', { name: 'Actions for this file' });
    expect(within(menu).queryByRole('menuitem', { name: 'Preview' })).toBeNull();
  });
});
