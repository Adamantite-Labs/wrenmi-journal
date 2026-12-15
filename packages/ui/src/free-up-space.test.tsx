// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { StoredAttachment } from '@wrenmi/api-contract';

vi.mock('./optimise.js', async (actual) => ({
  ...(await actual<typeof import('./optimise.js')>()),
  optimiseImage: vi.fn(async (file: Blob) => ({
    bytes: new Uint8Array(Math.floor(file.size * 0.5)),
    mediaType: 'image/jpeg',
    width: 10,
    height: 10,
  })),
}));

import { fakeBackend } from './fake-backend.js';
import {
  DEFAULT_CHOICES,
  compactSaving,
  estimateFreeUp,
  freeUpSteps,
  fullnessAfter,
  planFreeUp,
  roughly,
  startingChoices,
} from './FreeUpSpace.js';
import { openSettings } from './test-nav.js';

beforeEach(() => {
  globalThis.ResizeObserver ??= class {
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
  } as unknown as typeof ResizeObserver;
});
afterEach(cleanup);

function file(id: string, mediaType: string, extra: Partial<StoredAttachment> = {}): readonly [string, StoredAttachment] {
  return [
    id,
    {
      blobId: id,
      mediaType,
      byteLength: 2_000_000,
      createdAt: 1_756_000_000_000,
      storedAs: 'as-supplied',
      metadata: 'clean',
      name: null,
      references: 1,
      ...extra,
    },
  ];
}

const CLEAN = 'a'.repeat(32);
const DETAILED = 'b'.repeat(32);
const UNMEASURED = 'c'.repeat(32);
const SMALLEST = 'd'.repeat(32);
const WAV = 'e'.repeat(32);
const OPUS = 'f'.repeat(32);
const PDF = '9'.repeat(32);

const HELD = [
  file(CLEAN, 'image/jpeg'),
  file(DETAILED, 'image/jpeg', { metadata: 'present' }),
  file(UNMEASURED, 'image/png', { metadata: 'unknown' }),
  file(SMALLEST, 'image/webp', { storedAs: 'maximum' }),
  file(WAV, 'audio/wav'),
  file(OPUS, 'audio/ogg'),
  file(PDF, 'application/pdf'),
];
const all = HELD.map(([, a]) => a);
const ids = (files: readonly StoredAttachment[]) => files.map((a) => a.blobId);

describe('what a choice acts on', () => {
  it('includes every picture, details or not, and counts those whose details it will remove', () => {
    const plan = planFreeUp(all, DEFAULT_CHOICES);
    expect(ids(plan.images)).toEqual([CLEAN, DETAILED, UNMEASURED]);
    expect(plan.withDetails).toBe(2);
    expect(plan.alreadySmall).toBe(1);
  });

  it('leaves a picture already at the preset or past it', () => {
    const plan = planFreeUp(all, { ...DEFAULT_CHOICES, images: 'maximum' });
    expect(ids(plan.images)).toEqual([CLEAN, DETAILED, UNMEASURED]);
    expect(plan.alreadySmall).toBe(1);
  });

  it('offers recordings music quality only, never one already Opus, and never a PDF', () => {
    expect(planFreeUp(all, DEFAULT_CHOICES).audio).toEqual([]);
    const plan = planFreeUp(all, { ...DEFAULT_CHOICES, audio: 'music' });
    expect(ids(plan.audio)).toEqual([WAV]);
    expect([...ids(plan.images), ...ids(plan.audio)]).not.toContain(PDF);
  });

  it('touches no picture when pictures are left', () => {
    const plan = planFreeUp(all, { ...DEFAULT_CHOICES, images: 'leave' });
    expect(plan.images).toEqual([]);
    expect(plan.withDetails).toBe(0);
  });
});

async function openFreeUp(backend = fakeBackend({ storage: [...HELD] })) {
  const user = userEvent.setup();
  await openSettings(backend, 'Storage');
  const space = await screen.findByRole('region', { name: 'Space used' });
  const button = (await within(space).findByRole('button', { name: 'Free up space…' })) as HTMLButtonElement;
  await waitFor(() => expect(button.disabled).toBe(false));
  await user.click(button);
  const dialog = await screen.findByRole('dialog', { name: 'Free up space' });
  await within(dialog).findByRole('list', { name: 'Steps' });
  return { user, dialog, backend };
}

