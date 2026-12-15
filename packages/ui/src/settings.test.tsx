// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { goTo, openSettings } from './test-nav.js';
import type { Transport } from './transport.js';

afterEach(cleanup);

function group(name: string): HTMLElement {
  return screen.getByRole('region', { name });
}

async function openPhotos(backend: FakeBackend) {
  await openSettings(backend, 'Pictures');
  await screen.findByRole('heading', { name: 'Image metadata' });
}

async function openPrivacy(backend: FakeBackend) {
  await openSettings(backend, 'Password & locking');
  await screen.findByRole('heading', { name: 'Auto-lock' });
}

const patches = (backend: FakeBackend) =>
  backend.calls.filter((c) => c.path === '/settings' && c.method === 'PATCH');

describe('a change, said and not jumped from', () => {
  it('stays where it was, lights nothing, and says the change was saved', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    await openSettings(fakeBackend(), 'Look & feel');
    await goTo('Look & feel');
    const rail = screen.getByRole('navigation', { name: 'Settings sections' });
    await userEvent.click(within(rail).getByRole('link', { name: 'Date and time' }));
    await waitFor(() => expect(scrolled).toHaveBeenCalled());
    await waitFor(() => expect(document.getElementById('set-date-time')?.classList.contains('attention')).toBe(true));
    scrolled.mockClear();
    document.getElementById('set-date-time')?.classList.remove('attention');

    await userEvent.click(screen.getByRole('radio', { name: '24-hour' }));
    const toast = await screen.findByText('Settings updated');
    expect(toast.closest('.toast')?.classList.contains('good')).toBe(true);
    expect(toast.closest('.toast')?.textContent).toContain('Time format changed to 24-hour.');
    await new Promise((done) => setTimeout(done, 50));
    expect(scrolled).not.toHaveBeenCalled();
    expect(document.querySelector('.attention')).toBeNull();
  });

  it('says in red when a change was not saved', async () => {
    const backend = fakeBackend();
    const failing: Transport = {
      request: (method, path, body) =>
        method === 'PATCH' && path.endsWith('/settings')
          ? Promise.resolve({ status: 500, body: { error: { code: 'INTERNAL', message: 'no' } } })
          : backend.request(method, path, body),
    };
    await openSettings(failing, 'Look & feel');
    await userEvent.click(screen.getByRole('radio', { name: '24-hour' }));
    const toast = (await screen.findByText('Settings not updated')).closest('.toast')!;
    expect(toast.classList.contains('bad')).toBe(true);
    expect(toast.textContent).toContain('Not changed: time format changed to 24-hour.');
    expect(toast.textContent).toContain('Something went wrong inside Wrenmi Journal. It was put back as it was.');
    expect(toast.textContent).toContain('Error WJ-1001 · INTERNAL · 500');
  });

  it('stacks quick changes at the bottom right, oldest above, each saying its own', async () => {
    await openSettings(fakeBackend(), 'Look & feel');
    await userEvent.click(screen.getByRole('radio', { name: '24-hour' }));
    await userEvent.click(screen.getByRole('radio', { name: '12-hour' }));
    await waitFor(() => expect(document.querySelectorAll('#toast-stack > .toast')).toHaveLength(2));
    const said = [...document.querySelectorAll('#toast-stack > .toast')].map((toast) => toast.textContent);
    expect(said[0]).toContain('Time format changed to 24-hour.');
    expect(said[1]).toContain('Time format changed to 12-hour.');
  });
});

