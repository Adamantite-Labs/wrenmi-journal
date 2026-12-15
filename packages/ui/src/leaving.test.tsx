// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { LocalData } from './LeaveMachine.js';
import {
  CANNOT_BE_COUNTED,
  ONLY_DURABLE_IF_YOU_STOP,
  fileMeaning,
  whatStays,
} from './leaving.js';
import { hostArtifacts, type HostPlatform } from './host-artifacts.js';
import { dateTime } from './format.js';
import type { HostFacts, LeaveOutcome } from './transport.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const LINUX_PLAN: LeaveOutcome = {
  dataDirectory: 'removed-at-exit',
  done: false,
  inventory: {
    files: [
      { name: 'device', bytes: 36, modified: Date.UTC(2026, 7, 26) },
      { name: 'window.json', bytes: 44, modified: Date.UTC(2026, 7, 26) },
    ],
    recentEntries: 2,
    dataDirectoryBytes: 48 * 1024 * 1024,
  },
};

function host(
  plan: LeaveOutcome = LINUX_PLAN,
  platform: HostPlatform = 'linux',
): { removed: () => number } {
  let removed = 0;
  const facts: HostFacts = {
    platform,
    captureProtection: 'unavailable',
    fileDialogRecorded: true,
    sandboxOff: false,
    version: '1.0.0',
  };
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    host: () => Promise.resolve(facts),
    leave: ({ action }: { action: 'plan' | 'remove' }) => {
      if (action === 'remove') {
        removed += 1;
        return Promise.resolve({ ...plan, done: true });
      }
      return Promise.resolve(plan);
    },
  };
  return { removed: () => removed };
}

describe('the copy this screen is made of', () => {
  it('says the removal is undone by opening the application again', () => {
    expect(ONLY_DURABLE_IF_YOU_STOP).toMatch(/If you open it again, new local app data will be created/);
    expect(ONLY_DURABLE_IF_YOU_STOP).toMatch(/no longer want Wrenmi Journal’s local app data left/);
  });

  it('says nothing about a password-store entry, because none is written', () => {
    host();
    render(<LocalData />);
    return screen.findByText('What Wrenmi Journal cannot remove').then(() => {
      expect(screen.queryByText(/password store/i)).toBeNull();
      expect(screen.queryByText(/secret-tool/i)).toBeNull();
      expect(document.body.textContent).not.toMatch(/keystore|keyring/i);
    });
  });

  it('names what the withdrawal cost, rather than reporting a clean sweep', async () => {
    host();
    render(<LocalData />);
    expect(await screen.findByText(/earlier sessions/i)).toBeTruthy();
    expect(screen.getByText(/only clear the one you have open/i)).toBeTruthy();
  });

  it('shares its artifacts with host-artifacts.ts rather than restating them', () => {
    for (const platform of ['linux', 'darwin', 'win32', 'other'] as const) {
      expect(whatStays(platform)).toEqual(hostArtifacts(platform).items);
    }
  });
});

describe('the inventory', () => {
  it('names what is actually here, with its size', async () => {
    host();
    render(<LocalData />);
    expect(await screen.findByText('Installation identifier')).toBeTruthy();
    expect(screen.getByText('Window size and position')).toBeTruthy();
    expect(screen.getByText(/^36 bytes · Last updated/)).toBeTruthy();
  });

  it('shows the time as well as the date a file was last written', async () => {
    host();
    render(<LocalData />);
    await screen.findByText('Installation identifier');

    const at = Date.UTC(2026, 7, 26);
    expect(document.body.textContent).toContain(`Last updated ${dateTime(at)}`);
    expect(dateTime(at)).toMatch(/:/);
    expect(dateTime(at)).toMatch(/ at /);
  });

  it('describes every file it lists, and lists no registry', () => {
    expect(fileMeaning('device')).toBe('Installation identifier');
    expect(fileMeaning('window.json')).toBe('Window size and position');
    expect(fileMeaning('window.json')).not.toMatch(/opens where you left it/i);
    expect(fileMeaning('portable-disclosed')).toMatch(/removable-media warning/i);

    expect(fileMeaning('registry.enc')).toBe('registry.enc');
    expect(fileMeaning('registry.enc.tmp')).toBe('registry.enc.tmp');
  });

  it('renders an undescribed name as itself, which is visibly unfinished', () => {
    expect(fileMeaning('something-new')).toBe('something-new');
  });

  it('counts the recent-file entries rather than assuming there are some', async () => {
    host();
    render(<LocalData />);
    expect(await screen.findByText('Recent-files entries for this container')).toBeTruthy();
    expect(screen.getByText('2 entries')).toBeTruthy();
  });

  it('says what it cannot count, rather than listing only what it can', async () => {
    host();
    render(<LocalData />);
    for (const line of CANNOT_BE_COUNTED) {
      expect(await screen.findByText(line)).toBeTruthy();
    }
  });

  it('omits the folder size where the folder is not exclusively ours', async () => {
    host({ ...LINUX_PLAN, dataDirectory: 'left-shared', inventory: { ...LINUX_PLAN.inventory, dataDirectoryBytes: null } });
    render(<LocalData />);
    await screen.findByText('Installation identifier');
    expect(screen.queryByText(/Wrenmi Journal’s folder on this computer/)).toBeNull();
  });
});

