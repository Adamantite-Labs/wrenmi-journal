import { useEffect, useState } from 'react';

import { hostFacts, osRecents, type HostFacts, type OsRecentsState } from './transport.js';

export function useHostFacts(): HostFacts | undefined {
  const [facts, setFacts] = useState<HostFacts | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void hostFacts()?.then((got) => {
      if (live) setFacts(got);
    });
    return () => {
      live = false;
    };
  }, []);
  return facts;
}

export function useOsRecents(
  containerPath: string | undefined,
): [OsRecentsState | undefined, (next: OsRecentsState) => void] {
  const [recents, setRecents] = useState<OsRecentsState | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void osRecents('describe', containerPath === undefined ? [] : [containerPath])?.then(
      (state) => {
        if (live) setRecents(state);
      },
    );
    return () => {
      live = false;
    };
  }, [containerPath]);
  return [recents, setRecents];
}