describe('photo metadata and size', () => {
  it('offers the three states, and no fourth', async () => {
    await openPhotos(fakeBackend());
    const metadata = group('Image metadata');
    expect(within(metadata).getAllByRole('radio')).toHaveLength(3);
    expect(within(metadata).getByRole('radio', { name: /^Keep metadata/ })).toBeTruthy();
    expect(within(metadata).getByRole('radio', { name: /^Remove metadata/ })).toBeTruthy();
    expect(within(metadata).getByRole('radio', { name: /^Ask each time/ })).toBeTruthy();
  });

  it('shows the vault\'s own setting rather than a hard-coded default', async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { attachmentMetadataPolicy: 'ask' });
    await openPhotos(backend);
    const metadata = group('Image metadata');
    expect((within(metadata).getByRole('radio', { name: /^Ask each time/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(metadata).getByRole('radio', { name: /^Keep metadata/ }) as HTMLInputElement).checked).toBe(false);
  });

  it('writes the choice immediately, with no Save button to forget', async () => {
    const backend = fakeBackend();
    await openPhotos(backend);
    await userEvent.click(within(group('Image metadata')).getByRole('radio', { name: /^Remove metadata/ }));

    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ attachmentMetadataPolicy: 'remove' });
    expect(screen.queryByRole('button', { name: /^Save/ })).toBe(null);
  });

  it('says the original on the computer is untouched, on the option that removes', async () => {
    await openPhotos(fakeBackend());
    const remove = within(group('Image metadata')).getByRole('radio', { name: /^Remove metadata/ });
    expect(remove.closest('label')?.textContent).toMatch(/original file on your computer is not changed/);
  });

  it('says, behind a disclosure, what metadata holds and which formats no choice reaches', async () => {
    await openPhotos(fakeBackend());
    const metadata = group('Image metadata');
    expect(within(metadata).getByText('What image metadata can contain')).toBeTruthy();
    expect(within(metadata).getByText(/location, device model/)).toBeTruthy();
    expect(within(metadata).getByText(/kept unchanged if Wrenmi Journal cannot safely remove their metadata/)).toBeTruthy();
  });

  it('offers the same three-state shape for size, and no percentages', async () => {
    await openPhotos(fakeBackend());
    const size = group('Size');
    expect(
      within(size).getAllByRole('radio').filter((r) => r.getAttribute('name') === 'image-optimisation'),
    ).toHaveLength(3);
    expect(within(size).getByRole('radio', { name: /^Optimise images/ })).toBeTruthy();
    expect(within(size).getByRole('radio', { name: /^Keep original quality/ })).toBeTruthy();
    expect(within(size).getByRole('radio', { name: /^Balanced/ }).closest('label')?.textContent).toMatch(
      /Up to 2048 px/,
    );
    expect(size.textContent).not.toMatch(/%/);
  });

  it('shows the quality presets only under Optimise images', async () => {
    const backend = fakeBackend();
    await openPhotos(backend);
    expect(within(group('Size')).getByRole('radio', { name: /^Balanced/ })).toBeTruthy();

    await userEvent.click(screen.getByRole('radio', { name: /^Keep original quality/ }));
    await waitFor(() => {
      expect(within(group('Size')).queryByRole('radio', { name: /^Balanced/ })).toBe(null);
    });
  });

  it('changes one field without sending the others back', async () => {
    const backend = fakeBackend();
    await openPhotos(backend);
    await userEvent.click(within(group('Size')).getByRole('radio', { name: /^Maximum saving/ }));

    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ imageOptimisation: { preset: 'maximum' } });
    await waitFor(() => {
      expect((screen.getByRole('radio', { name: /^Optimise images/ }) as HTMLInputElement).checked).toBe(true);
    });
  });

  it('says where the two settings collide, before a photo is added', async () => {
    const backend = fakeBackend();
    await openPhotos(backend);
    const caveat = await screen.findByText(/keeps images at their original size/);
    expect(caveat.textContent).toMatch(/rewrites the file/);

    await userEvent.click(screen.getByRole('radio', { name: /^Remove metadata/ }));
    await waitFor(() => {
      expect(screen.queryByText(/kept at their original size/)).toBe(null);
    });
  });

  it('does not use the word decoy, or any synonym for one', async () => {
    await openPhotos(fakeBackend());
    const text = document.body.textContent ?? '';
    for (const word of ['decoy', 'real vault', 'dummy', 'fake', 'hidden vault']) {
      expect(text.toLowerCase()).not.toContain(word);
    }
  });

  it('puts the setting back if the write fails, rather than claiming it saved', async () => {
    const backend = fakeBackend();
    await openPhotos(backend);
    backend.failNext('PATCH', '/settings');
    await userEvent.click(screen.getByRole('radio', { name: /^Remove metadata/ }));

    expect(await screen.findByText(/did not save/)).toBeTruthy();
    expect((screen.getByRole('radio', { name: /^Keep metadata/ }) as HTMLInputElement).checked).toBe(true);
  });
});

