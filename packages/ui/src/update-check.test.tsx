// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { AppFoot } from './shell.js';
import type { UpdateReply } from './transport.js';
import { UpdateCheck } from './UpdateCheck.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

const PAGE = 'https://github.com/someone/journal/releases/latest';

function answering(reply: UpdateReply) {
  const checkForUpdates = vi.fn(() => Promise.resolve(reply));
  (globalThis as { wrenmi?: unknown }).wrenmi = { checkForUpdates };
  render(<UpdateCheck />);
  return { checkForUpdates, user: userEvent.setup() };
}
const press = () => screen.getByRole('button', { name: 'Check for updates' });

describe('check for updates', () => {
  it('asks nothing until pressed', async () => {
    const { checkForUpdates, user } = answering({ outcome: 'latest', current: '1.0.0' });
    expect(checkForUpdates).not.toHaveBeenCalled();
    await user.click(press());
    expect(await screen.findByText('You have the latest version.')).toBeTruthy();
    expect(checkForUpdates).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: 'Open download page' })).toBeNull();
  });

  it('names both versions and opens the page only when asked', async () => {
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    const { user } = answering({ outcome: 'newer', current: '0.9.9', latest: '1.0.0', page: PAGE });
    await user.click(press());
    expect(await screen.findByText('Version 1.0.0 is available. You have 0.9.9.')).toBeTruthy();
    expect(opened).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Open download page' }));
    expect(opened).toHaveBeenCalledWith(PAGE, '_blank', 'noopener,noreferrer');
  });

  it('says it could not check, with the page when there is one', async () => {
    const { user } = answering({ outcome: 'failed', current: '1.0.0', page: PAGE });
    await user.click(press());
    expect(await screen.findByText('Could not check.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy link' })).toBeTruthy();
  });

  it('is not offered where there is no desktop to ask', () => {
    render(<UpdateCheck />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it("shows the build's own version at the foot", async () => {
    (globalThis as { wrenmi?: unknown }).wrenmi = { host: () => Promise.resolve({ version: '1.2.3' }) };
    render(<AppFoot />);
    expect(await screen.findByText(/v1\.2\.3$/)).toBeTruthy();
  });
});
