// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { createRoot, type Root } from 'react-dom/client';

import { Toast } from './Toast.js';

afterEach(cleanup);

describe('a floating notice', () => {
  it('stays closed when closed before its effects have run', async () => {
    const flags = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined };
    const was = flags.IS_REACT_ACT_ENVIRONMENT;
    flags.IS_REACT_ACT_ENVIRONMENT = false;
    const host = document.createElement('div');
    document.body.append(host);
    let root: Root | undefined;
    try {
      let pressedBeforeEffects = false;
      const observer = new MutationObserver(() => {
        const close = document.body.querySelector<HTMLButtonElement>('button[aria-label="Dismiss"]');
        if (close === null || pressedBeforeEffects) return;
        pressedBeforeEffects = true;
        close.click();
      });
      observer.observe(document.body, { childList: true, subtree: true });
      root = createRoot(host);
      root.render(
        <Toast tone="accent" mark={null} title="Journal locked" lifeMs={10_000}>
          Locked after 1 minute of inactivity.
        </Toast>,
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      observer.disconnect();
      expect(pressedBeforeEffects).toBe(true);
      expect(document.body.querySelector('.toast')).toBeNull();
    } finally {
      root?.unmount();
      host.remove();
      flags.IS_REACT_ACT_ENVIRONMENT = was;
    }
  });

  it('comes back for a new notice, and starts its time again', async () => {
    const shown = (title: string, lifeMs: number | null = 10_000) => (
      <Toast tone="accent" mark={null} title={title} lifeMs={lifeMs} />
    );
    const { rerender } = render(shown('Journal locked'));
    await act(async () => screen.getByRole('button', { name: 'Dismiss' }).click());
    expect(screen.queryByText('Journal locked')).toBeNull();

    rerender(shown('Backup saved'));
    expect(await screen.findByText('Backup saved')).toBeTruthy();
  });

  it('goes by itself after its time, and tells whoever is listening', async () => {
    let told = 0;
    render(<Toast tone="good" mark={null} title="Import complete" lifeMs={20} onClose={() => (told += 1)} />);
    expect(screen.getByText('Import complete')).toBeTruthy();
    await act(() => new Promise((resolve) => setTimeout(resolve, 60)));
    expect(screen.queryByText('Import complete')).toBeNull();
    expect(told).toBe(1);
  });
});