const stepNames = (dialog: HTMLElement) =>
  within(within(dialog).getByRole('list', { name: 'Steps' }))
    .getAllByRole('button')
    .map((b) => b.textContent?.replace(/^\d+/, ''));

async function toReview(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  while (within(dialog).queryByRole('region', { name: 'What will change' }) === null) {
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
  }
}

const go = (dialog: HTMLElement) =>
  within(dialog).getByRole('button', { name: /^(Free |Nothing chosen)/ }) as HTMLButtonElement;

describe('which steps a journal needs', () => {
  it('gives a kind a step only when it has something to act on', () => {
    expect(freeUpSteps(all, 0, 0)).toEqual(['images', 'audio']);
    expect(freeUpSteps(all, 1, 0)).toEqual(['images', 'audio', 'other']);
    expect(freeUpSteps([file(OPUS, 'audio/ogg')[1], file(SMALLEST, 'image/webp', { storedAs: 'maximum' })[1]], 0, 0)).toEqual([]);
    expect(freeUpSteps([file(PDF, 'application/pdf', { repackSavesBytes: 1 })[1]], 0, 0)).toEqual(['other']);
    expect(freeUpSteps([], 0, 3)).toEqual(['other']);
  });

  it('starts pictures at Balanced, unless none would get smaller at it', () => {
    expect(startingChoices(all).images).toBe('balanced');
    expect(startingChoices([file(SMALLEST, 'image/webp', { storedAs: 'balanced' })[1]]).images).toBe('leave');
  });

  it('does not count a file twice when it is about to be made smaller anyway', () => {
    const files = [
      file(CLEAN, 'image/jpeg', { repackSavesBytes: 100 })[1],
      file(PDF, 'application/pdf', { repackSavesBytes: 40 })[1],
    ];
    expect(compactSaving(files, planFreeUp(files, DEFAULT_CHOICES))).toEqual({ files: 1, bytes: 40 });
    expect(compactSaving(files, planFreeUp(files, { ...DEFAULT_CHOICES, images: 'leave' }))).toEqual({ files: 2, bytes: 140 });
  });
});

