// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { BackUpContainer, EncryptedArchive, ReadableExport } from './Export.js';
import { ExportNotebook } from './ExportNotebook.js';
import { causeOf } from './failure-words.js';
import type { Transport, TransportReply } from './transport.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const user = () => userEvent.setup();

const MINTED = 'ritual sponsor mango velvet tribe olive';

const USED = 12 * 1024 * 1024;

function spyTransport(
  reply: TransportReply = {
    status: 200,
    body: { files: 2, bytes: 2048, encrypted: false, locked: false },
  },
  verdict: 'ok' | 'exists' | 'no-room' | 'unwritable' | 'not-empty' = 'ok',
): {
  readonly transport: Transport;
  readonly sent: { path: string; body: unknown }[];
} {
  const sent: { path: string; body: unknown }[] = [];
  return {
    sent,
    transport: {
      request(_method: string, path: string, body?: unknown): Promise<TransportReply> {
        sent.push({ path, body });
        if (path.endsWith('/lock-passphrase')) {
          return Promise.resolve({ status: 200, body: { passphrase: MINTED } });
        }
        if (path.endsWith('/vault/usage')) {
          return Promise.resolve({ status: 200, body: { usedBytes: USED } });
        }
        if (path.endsWith('/vault/verify')) {
          return Promise.resolve({ status: 200, body: { healthy: true, problems: [], checked: { entries: 1, attachments: 0 } } });
        }
        if (path.endsWith('/vault/destination-check')) {
          const wanted = (body as { containerBytes: number }).containerBytes;
          return Promise.resolve({
            status: 200,
            body: {
              verdict,
              freeBytes: verdict === 'no-room' ? Math.floor(wanted / 2) : verdict === 'ok' ? 40 * 1024 ** 3 : null,
              neededBytes: wanted,
            },
          });
        }
        return Promise.resolve(reply);
      },
    },
  };
}

function withBridge(extra: Record<string, unknown> = {}, path: string | null = '/tmp/somewhere'): void {
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    chooseExportFile: () => Promise.resolve(path),
    chooseExportFolder: () => Promise.resolve(path),
    ...extra,
  };
}

const checksSent = (sent: { path: string; body: unknown }[]): unknown[] =>
  sent.filter((call) => call.path === '/vault/destination-check').map((call) => call.body);

async function choosePlace(label: RegExp = /^Select where to save the ZIP/): Promise<void> {
  await user().click(screen.getByRole('button', { name: label }));
  await screen.findByText('Ready to save');
}

const exportsSent = (sent: { path: string; body: unknown }[]): unknown[] =>
  sent.filter((call) => call.path === '/vault/export').map((call) => call.body);

const exportButton = () =>
  screen.queryByRole('button', { name: /^Export (JSON|Markdown|PDF|OpenDocument|Word|web page|as folder)/ }) as HTMLButtonElement | null;

const offered = (button: HTMLButtonElement | null): boolean => button !== null && !button.disabled;

async function turnLockOff(): Promise<void> {
  await screen.findByDisplayValue(MINTED);
  await user().click(screen.getByRole('switch', { name: /Protect the ZIP/ }));
}

async function exportWith(password: string): Promise<HTMLElement> {
  await user().click(exportButton()!);
  const box = screen.getByRole('dialog', { name: 'Export your data' });
  await user().type(within(box).getByLabelText('Journal password'), password);
  await user().click(within(box).getByRole('button', { name: 'Export' }));
  return box;
}

