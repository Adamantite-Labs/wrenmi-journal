import { describe, expect, it } from 'vitest';

import { CLIPBOARD_CLEAR_MS, ClipboardGuard, concealedFormat } from './clipboard-guard.js';

const T0 = 1_000_000;

describe('taking back what the application copied', () => {
  it('does nothing before the deadline', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS - 1, 'a line from an entry')).toBe('nothing');
  });

  it('clears at the deadline', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS, 'a line from an entry')).toBe('clear');
  });

  it('never clears a copy that came from somewhere else', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS, 'somebody else’s bank details')).toBe('nothing');
  });

  it('stays disarmed once the clipboard has moved on', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, 'a line from an entry');
    guard.decide(T0 + 1, 'something else');
    expect(guard.armed).toBe(false);
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS, 'a line from an entry')).toBe('nothing');
  });

  it('does nothing at all when nothing was copied', () => {
    const guard = new ClipboardGuard();
    expect(guard.decide(T0, 'anything')).toBe('nothing');
    expect(guard.decideOnLock('anything')).toBe('nothing');
  });

  it('clears only once', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, 'x');
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS, 'x')).toBe('clear');
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS * 2, 'x')).toBe('nothing');
  });
});

describe('locking is a deadline of its own', () => {
  it('clears on lock even though the timer has not run out', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.decideOnLock('a line from an entry')).toBe('clear');
  });

  it('still refuses to clear somebody else’s copy', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.decideOnLock('somebody else’s bank details')).toBe('nothing');
  });
});

describe('a clipboard that could not be read', () => {
  it('is cleared while a copy is being guarded, and left alone otherwise', () => {
    const guard = new ClipboardGuard();
    expect(guard.decideOnLock(null)).toBe('nothing');
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS - 1, null)).toBe('nothing');
    expect(guard.decide(T0 + CLIPBOARD_CLEAR_MS, null)).toBe('clear');
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.decideOnLock(null)).toBe('clear');
  });

  it('is cleared when the copy itself could not be read back', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, null);
    expect(guard.armed).toBe(true);
    expect(guard.decideOnLock('something')).toBe('clear');
  });
});

describe('what the guard holds', () => {
  it('is exactly the text it noted, while armed', () => {
    const guard = new ClipboardGuard();
    expect(guard.holds('a line from an entry')).toBe(false);
    guard.noteCopy(T0, 'a line from an entry');
    expect(guard.holds('a line from an entry')).toBe(true);
    expect(guard.holds('somebody else’s words')).toBe(false);
    guard.disarm();
    expect(guard.holds('a line from an entry')).toBe(false);
  });

  it('is nothing in particular when the copy could not be read', () => {
    const guard = new ClipboardGuard();
    guard.noteCopy(T0, null);
    expect(guard.holds('somebody else’s words')).toBe(false);
  });
});

describe('the concealed-type marker', () => {
  it('asks managers to skip the item on macOS, where writing it is measured to keep the text', () => {
    expect(concealedFormat('darwin')).toBe('org.nspasteboard.ConcealedType');
  });

  it('writes nothing on Windows until it is measured there', () => {
    expect(concealedFormat('win32')).toBeUndefined();
  });

  it('claims nothing on a platform with no such convention', () => {
    expect(concealedFormat('linux')).toBeUndefined();
    expect(concealedFormat('freebsd')).toBeUndefined();
  });
});
