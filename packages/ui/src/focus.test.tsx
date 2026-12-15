// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

import { App } from './App.js';
import { fakeBackend } from './fake-backend.js';
import { FocusKeeper } from './keyboard.js';
import { openJournal } from './test-nav.js';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function laidOut(): void {
  vi.spyOn(Element.prototype, 'getClientRects').mockReturnValue([{}] as unknown as DOMRectList);
}

async function dialog(cancel: { marked?: boolean; disabled?: boolean; role?: string; own?: boolean } = {}) {
  laidOut();
  const pressed = vi.fn();
  render(
    <>
      <div
        role={cancel.role ?? 'dialog'}
        aria-label="Delete it?"
        onKeyDown={cancel.own === true ? (event) => event.key === 'Escape' && event.preventDefault() : undefined}
      >
        <button type="button">Delete</button>
        <button type="button" data-escape={cancel.marked === false ? undefined : ''} disabled={cancel.disabled} onClick={pressed}>
          Cancel
        </button>
      </div>
      <FocusKeeper />
    </>,
  );
  await act(() => new Promise((done) => setTimeout(done, 10)));
  return pressed;
}

describe('Escape on a dialog', () => {
  it('presses the button marked for it', async () => {
    const pressed = await dialog();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Delete' }), { key: 'Escape' });
    expect(pressed).toHaveBeenCalledTimes(1);
  });

  it('leaves alone a dialog that took Escape itself, a disabled button, an unmarked one and a menu', async () => {
    for (const cancel of [{ own: true }, { disabled: true }, { marked: false }, { role: 'menu' }]) {
      const pressed = await dialog(cancel);
      fireEvent.keyDown(screen.getByRole('button', { name: 'Delete' }), { key: 'Escape' });
      expect(pressed, JSON.stringify(cancel)).not.toHaveBeenCalled();
      cleanup();
    }
  });
});

describe('focus when the page changes', () => {
  it('starts each page of creation at its heading', async () => {
    const user = userEvent.setup();
    render(<App transport={fakeBackend({ unlocked: false })} />);
    await user.click(await screen.findByRole('button', { name: /create a new container/i }));
    await screen.findByRole('heading', { name: /Create Journal Vault/ });
    screen.getByRole('button', { name: /^Continue$/ }).focus();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(document.activeElement?.tagName).toMatch(/^H[12]$/));
    expect(document.activeElement?.closest('.create')).not.toBeNull();
  });

  it('puts focus in Settings when it opens from nowhere, and back in the sidebar when it closes', async () => {
    const user = userEvent.setup();
    laidOut();
    await openJournal(fakeBackend());
    const inSidebar = () => expect(document.activeElement?.closest('[data-region="sidebar"]')).not.toBeNull();
    await waitFor(inSidebar);
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard('{Control>},{/Control}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText('Find a setting')));
    act(() => (document.activeElement as HTMLElement | null)?.blur());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Settings', level: 1 })).toBeNull());
    await waitFor(inSidebar);
  });
});

describe('the menu key on a Mac', () => {
  function row(mac: boolean) {
    const opened = vi.fn<(at: { x: number; y: number }) => void>();
    render(
      <>
        <button type="button" onContextMenu={(event) => opened({ x: event.clientX, y: event.clientY })}>
          Lisbon
        </button>
        <FocusKeeper mac={mac} />
      </>,
    );
    const button = screen.getByRole('button', { name: 'Lisbon' });
    button.focus();
    return { button, opened };
  }

  it('opens the menu of what has focus with Shift+F10 or the menu key, at no point, as Chromium does elsewhere', () => {
    for (const press of [{ key: 'F10', shiftKey: true }, { key: 'ContextMenu' }]) {
      const { button, opened } = row(true);
      expect(fireEvent.keyDown(button, press), JSON.stringify(press)).toBe(false);
      expect(opened, JSON.stringify(press)).toHaveBeenCalledWith({ x: 0, y: 0 });
      cleanup();
    }
  });

  it('leaves F10 alone, a press with Ctrl, ⌘ or ⌥ held, and a press the page took', () => {
    for (const press of [{ key: 'F10' }, { key: 'F10', shiftKey: true, metaKey: true }, { key: 'F10', shiftKey: true, ctrlKey: true }, { key: 'ContextMenu', altKey: true }]) {
      const { button, opened } = row(true);
      fireEvent.keyDown(button, press);
      expect(opened, JSON.stringify(press)).not.toHaveBeenCalled();
      cleanup();
    }
    const { button, opened } = row(true);
    button.addEventListener('keydown', (event) => event.preventDefault());
    fireEvent.keyDown(button, { key: 'F10', shiftKey: true });
    expect(opened).not.toHaveBeenCalled();
  });

  it('sends nothing on Linux and Windows, where Chromium already does', () => {
    const { button, opened } = row(false);
    expect(fireEvent.keyDown(button, { key: 'F10', shiftKey: true })).toBe(true);
    expect(opened).not.toHaveBeenCalled();
  });
});
