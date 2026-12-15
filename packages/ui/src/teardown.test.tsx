// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';

import { App } from './App.js';
import { fakeBackend } from './fake-backend.js';
import type { Transport, TransportReply } from './transport.js';

afterEach(cleanup);

function pausable(path: string): {
  readonly transport: Transport;
  release(): void;
  readonly held: () => number;
} {
  const backend = fakeBackend();
  const waiting: (() => void)[] = [];

  return {
    transport: {
      async request(method: string, at: string, body?: unknown): Promise<TransportReply> {
        if (at.startsWith(path)) {
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
        return backend.request(method, at, body);
      },
    },
    release: () => {
      for (const resume of waiting.splice(0)) resume();
    },
    held: () => waiting.length,
  };
}

describe('a request that outlives its screen', () => {
  it('does not apply its answer once the journal has gone', async () => {
    const host = (globalThis as unknown as {
      process?: {
        on(event: 'unhandledRejection', handler: (reason: unknown) => void): void;
        off(event: 'unhandledRejection', handler: (reason: unknown) => void): void;
      };
    }).process;

    const rejections: unknown[] = [];
    const onRejection = (reason: unknown): void => {
      rejections.push(reason);
    };
    host?.on('unhandledRejection', onRejection);

    const { transport, release, held } = pausable('/entries/tags');
    render(<App transport={transport} />);

    await vi.waitFor(() => {
      expect(held()).toBeGreaterThan(0);
    });
    cleanup();

    await new Promise((resolve) => setTimeout(resolve, 0));

    const saved = Object.getOwnPropertyDescriptor(globalThis, 'window');
    // @ts-expect-error deliberately reproducing an environment that has gone
    delete globalThis.window;
    try {
      release();
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      if (saved !== undefined) Object.defineProperty(globalThis, 'window', saved);
      host?.off('unhandledRejection', onRejection);
    }

    expect(rejections).toEqual([]);
  });
});