describe('the screen', () => {
  it('lists what goes and what stays, both on the page', async () => {
    host();
    render(<LocalData />);

    await waitFor(() => {
      for (const item of hostArtifacts('linux').items) {
        expect(screen.getByText(item)).toBeTruthy();
      }
    });
  });

  it('names what it cannot remove where the button is, in a disclosure titled for it', async () => {
    host();
    render(<LocalData />);
    const button = screen.getByRole('button', { name: 'Remove local Wrenmi Journal data…' });
    const card = button.closest('article') as HTMLElement;
    expect(within(card).getByText('What Wrenmi Journal cannot remove')).toBeTruthy();
    expect(within(card).getByText(/can remove data that it created and can access/)).toBeTruthy();
    expect(within(card).getByText('Details for this computer').closest('details')?.open).toBe(false);
    for (const item of ['system and application logs', 'app-launch history', 'backups or snapshots']) {
      expect(within(card).getByText(item)).toBeTruthy();
    }
    await waitFor(() => expect(within(card).getByText(hostArtifacts('linux').items[0]!)).toBeTruthy());
  });

  it('shows what Wrenmi Journal stores locally, open on the card rather than folded away', async () => {
    host();
    render(<LocalData />);
    const card = screen.getByRole('heading', { name: 'What Wrenmi Journal stores locally' }).closest('article')!;
    expect(screen.queryByText('Show what is stored')).toBeNull();
    await waitFor(() => expect(card.textContent).toMatch(/Installation identifier/));
    expect(card.querySelector('details dl.stored')).toBeNull();
  });

  it('puts the recent-files statement and the one removal on one card, the statement first', () => {
    host();
    render(
      <LocalData>
        <p>the recent-files option</p>
      </LocalData>,
    );
    const card = screen.getByRole('heading', { name: 'Clean up this computer' }).closest('article')!;
    expect(within(card).getByText('Nothing here deletes or changes your container or the journals in it.')).toBeTruthy();
    const light = within(card).getByText('the recent-files option');
    const full = within(card).getByRole('region', { name: 'Remove Wrenmi Journal data from this computer' });
    expect(light.compareDocumentPosition(full) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(full).getByRole('heading', { name: 'Remove Wrenmi Journal data from this computer' })).toBeTruthy();
    expect(within(full).getByText(/including its\s+recent-files entry/)).toBeTruthy();
    expect(within(full).getByText('Your container file is not changed or deleted.')).toBeTruthy();
    expect(within(full).getByText(/Wrenmi Journal will close when finished/)).toBeTruthy();
    expect(within(full).getByRole('button', { name: 'Remove local Wrenmi Journal data…' })).toBeTruthy();
  });

  it('offers no command to run, because there is nothing left it cannot do', async () => {
    host();
    render(<LocalData />);
    await screen.findByText('Installation identifier');
    expect(document.querySelectorAll('pre')).toHaveLength(0);
    expect(document.body.textContent).not.toMatch(/secret-tool/);
  });

  it('takes two presses, and removes nothing on the first', async () => {
    const bridge = host();
    render(<LocalData />);

    await userEvent.click(screen.getByRole('button', { name: 'Remove local Wrenmi Journal data…' }));
    expect(bridge.removed()).toBe(0);
    const box = screen.getByRole('dialog', { name: 'Remove Wrenmi Journal data from this computer' });
    expect(within(box).getByText('Remove Wrenmi Journal data from this computer?')).toBeTruthy();
    expect(within(box).getByText('Your container is not deleted or changed.')).toBeTruthy();
    const go = within(box).getByRole('button', { name: 'Remove and close Wrenmi Journal' });
    expect(go.className).toMatch(/danger/);

    await userEvent.click(go);
    await waitFor(() => {
      expect(bridge.removed()).toBe(1);
    });
  });

  it('can be backed out of after the first press', async () => {
    const bridge = host();
    render(<LocalData />);
    await userEvent.click(screen.getByRole('button', { name: 'Remove local Wrenmi Journal data…' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(bridge.removed()).toBe(0);
  });

  it('renders on a host with no bridge, showing the unknown-platform artifacts', async () => {
    render(<LocalData />);
    await waitFor(() => {
      expect(screen.getByText(hostArtifacts('other').items[0]!)).toBeTruthy();
    });
  });
});