describe('copying the encrypted journal', () => {
  const backupButton = () => screen.queryByRole('button', { name: 'Save backup' }) as HTMLButtonElement | null;
  const chooseBackupFile = () => Promise.resolve({ path: '/tmp/copies/backup', bytes: 500 * 1024 * 1024 });

  it('checks the chosen place for the whole file before offering to save there', async () => {
    withBridge({ chooseBackupFile });
    const { transport, sent } = spyTransport();
    render(<BackUpContainer transport={transport} />);
    expect(offered(backupButton())).toBe(false);
    expect(screen.getByText('No location selected')).toBeTruthy();

    await user().click(screen.getByRole('button', { name: 'Select backup location…' }));
    expect(await screen.findByText('Ready to save')).toBeTruthy();
    expect(screen.getByText('Backup copy, 500 MB')).toBeTruthy();
    expect(checksSent(sent)).toEqual([{ path: '/tmp/copies/backup', containerBytes: 500 * 1024 * 1024, kind: 'file' }]);
    expect(offered(backupButton())).toBe(true);
    expect(backupButton()!.closest('.destination')!.classList.contains('verified')).toBe(true);
    expect(screen.getByRole('button', { name: 'Select different backup location…' })).toBeTruthy();
  });

  it('will not save over a taken name, or to a disk without room, and says which', async () => {
    withBridge({ chooseBackupFile });
    render(<BackUpContainer transport={spyTransport(undefined, 'exists').transport} />);
    await user().click(screen.getByRole('button', { name: 'Select backup location…' }));
    expect(await screen.findByText('Cannot save here')).toBeTruthy();
    expect(screen.getByText('A file with this name already exists in this location.')).toBeTruthy();
    expect(backupButton()).toBeNull();

    cleanup();
    withBridge({ chooseBackupFile });
    render(<BackUpContainer transport={spyTransport(undefined, 'no-room').transport} />);
    await user().click(screen.getByRole('button', { name: 'Select backup location…' }));
    expect(await screen.findByText(/Not enough free disk space\. This needs about 500 MB, and about 250 MB is free here/)).toBeTruthy();
    expect(offered(backupButton())).toBe(false);
  });

  async function backUpWith(password: string): Promise<HTMLElement> {
    await user().click(screen.getByRole('button', { name: 'Select backup location…' }));
    await screen.findByText('Ready to save');
    await user().click(backupButton()!);
    const box = screen.getByRole('dialog', { name: 'Save backup' });
    await user().type(within(box).getByLabelText('Journal password'), password);
    await user().click(within(box).getByRole('button', { name: 'Save backup' }));
    return box;
  }

  it('asks for the password before anything is copied, and hands it to the desktop with the place', async () => {
    let finish: (outcome: string) => void = () => undefined;
    const copyContainer = vi.fn(() => new Promise<string>((resolve) => (finish = resolve)));
    const onSaved = vi.fn();
    let told: (progress: { phase: string; percent: number }) => void = () => undefined;
    const onBackupProgress = (listener: typeof told) => {
      told = listener;
      return () => undefined;
    };
    withBridge({ chooseBackupFile, copyContainer, onBackupProgress });
    render(<BackUpContainer transport={spyTransport().transport} onSaved={onSaved} />);
    await user().click(screen.getByRole('button', { name: 'Select backup location…' }));
    await screen.findByText('Ready to save');
    await user().click(backupButton()!);
    expect(copyContainer).not.toHaveBeenCalled();
    const box = screen.getByRole('dialog', { name: 'Save backup' });
    await user().type(within(box).getByLabelText('Journal password'), 'a password');
    await user().click(within(box).getByRole('button', { name: 'Save backup' }));
    expect(copyContainer).toHaveBeenCalledWith('/tmp/copies/backup', 'a password');
    const working = await screen.findByRole('alertdialog', { name: 'Saving your backup' });
    act(() => told({ phase: 'copying', percent: 42 }));
    expect(working.textContent).toContain('Copying the container: 42%');
    expect(working.textContent).not.toContain('changes');
    expect(within(working).getByRole('progressbar').getAttribute('aria-valuetext')).toBe('Copying, 42%');
    act(() => told({ phase: 'checking', percent: 80 }));
    expect(working.textContent).toContain('Checking the copy: 80%');
    expect(within(working).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('90');
    finish('saved');
    const toast = (await screen.findByText('Backup saved')).closest('.toast') as HTMLElement;
    expect(toast.className).toContain('good');
    expect(toast.textContent).toContain('Saved as “backup” and checked. It opens with the passwords your journals have now.');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.queryByRole('dialog', { name: 'Save backup' })).toBeNull();
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it('says when the copy could not be completed, and that nothing was kept', async () => {
    withBridge({ chooseBackupFile, copyContainer: () => Promise.resolve('failed') });
    render(<BackUpContainer transport={spyTransport().transport} />);
    await backUpWith('a password');
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not be completed\. Nothing was kept at “backup”/);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps the modal open on a wrong password, and copies nothing', async () => {
    withBridge({ chooseBackupFile, copyContainer: () => Promise.resolve('wrong-password') });
    render(<BackUpContainer transport={spyTransport().transport} />);
    const box = await backUpWith('wrong');
    expect((await within(box).findByRole('alert')).textContent).toMatch(/did not open this journal/);
    expect(screen.getByRole('dialog', { name: 'Save backup' })).toBeTruthy();
    const field = within(box).getByLabelText('Journal password');
    expect(field.getAttribute('aria-invalid')).toBe('true');
  });

  it('says so when the copy was refused, and when this build cannot copy at all', async () => {
    withBridge({ chooseBackupFile, copyContainer: () => Promise.resolve('refused') });
    render(<BackUpContainer transport={spyTransport().transport} />);
    await backUpWith('a password');
    expect((await screen.findByRole('alert')).textContent).toMatch(/could not be saved there/);
    expect(screen.queryByRole('dialog')).toBeNull();

    cleanup();
    withBridge();
    render(<BackUpContainer transport={spyTransport().transport} />);
    expect((await screen.findByRole('alert')).textContent).toMatch(/cannot save a backup/);
  });
});

describe('a transfer file — the encrypted archive', () => {

  const transferButton = () => screen.queryByRole('button', { name: 'Create transfer file' }) as HTMLButtonElement | null;

  it('chooses and checks the place on the card, before any password is asked for', async () => {
    withBridge();
    const { transport, sent } = spyTransport();
    render(<EncryptedArchive transport={transport} />);
    expect(offered(transferButton())).toBe(false);
    expect(screen.queryByLabelText('Journal password')).toBeNull();
    await user().click(screen.getByRole('button', { name: 'Select where to save the transfer file…' }));
    expect(await screen.findByText('Ready to save')).toBeTruthy();
    expect(screen.getByText('Encrypted transfer file, about 12.0 MB')).toBeTruthy();
    expect(checksSent(sent)).toEqual([{ path: '/tmp/somewhere', containerBytes: USED, kind: 'file' }]);
    expect(offered(transferButton())).toBe(true);
  });

  it('will not create the file over a taken name', async () => {
    withBridge();
    render(<EncryptedArchive transport={spyTransport(undefined, 'exists').transport} />);
    await user().click(screen.getByRole('button', { name: 'Select where to save the transfer file…' }));
    expect(await screen.findByText('A file with this name already exists in this location.')).toBeTruthy();
    expect(offered(transferButton())).toBe(false);
  });

  it('asks for the password in a bare modal, and nothing else', async () => {
    withBridge();
    render(<EncryptedArchive transport={spyTransport().transport} />);
    expect(screen.queryByRole('dialog')).toBeNull();
    await user().click(screen.getByRole('button', { name: 'Select where to save the transfer file…' }));
    await screen.findByText('Ready to save');
    await user().click(transferButton()!);
    const box = screen.getByRole('dialog', { name: 'Create transfer file' });
    expect(within(box).getByText('Confirm to continue creating your transfer file.')).toBeTruthy();
    expect(within(box).queryByText(/Changing the/)).toBeNull();
    expect(within(box).queryByText(/What the file reveals|can be identified/)).toBeNull();
    expect(within(box).queryByRole('button', { name: /Select/ })).toBeNull();
    expect(within(box).getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Show password',
      'Cancel',
      'Create file',
    ]);
  });

  it('sends an archive request to the place chosen, as JSON so it can be imported again', async () => {
    const chooseExportFile = vi.fn(() => Promise.resolve('/tmp/transfer'));
    withBridge({ chooseExportFile });
    const { transport, sent } = spyTransport();
    render(<EncryptedArchive transport={transport} />);
    await user().click(screen.getByRole('button', { name: 'Select where to save the transfer file…' }));
    await screen.findByText('Ready to save');
    await user().click(transferButton()!);
    const box = screen.getByRole('dialog', { name: 'Create transfer file' });
    const go = within(box).getByRole('button', { name: 'Create file' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user().type(within(box).getByLabelText('Journal password'), 'a password');
    await user().click(go);

    await vi.waitFor(() => expect(exportsSent(sent)).toHaveLength(1));
    expect(chooseExportFile).toHaveBeenCalledTimes(1);
    expect(exportsSent(sent)[0]).toMatchObject({
      destination: '/tmp/transfer',
      encrypted: true,
      format: 'json',
      password: 'a password',
    });
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps the modal open on a refusal, with one sentence and an empty field', async () => {
    withBridge();
    const { transport } = spyTransport({
      status: 401,
      body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } },
    });
    render(<EncryptedArchive transport={transport} />);
    await user().click(screen.getByRole('button', { name: 'Select where to save the transfer file…' }));
    await screen.findByText('Ready to save');
    await user().click(transferButton()!);
    const box = screen.getByRole('dialog', { name: 'Create transfer file' });
    await user().type(within(box).getByLabelText('Journal password'), 'wrong');
    await user().click(within(box).getByRole('button', { name: 'Create file' }));
    expect((await within(box).findByRole('alert')).textContent).toMatch(/did not open this journal/);
    expect((within(box).getByLabelText('Journal password') as HTMLInputElement).value).toBe('');
  });

  it('says a cause the file could not be written for, which comes only after the right password', async () => {
    withBridge();
    const { transport } = spyTransport({ status: 507, body: { error: { code: 'DISK_FULL', message: 'the disk is full' } } });
    render(<EncryptedArchive transport={transport} />);
    await user().click(screen.getByRole('button', { name: 'Select where to save the transfer file…' }));
    await screen.findByText('Ready to save');
    await user().click(transferButton()!);
    const box = screen.getByRole('dialog', { name: 'Create transfer file' });
    await user().type(within(box).getByLabelText('Journal password'), 'right');
    await user().click(within(box).getByRole('button', { name: 'Create file' }));
    const said = (await within(box).findByRole('alert')).textContent ?? '';
    expect(said).toContain(causeOf('DISK_FULL')!);
    expect(said).not.toMatch(/did not open/);
  });

  it('closes on Cancel or Escape, and sends nothing', async () => {
    withBridge();
    const { transport, sent } = spyTransport();
    render(<EncryptedArchive transport={transport} />);
    await user().click(screen.getByRole('button', { name: 'Select where to save the transfer file…' }));
    await screen.findByText('Ready to save');
    await user().click(transferButton()!);
    await user().click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await user().click(transferButton()!);
    await user().keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(exportsSent(sent)).toHaveLength(0);
  });
});

