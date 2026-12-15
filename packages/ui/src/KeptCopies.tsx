import { useEffect, useState } from 'react';

import type { KeptBy, KeptCopiesResponse } from '@wrenmi/api-contract';

import { InfoMark } from './SaveLocation.js';
import { call, type Transport } from './transport.js';

const SYNCED_BY: Record<Exclude<KeptBy, 'snapshots'>, string> = {
  dropbox: 'Dropbox',
  onedrive: 'OneDrive',
  'icloud-drive': 'iCloud Drive',
  'google-drive': 'Google Drive',
  box: 'Box',
  'proton-drive': 'Proton Drive',
  nextcloud: 'Nextcloud or ownCloud',
  syncthing: 'Syncthing',
  'cloud-drive': 'A cloud drive',
};

export function keptCopiesLine(keptBy: KeptBy): string {
  const where =
    keptBy === 'snapshots'
      ? 'This disk takes snapshots, which keep earlier versions of this file.'
      : `${SYNCED_BY[keptBy]} syncs this folder and may keep earlier versions of this file.`;
  return `${where} Two versions show which parts of the file changed in between.`;
}

// Asked of the folder alone, so it is the same whatever the file holds and before any password.
export function useKeptCopies(transport: Transport, path: string): KeptBy | null {
  const [keptBy, setKeptBy] = useState<KeptBy | null>(null);

  useEffect(() => {
    setKeptBy(null);
    if (path === '') return;
    let live = true;
    const timer = setTimeout(() => {
      void call<KeptCopiesResponse>(transport, 'POST', '/vault/kept-copies', { path })
        .then((answer) => {
          if (live) setKeptBy(answer.keptBy);
        })
        .catch(() => undefined);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [path, transport]);

  return keptBy;
}

export function KeptCopiesNote({ transport, path }: { transport: Transport; path: string }) {
  const keptBy = useKeptCopies(transport, path);
  if (keptBy === null) return null;
  return (
    <p className="kept-copies" role="note" data-kept-by={keptBy}>
      <InfoMark size={16} />
      <span>{keptCopiesLine(keptBy)}</span>
    </p>
  );
}
