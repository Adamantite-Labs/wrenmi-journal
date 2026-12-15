import { useEffect, useId, useState, type ReactNode } from 'react';

import type { ChangeImageMetadataResponse, ImageMetadataDetail, ImageMetadataResponse } from '@wrenmi/api-contract';

import { call, type Transport } from './transport.js';

export async function imageMetadataOf(transport: Transport, blobId: string): Promise<readonly ImageMetadataDetail[] | null> {
  try {
    const got = await call<ImageMetadataResponse>(transport, 'GET', `/attachments/${blobId}/metadata`);
    return got.readable && got.details.length > 0 ? got.details : null;
  } catch {
    return null;
  }
}

export function useHasImageMetadata(transport: Transport, blobId: string, asking: boolean): boolean {
  const [has, setHas] = useState<{ readonly blobId: string; readonly has: boolean } | null>(null);
  useEffect(() => {
    if (!asking || has?.blobId === blobId) return;
    let live = true;
    void imageMetadataOf(transport, blobId).then((details) => {
      if (live) setHas({ blobId, has: details !== null });
    });
    return () => {
      live = false;
    };
  }, [asking, blobId, transport, has]);
  return has?.blobId === blobId && has.has;
}

const GROUPS: readonly (readonly [ImageMetadataDetail['group'], string])[] = [
  ['description', 'Description'],
  ['when', 'Dates'],
  ['camera', 'Camera'],
  ['location', 'Location'],
  ['other', 'Other'],
];

const HINTS: Partial<Record<ImageMetadataDetail['kind'], string>> = {
  date: 'Year-month-day and time, like 2024-05-01 14:30',
  location: 'Latitude, longitude, like 51.4779, -0.0015',
  number: 'A number, or a fraction like 1/250',
  integer: 'A whole number',
};

const REFUSED: Readonly<Record<string, string>> = {
  'invalid-value': 'That value is not one this detail can hold.',
  'not-editable': 'This detail cannot be changed, only removed.',
  'not-found': 'This detail is no longer in the picture.',
  unreadable: 'This picture could not be changed.',
  'too-large': 'That is too long for this picture to hold.',
  unchanged: 'Nothing changed.',
};

function Mark({ children }: { readonly children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" width={16} height={16} aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinecap="round" strokeLinejoin="round">
      {children}
    </svg>
  );
}

const PENCIL = (
  <Mark>
    <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
    <path d="m15 5 4 4" />
  </Mark>
);

const BIN = (
  <Mark>
    <path d="M3 6h18" />
    <path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" />
    <path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" />
  </Mark>
);

const CROSS = (
  <Mark>
    <path d="M18 6 6 18" />
    <path d="m6 6 12 12" />
  </Mark>
);

