import type { ReactNode } from 'react';

import { useHostFacts } from './host-state.js';
import { T } from './terms.js';

export function AppFoot({ children }: { readonly children?: ReactNode }) {
  const version = useHostFacts()?.version;
  return (
    <footer className="app-foot">
      <p>{version === undefined ? T.App : `${T.App} · v${version}`}</p>
      {children}
    </footer>
  );
}
