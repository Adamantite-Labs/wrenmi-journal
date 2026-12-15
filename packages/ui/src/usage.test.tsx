// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { openJournal, openSettings } from './test-nav.js';

afterEach(cleanup);

function slider(): HTMLInputElement {
  return screen.getByRole('slider', { name: /New container size/ }) as HTMLInputElement;
}

async function openSize(backend: FakeBackend) {
  await openSettings(backend, 'Storage');
  await screen.findByRole('heading', { name: 'Journal size' });
}

describe('how full this journal is', () => {
  it('reports one journal against its own space, and never the container', async () => {
    const backend = fakeBackend();
    await openJournal(backend);

    await screen.findByText(/This journal is 12% full/);
    await screen.findByText(/about 26,260 more entries/);

    expect(screen.queryByText(/container is \d+ %/)).toBeNull();
    expect(screen.queryByText(/journals are \d+ %/)).toBeNull();
    expect(screen.queryByText(/in total/i)).toBeNull();
  });

  it('offers a resize even with plenty of room, because the user may know something we do not', async () => {
    const backend = fakeBackend();
    await openSize(backend);
    await within(await screen.findByRole('region', { name: 'Journal size' })).findByRole('button', { name: /Make the container bigger…/ });
  });

  it('warns at 70 % rather than waiting until the journal is full', async () => {
    const backend = fakeBackend({
      usage: { fraction: 0.71, warn: true, headroomTextEntries: 3200 },
    });
    await openJournal(backend);
    expect((await screen.findAllByText(/This journal is 71% full/)).length).toBeGreaterThan(0);
    await within(document.querySelector<HTMLElement>('.usage')!).findByRole('button', { name: /Make the container bigger/ });
  });

  it('says plainly when nothing more can be written', async () => {
    const backend = fakeBackend({
      usage: { fraction: 1, warn: true, full: true, headroomBytes: 0, headroomTextEntries: 0 },
    });
    await openJournal(backend);
    expect((await screen.findAllByText(/This journal is full/)).length).toBeGreaterThan(0);
    await within(document.querySelector<HTMLElement>('.usage')!).findByRole('button', { name: /Make the container bigger/ });
  });
});

