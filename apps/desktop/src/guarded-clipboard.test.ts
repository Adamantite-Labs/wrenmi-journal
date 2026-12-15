import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { CLIPBOARD_CLEAR_MS } from './clipboard-guard.js';
import { CLIPBOARD_ANSWER_MS, COPY_LANDS_MS, GuardedClipboard, type SystemClipboard } from './guarded-clipboard.js';

const LINE = 'a line from an entry';

function fake(answerAfterMs = 5) {
  const state = { text: '', silent: false, broken: false, cleared: 0 };
  const answer = <T>(value: () => T): Promise<T> =>
    new Promise((resolve, reject) => {
      if (state.silent) return;
      setTimeout(() => (state.broken ? reject(new Error('no clipboard')) : resolve(value())), answerAfterMs);
    });
  const system: SystemClipboard = {
    readText: () => answer(() => state.text),
    writeText: (text) =>
      answer(() => {
        state.text = text;
      }),
    clear: () => {
      state.cleared += 1;
      state.text = '';
    },
  };
  return { state, system };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const settle = (ms = 100) => vi.advanceTimersByTimeAsync(ms);

describe('a clipboard that answers later', () => {
  it('clears a copy at its deadline', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    void clipboard.copy(LINE);
    await settle();
    expect(state.text).toBe(LINE);
    expect(clipboard.holdsCopy).toBe(true);
    await settle(CLIPBOARD_CLEAR_MS + 100);
    expect(state.text).toBe('');
    expect(clipboard.holdsCopy).toBe(false);
  });

  it('clears on a lock that comes before the copy was noted', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    state.text = LINE;
    void clipboard.noteCopy();
    const locked = clipboard.clearOurs();
    expect(clipboard.holdsCopy).toBe(true);
    await settle();
    await locked;
    expect(state.text).toBe('');
    expect(clipboard.holdsCopy).toBe(false);
  });

  it('leaves what another application copied since', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    void clipboard.copy(LINE);
    await settle();
    state.text = 'somebody else’s bank details';
    void clipboard.clearOurs();
    await settle();
    expect(state.text).toBe('somebody else’s bank details');
    expect(state.cleared).toBe(0);
  });

  it('counts the deadline from the last copy', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    void clipboard.copy('first');
    await settle(CLIPBOARD_CLEAR_MS - 1_000);
    void clipboard.copy('second');
    await settle(2_000);
    expect(state.text).toBe('second');
    await settle(CLIPBOARD_CLEAR_MS);
    expect(state.text).toBe('');
  });

  it('asks for the copy to be concealed, and still clears it when that fails', async () => {
    const { state, system } = fake();
    const conceal = vi.fn(() => {
      throw new Error('no helper');
    });
    const clipboard = new GuardedClipboard(system, conceal);
    void clipboard.copy(LINE);
    await settle();
    expect(conceal).toHaveBeenCalledWith(LINE);
    void clipboard.clearOurs();
    await settle();
    expect(state.text).toBe('');
  });
});

describe('a copy that has started and is not on the clipboard yet', () => {
  it('makes a quit or a lock wait for it, then clears it', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    void clipboard.copyStarting();
    expect(clipboard.holdsCopy).toBe(true);
    void clipboard.clearOurs();
    await settle(300);
    state.text = LINE;
    void clipboard.noteCopy();
    await settle();
    expect(state.text).toBe('');
    expect(clipboard.holdsCopy).toBe(false);
  });

  it('is cleared even when the window never says it landed', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    void clipboard.copyStarting();
    state.text = LINE;
    void clipboard.clearOurs();
    await settle(COPY_LANDS_MS + 100);
    expect(state.text).toBe('');
  });

  it('guards the next copy as well', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    for (const text of ['first', 'second']) {
      void clipboard.copyStarting();
      state.text = text;
      void clipboard.noteCopy();
      await settle();
    }
    expect(clipboard.holdsCopy).toBe(true);
    void clipboard.clearOurs();
    // Each copy here is on the clipboard before its start is read, so each waits out
    // COPY_LANDS_MS for a change it cannot see, and the lock waits with it.
    await settle(COPY_LANDS_MS + 200);
    expect(state.text).toBe('');
  });
});

