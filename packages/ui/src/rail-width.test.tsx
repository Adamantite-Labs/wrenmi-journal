// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { SIDEBAR_MAX_PX, SIDEBAR_MIN_PX } from '@wrenmi/api-contract';

import { fakeBackend } from './fake-backend.js';
import { openJournal } from './test-nav.js';

afterEach(cleanup);

const grip = () => screen.getByRole('separator', { name: 'Sidebar width' });

describe('the sidebar’s edge', () => {
  it('is a separator that says where it stands and how far it goes', async () => {
    await openJournal(fakeBackend());

    const edge = grip();
    expect(edge.getAttribute('aria-valuenow')).toBe('310');
    expect(edge.getAttribute('aria-valuemin')).toBe(String(SIDEBAR_MIN_PX));
    expect(edge.getAttribute('aria-valuemax')).toBe(String(SIDEBAR_MAX_PX));
    expect(edge.getAttribute('aria-orientation')).toBe('vertical');
  });

  it('moves with the arrow keys, not only with a pointer', async () => {
    const backend = fakeBackend();
    await openJournal(backend);

    grip().focus();
    await userEvent.keyboard('{ArrowRight}');
    expect(grip().getAttribute('aria-valuenow')).toBe('326');

    await userEvent.keyboard('{ArrowLeft}{ArrowLeft}');
    expect(grip().getAttribute('aria-valuenow')).toBe('294');

    await userEvent.keyboard('{Shift>}{ArrowRight}{/Shift}');
    expect(grip().getAttribute('aria-valuenow')).toBe('358');
  });

  it('stops at both ends rather than running past them', async () => {
    await openJournal(fakeBackend());

    grip().focus();
    await userEvent.keyboard('{Home}');
    expect(grip().getAttribute('aria-valuenow')).toBe(String(SIDEBAR_MIN_PX));
    await userEvent.keyboard('{ArrowLeft}');
    expect(grip().getAttribute('aria-valuenow')).toBe(String(SIDEBAR_MIN_PX));

    await userEvent.keyboard('{End}');
    expect(grip().getAttribute('aria-valuenow')).toBe(String(SIDEBAR_MAX_PX));
    await userEvent.keyboard('{ArrowRight}');
    expect(grip().getAttribute('aria-valuenow')).toBe(String(SIDEBAR_MAX_PX));
  });

  it('records the width in the vault, so the next unlock keeps it', async () => {
    const backend = fakeBackend();
    await openJournal(backend);

    grip().focus();
    await userEvent.keyboard('{ArrowRight}');
    await waitFor(() =>
      expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { sidebarWidth: 326 } }),
    );
  });

  it('draws the width the vault already holds', async () => {
    const backend = fakeBackend({ view: { sidebarWidth: 420 } });
    await openJournal(backend);

    await waitFor(() => expect(grip().getAttribute('aria-valuenow')).toBe('420'));
    const journal = document.querySelector('.journal');
    expect((journal as HTMLElement | null)?.style.getPropertyValue('--sidebar-w')).toBe('420px');
  });
});

describe('the journal’s own window size, kept inside it', () => {
  type Asked = { kind: 'enter'; size: { width: number; height: number } | null } | { kind: 'read' };
  let asked: Asked[] = [];
  let size = { width: 1100, height: 1000 };
  afterEach(() => {
    delete (globalThis as { wrenmi?: unknown }).wrenmi;
    asked = [];
  });
  const withWindow = (): void => {
    (globalThis as { wrenmi?: unknown }).wrenmi = {
      journalWindow: (request: Asked) => {
        asked.push(request);
        return Promise.resolve(request.kind === 'read' ? size : null);
      },
    };
  };

  it('gives the window the size this journal holds once it opens, and keeps a new one in the journal', async () => {
    withWindow();
    const backend = fakeBackend({ view: { window: { width: 1320, height: 900 } } });
    await openJournal(backend);
    await waitFor(() => expect(asked).toContainEqual({ kind: 'enter', size: { width: 1320, height: 900 } }));
    expect(asked.filter((a) => a.kind === 'enter')).toHaveLength(1);

    size = { width: 1500, height: 950 };
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(backend.bodyOf('PATCH', '/settings')).toEqual({ view: { window: { width: 1500, height: 950 } } }), { timeout: 3000 });
  });

  it('asks for nothing of its own when the journal holds no size, and writes nothing when the size did not move', async () => {
    withWindow();
    size = { width: 1100, height: 1000 };
    const backend = fakeBackend();
    await openJournal(backend);
    await waitFor(() => expect(asked).toContainEqual({ kind: 'enter', size: null }));
    window.dispatchEvent(new Event('resize'));
    await waitFor(() => expect(asked).toContainEqual({ kind: 'read' }), { timeout: 3000 });
    window.dispatchEvent(new Event('resize'));
    await new Promise((resolve) => setTimeout(resolve, 900));
    const patches = (backend.calls as { method: string; path: string; body?: { view?: { window?: unknown } } }[]).filter(
      (c) => c.method === 'PATCH' && c.path === '/settings' && c.body?.view?.window !== undefined,
    );
    expect(patches).toHaveLength(1);
  });
});