export function ImageMetadataDialog({
  transport,
  blobId: first,
  name,
  onChanged,
  onClose,
  locked = false,
}: {
  readonly transport: Transport;
  readonly blobId: string;
  readonly name: string;
  readonly locked?: boolean;
  readonly onChanged: (now: string) => void;
  readonly onClose: () => void;
}) {
  const heading = useId();
  const [blobId, setBlobId] = useState(first);
  const [details, setDetails] = useState<readonly ImageMetadataDetail[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<{ readonly id: string; readonly value: string } | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    void call<ImageMetadataResponse>(transport, 'GET', `/attachments/${first}/metadata`).then(
      (got) => {
        if (live) setDetails(got.details);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [transport, first]);

  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || busy) return;
      event.stopPropagation();
      if (editing !== null) setEditing(null);
      else if (removing !== null) setRemoving(null);
      else onClose();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [busy, editing, removing, onClose]);

  const change = async (body: { readonly id: string; readonly value: string } | { readonly id: string; readonly remove: true }): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setSaid(null);
    try {
      const got = await call<ChangeImageMetadataResponse>(transport, 'POST', `/attachments/${blobId}/metadata`, body);
      setDetails(got.details);
      if (got.outcome === 'changed') {
        setBlobId(got.now);
        onChanged(got.now);
        setEditing(null);
        setRemoving(null);
        setSaid('remove' in body ? 'Removed.' : 'Saved.');
      } else {
        setSaid(REFUSED[got.outcome] ?? 'Not saved. Try again.');
      }
    } catch {
      setSaid('Not saved. Try again.');
    } finally {
      setBusy(false);
    }
  };

  const row = (detail: ImageMetadataDetail) => {
    const isEditing = editing?.id === detail.id;
    const isRemoving = removing === detail.id;
    return (
      <li key={detail.id} className="image-meta-row" data-testid="image-meta-row">
        <span className="image-meta-label">{detail.label}</span>
        {isEditing ? (
          <form
            className="image-meta-edit"
            onSubmit={(e) => {
              e.preventDefault();
              void change({ id: detail.id, value: editing.value });
            }}
          >
            <input
              autoFocus
              aria-label={detail.label}
              value={editing.value}
              maxLength={2000}
              onChange={(e) => setEditing({ id: detail.id, value: e.currentTarget.value })}
            />
            {HINTS[detail.kind] !== undefined && <span className="hint">{HINTS[detail.kind]}</span>}
            <span className="row">
              <button type="submit" disabled={busy || editing.value.trim() === ''}>
                Save
              </button>
              <button type="button" className="secondary" onClick={() => setEditing(null)}>
                Cancel
              </button>
            </span>
          </form>
        ) : (
          <span className="image-meta-value">{detail.value === '' ? '—' : detail.value}</span>
        )}
        {!isEditing && !isRemoving && !locked && (
          <span className="image-meta-actions">
            {detail.edit !== undefined && (
              <button
                type="button"
                className="icon-button"
                aria-label={`Edit ${detail.label}`}
                title="Edit"
                disabled={busy}
                onClick={() => {
                  setRemoving(null);
                  setEditing({ id: detail.id, value: detail.edit ?? '' });
                }}
              >
                {PENCIL}
              </button>
            )}
            <button
              type="button"
              className="icon-button"
              aria-label={`Remove ${detail.label}`}
              title="Remove"
              disabled={busy}
              onClick={() => {
                setEditing(null);
                setRemoving(detail.id);
              }}
            >
              {BIN}
            </button>
          </span>
        )}
        {isRemoving && (
          <span className="image-meta-confirm">
            <span>Remove from the picture?</span>
            <button type="button" className="danger" disabled={busy} onClick={() => void change({ id: detail.id, remove: true })}>
              Remove
            </button>
            <button type="button" className="secondary" onClick={() => setRemoving(null)}>
              Keep
            </button>
          </span>
        )}
      </li>
    );
  };

  return (
    <div className="scrim" onContextMenu={(e) => e.stopPropagation()}>
      <div
        className="ingest-prompt card image-meta"
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <header className="image-meta-head">
          <span>
            <h2 id={heading}>Details</h2>
            <p className="hint image-meta-for" title={name}>
              {name}
            </p>
          </span>
          <button type="button" className="icon-button image-meta-close" aria-label="Close" title="Close (Esc)" disabled={busy} onClick={onClose}>
            {CROSS}
          </button>
        </header>
        {failed ? (
          <p className="failed" role="alert">
            The details could not be read.
          </p>
        ) : details === null ? (
          <p className="hint">Reading the details…</p>
        ) : details.length === 0 ? (
          <p className="hint">This picture carries no details.</p>
        ) : (
          <div className="image-meta-body">
            {GROUPS.map(([group, title]) => {
              const here = details.filter((d) => d.group === group);
              if (here.length === 0) return null;
              return (
                <section key={group} className="image-meta-group" aria-label={title}>
                  <h3>{title}</h3>
                  <ul>{here.map(row)}</ul>
                </section>
              );
            })}
          </div>
        )}
        <p className="hint image-meta-note" role="status">
          {said ?? 'Changes are saved into the picture itself and cannot be undone.'}
        </p>
      </div>
    </div>
  );
}