describe('custom image quality', () => {
  it('starts Custom from the preset it replaces, so choosing it changes nothing yet', async () => {
    const backend = fakeBackend();
    await openPhotos(backend);
    const size = group('Size');
    await userEvent.click(within(size).getByRole('radio', { name: /^Custom/ }));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({
      imageOptimisation: { preset: 'custom', quality: 0.82, maxEdge: 2048 },
    });
    expect((await within(size).findByRole('spinbutton', { name: 'Quality (%)' }) as HTMLInputElement).value).toBe('82');
    expect((within(size).getByRole('spinbutton', { name: 'Longest edge (px)' }) as HTMLInputElement).value).toBe('2048');
  });

  it('writes a number when the field is left, not per keystroke', async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { imageOptimisation: { preset: 'custom', quality: 0.82, maxEdge: 2048 } });
    await openPhotos(backend);
    const quality = within(group('Size')).getByRole('spinbutton', { name: 'Quality (%)' });
    const before = patches(backend).length;
    await userEvent.clear(quality);
    await userEvent.type(quality, '55');
    expect(patches(backend)).toHaveLength(before);
    await userEvent.tab();
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ imageOptimisation: { quality: 0.55 } });
  });

  it('refuses a number outside the range on the card, rather than clamping it', async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { imageOptimisation: { preset: 'custom', quality: 0.82, maxEdge: 2048 } });
    await openPhotos(backend);
    const size = group('Size');
    const before = patches(backend).length;
    const quality = within(size).getByRole('spinbutton', { name: 'Quality (%)' });
    await userEvent.clear(quality);
    await userEvent.type(quality, '5{Enter}');
    expect((await within(size).findByRole('alert')).textContent).toMatch(/from 30 to 100/);
    const edge = within(size).getByRole('spinbutton', { name: 'Longest edge (px)' });
    await userEvent.clear(edge);
    await userEvent.type(edge, '50{Enter}');
    expect((await within(size).findByRole('alert')).textContent).toMatch(/from 200 to 20000 pixels/);
    expect(patches(backend)).toHaveLength(before);
  });

  it('keeps the size when the edge is left empty', async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { imageOptimisation: { preset: 'custom', quality: 0.82, maxEdge: 2048 } });
    await openPhotos(backend);
    const edge = within(group('Size')).getByRole('spinbutton', { name: 'Longest edge (px)' });
    await userEvent.clear(edge);
    await userEvent.tab();
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ imageOptimisation: { maxEdge: 0 } });
  });
});

describe('pictures from web pages', () => {
  it('asks by default, and compresses them as hard as the presets go', async () => {
    await openPhotos(fakeBackend());
    const web = group('Web pictures');
    expect((within(web).getByRole('radio', { name: /^Ask each time/ }) as HTMLInputElement).checked).toBe(true);
    expect((within(web).getByRole('radio', { name: /^Maximum saving/ }) as HTMLInputElement).checked).toBe(true);
  });

  it('says before the choice that downloading contacts the site', async () => {
    await openPhotos(fakeBackend());
    expect(group('Web pictures').textContent).toMatch(/Each website sees your internet address and the time/);
  });

  it('changes the download choice and the size independently of the photos', async () => {
    const backend = fakeBackend();
    await openPhotos(backend);
    const web = group('Web pictures');
    await userEvent.click(within(web).getByRole('radio', { name: /^Never download/ }));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ webPictures: { download: 'never' } });
    await userEvent.click(within(web).getByRole('radio', { name: /^Balanced/ }));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({ webPictures: { preset: 'balanced' } });
    expect((within(group('Size')).getByRole('radio', { name: /^Balanced/ }) as HTMLInputElement).checked).toBe(true);
    await userEvent.click(within(web).getByRole('radio', { name: /^Custom/ }));
    expect(backend.bodyOf('PATCH', '/settings')).toEqual({
      webPictures: { preset: 'custom', quality: 0.82, maxEdge: 2048 },
    });
  });
});

