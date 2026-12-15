// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { DEFAULT_IMAGE_OPTIMISATION } from '@wrenmi/api-contract';

import { App } from './App.js';
import { fakeBackend, type FakeBackend } from './fake-backend.js';
import { ingestImages } from './ingest.js';

const KEEP_SIZE = { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'original' as const };

afterEach(cleanup);

const photo = (name = 'holiday.jpg'): File =>
  new File([new Uint8Array([1, 2, 3, 4])], name, { type: 'image/jpeg' });
const unreadableImage = (): File =>
  new File([new Uint8Array([5, 6])], 'IMG_0042.heic', { type: 'image/heic' });

describe('what an upload goes in under', () => {
  it("uses the vault's setting when the user is not being asked", async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { attachmentMetadataPolicy: 'remove' });

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: KEEP_SIZE,
      maxAttachmentBytes: 0,
      insert: () => {},
    });

    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({ metadataPolicy: 'remove' });
  });

  it('reports what was actually done to the bytes, not what was intended', async () => {
    const backend = fakeBackend();
    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'optimise', preset: 'balanced' },
      maxAttachmentBytes: 0,
      insert: () => {},
    });

    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({ storedAs: 'as-supplied' });
  });

  it('asks once per file, not once per drop', async () => {
    const backend = fakeBackend();
    const asked: string[] = [];

    await ingestImages([photo('one.jpg'), photo('two.jpg')], {
      transport: backend,
      metadataPolicy: 'ask',
      imageOptimisation: KEEP_SIZE,
      maxAttachmentBytes: 0,
      onAsk: (file) => {
        asked.push(file.name);
        return Promise.resolve({ metadata: file.name === 'one.jpg' ? 'remove' : 'keep' });
      },
      insert: () => {},
    });

    expect(asked).toEqual(['one.jpg', 'two.jpg']);
    const sent = backend.calls.filter((c) => c.path === '/attachments');
    expect(sent).toHaveLength(2);
  });

  it('stores nothing at all when the user declines a file', async () => {
    const backend = fakeBackend();
    const insert = vi.fn();

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'ask',
      imageOptimisation: KEEP_SIZE,
      maxAttachmentBytes: 0,
      onAsk: () => Promise.resolve(null),
      insert,
    });

    expect(backend.countOf('POST', '/attachments')).toBe(0);
    expect(insert).not.toHaveBeenCalled();
  });

  it('declines one file without abandoning the rest of the drop', async () => {
    const backend = fakeBackend();

    await ingestImages([photo('skip.jpg'), photo('keep.jpg')], {
      transport: backend,
      metadataPolicy: 'ask',
      imageOptimisation: KEEP_SIZE,
      maxAttachmentBytes: 0,
      onAsk: (file) => Promise.resolve(file.name === 'skip.jpg' ? null : { metadata: 'keep' }),
      insert: () => {},
    });

    expect(backend.countOf('POST', '/attachments')).toBe(1);
  });

  it('sends the policy explicitly rather than letting two defaults agree by luck', async () => {
    const backend = fakeBackend();

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'ask',
      imageOptimisation: KEEP_SIZE,
      maxAttachmentBytes: 0,
      onAsk: () => Promise.resolve({ metadata: 'remove' }),
      insert: () => {},
    });

    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({ metadataPolicy: 'remove' });
  });
});

describe('what the user is told afterwards', () => {
  it('reports a scrub with what went', async () => {
    const backend = fakeBackend();
    const reports: unknown[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: KEEP_SIZE,
      maxAttachmentBytes: 0,
      onIngest: (report) => reports.push(report),
      insert: () => {},
    });

    expect(reports).toEqual([
      {
        name: 'holiday.jpg',
        policy: 'remove',
        scrubbed: true,
        recognised: true,
        removedBytes: 64,
        originalBytes: 4,
        storedBytes: expect.any(Number) as number,
        notOptimisedBecause: 'chose-original',
      },
    ]);
  });

  it('distinguishes a file kept by choice from one nothing could parse', async () => {
    const backend = fakeBackend();
    const reports: { recognised: boolean; policy: string }[] = [];
    const options = {
      transport: backend,
      metadataPolicy: 'keep' as const,
      imageOptimisation: KEEP_SIZE,
      maxAttachmentBytes: 0,
      onIngest: (report: { recognised: boolean; policy: string }) => reports.push(report),
      insert: () => {},
    };

    await ingestImages([photo()], options);
    await ingestImages([unreadableImage()], options);

    expect(reports.map((r) => r.recognised)).toEqual([true, false]);
    expect(reports.map((r) => r.policy)).toEqual(['keep', 'keep']);
  });
});