describe('the review, step by step, and the run', () => {
  it('says what would change before anything does, and changes nothing on Cancel', async () => {
    const { user, dialog, backend } = await openFreeUp();
    expect(stepNames(dialog)).toEqual(['Images', 'Audio', 'Review']);
    expect(within(dialog).getByText('Step 1 of 3')).toBeTruthy();
    expect(within(dialog).getByText(/3 pictures .* to make smaller\. 1 already this small/)).toBeTruthy();
    expect(within(dialog).getByText(/also removes its details.* 2 of these pictures may still have them/)).toBeTruthy();
    await toReview(user, dialog);
    expect(within(dialog).getByText(/This cannot be undone/)).toBeTruthy();
    expect(within(dialog).getByText('3 pictures made smaller · Balanced')).toBeTruthy();
    expect(within(dialog).getByText('2 lose where and when they were taken')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog', { name: 'Free up space' })).toBeNull();
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
  });

  it('makes the planned pictures smaller, and says what it saved and what it left', async () => {
    const { user, dialog, backend } = await openFreeUp();
    await toReview(user, dialog);
    await user.click(go(dialog));
    await within(dialog).findByText(/Freed about .*3 files made smaller.* 1 already as small as they get/);
    expect(backend.countOf('POST', '/attachments/replace')).toBe(3);
    expect(backend.bodyOf('POST', '/attachments/replace')).toMatchObject({ storedAs: 'balanced' });
  });

  it('goes back to a step from the review, and a step not yet reached cannot be skipped to', async () => {
    const { user, dialog } = await openFreeUp();
    const steps = within(dialog).getByRole('list', { name: 'Steps' });
    expect((within(steps).getByRole('button', { name: /Review/ }) as HTMLButtonElement).disabled).toBe(true);
    await toReview(user, dialog);
    await user.click(within(dialog).getByRole('button', { name: 'Change Images' }));
    await user.click(within(dialog).getByRole('radio', { name: /Leave as they are/ }));
    await user.click(within(steps).getByRole('button', { name: /Review/ }));
    expect(within(dialog).getByText('Nothing chosen. Go back to choose what to free.')).toBeTruthy();
    expect(go(dialog).disabled).toBe(true);
    expect(go(dialog).textContent).toContain('Nothing chosen');
  });

  it('disables Free up space on the Storage page when there is nothing to free, and says why', async () => {
    await openSettings(fakeBackend({ storage: [file(PDF, 'application/pdf')] }), 'Storage');
    const region = await screen.findByRole('region', { name: 'Space used' });
    const button = within(region).getByRole('button', { name: 'Free up space…' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(true));
    expect(within(region).getByText(/Nothing to free up/)).toBeTruthy();
  });

  it('clears all history and empties the trash only when ticked, in a journal with nothing else', async () => {
    const backend = fakeBackend({ storage: [file(PDF, 'application/pdf')] });
    backend.seed({ docId: '1'.repeat(32), title: 'Thrown away', deletedAt: 1_756_000_000_000 });
    const { user, dialog } = await openFreeUp(backend);
    expect(stepNames(dialog)).toEqual(['Everything else', 'Review']);
    const trash = within(dialog).getByRole('checkbox', { name: /Empty the trash/ });
    expect((trash as HTMLInputElement).disabled).toBe(false);
    await user.click(trash);
    await toReview(user, dialog);
    expect(within(dialog).getByText('1 entry in the trash deleted forever')).toBeTruthy();
    await user.click(go(dialog));
    await within(dialog).findByText(/1 entry deleted from the trash/);
    expect(backend.countOf('POST', '/trash/empty')).toBeGreaterThan(0);
    expect(backend.countOf('DELETE', '/entries/versions')).toBe(0);
  });
});

describe('storing files more compactly', () => {
  it('is on where any file is stored the old way, changes no file, and says so', async () => {
    const backend = fakeBackend({ storage: [file(PDF, 'application/pdf', { repackSavesBytes: 140_000 })] });
    const { user, dialog } = await openFreeUp(backend);
    const compact = within(dialog).getByRole('checkbox', { name: /Store files more compactly/ });
    expect((compact as HTMLInputElement).checked).toBe(true);
    expect(within(dialog).getByText(/frees about .*no file is changed/)).toBeTruthy();
    await toReview(user, dialog);
    await user.click(go(dialog));
    await within(dialog).findByText(/1 file stored more compactly, unchanged/);
    expect(backend.countOf('POST', '/attachments/repack')).toBeGreaterThan(0);
    expect(backend.countOf('POST', '/attachments/replace')).toBe(0);
  });

  it('counts in the figure, live', async () => {
    const backend = fakeBackend({ storage: [file(PDF, 'application/pdf', { repackSavesBytes: 1024 * 1024 })] });
    const { user, dialog } = await openFreeUp(backend);
    expect(within(dialog).getAllByRole('status')[0]!.textContent).toContain('Frees about 1.0 MB');
    await user.click(within(dialog).getByRole('checkbox', { name: /Store files more compactly/ }));
    expect(within(dialog).getByText('Nothing chosen to free yet')).toBeTruthy();
  });

  it('says it is done where nothing is stored the old way, and asks nothing of the vault', async () => {
    const backend = fakeBackend({ storage: [file(PDF, 'application/pdf')] });
    backend.seed({ docId: '1'.repeat(32), title: 'Thrown away', deletedAt: 1_756_000_000_000 });
    const { dialog } = await openFreeUp(backend);
    const compact = within(dialog).getByRole('checkbox', { name: /Store files more compactly/ });
    expect((compact as HTMLInputElement).disabled).toBe(true);
    expect(within(dialog).getByText(/already done/)).toBeTruthy();
    expect(backend.countOf('POST', '/attachments/repack')).toBe(0);
  });
});

describe('roughly what a choice would free', () => {
  const MB = 1024 * 1024;
  const picture = (storedAs: StoredAttachment['storedAs']) => file('1'.repeat(32), 'image/jpeg', { byteLength: 10 * MB, storedAs })[1];

  it("uses the chosen preset's measured range for a picture never re-encoded, and less for one that was", () => {
    const fresh = estimateFreeUp({ images: [picture('as-supplied')], withDetails: 0, alreadySmall: 0, audio: [] }, DEFAULT_CHOICES, 0, 0);
    expect(fresh.images).toEqual({ low: 8 * MB, high: Math.round(9.5 * MB) });
    const again = estimateFreeUp({ images: [picture('high')], withDetails: 0, alreadySmall: 0, audio: [] }, DEFAULT_CHOICES, 0, 0);
    expect(again.images).toEqual({ low: MB, high: 4 * MB });
  });

  it('expects most of a WAV and anything up to half of an MP3 at music quality', () => {
    const wav = file('2'.repeat(32), 'audio/wav', { byteLength: 10 * MB })[1];
    const mp3 = file('3'.repeat(32), 'audio/mpeg', { byteLength: 10 * MB })[1];
    const choices = { ...DEFAULT_CHOICES, images: 'leave' as const, audio: 'music' as const };
    expect(estimateFreeUp({ images: [], withDetails: 0, alreadySmall: 0, audio: [wav] }, choices, 0, 0).audio).toEqual({
      low: Math.round(8.5 * MB),
      high: Math.round(9.5 * MB),
    });
    expect(estimateFreeUp({ images: [], withDetails: 0, alreadySmall: 0, audio: [mp3] }, choices, 0, 0).audio.low).toBe(0);
  });

  it('adds history and the trash exactly, and only when ticked', () => {
    const none = { images: [], withDetails: 0, alreadySmall: 0, audio: [] };
    const leave = { ...DEFAULT_CHOICES, images: 'leave' as const };
    expect(estimateFreeUp(none, leave, 3 * MB, MB).total).toEqual({ low: 0, high: 0 });
    expect(estimateFreeUp(none, { ...leave, history: true, trash: true }, 3 * MB, MB).total).toEqual({ low: 4 * MB, high: 4 * MB });
  });

  it('says a range in plain words', () => {
    expect(roughly({ low: 24 * MB, high: 41 * MB })).toBe('about 24–41 MB');
    expect(roughly({ low: 3 * MB, high: 3 * MB })).toBe('about 3.0 MB');
    expect(roughly({ low: 0, high: 1000 })).toBe('under 0.1 MB');
  });

  it('shows the figure first, on every step, and follows every choice', async () => {
    const { user, dialog } = await openFreeUp();
    const figure = () => within(dialog).getAllByRole('status')[0]!.textContent;
    expect(figure()).toContain('Frees about 4.6–5.4 MB');
    expect(within(dialog).getByRole('radio', { name: /Maximum saving.*frees about 5\.1–5\.6 MB/ })).toBeTruthy();
    await user.click(within(dialog).getByRole('radio', { name: /Maximum saving/ }));
    expect(figure()).toContain('Frees about 5.1–5.6 MB');
    await user.click(within(dialog).getByRole('button', { name: 'Next' }));
    expect(figure()).toContain('Frees about 5.1–5.6 MB');
    await user.click(within(dialog).getByRole('radio', { name: /Music quality/ }));
    expect(figure()).toContain('Frees about 6.8–7.4 MB');
    await user.click(within(dialog).getByRole('button', { name: 'Back' }));
    await user.click(within(dialog).getByRole('radio', { name: 'Leave as they are' }));
    expect(figure()).toContain('Frees about 1.6–1.8 MB');
    await toReview(user, dialog);
    expect(go(dialog).textContent).toContain('Free about 1.6–1.8 MB');
  });
});

describe('now, and after', () => {
  const MB = 1024 * 1024;
  const now = { usedBytes: 75 * MB, regionBytes: 100 * MB, headroomBytes: 20 * MB, headroomTextEntries: 2_000 };

  it('turns what would be freed into how full the journal would be, and the room it would leave', () => {
    const after = fullnessAfter(now, { low: 15 * MB, high: 27 * MB });
    expect(after.low).toBeCloseTo(0.48);
    expect(after.high).toBeCloseTo(0.6);
    expect([after.roomLow, after.roomHigh]).toEqual([3_500, 4_700]);
  });

  it('never goes below empty', () => {
    expect(fullnessAfter(now, { low: 90 * MB, high: 200 * MB }).low).toBe(0);
  });

  it('draws now and after in the review, and says when the choices would bring it under the warning line', async () => {
    const backend = fakeBackend({
      storage: [file(CLEAN, 'image/jpeg', { byteLength: 30 * MB })],
      usage: { ...now, fraction: 0.75, warn: true },
    });
    const { dialog } = await openFreeUp(backend);
    expect(within(dialog).getByRole('img', { name: 'Now 75 per cent full' })).toBeTruthy();
    expect(within(dialog).getByRole('img', { name: 'After, about 47 to 51 per cent full' })).toBeTruthy();
    expect(within(dialog).getByText('Below the warning line, at 70%.')).toBeTruthy();
  });
});
