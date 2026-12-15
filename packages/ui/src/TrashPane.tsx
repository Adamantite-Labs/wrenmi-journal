import { useEffect, useState } from 'react';

import type { EntryDetail, TrashUsage, VaultUsageResponse } from '@wrenmi/api-contract';

import { bytesOf } from './base64.js';
import { dateTimeText } from './dates.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { ReadOnlyBody } from './entry-embed.js';
import { count, size } from './format.js';
import { Fullness } from './FreeUpSpace.js';
import { T } from './terms.js';
import { call, type Transport } from './transport.js';
import type { Many } from './TrashTree.js';
import { BinIcon } from './BinIcon.js';
import { WrenmiTrashPicture } from './WrenmiMark.js';

const named = (title: string) => (title === '' ? 'Untitled' : title);

const TrashMark = ({ className }: { className?: string }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    aria-hidden="true"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.8"
    strokeLinecap="round"
    strokeLinejoin="round"
  >
    <path d="M4 6.5h16" />
    <path d="M9.5 6.5V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.7" />
    <path d="M6.5 6.5 7.3 19a1 1 0 0 0 1 1h7.4a1 1 0 0 0 1-1l.8-12.5" />
    <path d="M10.5 10v6M13.5 10v6" />
  </svg>
);

type Read =
  | { readonly state: 'loading' }
  | { readonly state: 'shown'; readonly entry: EntryDetail; readonly body: Uint8Array }
  | { readonly state: 'gone' };

export function TrashPane({
  transport,
  reading,
  empty,
  onBack,
  onRestore,
  onAskDestroy,
}: {
  transport: Transport;
  reading: string | null;
  empty: boolean;
  onBack: () => void;
  onRestore: (docId: string) => void;
  onAskDestroy: (docId: string) => void;
}) {
  return (
    <section className="trash-page" data-region="entry" aria-label="Trash">
      <header className="settings-page-head">
        <div className="settings-title">
          <h1>
            <TrashMark className="settings-title-mark" />
            Trash
          </h1>
        </div>
        <button type="button" className="secondary" onClick={onBack}>
          Back to the {T.journal}
        </button>
      </header>
      {reading === null ? (
        <div className="trash-empty-state">
          <WrenmiTrashPicture />
          {empty ? (
            <>
              <h2>Trash is empty</h2>
              <p>Entries you trash will appear here until you restore them or delete them forever.</p>
            </>
          ) : (
            <>
              <h2>Choose an entry to read it</h2>
              <p>Entries here stay in your {T.journal} until you delete them forever.</p>
            </>
          )}
        </div>
      ) : (
        <ErrorBoundary resetKey={reading}>
          <TrashReader key={reading} transport={transport} docId={reading} onRestore={onRestore} onAskDestroy={onAskDestroy} />
        </ErrorBoundary>
      )}
    </section>
  );
}

