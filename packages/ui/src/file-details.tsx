import { useEffect, useId, useRef, useState } from 'react';

import type { AttachmentDetails, TagsResponse } from '@wrenmi/api-contract';

import { TagField } from './TagField.js';
import { call, type Transport } from './transport.js';

export const NO_DETAILS: AttachmentDetails = { description: null, tags: [], source: null };

const CHANGED = 'wrenmi:attachment-details';

interface Changed {
  readonly blobId: string;
  readonly details: AttachmentDetails;
}

export function useDetailChanges(blobId: string, onChanged: (details: AttachmentDetails) => void): void {
  const latest = useRef(onChanged);
  latest.current = onChanged;
  useEffect(() => {
    const heard = (event: Event): void => {
      const detail = (event as CustomEvent<Changed>).detail;
      if (detail.blobId === blobId) latest.current(detail.details);
    };
    window.addEventListener(CHANGED, heard);
    return () => window.removeEventListener(CHANGED, heard);
  }, [blobId]);
}

export function useAllDetailChanges(onChanged: (blobId: string, details: AttachmentDetails) => void): void {
  const latest = useRef(onChanged);
  latest.current = onChanged;
  useEffect(() => {
    const heard = (event: Event): void => {
      const detail = (event as CustomEvent<Changed>).detail;
      latest.current(detail.blobId, detail.details);
    };
    window.addEventListener(CHANGED, heard);
    return () => window.removeEventListener(CHANGED, heard);
  }, []);
}

export async function setFileDetails(
  transport: Transport,
  blobId: string,
  patch: { readonly description?: string | null; readonly tags?: readonly string[] },
): Promise<AttachmentDetails> {
  const kept = await call<AttachmentDetails>(transport, 'PUT', `/attachments/${blobId}/details`, {
    ...(patch.description === undefined ? {} : { description: patch.description === null || patch.description.trim() === '' ? null : patch.description }),
    ...(patch.tags === undefined ? {} : { tags: [...patch.tags] }),
  });
  window.dispatchEvent(new CustomEvent<Changed>(CHANGED, { detail: { blobId, details: kept } }));
  return kept;
}

export function siteOfSource(details: AttachmentDetails | undefined): string | null {
  if (details?.source == null) return null;
  try {
    return new URL(details.source.address).hostname;
  } catch {
    return null;
  }
}

export function FileSaid({ details }: { readonly details: AttachmentDetails | undefined }) {
  if (details === undefined) return null;
  const site = siteOfSource(details);
  if (details.description === null && details.tags.length === 0 && site === null) return null;
  return (
    <span className="file-said">
      {site !== null && (
        <span className="file-web" title={details.source?.address}>
          <svg viewBox="0 0 24 24" width="12" height="12" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
          </svg>
          Web · {site}
        </span>
      )}
      {details.description !== null && <span className="file-description">{details.description}</span>}
      {details.tags.length > 0 && (
        <span className="file-tags" aria-label="Tags">
          {details.tags.map((tag) => (
            <span key={tag} className="tag-chip">
              {tag}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

export type DetailPatch = { readonly title?: string | null; readonly description?: string | null; readonly tags?: readonly string[] };

export function FileDetailsDialog({
  name,
  what,
  details,
  title = null,
  naming = 'title',
  transport,
  onSave,
  onClose,
}: {
  readonly name: string;
  readonly what: 'title' | 'description' | 'about' | 'tags';
  readonly details: AttachmentDetails;
  readonly title?: string | null;
  readonly naming?: 'title' | 'name';
  readonly transport: Transport;
  readonly onSave: (patch: DetailPatch) => Promise<void>;
  readonly onClose: () => void;
}) {
  const [titleText, setTitleText] = useState(title ?? '');
  const [description, setDescription] = useState(details.description ?? '');
  const [tags, setTags] = useState<readonly string[]>(details.tags);
  const [failed, setFailed] = useState(false);
  const [knownTags, setKnownTags] = useState<readonly string[]>([]);
  const heading = useId();
  useEffect(() => {
    if (what !== 'tags') return;
    let live = true;
    void call<TagsResponse>(transport, 'GET', '/entries/tags').then(
      (got) => {
        if (live) setKnownTags(got.tags);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [what, transport]);
  const save = (): void => {
    setFailed(false);
    const named = titleText.trim() === '' ? null : titleText.trim();
    const patch: DetailPatch =
      what === 'title'
        ? { title: named }
        : what === 'description'
          ? { description }
          : what === 'about'
            ? {
                ...(named !== title ? { title: named } : {}),
                ...(description !== (details.description ?? '') ? { description } : {}),
              }
            : { tags };
    void onSave(patch).then(onClose, () => setFailed(true));
  };
  return (
    <div className="scrim">
      <form
        className="ingest-prompt card file-details-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') onClose();
        }}
      >
        <h2 id={heading}>{what === 'title' ? 'Title' : what === 'description' ? 'Description' : what === 'about' ? (naming === 'name' ? 'Name and description' : 'Title and description') : 'Tags'}</h2>
        <p className="hint file-details-for" title={name}>
          {name}
        </p>
        {what === 'tags' ? (
          <TagField tags={tags} known={knownTags} onChange={setTags} />
        ) : (
          <>
            {what !== 'description' && (
              <label className="field">
                <span className="field-label">{naming === 'name' ? 'Name' : what === 'about' ? 'Title (optional)' : 'Title'}</span>
                <input type="text" autoFocus maxLength={1024} value={titleText} onChange={(e) => setTitleText(e.currentTarget.value)} />
              </label>
            )}
            {what !== 'title' && (
              <label className="field">
                <span className="field-label">{what === 'about' ? 'Description (optional)' : 'Description'}</span>
                <textarea
                  autoFocus={what === 'description'}
                  rows={4}
                  maxLength={2000}
                  value={description}
                  onChange={(e) => setDescription(e.currentTarget.value)}
                />
              </label>
            )}
          </>
        )}
        <p className="hint">Shown wherever this file is, in every entry that has it.</p>
        {failed && (
          <p className="failed" role="alert">
            Not saved. Try again.
          </p>
        )}
        <div className="row modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="submit">Save</button>
        </div>
      </form>
    </div>
  );
}
