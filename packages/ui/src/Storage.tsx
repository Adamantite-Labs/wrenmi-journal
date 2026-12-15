import { useCallback, useEffect, useState } from 'react';

import type { StoredAttachmentsResponse, TrashUsage, VersionUsage, VersionUsageByEntry } from '@wrenmi/api-contract';

import { fileKindOf } from './file-kinds.js';
import { freeUpSteps } from './FreeUpSpace.js';
import { count, size } from './format.js';
import type { AttachmentFilter } from './ManageAttachments.js';
import { T } from './terms.js';
import { call, type Transport } from './transport.js';
import { useUsage } from './Usage.js';

export type StorageKind = 'images' | 'audio' | 'files' | 'history' | 'trash' | 'entries';

const LABELS: Readonly<Record<StorageKind, string>> = {
  images: 'Images',
  audio: 'Audio',
  files: 'Files',
  history: 'History',
  trash: 'Trash',
  entries: 'Entries',
};

export interface StorageBreakdown {
  readonly kinds: Readonly<Record<StorageKind, number>>;
  readonly usedBytes: number;
  readonly freeBytes: number;
  readonly regionBytes: number;
}

export function breakdown(input: {
  readonly usedBytes: number;
  readonly regionBytes: number;
  readonly headroomBytes: number;
  readonly attachments: readonly {
    readonly mediaType: string;
    readonly name: string | null;
    readonly byteLength: number;
    readonly storedBytes?: number | undefined;
  }[];
  readonly historyBytes: number;
  readonly trashBytes: number;
}): StorageBreakdown {
  let images = 0;
  let audio = 0;
  let files = 0;
  for (const a of input.attachments) {
    const kind = fileKindOf(a.mediaType, a.name).kind;
    const takes = a.storedBytes ?? a.byteLength;
    if (kind === 'image') images += takes;
    else if (kind === 'audio') audio += takes;
    else files += takes;
  }
  const parts = { images, audio, files, history: input.historyBytes, trash: input.trashBytes };
  const named = Object.values(parts).reduce((sum, n) => sum + n, 0);
  const scale = named > input.usedBytes && named > 0 ? input.usedBytes / named : 1;
  const scaled = Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.floor(v * scale)])) as Record<
    Exclude<StorageKind, 'entries'>,
    number
  >;
  const entries = Math.max(0, input.usedBytes - Object.values(scaled).reduce((sum, n) => sum + n, 0));
  return {
    kinds: { ...scaled, entries },
    usedBytes: input.usedBytes,
    freeBytes: input.headroomBytes,
    regionBytes: input.regionBytes,
  };
}

export type StorageDestination =
  | { readonly to: 'attachments'; readonly filter: AttachmentFilter }
  | { readonly to: 'history' }
  | { readonly to: 'trash' };

const DESTINATIONS: Readonly<Partial<Record<StorageKind, StorageDestination>>> = {
  images: { to: 'attachments', filter: 'photos' },
  audio: { to: 'attachments', filter: 'audio' },
  files: { to: 'attachments', filter: 'files' },
  history: { to: 'history' },
  trash: { to: 'trash' },
};

const ORDER: readonly StorageKind[] = ['images', 'audio', 'files', 'history', 'trash', 'entries'];