describe('saving while you write', () => {
  it('says, whichever way it is set, the moments it still saves', async () => {
    await openSettings(fakeBackend());
    const saving = group('Saving');
    expect(within(saving).getByRole('switch', { name: /^Save automatically/ })).toBeTruthy();
    expect(within(saving).getByText(/Changes are saved when you click Save, leave the entry, close it, or lock/)).toBeTruthy();
  });
});

describe('emptying the trash automatically', () => {
  const trashCard = () => group('Emptying the trash');

  it('is on at thirty days, and says what off means', async () => {
    await openSettings(fakeBackend(), 'Trash');
    const toggle = within(trashCard()).getByRole('switch', { name: /^Empty the trash automatically/ });
    expect((toggle as HTMLInputElement).checked).toBe(true);
    expect((within(trashCard()).getByRole('spinbutton', { name: 'Days in the trash' }) as HTMLInputElement).value).toBe('30');
    expect(within(trashCard()).getByText(/Nothing leaves the trash unless you delete it yourself/)).toBeTruthy();
  });

  it('writes a new number of days once the field is left', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Trash');
    const days = within(trashCard()).getByRole('spinbutton', { name: 'Days in the trash' });
    await userEvent.clear(days);
    await userEvent.type(days, '14');
    expect(patches(backend)).toHaveLength(0);
    await userEvent.tab();
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ trash: { days: 14 } }));
  });

  it('refuses a number out of range and says so, rather than clamping it', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Trash');
    const days = within(trashCard()).getByRole('spinbutton', { name: 'Days in the trash' });
    await userEvent.clear(days);
    await userEvent.type(days, '400');
    await userEvent.tab();
    expect(within(trashCard()).getByText(/Not saved. This has to be between 1 and 365 days/)).toBeTruthy();
    expect(patches(backend)).toHaveLength(0);
  });

  it('switches off, and the number goes with it', async () => {
    const backend = fakeBackend();
    await openSettings(backend, 'Trash');
    await userEvent.click(within(trashCard()).getByRole('switch', { name: /^Empty the trash automatically/ }));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ trash: { autoEmpty: false } }));
    await waitFor(() => expect(within(trashCard()).queryByRole('spinbutton')).toBeNull());
  });
});

describe('auto-lock', () => {
  const lockCard = () => group('Auto-lock');

  it('offers both deadlines, with the defaults in the units a person would use', async () => {
    await openPrivacy(fakeBackend());
    const idle = within(lockCard()).getByRole('spinbutton', { name: /Lock after inactivity/ });
    const blur = within(lockCard()).getByRole('spinbutton', { name: /Lock after switching to another app/ });
    expect((idle as HTMLInputElement).value).toBe('5');
    expect((blur as HTMLInputElement).value).toBe('5');
    expect(within(lockCard()).getAllByRole('combobox')).toHaveLength(2);
  });

  it('writes a change once the field is left, not on every keystroke', async () => {
    const backend = fakeBackend();
    await openPrivacy(backend);
    const idle = within(lockCard()).getByRole('spinbutton', { name: /Lock after inactivity/ });

    await userEvent.clear(idle);
    await userEvent.type(idle, '45');
    expect(patches(backend)).toHaveLength(0);
    await userEvent.tab();
    expect(patches(backend)).toHaveLength(0);
    await userEvent.tab();
    await waitFor(() => expect(patches(backend)).toHaveLength(1));
    expect((await backend.request('GET', '/settings')).body).toMatchObject({
      autoLock: { idleMs: 45 * 60_000 },
    });
  });

  it('refuses a value out of range and says so, rather than clamping it', async () => {
    const backend = fakeBackend();
    await openPrivacy(backend);
    const idle = within(lockCard()).getByRole('spinbutton', { name: /Lock after inactivity/ });

    await userEvent.clear(idle);
    await userEvent.type(idle, '8');
    await userEvent.selectOptions(within(lockCard()).getAllByRole('combobox')[0] as HTMLSelectElement, 'hours');
    await userEvent.tab();

    expect(within(lockCard()).getByText(/Not saved/)).toBeTruthy();
    expect(within(lockCard()).getByText(/4 hours/)).toBeTruthy();
    expect((await backend.request('GET', '/settings')).body).toMatchObject({
      autoLock: { idleMs: 5 * 60_000 },
    });
  });

  it('says which deadline actually applies when the two contradict each other', async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { autoLock: { idleMs: 30_000 } });
    await backend.request('PATCH', '/settings', { autoLock: { blurGraceMs: 120_000 } });
    await openPrivacy(backend);
    expect(within(lockCard()).getByText(/30 seconds applies to both/)).toBeTruthy();
  });
});

