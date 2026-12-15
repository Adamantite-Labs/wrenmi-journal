// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

import { ClipboardWatch } from './ClipboardWatch.js';
import { copyRecoveryCard, copyText } from './copy.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
  vi.useRealTimers();
});

function fakeHost(): { calls: unknown[][]; starting: unknown[][] } {
  const calls: unknown[][] = [];
  const starting: unknown[][] = [];
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    copyStarting: (...args: unknown[]) => {
      starting.push(args);
    },
    noteCopy: (...args: unknown[]) => {
      calls.push(args);
      return Promise.resolve();
    },
  };
  return { calls, starting };
}

describe('the copy watcher', () => {
  it('tells the host when the user copies', async () => {
    const host = fakeHost();
    render(<ClipboardWatch />);
    fireEvent(document, new Event('copy'));
    await vi.waitFor(() => expect(host.calls.length).toBe(1));
  });

  it('tells it at once, before the text is on the clipboard', async () => {
    const host = fakeHost();
    render(<ClipboardWatch />);
    fireEvent(document, new Event('copy'));
    expect(host.starting).toEqual([[]]);
    expect(host.calls.length).toBe(0);
    await vi.waitFor(() => expect(host.calls.length).toBe(1));
  });

  it('counts a cut as a copy', async () => {
    const host = fakeHost();
    render(<ClipboardWatch />);
    fireEvent(document, new Event('cut'));
    await vi.waitFor(() => expect(host.calls.length).toBe(1));
  });

  it('tells the host nothing about what was copied', async () => {
    const host = fakeHost();
    render(<ClipboardWatch />);
    fireEvent(document, new Event('copy'));
    await vi.waitFor(() => expect(host.calls.length).toBe(1));
    expect(host.calls[0]).toEqual([]);
  });

  it('does not break copying on a host that has no clipboard facility', async () => {
    render(<ClipboardWatch />);
    expect(() => fireEvent(document, new Event('copy'))).not.toThrow();
  });

  describe('the format documentation', () => {
    const original = document.execCommand;
    const stubCopy = (): void => {
      document.execCommand = vi.fn((command: string) => {
        if (command !== 'copy') return false;
        const event = new Event('copy', { cancelable: true }) as ClipboardEvent;
        Object.defineProperty(event, 'clipboardData', { value: { setData: () => undefined } });
        document.dispatchEvent(event);
        return true;
      });
    };
    afterEach(() => {
      document.execCommand = original;
    });
    beforeEach(() => new Promise((resolve) => setTimeout(resolve, 0)));

    it('is left on the clipboard: the host is not told, so nothing clears it', async () => {
      const host = fakeHost();
      render(<ClipboardWatch />);
      stubCopy();
      expect(copyRecoveryCard()).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(host.calls.length).toBe(0);
      expect(host.starting.length).toBe(0);
    });

    it('exempts that one copy and no other', async () => {
      const host = fakeHost();
      render(<ClipboardWatch />);
      stubCopy();
      copyRecoveryCard();
      expect(copyText('a line of a journal')).toBe(true);
      await vi.waitFor(() => expect(host.calls.length).toBe(1));
    });
  });

  it('stops listening when it is unmounted', () => {
    const host = fakeHost();
    const view = render(<ClipboardWatch />);
    view.unmount();
    fireEvent(document, new Event('copy'));
    expect(host.calls.length).toBe(0);
  });
});
