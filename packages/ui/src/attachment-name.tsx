import { useEffect, useRef, useState } from 'react';

import type { AttachmentAbout, RenameAttachmentResponse } from '@wrenmi/api-contract';

import { useDetailChanges } from './file-details.js';
import { call, type Transport } from './transport.js';

const RENAMED = 'wrenmi:attachment-renamed';

interface Renamed {
  readonly blobId: string;
  readonly name: string | null;
}

function announce(detail: Renamed): void {
  window.dispatchEvent(new CustomEvent<Renamed>(RENAMED, { detail }));
}

export function useRenames(blobId: string, onRenamed: (name: string | null) => void): void {
  const latest = useRef(onRenamed);
  latest.current = onRenamed;
  useEffect(() => {
    const heard = (event: Event): void => {
      const detail = (event as CustomEvent<Renamed>).detail;
      if (detail.blobId === blobId) latest.current(detail.name);
    };
    window.addEventListener(RENAMED, heard);
    return () => window.removeEventListener(RENAMED, heard);
  }, [blobId]);
}

export async function renameAttachment(
  transport: Transport,
  blobId: string,
  name: string | null,
): Promise<string | null> {
  const kept = await call<RenameAttachmentResponse>(transport, 'PUT', `/attachments/${blobId}/name`, {
    name: name === null || name.trim() === '' ? null : name,
  });
  announce({ blobId, name: kept.name });
  return kept.name;
}

export function useFileAbout(transport: Transport, blobId: string): AttachmentAbout | null {
  const [about, setAbout] = useState<AttachmentAbout | null>(null);
  const via = useRef(transport);
  via.current = transport;
  useEffect(() => {
    let live = true;
    setAbout(null);
    call<AttachmentAbout>(via.current, 'GET', `/attachments/${blobId}/about`)
      .then((got) => {
        if (live) setAbout({ ...got, name: got.name ?? null });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [blobId]);
  useRenames(blobId, (name) => setAbout((was) => (was === null ? was : { ...was, name })));
  useDetailChanges(blobId, (details) => setAbout((was) => (was === null ? was : { ...was, details })));
  return about;
}

export function useOwnName(transport: Transport, blobId: string): string | null {
  return useFileAbout(transport, blobId)?.name ?? null;
}

export function RenameField({
  name,
  label,
  onDone,
  onRename,
}: {
  readonly name: string;
  readonly label: string;
  readonly onDone: () => void;
  readonly onRename: (next: string | null) => Promise<void>;
}) {
  const [value, setValue] = useState(name);
  const settled = useRef(false);
  const commit = (): void => {
    if (settled.current) return;
    settled.current = true;
    const next = value.trim();
    if (next === name.trim()) {
      onDone();
      return;
    }
    void onRename(next === '' ? null : next).finally(onDone);
  };
  return (
    <input
      className="attachment-rename"
      aria-label={label}
      value={value}
      maxLength={255}
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onChange={(event) => setValue(event.currentTarget.value)}
      onBlur={commit}
      onKeyDown={(event) => {
        event.stopPropagation();
        if (event.key === 'Enter') {
          event.preventDefault();
          commit();
        } else if (event.key === 'Escape') {
          event.preventDefault();
          settled.current = true;
          onDone();
        }
      }}
    />
  );
}