describe('resizing', () => {
  const user = () => userEvent.setup();

  async function reachConfirmation(extra: { failResize?: boolean | 'CONTAINER_IN_USE'; resizeRefuses?: boolean } = {}) {
    const backend = fakeBackend({ usage: { fraction: 0.71, warn: true }, ...extra });
    await openSize(backend);
    await (await user()).click(
      await within(await screen.findByRole('region', { name: 'Journal size' })).findByRole('button', { name: /Make the container bigger…/ }),
    );
    return backend;
  }

  async function growTo(stop = 1, password = 'the journal password') {
    fireEvent.change(slider(), { target: { value: String(stop) } });
    await (await user()).click(screen.getByRole('button', { name: 'Increase size…' }));
    const dialog = await screen.findByRole('dialog');
    await (await user()).type(within(dialog).getByLabelText('Journal password'), password);
    await (await user()).click(within(dialog).getByRole('button', { name: 'Increase size' }));
  }

  it('starts at the current size, offers only sizes above it, and starts nothing there', async () => {
    await reachConfirmation();
    expect(slider().value).toBe('0');
    expect(slider().max).toBe('12');
    expect((screen.getByRole('button', { name: 'Increase size…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('says, when the size chosen is past where images are shrunk hardest, what changes for images', async () => {
    await reachConfirmation();
    expect(document.querySelector('.follows-size')).toBeNull();
    fireEvent.change(slider(), { target: { value: '1' } });
    expect(document.querySelector('.follows-size')).not.toBeNull();
  });

  it('says nothing of images when both choices were made by hand', async () => {
    const current = {
      containerBytes: 524_288_000,
      perVaultBytes: 122_314_752,
      textEntries: 29_819,
      photographsDownscaled: 298,
      savesRoom: true,
      picturesFollowSize: false,
    };
    await openSize(fakeBackend({ usage: { current } }));
    await (await user()).click(
      await within(await screen.findByRole('region', { name: 'Journal size' })).findByRole('button', { name: /Make the container bigger…/ }),
    );
    fireEvent.change(slider(), { target: { value: '1' } });
    expect(screen.getByRole('heading', { name: /^About / })).toBeTruthy();
    expect(document.querySelector('.follows-size')).toBeNull();
  });

  it('sends the size the slider is on, with the password', async () => {
    const backend = await reachConfirmation();
    await growTo(8);
    await waitFor(() => expect(backend.countOf('POST', '/vault/resize')).toBe(1));
    expect(backend.bodyOf('POST', '/vault/resize')).toEqual({
      targetBytes: 8_589_934_592,
      password: 'the journal password',
    });
  });

  it('asks for the password first, and a wrong one changes nothing and leaves the journal open', async () => {
    const backend = await reachConfirmation({ resizeRefuses: true });
    await growTo(1, 'not this one');
    await within(await screen.findByRole('dialog')).findByRole('alert');
    expect(backend.countOf('POST', '/vault/resize')).toBe(0);
    expect(screen.getByRole('button', { name: 'Lock' })).toBeTruthy();
  });

  it('does nothing until it is confirmed', async () => {
    const backend = await reachConfirmation();
    fireEvent.change(slider(), { target: { value: '1' } });
    await (await user()).click(screen.getByRole('button', { name: 'Increase size…' }));
    const dialog = await screen.findByRole('dialog');
    await (await user()).click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(backend.countOf('POST', '/vault/resize')).toBe(0);
  });

  it('resizes, closes the journal, and says what it bought on the way out', async () => {
    const backend = await reachConfirmation();
    await growTo();

    await screen.findByRole('button', { name: 'Open' });
    await screen.findByText(/each journal in it holds about/);
    expect(backend.countOf('POST', '/vault/resize')).toBe(1);
  });

  it('says when a second container was left on the disk, and stays quiet when one was not', async () => {
    const plain = await reachConfirmation();
    await growTo();
    await screen.findByText(/each journal in it holds about/);
    expect(screen.queryByText(/previous/)).toBeNull();
    expect(plain.countOf('POST', '/vault/resize')).toBe(1);

    cleanup();

    const keeping = await reachConfirmation();
    await keeping.request('PATCH', '/settings', { guidance: { keepPreviousContainer: true } });
    await growTo();
    await screen.findByText(/The container as it was is kept beside it/);
  });

  it('leaves the journal on a failure too, and now says nothing was lost', async () => {
    await reachConfirmation({ failResize: true });
    await growTo();

    await screen.findByRole('button', { name: 'Open' });
    await screen.findByText('Container size not changed');
    await screen.findByText(/Nothing was changed/);
    expect(screen.queryByText(/Check your copy of the file/)).toBeNull();
  });

  it('names the drive’s format when another program holds the container open on it', async () => {
    await reachConfirmation({ failResize: 'CONTAINER_IN_USE' });
    await growTo();

    await screen.findByText('Container size not changed');
    await screen.findByText(/formatted as exFAT or FAT32.*Close that program and try again.*formatted as NTFS.*Nothing was changed/);
  });

  it('does not leave the notice waiting on the screen after creation', async () => {
    await reachConfirmation();
    const acting = user();
    await growTo();
    await screen.findByText(/each journal in it holds about/);

    await (await acting).click(screen.getByRole('button', { name: /Create a new container/ }));
    await screen.findByRole('button', { name: 'Cancel' });
    await (await acting).click(screen.getByRole('button', { name: 'Cancel' }));

    await screen.findByRole('button', { name: 'Open' });
    await waitFor(() => {
      expect(screen.queryByText(/each journal in it holds about/)).toBeNull();
    });
  });

  it('and not after the next journal is opened and closed', async () => {
    await reachConfirmation();
    const acting = user();
    await growTo();
    await screen.findByText(/each journal in it holds about/);

    await (await acting).type(screen.getByLabelText('Container'), '/tmp/container');
    await (await acting).type(screen.getByLabelText('Password'), 'a passphrase');
    await (await acting).click(screen.getByRole('button', { name: 'Open' }));
    await screen.findByRole('button', { name: 'Add New Journal Entry' });
    await (await acting).click(screen.getByRole('button', { name: 'Lock' }));

    await screen.findByRole('button', { name: 'Open' });
    await waitFor(() => {
      expect(screen.queryByText(/each journal in it holds about/)).toBeNull();
    });
  });
});

describe('what the panel does not offer', () => {
  it('never claims deleted entries are holding room back', async () => {
    await openJournal(fakeBackend({ usage: { reclaimableBytes: 12 * 1024 * 1024 } }));
    await screen.findByText(/This journal is/);

    expect(screen.queryByRole('button', { name: /Tidy up/ })).toBe(null);
    const text = document.body.textContent ?? '';
    expect(text).not.toMatch(/held by entries you have deleted/);
    expect(text).not.toMatch(/gives it back/);
  });

  it('reports how full the journal is, and stops', async () => {
    await openJournal(fakeBackend({ usage: { reclaimableBytes: 12 * 1024 * 1024 } }));
    const said = await screen.findByText(/This journal is/);
    expect(said.textContent).toMatch(/room for about/);
  });
});