describe('size, and where it collides with metadata', () => {
  const OPTIMISE = { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'optimise' as const };

  it('does not optimise a file whose details are being kept, and says why', async () => {
    const backend = fakeBackend();
    const reports: { notOptimisedBecause?: string }[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'keep',
      imageOptimisation: OPTIMISE,
      maxAttachmentBytes: 0,
      onIngest: (report) => reports.push(report),
      insert: () => {},
    });

    expect(reports[0]?.notOptimisedBecause).toBe('kept-metadata');
    expect(backend.countOf('POST', '/attachments')).toBe(1);
  });

  it('records that the user chose the original, which is not the same statement', async () => {
    const backend = fakeBackend();
    const reports: { notOptimisedBecause?: string }[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'original' },
      maxAttachmentBytes: 0,
      onIngest: (report) => reports.push(report),
      insert: () => {},
    });

    expect(reports[0]?.notOptimisedBecause).toBe('chose-original');
  });

  it('reports a format it cannot re-encode as exactly that', async () => {
    const backend = fakeBackend();
    const reports: { notOptimisedBecause?: string }[] = [];

    await ingestImages([unreadableImage()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: OPTIMISE,
      maxAttachmentBytes: 0,
      onIngest: (report) => reports.push(report),
      insert: () => {},
    });

    expect(reports[0]?.notOptimisedBecause).toBe('unreadable-format');
  });

  it('asks both questions in one dialog when both settings say ask', async () => {
    const backend = fakeBackend();
    const asked: { metadata: boolean; optimise: boolean }[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'ask',
      imageOptimisation: { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'ask' },
      maxAttachmentBytes: 0,
      onAsk: (_file, asking) => {
        asked.push(asking);
        return Promise.resolve({ metadata: 'remove', optimise: false });
      },
      insert: () => {},
    });

    expect(asked).toEqual([{ metadata: true, optimise: true }]);
  });

  it('asks only about the setting that says ask', async () => {
    const backend = fakeBackend();
    const asked: { metadata: boolean; optimise: boolean }[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'ask' },
      maxAttachmentBytes: 0,
      onAsk: (_file, asking) => {
        asked.push(asking);
        return Promise.resolve({ optimise: false });
      },
      insert: () => {},
    });

    expect(asked).toEqual([{ metadata: false, optimise: true }]);
    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({ metadataPolicy: 'remove' });
  });
});

describe('a file that will not fit', () => {
  const KEEP = { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'original' as const };
  const LIMIT = 2;

  it('stores nothing, rather than finding out part-way through a write', async () => {
    const backend = fakeBackend();
    const reports: { tooLarge?: { shortfallBytes: number } }[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'keep',
      imageOptimisation: KEEP,
      maxAttachmentBytes: LIMIT,
      onIngest: (report) => reports.push(report),
      insert: () => {},
    });

    expect(backend.countOf('POST', '/attachments')).toBe(0);
    expect(reports[0]?.tooLarge?.shortfallBytes).toBe(4 - LIMIT);
  });

  it('offers a smaller version rather than simply refusing', async () => {
    const backend = fakeBackend();
    const offers: { canOptimise: boolean }[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: KEEP,
      maxAttachmentBytes: LIMIT,
      onTooLarge: (_file, info) => {
        offers.push(info);
        return Promise.resolve('cancel');
      },
      insert: () => {},
    });

    expect(offers).toHaveLength(1);
    expect(offers[0]?.canOptimise).toBe(true);
    expect(backend.countOf('POST', '/attachments')).toBe(0);
  });

  it('does not offer to shrink a file whose details are being kept', async () => {
    const backend = fakeBackend();
    const offers: unknown[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'keep',
      imageOptimisation: KEEP,
      maxAttachmentBytes: LIMIT,
      onTooLarge: (_file, info) => {
        offers.push(info);
        return Promise.resolve('cancel');
      },
      insert: () => {},
    });

    expect(offers).toHaveLength(0);
  });

  it('stores nothing when the smaller version still does not fit', async () => {
    const backend = fakeBackend();
    const reports: { tooLarge?: unknown; storedBytes: number }[] = [];

    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'remove',
      imageOptimisation: KEEP,
      maxAttachmentBytes: LIMIT,
      onTooLarge: () => Promise.resolve('optimise'),
      onIngest: (report) => reports.push(report),
      insert: () => {},
    });

    expect(backend.countOf('POST', '/attachments')).toBe(0);
    expect(reports[0]?.tooLarge).toBeDefined();
    expect(reports[0]?.storedBytes).toBe(0);
  });

  it('skips the check when the limit is not known yet', async () => {
    const backend = fakeBackend();
    await ingestImages([photo()], {
      transport: backend,
      metadataPolicy: 'keep',
      imageOptimisation: KEEP,
      maxAttachmentBytes: 0,
      insert: () => {},
    });
    expect(backend.countOf('POST', '/attachments')).toBe(1);
  });
});

