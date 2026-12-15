// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

import { RecentFilesHistory } from './Security.js';
import { useOsRecents } from './host-state.js';

afterEach(() => {
  cleanup();
  delete (globalThis as { wrenmi?: unknown }).wrenmi;
});

function host(state: {
  backend: 'xbel' | 'windows-recent' | 'none';
  caveat?: string;
  candidates?: number;
  removed?: number;
}): { calls: string[]; paths: (readonly string[] | undefined)[] } {
  const calls: string[] = [];
  const paths: (readonly string[] | undefined)[] = [];
  (globalThis as { wrenmi?: unknown }).wrenmi = {
    osRecents: (request: { op: string; paths?: readonly string[] }) => {
      calls.push(request.op);
      paths.push(request.paths);
      return Promise.resolve({
        backend: state.backend,
        ...(state.caveat === undefined ? {} : { caveat: state.caveat }),
        candidates: state.candidates ?? 2,
        removed: request.op === 'clear' ? (state.removed ?? 0) : 0,
      });
    },
  };
  return { calls, paths };
}

const CONTAINER = '/home/u/fixtures/scratch/vault';

function Harness({ containerPath }: { containerPath: string | undefined }) {
  const [recents] = useOsRecents(containerPath);
  return <RecentFilesHistory recents={recents} />;
}

function screenUnderTest(containerPath: string | undefined = CONTAINER) {
  return render(<Harness containerPath={containerPath} />);
}

describe('the OS recent-files statement', () => {
  it('says it removes only this journal, not the list', async () => {
    host({ backend: 'xbel' });
    screenUnderTest();
    await screen.findByText(/removes this container \(and only this container\) from/);
  });

  it('says it happens on its own, on every lock and at quit, and offers no button', async () => {
    host({ backend: 'xbel' });
    screenUnderTest();
    await screen.findByText(/whenever it locks or quits/);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('says what this platform keeps anyway', async () => {
    const caveat = 'Windows also records opened files in shell registry keys';
    host({ backend: 'windows-recent', caveat });
    screenUnderTest();
    await screen.findByText(new RegExp(caveat, 'i'));
  });

  it('promises nothing where nothing can be reached', async () => {
    host({ backend: 'none', caveat: 'macOS keeps its recent items in a store this application cannot edit safely.' });
    screenUnderTest();
    await screen.findByText(/cannot edit safely/i);
    expect(screen.queryByText(/whenever it locks or quits/)).toBeNull();
  });

  it('asks about the container the user has open', async () => {
    const host_ = host({ backend: 'xbel' });
    screenUnderTest();
    await screen.findByRole('region', { name: 'Recent-files history' });
    expect(host_.paths[0], 'describe was not told which container is open').toEqual([CONTAINER]);
    expect(host_.calls).toEqual(['describe']);
  });

  it('does not send the reader looking for a list that no longer exists', async () => {
    host({ backend: 'xbel' });
    screenUnderTest();
    await screen.findByRole('region', { name: 'Recent-files history' });
    expect(screen.queryByText(/remembered journals/i)).toBeNull();
    expect(screen.queryByText(/unlock screen/i)).toBeNull();
  });

  it('is absent entirely on a host with no such facility', () => {
    screenUnderTest();
    expect(screen.queryByRole('region', { name: 'Recent-files history' })).toBeNull();
  });
});