describe('a copy the page reports before the clipboard holds it', () => {
  // Measured on a Mac with a real Cmd+C: the page said it had copied, the main process read
  // the clipboard a millisecond later, and it still held what it held before. The words came after.
  const BEFORE = 'what the clipboard held before';
  const lands = (state: { text: string }, text: string, afterMs: number) =>
    setTimeout(() => {
      state.text = text;
    }, afterMs);

  it('waits for the words, then marks them and clears them at the deadline', async () => {
    const { state, system } = fake();
    const conceal = vi.fn();
    const clipboard = new GuardedClipboard(system, conceal);
    state.text = BEFORE;
    void clipboard.copyStarting();
    void clipboard.noteCopy();
    lands(state, LINE, 100);
    await settle(300);
    expect(conceal).toHaveBeenCalledWith(LINE);
    expect(conceal).not.toHaveBeenCalledWith(BEFORE);
    await settle(CLIPBOARD_CLEAR_MS);
    expect(state.text).toBe('');
  });

  it('waits for them on a clipboard that was empty', async () => {
    const { state, system } = fake();
    const conceal = vi.fn();
    const clipboard = new GuardedClipboard(system, conceal);
    void clipboard.copyStarting();
    void clipboard.noteCopy();
    lands(state, LINE, 100);
    await settle(300);
    expect(conceal).toHaveBeenCalledWith(LINE);
    await settle(CLIPBOARD_CLEAR_MS);
    expect(state.text).toBe('');
  });

  it('makes a quit or a lock just after wait for them, and clears them', async () => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    state.text = BEFORE;
    void clipboard.copyStarting();
    void clipboard.noteCopy();
    lands(state, LINE, 100);
    await settle(50);
    void clipboard.clearOurs();
    await settle(300);
    expect(state.text).toBe('');
    expect(state.cleared).toBe(1);
  });

  it('puts the marker back at once when the same words are copied again', async () => {
    const { state, system } = fake();
    const conceal = vi.fn();
    const clipboard = new GuardedClipboard(system, conceal);
    void clipboard.copyStarting();
    void clipboard.noteCopy();
    lands(state, LINE, 20);
    await settle(200);
    expect(conceal).toHaveBeenCalledWith(LINE);
    conceal.mockClear();
    void clipboard.copyStarting();
    void clipboard.noteCopy();
    await settle(100);
    expect(conceal).toHaveBeenCalledWith(LINE);
  });

  it('never marks what somebody else copied while it waits', async () => {
    const { state, system } = fake();
    const conceal = vi.fn();
    const clipboard = new GuardedClipboard(system, conceal);
    state.text = BEFORE;
    void clipboard.copyStarting();
    void clipboard.noteCopy();
    lands(state, LINE, 500);
    await settle(400);
    expect(conceal).not.toHaveBeenCalled();
    await settle(200);
    expect(conceal).toHaveBeenCalledWith(LINE);
    expect(conceal).not.toHaveBeenCalledWith(BEFORE);
  });

  it('notes what the clipboard holds when it has not changed within the wait', async () => {
    const { state, system } = fake();
    const conceal = vi.fn();
    const clipboard = new GuardedClipboard(system, conceal);
    state.text = LINE;
    void clipboard.copyStarting();
    void clipboard.noteCopy();
    await settle(COPY_LANDS_MS + 100);
    expect(conceal).toHaveBeenCalledWith(LINE);
    await settle(CLIPBOARD_CLEAR_MS);
    expect(state.text).toBe('');
  });
});

describe('a clipboard that does not answer', () => {
  it.each(['silent', 'broken'] as const)('is cleared anyway, and holds nothing up (%s)', async (fault) => {
    const { state, system } = fake();
    const clipboard = new GuardedClipboard(system);
    void clipboard.copy(LINE);
    await settle();
    state[fault] = true;
    let done = false;
    void clipboard.clearOurs().then(() => {
      done = true;
    });
    await settle(CLIPBOARD_ANSWER_MS + 10);
    expect(done).toBe(true);
    expect(state.cleared).toBe(1);
  });

  it('is never touched when nothing was copied here', async () => {
    const { state, system } = fake();
    state.silent = true;
    const clipboard = new GuardedClipboard(system);
    expect(clipboard.holdsCopy).toBe(false);
    void clipboard.clearOurs();
    await settle();
    expect(state.cleared).toBe(0);
  });
});