describe('reaching the ingest at all', () => {
  async function openEntry(backend: FakeBackend) {
    backend.seed({ docId: 'b'.repeat(32), title: 'Monday' });
    render(<App transport={backend} />);
    const user = userEvent.setup();
    await user.click(await screen.findByText('Monday'));
    await waitFor(() => {
      expect(screen.getByPlaceholderText('Title')).toHaveProperty('value', 'Monday');
    });
    return user;
  }

  it('offers a way to add a photograph that does not depend on a drag', async () => {
    const backend = fakeBackend();
    await openEntry(backend);
    await userEvent.click(await screen.findByRole('button', { name: 'Attach' }));
    const picker = screen.getByLabelText('Add image') as HTMLInputElement;
    let opened = false;
    picker.addEventListener('click', () => (opened = true));
    await userEvent.click(within(screen.getByRole('dialog', { name: 'Attach to this entry' })).getByRole('button', { name: 'Image' }));
    expect(opened).toBe(true);
    expect(picker.accept).toBe('image/*');
  });

  it('stores what the picker was given', async () => {
    const backend = fakeBackend();
    const user = await openEntry(backend);

    const input = document.querySelector('.pick-photo input') as HTMLInputElement;
    await user.upload(input, new File([new Uint8Array([1, 2, 3])], 'lake.jpg', { type: 'image/jpeg' }));

    await waitFor(() => {
      expect(backend.countOf('POST', '/attachments')).toBe(1);
    });
    expect(backend.bodyOf('POST', '/attachments')).toMatchObject({
      mediaType: 'image/jpeg',
      metadataPolicy: 'keep',
    });
  });

  it('takes the same file twice, because the second pick must not be swallowed', async () => {
    const backend = fakeBackend();
    const user = await openEntry(backend);
    const input = document.querySelector('.pick-photo input') as HTMLInputElement;
    const file = () => new File([new Uint8Array([1, 2, 3])], 'lake.jpg', { type: 'image/jpeg' });

    await user.upload(input, file());
    await waitFor(() => expect(backend.countOf('POST', '/attachments')).toBe(1));
    await user.upload(input, file());

    await waitFor(() => expect(backend.countOf('POST', '/attachments')).toBe(2));
  });

  it('says when a picture’s location it was told to remove is still in it, as a fact under *added*', async () => {
    const backend = fakeBackend();
    await backend.request('PATCH', '/settings', { attachmentMetadataPolicy: 'remove' });
    const user = await openEntry(backend);
    const input = document.querySelector('.pick-photo input') as HTMLInputElement;

    await user.upload(input, photo('lake.jpg'));
    const added = await waitFor(() => {
      const toast = document.querySelector('.toast.compact');
      expect(toast?.textContent).toContain('lake.jpg added');
      return toast!;
    });
    expect(added.classList.contains('good')).toBe(true);

    await user.upload(input, unreadableImage());
    const warned = await waitFor(() => {
      const toast = document.querySelector('.toast.compact');
      expect(toast?.textContent).toContain('IMG_0042.heic added');
      return toast!;
    });
    expect(warned.classList.contains('good')).toBe(true);
    expect(warned.textContent).toContain('Its location and camera details are still in it.');
  });
});