export function StorageOverview({
  transport,
  revision,
  onGo,
  onFreeUp,
}: {
  readonly transport: Transport;
  readonly revision: number;
  readonly onGo: (to: StorageDestination) => void;
  readonly onFreeUp?: (() => void) | undefined;
}) {
  const usage = useUsage(transport, revision);
  const [parts, setParts] = useState<{
    attachments: StoredAttachmentsResponse['attachments'];
    history: number;
    trash: number;
    freeable: boolean;
  } | null>(null);

  useEffect(() => {
    let live = true;
    void Promise.all([
      call<StoredAttachmentsResponse>(transport, 'GET', '/attachments'),
      call<VersionUsage>(transport, 'GET', '/entries/versions'),
      call<TrashUsage>(transport, 'GET', '/entries/trash/usage'),
    ])
      .then(([listed, history, trash]) => {
        if (live)
          setParts({
            attachments: listed.attachments,
            history: history.byteLength,
            trash: trash.byteLength,
            freeable: freeUpSteps(listed.attachments, history.count, trash.count).length > 0,
          });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [transport, revision]);

  if (usage === null) return <p className="hint">Reading…</p>;
  const percent = Math.round(usage.fraction * 100);
  const weighed =
    parts === null
      ? null
      : breakdown({
          usedBytes: usage.usedBytes,
          regionBytes: usage.regionBytes,
          headroomBytes: usage.headroomBytes,
          attachments: parts.attachments,
          historyBytes: parts.history,
          trashBytes: parts.trash,
        });

  return (
    <article className="card storage-overview">
      <p className="storage-headline">
        {usage.full ? (
          <strong>This {T.journal} is full.</strong>
        ) : (
          <>
            <strong>
              This {T.journal} is {percent}% full
            </strong>
            {' · '}room for about {count(usage.headroomTextEntries)} more entries
          </>
        )}
      </p>
      <div className="storage-bar" role="img" aria-label={`This ${T.journal} is ${String(percent)} per cent full`}>
        {weighed !== null &&
          ORDER.map((kind) =>
            weighed.kinds[kind] > 0 ? (
              <span
                key={kind}
                className={`storage-seg seg-${kind}`}
                style={{ width: `${String((weighed.kinds[kind] / Math.max(1, usage.regionBytes)) * 100)}%` }}
              />
            ) : null,
          )}
      </div>
      {weighed !== null && (
        <ul className="storage-legend" aria-label={`What takes the room in this ${T.journal}`}>
          {ORDER.filter((kind) => kind === 'entries' || weighed.kinds[kind] > 0).map((kind) => {
            const go = DESTINATIONS[kind];
            const inner = (
              <>
                <span className={`storage-swatch seg-${kind}`} aria-hidden="true" />
                <span className="storage-kind">{LABELS[kind]}</span>
                <span className="storage-size">{size(weighed.kinds[kind])}</span>
              </>
            );
            return (
              <li key={kind}>
                {go === undefined || weighed.kinds[kind] === 0 ? (
                  <span className="storage-item" title={kind === 'entries' ? 'Your entries, and the index that searches them' : undefined}>
                    {inner}
                  </span>
                ) : (
                  <button type="button" className="storage-item link" onClick={() => onGo(go)}>
                    {inner}
                  </button>
                )}
              </li>
            );
          })}
          <li>
            <span className="storage-item">
              <span className="storage-swatch seg-free" aria-hidden="true" />
              <span className="storage-kind">Free</span>
              <span className="storage-size">{size(weighed.freeBytes)}</span>
            </span>
          </li>
        </ul>
      )}
      <p className="hint">
        Room freed here goes back to this {T.journal}. The {T.container} file does not shrink.
      </p>
      {onFreeUp !== undefined && (
        <div className="row storage-free-up">
          <button
            type="button"
            disabled={parts?.freeable === false}
            aria-describedby={parts?.freeable === false ? 'storage-nothing-free' : undefined}
            onClick={onFreeUp}
          >
            Free up space…
          </button>
          {parts?.freeable === false && (
            <p className="hint" id="storage-nothing-free">
              Nothing to free up: every file is as small as it gets, and there is no history or trash.
            </p>
          )}
        </div>
      )}
    </article>
  );
}

export function EntryHistoryList({
  transport,
  onOpenEntry,
  onChanged,
}: {
  readonly transport: Transport;
  readonly onOpenEntry: (docId: string) => void;
  readonly onChanged: () => void;
}) {
  const [listed, setListed] = useState<VersionUsageByEntry['entries'] | null>(null);
  const [failed, setFailed] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const load = useCallback(() => {
    call<VersionUsageByEntry>(transport, 'GET', '/entries/versions/by-entry')
      .then((got) => setListed(got.entries))
      .catch(() => setFailed(true));
  }, [transport]);
  useEffect(load, [load]);

  const clear = async (docId: string): Promise<void> => {
    try {
      await call(transport, 'DELETE', `/entries/${docId}/versions`);
      setAsking(null);
      load();
      onChanged();
    } catch {
      setFailed(true);
    }
  };

  if (failed) return <p className="save-state failed" role="alert">The history could not be read.</p>;
  if (listed === null) return <p className="hint">Reading…</p>;
  if (listed.length === 0) return <p className="hint">No entry has any earlier versions kept.</p>;

  return (
    <ul className="history-list" aria-label="Entries by the room their history takes">
      {listed.map((entry) => (
        <li key={entry.docId}>
          <button type="button" className="link history-title" onClick={() => onOpenEntry(entry.docId)}>
            {entry.title.trim() === '' ? 'Untitled' : entry.title}
          </button>
          {entry.trashed && <span className="hint"> · in the trash</span>}
          <span className="history-weight">
            {count(entry.count)} {entry.count === 1 ? 'version' : 'versions'} · {size(entry.byteLength)}
          </span>
          {asking === entry.docId ? (
            <span className="row" role="group" aria-label={`Clear the history of ${entry.title}`}>
              <span className="hint">The entry stays as it is now. This cannot be undone.</span>
              <button type="button" className="danger" onClick={() => void clear(entry.docId)}>
                Clear
              </button>
              <button type="button" className="secondary" onClick={() => setAsking(null)}>
                Cancel
              </button>
            </span>
          ) : (
            <button type="button" className="secondary" onClick={() => setAsking(entry.docId)}>
              Clear history…
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
