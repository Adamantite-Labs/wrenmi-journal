// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';

const copied: string[] = [];
vi.mock('./copy.js', () => ({
  copyText: (text: string) => {
    copied.push(text);
    return true;
  },
}));

import { RecoveryWordsShown, threePositions } from './RecoveryWordsShown.js';

afterEach(cleanup);

const WORDS = Array.from({ length: 24 }, (_, i) => `w${String(i + 1)}`);

describe('recovery words, shown once', () => {
  it('asks for three different words, in order', () => {
    let n = 0;
    const repeating = () => new Uint32Array([[5, 5, 2, 23, 2][n++ % 5]!]);
    expect(threePositions(24, repeating)).toEqual([2, 5, 23]);
    for (let i = 0; i < 50; i += 1) {
      const at = threePositions(24);
      expect(new Set(at).size).toBe(3);
      expect([...at].sort((a, b) => a - b)).toEqual(at);
      expect(at.every((p) => p >= 0 && p < 24)).toBe(true);
    }
  });

  it('copies all 24 in order through the guarded copy, and says the clipboard clears in thirty seconds', async () => {
    render(<RecoveryWordsShown words={WORDS} onDone={() => undefined} />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy all' }));
    expect(copied.at(-1)).toBe(WORDS.join(' '));
    expect(screen.getByRole('status').textContent).toBe('Copied. Clipboard clears in 30 seconds.');
    expect(screen.getByRole('button', { name: 'Copied ✓' })).toBeTruthy();
  });

  it('finishes only when the three words asked are right, in any case', async () => {
    const done = vi.fn();
    render(<RecoveryWordsShown words={WORDS} label="Journal 2" onDone={done} />);
    expect(screen.getByRole('dialog', { name: 'Recovery words for Journal 2' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Next' }));
    const fields = screen.getAllByRole('textbox');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(done).not.toHaveBeenCalled();
    for (const field of fields) {
      const n = /Word (\d+)/.exec(field.closest('label')!.textContent!)![1]!;
      await userEvent.type(field, ` W${n} `);
    }
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(done).toHaveBeenCalledOnce();
  });
});