describe('after locking', () => {
  const after = () => group('After locking');
  const radio = (name: RegExp) => within(after()).getByRole('radio', { name }) as HTMLInputElement;

  it('offers the three answers, and remembers the journal by default', async () => {
    await openPrivacy(fakeBackend());
    expect(within(after()).getAllByRole('radio')).toHaveLength(3);
    expect(radio(/^Remember this container/).checked).toBe(true);
    expect(radio(/^Remember for a limited time/).checked).toBe(false);
    expect(radio(/^Forget this container immediately/).checked).toBe(false);
    expect(within(after()).queryByRole('spinbutton')).toBeNull();
  });

  it('reads each stored pair as the answer it is', async () => {
    await openPrivacy(fakeBackend({ autoLock: { mode: 'soft', softExpiry: 'hard' } }));
    expect(radio(/^Remember for a limited time/).checked).toBe(true);
    cleanup();
    await openPrivacy(fakeBackend({ autoLock: { mode: 'hard', softExpiry: 'hard' } }));
    expect(radio(/^Forget this container immediately/).checked).toBe(true);
  });

  it('writes both fields for each answer, and asks how long for the limited one', async () => {
    const backend = fakeBackend();
    await openPrivacy(backend);

    await userEvent.click(radio(/^Remember for a limited time/));
    await waitFor(() =>
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ autoLock: { mode: 'soft', softExpiry: 'hard' } }),
    );
    const wait = await within(after()).findByRole('spinbutton', { name: /Forget after/ });
    expect((wait as HTMLInputElement).value).toBe('30');

    await userEvent.click(radio(/^Forget this container immediately/));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ autoLock: { mode: 'hard' } }));

    await userEvent.click(radio(/^Remember this container/));
    await waitFor(() =>
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ autoLock: { mode: 'soft', softExpiry: 'stay' } }),
    );
  });

  it('commits a new forget wait when the field is left', async () => {
    const backend = fakeBackend({ autoLock: { softExpiry: 'hard' } });
    await openPrivacy(backend);
    const wait = within(after()).getByRole('spinbutton', { name: /Forget after/ });
    await userEvent.clear(wait);
    await userEvent.type(wait, '10');
    await userEvent.tab();
    await userEvent.tab();
    await waitFor(() =>
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ autoLock: { softExpiryMs: 600_000 } }),
    );
  });

  it('offers quitting as its own switch, under any answer, and then asks how long', async () => {
    const backend = fakeBackend({ autoLock: { mode: 'hard' } });
    await openPrivacy(backend);
    const quit = within(after()).getByRole('switch', { name: /^Quit Wrenmi Journal while locked/ });
    expect((quit as HTMLInputElement).checked).toBe(false);
    expect(within(after()).queryByRole('spinbutton', { name: /Quit after/ })).toBeNull();

    await userEvent.click(quit);
    await waitFor(() =>
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ autoLock: { quitWhenLocked: true } }),
    );
    const wait = await within(after()).findByRole('spinbutton', { name: /Quit after/ });
    expect((wait as HTMLInputElement).value).toBe('30');
  });

  it('still says, behind a disclosure, what a remembered journal shows', async () => {
    await openPrivacy(fakeBackend());
    expect(within(after()).getByText('What a remembered container shows')).toBeTruthy();
    expect(within(after()).getByText(/lets anyone using this computer see its file name, but not where\s+it is kept or what is inside/)).toBeTruthy();
    expect(within(after()).getByText(/kept only while Wrenmi Journal is running and is never saved/)).toBeTruthy();
  });
});