function TrashReader({
  transport,
  docId,
  onRestore,
  onAskDestroy,
}: {
  transport: Transport;
  docId: string;
  onRestore: (docId: string) => void;
  onAskDestroy: (docId: string) => void;
}) {
  const [read, setRead] = useState<Read>({ state: 'loading' });

  useEffect(() => {
    let current = true;
    void call<EntryDetail>(transport, 'GET', `/entries/${docId}`).then(
      (entry) => {
        if (!current) return;
        setRead(entry.deletedAt === null ? { state: 'gone' } : { state: 'shown', entry, body: bytesOf(entry.bodyState) });
      },
      () => {
        if (current) setRead({ state: 'gone' });
      },
    );
    return () => {
      current = false;
    };
  }, [transport, docId]);

  if (read.state === 'loading') return <div className="trash-reader" aria-busy="true" />;
  if (read.state === 'gone') {
    return (
      <div className="trash-empty-state">
        <p>This entry is no longer in the trash.</p>
      </div>
    );
  }
  const { entry, body } = read;
  const title = named(entry.title);
  return (
    <article className="trash-reader" aria-label={`${title}, in the trash`}>
      <div className="trash-reader-head">
        <h2 className="trash-reader-title">{title}</h2>
        <div className="row">
          <button type="button" className="secondary" onClick={() => onRestore(docId)}>
            Restore
          </button>
          <button type="button" className="danger" onClick={() => onAskDestroy(docId)}>
            Delete forever
          </button>
        </div>
      </div>
      <p className="hint trash-reader-when">
        Written {dateTimeText(entry.createdAt)} · trashed {dateTimeText(entry.deletedAt ?? entry.updatedAt)}
      </p>
      {entry.tags.length > 0 && (
        <ul className="tag-chips trash-reader-tags" aria-label="Tags on this entry">
          {entry.tags.map((tag) => (
            <li key={tag} className="tag-chip">
              {tag}
            </li>
          ))}
        </ul>
      )}
      <div
        className="editor-body trash-reader-body"
        onContextMenuCapture={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
      >
        <ReadOnlyBody state={body} transport={transport} title={title} />
      </div>
    </article>
  );
}

const files = (n: number) => `${count(n)} ${n === 1 ? 'file' : 'files'}`;

export function sayFiles(weight: Pick<TrashUsage, 'files' | 'keptFiles'>, notebook: boolean): string | null {
  const only = notebook ? 'only these entries show' : 'only this entry shows';
  const going = weight.files > 0 ? `Also deletes ${files(weight.files)} ${only}.` : '';
  const kept = weight.keptFiles > 0 ? `${files(weight.keptFiles)} other entries show ${weight.keptFiles === 1 ? 'is' : 'are'} kept.` : '';
  const said = [going, kept].filter((part) => part !== '').join(' ');
  return said === '' ? null : said;
}

export function DeleteForeverDialog({
  transport,
  what,
  label,
  onCancel,
  onConfirm,
}: {
  transport: Transport;
  what: Many;
  label: string | null;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const [now, setNow] = useState<VaultUsageResponse | null>(null);
  const [weight, setWeight] = useState<TrashUsage | null>(null);
  const query = [...what.entries.map((id) => `entry=${id}`), ...what.notebooks.map((id) => `notebook=${id}`)].join('&');
  useEffect(() => {
    let current = true;
    void Promise.all([
      call<VaultUsageResponse>(transport, 'GET', '/vault/usage'),
      call<TrashUsage>(transport, 'GET', `/entries/trash/usage?${query}`),
    ]).then(
      ([usage, weighed]) => {
        if (!current) return;
        setNow(usage);
        setWeight(weighed);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [transport, query]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onCancel();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onCancel]);

  const several = label === null;
  const total = what.entries.length + what.notebooks.length;
  const name = several
    ? `${String(total)} items`
    : what.notebooks.length > 0
      ? `“${named(label)}” and everything in it`
      : `“${named(label)}”`;
  const freed = weight === null ? 0 : weight.byteLength + weight.fileBytes;
  const saidFiles = weight === null ? null : sayFiles(weight, several || what.notebooks.length > 0);
  return (
    <div className="scrim">
      <div
        className="ingest-prompt card delete-forever"
        role="alertdialog"
        aria-modal="true"
        aria-label={several ? `Delete ${String(total)} items forever` : `Delete ${named(label)} forever`}
      >
        <h2 className="confirm-title">Delete {name} forever?</h2>
        {saidFiles !== null && <p>{saidFiles}</p>}
        {now !== null && weight !== null && (
          <>
            <p className="hint">Frees about {size(freed)}.</p>
            <Fullness now={now} freed={{ low: freed, high: freed }} />
          </>
        )}
        <p className="warn">This can’t be undone.</p>
        <div className="row modal-actions">
          <button type="button" className="secondary" autoFocus onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="danger" onClick={onConfirm}>
            <BinIcon />
            Delete forever
          </button>
        </div>
      </div>
    </div>
  );
}