describe('a readable export', () => {
  it('starts with the ZIP protected, a passphrase already minted', async () => {
    const { transport, sent } = spyTransport();
    render(<ReadableExport transport={transport} />);
    expect((screen.getByRole('switch', { name: /Protect the ZIP/ }) as HTMLInputElement).checked).toBe(true);
    expect(await screen.findByDisplayValue(MINTED)).toBeTruthy();
    expect(sent.filter((call) => call.path === '/vault/export/lock-passphrase')).toHaveLength(1);
  });

  it('warns inside the choice when the export is unprotected, and only then', async () => {
    render(<ReadableExport transport={spyTransport().transport} />);
    await screen.findByDisplayValue(MINTED);
    expect(screen.queryByText('Without a passphrase')).toBeNull();
    expect(screen.getByText('The names of the files inside stay readable. Only their contents are locked.')).toBeTruthy();

    await turnLockOff();
    const zipCard = screen.getByRole('radio', { name: /^ZIP file/ }).closest('.choice-card')!;
    const warning = within(zipCard as HTMLElement).getByRole('note');
    expect(warning.textContent).toMatch(/Without a passphrase/);
    expect(warning.textContent).toMatch(/Anyone who has access to this ZIP can open and read its contents/);
    expect(warning.textContent).toMatch(/you can turn on passphrase protection/);
    expect(warning.className).toMatch(/callout-warn/);

    await user().click(screen.getByRole('radio', { name: /^Folder/ }));
    const folderCard = screen.getByRole('radio', { name: /^Folder/ }).closest('.choice-card')!;
    const note = within(folderCard as HTMLElement).getByRole('note');
    expect(note.textContent).toMatch(/Files in this folder are not locked/);
    expect(note.textContent).toMatch(/anyone who can access this folder may be able to\s+open them/);
    expect(note.textContent).toMatch(/choose ZIP with a passphrase/);
    expect(note.className).toMatch(/callout-warn/);
    expect(screen.queryByText('Without a passphrase')).toBeNull();

    await user().click(screen.getByRole('radio', { name: /^ZIP file/ }));
    expect((screen.getByRole('switch', { name: /Protect the ZIP/ }) as HTMLInputElement).checked).toBe(true);
    expect(await screen.findByDisplayValue(MINTED)).toBeTruthy();
    expect(screen.queryByText('Without a passphrase')).toBeNull();
  });

  it('asks for the password only after the place, in a modal that asks for nothing else', async () => {
    withBridge();
    const { transport, sent } = spyTransport();
    render(<ReadableExport transport={transport} />);
    await turnLockOff();
    expect(screen.queryByLabelText('Journal password')).toBeNull();
    expect(offered(exportButton())).toBe(false);
    await choosePlace();
    expect(offered(exportButton())).toBe(true);

    await user().click(exportButton()!);
    const box = screen.getByRole('dialog', { name: 'Export your data' });
    expect(within(box).queryByText(/will not be protected/)).toBeNull();
    const go = within(box).getByRole('button', { name: 'Export' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await user().type(within(box).getByLabelText('Journal password'), 'a password');
    await user().click(go);

    await vi.waitFor(() => expect(exportsSent(sent)).toHaveLength(1));
    expect(exportsSent(sent)[0]).toMatchObject({
      destination: '/tmp/somewhere',
      encrypted: false,
      acknowledgedPlaintext: true,
      packaging: 'zip',
      format: 'json',
    });
    expect((exportsSent(sent)[0] as { zipPassphrase?: string }).zipPassphrase).toBeUndefined();
  });

  it('offers JSON, chosen, then Markdown, and a ZIP or a folder, with a line each', () => {
    render(<ReadableExport transport={spyTransport().transport} />);
    const formats = screen.getAllByRole('radio', { name: /^(JSON|Markdown)/ }) as HTMLInputElement[];
    expect(formats.map((r) => r.checked)).toEqual([true, false]);
    expect(screen.getByRole('radio', { name: /^JSON\s*Structured data for other apps\. Can be imported back/ })).toBe(formats[0]);
    expect(screen.getByRole('radio', { name: /^Markdown\s*Plain text, one file per entry\. Can be imported back, without bookmarks/ })).toBe(formats[1]);
    expect(screen.getByRole('radio', { name: /^ZIP file\s*Saves everything together in one file/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /^Folder\s*Saves the exported files directly/ })).toBeTruthy();
  });

  it('asks for a directory when a folder is chosen', async () => {
    const chooseExportFolder = vi.fn(() => Promise.resolve('/tmp/folder'));
    withBridge({ chooseExportFolder });
    const { transport, sent } = spyTransport();
    render(<ReadableExport transport={transport} />);
    await user().click(screen.getByRole('radio', { name: /^Folder/ }));
    await choosePlace(/^Select export folder/);
    await exportWith('a password');

    await vi.waitFor(() => expect(exportsSent(sent)).toHaveLength(1));
    expect(chooseExportFolder).toHaveBeenCalled();
    expect(exportsSent(sent)[0]).toMatchObject({ packaging: 'folder', destination: '/tmp/folder' });
  });

  describe('the place it goes, checked first', () => {
    it('checks a ZIP as one file, at about the journal\'s own size', async () => {
      withBridge();
      const { transport, sent } = spyTransport();
      render(<ReadableExport transport={transport} />);
      await choosePlace();
      expect(checksSent(sent)).toEqual([{ path: '/tmp/somewhere', containerBytes: USED, kind: 'file' }]);
      expect(screen.getByText('Protected ZIP file, about 12.0 MB')).toBeTruthy();
      expect(screen.getByText(/^Name available · 40 GB free on this disk$/)).toBeTruthy();
    });

    it('will not export over a taken name', async () => {
      withBridge();
      render(<ReadableExport transport={spyTransport(undefined, 'exists').transport} />);
      await user().click(screen.getByRole('button', { name: /^Select where to save the ZIP/ }));
      expect(await screen.findByText('A file with this name already exists in this location.')).toBeTruthy();
      expect(offered(exportButton())).toBe(false);
    });

    it('checks a folder as a folder, and will not export into one that has files in it', async () => {
      withBridge({}, '/tmp/folder');
      const { transport, sent } = spyTransport(undefined, 'not-empty');
      render(<ReadableExport transport={transport} />);
      await user().click(screen.getByRole('radio', { name: /^Folder/ }));
      await user().click(screen.getByRole('button', { name: /^Select export folder/ }));
      expect(await screen.findByText(/This folder is not empty/)).toBeTruthy();
      expect(checksSent(sent)).toEqual([{ path: '/tmp/folder', containerBytes: USED, kind: 'folder' }]);
      expect(offered(exportButton())).toBe(false);
    });

    it('forgets the place when the packaging changes, since a file is not a folder', async () => {
      withBridge();
      render(<ReadableExport transport={spyTransport().transport} />);
      await choosePlace();
      await user().click(screen.getByRole('radio', { name: /^Folder/ }));
      expect(screen.getByText('No location selected')).toBeTruthy();
      expect(screen.getByRole('button', { name: 'Select export folder…' })).toBeTruthy();
    });
  });

  describe('encrypting the ZIP', () => {
    it('is not offered for a folder, which has nothing to lock', async () => {
      render(<ReadableExport transport={spyTransport().transport} />);
      expect(screen.getByRole('switch', { name: /Protect the ZIP with a passphrase/ })).toBeTruthy();
      await user().click(screen.getByRole('radio', { name: /^Folder/ }));
      expect(screen.queryByRole('switch', { name: /Protect the ZIP/ })).toBeNull();
    });

    it('mints the passphrase on the server and shows it in the Passphrase field', async () => {
      const { transport, sent } = spyTransport();
      render(<ReadableExport transport={transport} />);
      const shown = (await screen.findByDisplayValue(MINTED)) as HTMLInputElement;
      expect(shown.readOnly).toBe(true);
      expect(sent.some((call) => call.path === '/vault/export/lock-passphrase')).toBe(true);
      expect(screen.getByText(/does not save it and cannot recover\s+it/)).toBeTruthy();
    });

    it('makes a new passphrase on request, and the old confirmation no longer counts', async () => {
      const { transport, sent } = spyTransport();
      render(<ReadableExport transport={transport} />);
      await screen.findByDisplayValue(MINTED);
      await user().type(screen.getByLabelText('Confirm passphrase'), MINTED);

      await user().click(screen.getByRole('button', { name: 'Generate new passphrase' }));
      await screen.findByDisplayValue(MINTED);
      expect(sent.filter((call) => call.path === '/vault/export/lock-passphrase')).toHaveLength(2);
      expect((screen.getByLabelText('Confirm passphrase') as HTMLInputElement).value).toBe('');
    });

    it('refuses to run until the passphrase is confirmed, then sends it', async () => {
      withBridge();
      const { transport, sent } = spyTransport();
      render(<ReadableExport transport={transport} />);
      await screen.findByDisplayValue(MINTED);
      expect(exportButton()).toBeNull();
      await choosePlace();

      expect(screen.getByText('Confirm the passphrase above to export.')).toBeTruthy();
      await user().click(exportButton()!);
      expect(screen.queryByRole('dialog')).toBeNull();
      const confirm = screen.getByLabelText('Confirm passphrase') as HTMLInputElement;
      expect(document.activeElement).toBe(confirm);
      expect(confirm.getAttribute('aria-invalid')).toBe('true');
      expect(confirm.className).toMatch(/nudge-flash/);
      expect(screen.getByRole('alert').textContent).toBe('Type the passphrase again to continue.');

      await user().type(confirm, 'ritual sponsor mango');
      expect(screen.getByRole('alert').textContent).toMatch(/not the same passphrase yet/);
      await user().click(exportButton()!);
      expect(screen.queryByRole('dialog')).toBeNull();

      await user().type(confirm, ' velvet tribe olive');
      expect(confirm.getAttribute('aria-invalid')).toBe('false');
      expect(screen.queryByRole('alert')).toBeNull();
      expect(screen.queryByText('Confirm the passphrase above to export.')).toBeNull();

      await exportWith('a password');
      await vi.waitFor(() => expect(exportsSent(sent)).toHaveLength(1));
      expect(exportsSent(sent)[0]).toMatchObject({ zipPassphrase: MINTED });
    });

    it('can be turned off, and then sends no lock', async () => {
      withBridge();
      const { transport, sent } = spyTransport();
      render(<ReadableExport transport={transport} />);
      await turnLockOff();
      await choosePlace();
      await exportWith('a password');

      await vi.waitFor(() => expect(exportsSent(sent)).toHaveLength(1));
      expect((exportsSent(sent)[0] as { zipPassphrase?: string }).zipPassphrase).toBeUndefined();
    });
  });

  it('gives one refusal, whatever the reason', async () => {
    withBridge();
    const { transport } = spyTransport({
      status: 401,
      body: { error: { code: 'INVALID_CREDENTIALS', message: 'did not open' } },
    });
    render(<ReadableExport transport={transport} />);
    await turnLockOff();
    await choosePlace();
    const box = await exportWith('wrong');
    const said = await within(box).findByRole('alert');
    expect(said.textContent).toMatch(/did not open this journal, or the file could not be written/);
    expect(said.textContent).not.toMatch(/another|different journal|slot/i);
  });

  it('sends nothing, and offers nothing to press, if the user cancels the dialog', async () => {
    withBridge({}, null);
    const { transport, sent } = spyTransport();
    render(<ReadableExport transport={transport} />);
    await user().click(screen.getByRole('button', { name: /^Select where to save the ZIP/ }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(screen.getByText('No location selected')).toBeTruthy();
    expect(offered(exportButton())).toBe(false);
    expect(checksSent(sent)).toHaveLength(0);
    expect(exportsSent(sent)).toHaveLength(0);
  });
});

describe('places', () => {
  it('offers no way to leave them out: an export is the journal as it is', async () => {
    withBridge({ exportDocuments: vi.fn() });
    const { transport, sent } = spyTransport();
    render(<ReadableExport transport={transport} />);
    expect(screen.queryByRole('checkbox', { name: /^Leave out/ })).toBeNull();
    await turnLockOff();
    await choosePlace();
    await exportWith('a password');
    await vi.waitFor(() => expect(exportsSent(sent)).toHaveLength(1));
    expect(exportsSent(sent)[0]).not.toHaveProperty('leaveOutPlaces');
  });
});

describe('the whole journal as documents', () => {
  it('offers PDF, OpenDocument, Word and web pages only where the host can draw them', () => {
    withBridge();
    render(<ReadableExport transport={spyTransport().transport} />);
    expect(screen.queryByRole('radio', { name: /^PDF/ })).toBeNull();
    cleanup();
    withBridge({ exportDocuments: vi.fn() });
    render(<ReadableExport transport={spyTransport().transport} />);
    for (const name of [/^JSON/, /^Markdown/, /^PDF/, /^ODT/, /^DOCX/, /^HTML/]) {
      expect(screen.getByRole('radio', { name })).toBeTruthy();
    }
  });

  it('hands the host the password, the place, the format and the ZIP’s passphrase, and reports what it wrote', async () => {
    const exportDocuments = vi.fn(() => Promise.resolve({ outcome: 'written', files: 3, bytes: 4096, locked: true }));
    withBridge({ exportDocuments });
    const { transport, sent } = spyTransport();
    render(<ReadableExport transport={transport} />);
    await user().click(screen.getByRole('radio', { name: /^DOCX/ }));
    await screen.findByDisplayValue(MINTED);
    await user().type(screen.getByLabelText('Confirm passphrase'), MINTED);
    await choosePlace();
    expect(screen.getByRole('button', { name: 'Export Word in locked ZIP' })).toBeTruthy();
    await exportWith('a password');

    await vi.waitFor(() => expect(exportDocuments).toHaveBeenCalledTimes(1));
    expect(exportDocuments).toHaveBeenCalledWith({
      password: 'a password',
      destination: '/tmp/somewhere',
      format: 'docx',
      packaging: 'zip',
      zipPassphrase: MINTED,
    });
    expect(exportsSent(sent)).toHaveLength(0);
    expect((await screen.findByRole('status')).textContent).toMatch(/Written: 3 files.*locked with your passphrase/);
  });

  it('counts the entries in a modal while the host draws them, and takes it away when done', async () => {
    let tell: ((progress: unknown) => void) | undefined;
    let finish: ((reply: unknown) => void) | undefined;
    const exportDocuments = vi.fn(() => new Promise((resolve) => (finish = resolve)));
    withBridge({
      exportDocuments,
      onExportProgress: (listener: (progress: unknown) => void) => {
        tell = listener;
        return () => (tell = undefined);
      },
    });
    render(<ReadableExport transport={spyTransport().transport} />);
    await user().click(screen.getByRole('radio', { name: /^PDF/ }));
    await turnLockOff();
    await choosePlace();
    await exportWith('a password');

    const modal = await screen.findByRole('alertdialog', { name: 'Exporting your data' });
    expect(modal.textContent).toContain('Checking your password');
    act(() => tell?.({ phase: 'drawing', done: 120, total: 486 }));
    expect(modal.textContent).toContain('Making each PDF… 120 of 486 entries');
    expect(within(modal).getByRole('progressbar').getAttribute('aria-valuenow')).toBe('120');
    act(() => tell?.({ phase: 'writing' }));
    expect(modal.textContent).toContain('Writing the ZIP file.');
    await act(async () => finish?.({ outcome: 'written', files: 486, bytes: 4096, locked: false }));
    expect(screen.queryByRole('alertdialog', { name: 'Exporting your data' })).toBeNull();
    expect(tell).toBeUndefined();
  });

  it('asks for the password again when the host says it did not open the journal', async () => {
    withBridge({ exportDocuments: vi.fn(() => Promise.resolve({ outcome: 'refused' })) });
    render(<ReadableExport transport={spyTransport().transport} />);
    await user().click(screen.getByRole('radio', { name: /^PDF/ }));
    await turnLockOff();
    await choosePlace();
    await exportWith('wrong');
    expect(await screen.findByText(/That password did not open this/)).toBeTruthy();
  });
});

describe('one notebook out', () => {
  const KITCHEN = { docId: 'a'.repeat(32), title: 'Kitchen renovation' };

  it('sends the transfer file for the notebook alone, and says how many links outside it became words', async () => {
    withBridge({ chooseExportFile: () => Promise.resolve('/tmp/kitchen') });
    const { transport, sent } = spyTransport({ status: 200, body: { files: 3, bytes: 4096, encrypted: true, locked: false, linksOut: 2 } });
    render(<ExportNotebook notebook={KITCHEN} transport={transport} onClose={() => undefined} />);
    const dialog = screen.getByRole('dialog', { name: 'Export Kitchen renovation' });
    await user().click(within(dialog).getByRole('button', { name: 'Select where to save the transfer file…' }));
    await screen.findByText('Ready to save');
    await user().click(within(dialog).getByRole('button', { name: 'Create transfer file' }));
    const box = screen.getByRole('dialog', { name: 'Create transfer file' });
    await user().type(within(box).getByLabelText('Journal password'), 'a password');
    await user().click(within(box).getByRole('button', { name: 'Create file' }));
    await vi.waitFor(() => expect(exportsSent(sent)).toHaveLength(1));
    expect(exportsSent(sent)[0]).toMatchObject({ encrypted: true, format: 'json', notebookId: KITCHEN.docId });
    expect((await screen.findByRole('status')).textContent).toMatch(/2 links to entries outside the notebook are written as words\./);
    expect(checksSent(sent).every((c) => (c as { containerBytes: number }).containerBytes === 1)).toBe(true);
  });

  it('offers JSON and Markdown for a notebook, not the documents, which are made one entry at a time', () => {
    withBridge({ exportDocuments: vi.fn() });
    render(<ReadableExport transport={spyTransport().transport} notebook={KITCHEN} />);
    expect(screen.getByRole('radio', { name: /^JSON/ })).toBeTruthy();
    expect(screen.getByRole('radio', { name: /^Markdown/ })).toBeTruthy();
    for (const name of [/^PDF/, /^OpenDocument/, /^Word/, /^Web page/]) expect(screen.queryByRole('radio', { name })).toBeNull();
  });

  it('closes on Close or Escape', async () => {
    const closed = vi.fn();
    render(<ExportNotebook notebook={KITCHEN} transport={spyTransport().transport} onClose={closed} />);
    await user().keyboard('{Escape}');
    await user().click(screen.getByRole('button', { name: 'Close' }));
    expect(closed).toHaveBeenCalledTimes(2);
  });
});
