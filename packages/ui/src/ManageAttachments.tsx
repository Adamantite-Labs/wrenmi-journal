import { dateText } from './dates.js';
import { fileKindOf, type FileKind } from './file-kinds.js';
import { ImageMetadataDialog } from './ImageMetadata.js';
import { FileDetailsDialog, FileSaid, NO_DETAILS, setFileDetails } from './file-details.js';
import { FilePreview, previewKind } from './FilePreview.js';
import { copyLink } from './entry-link.js';
import { renameAttachment } from './attachment-name.js';
import { EditBranch, ReduceSizeDialog, closeBranchOnHover } from './attachment-menu.js';
import {
  AUDIO_MAX_SECONDS,
  AUDIO_PRESETS,
  AUDIO_PRESET_ORDER,
  canReduceAudio,
  reduceAudio,
  type AudioPreset,
  type ReduceAudioResult,
} from './optimise-audio.js';
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import type {
  AttachmentEntriesResponse,
  DeleteAttachmentsResponse,
  ScrubAttachmentsResponse,
  StoredAttachment,
  StoredAttachmentsResponse,
} from '@wrenmi/api-contract';

import { call, type Transport } from './transport.js';
import { ReplaceFlow, pickFile, replaceFile, whyNotReplaced, type ReplaceAccepts } from './ReplaceFile.js';
import {
  optimiseStored,
  PRESETS,
  type OptimiseStoredResult,
  type Preset,
} from './optimise-stored.js';
import { AttachmentThumb, PRESET_LABELS, presetKeeps } from './AttachmentImage.js';
import { mb, count, size } from './format.js';
import {
  OFFICE_SCRUB_LIMIT,
  isOfficeDocument,
  metadataOffer,
  metadataOfferSaid,
  presetsMet,
} from './attachment-offers.js';
import { T } from './terms.js';
import { BinIcon } from './BinIcon.js';

const BATCH = 25;

export function kindOf(mediaType: string): string {
  return fileKindOf(mediaType).label;
}

export function attachmentCount(attachments: readonly unknown[]): string {
  return attachments.length === 0
    ? `No attachments in this ${T.journal}.`
    : `${count(attachments.length)} ${attachments.length === 1 ? 'attachment' : 'attachments'} in this ${T.journal}`;
}

function arrived(atMs: number): string {
  return dateText(atMs);
}

export function attachmentSummary(
  attachments: ReadonlyArray<{ readonly mediaType: string }>,
): string {
  if (attachments.length === 0) {
    return `This ${T.journal} does not contain any images or other attachments.`;
  }
  const photos = attachments.filter((a) => a.mediaType.startsWith('image/')).length;
  const audio = attachments.filter((a) => a.mediaType.startsWith('audio/')).length;
  const others = attachments.length - photos - audio;
  const parts: string[] = [];
  if (photos > 0) parts.push(`${count(photos)} ${photos === 1 ? 'image' : 'images'}`);
  if (audio > 0) parts.push(`${count(audio)} audio ${audio === 1 ? 'file' : 'files'}`);
  if (others > 0) {
    parts.push(`${count(others)} ${parts.length > 0 ? 'other ' : ''}${others === 1 ? 'file' : 'files'}`);
  }
  const listed = parts.length === 1 ? parts[0]! : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]!}`;
  return `${listed} ${attachments.length === 1 ? 'is' : 'are'} stored in this ${T.journal}.`;
}

export const PAGE_SIZE = 50;

export type AttachmentFilter =
  | 'all'
  | 'photos'
  | 'audio'
  | 'files'
  | 'pdf'
  | 'web'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'archive'
  | 'other'
  | 'unused';
const LISTED_KINDS: ReadonlySet<FileKind> = new Set(['image', 'audio', 'pdf', 'document', 'spreadsheet', 'presentation', 'archive']);

export type AttachmentSort = 'largest' | 'newest' | 'oldest';

export const FILTER_LABELS: Readonly<Record<AttachmentFilter, string>> = {
  all: 'All attachments',
  photos: 'Images',
  audio: 'Audio',
  files: 'Files',
  pdf: 'PDFs',
  web: 'Web pages',
  document: 'Documents',
  spreadsheet: 'Spreadsheets',
  presentation: 'Presentations',
  archive: 'Archives',
  other: 'Other files',
  unused: 'Not used in any entry',
};

export const SORT_LABELS: Readonly<Record<AttachmentSort, string>> = {
  largest: 'Largest first',
  newest: 'Newest first',
  oldest: 'Oldest first',
};

export function arrange(
  attachments: readonly StoredAttachment[],
  filter: AttachmentFilter,
  sort: AttachmentSort,
  query = '',
  tag = '',
): StoredAttachment[] {
  const sought = query.trim().toLocaleLowerCase();
  const kept = attachments.filter((a) => {
    if (tag !== '' && !(a.details?.tags ?? []).includes(tag)) return false;
    if (sought !== '') {
      const said = [a.name ?? '', a.details?.description ?? '', ...(a.details?.tags ?? []), a.details?.source?.address ?? ''];
      if (!said.some((text) => text.toLocaleLowerCase().includes(sought))) return false;
    }
    if (filter === 'all') return true;
    if (filter === 'unused') return a.references === 0;
    if (filter === 'web') return a.details?.source != null;
    const kind = fileKindOf(a.mediaType, a.name).kind;
    if (filter === 'photos') return kind === 'image';
    if (filter === 'files') return kind !== 'image' && kind !== 'audio';
    if (filter === 'other') return !LISTED_KINDS.has(kind);
    return kind === filter;
  });
  const by =
    sort === 'largest'
      ? (a: StoredAttachment, b: StoredAttachment) => b.byteLength - a.byteLength
      : sort === 'newest'
        ? (a: StoredAttachment, b: StoredAttachment) => b.createdAt - a.createdAt
        : (a: StoredAttachment, b: StoredAttachment) => a.createdAt - b.createdAt;
  return kept.sort(by);
}

export function AttachmentsOverview({
  transport,
  onManage,
}: {
  transport: Transport;
  onManage: () => void;
}) {
  const [listing, setListing] = useState<StoredAttachmentsResponse | null>(null);
  const [unread, setUnread] = useState(false);

  useEffect(() => {
    let current = true;
    call<StoredAttachmentsResponse>(transport, 'GET', '/attachments').then(
      (got) => {
        if (current) setListing(got);
      },
      () => {
        if (current) setUnread(true);
      },
    );
    return () => {
      current = false;
    };
  }, [transport]);

  if (listing === null) {
    return <p className="hint">{unread ? `Could not read what this ${T.journal} holds.` : 'Loading…'}</p>;
  }

  const { attachments, missing } = listing;
  return (
    <div className="attachments-overview">
      <p className="hint">{attachmentSummary(attachments)}</p>
      {missing.length > 0 && (
        <p className="warn">
          {missing.length === 1
            ? 'One image an entry refers to is missing.'
            : `${count(missing.length)} images entries refer to are missing.`}
        </p>
      )}
      {(attachments.length > 0 || missing.length > 0) && (
        <button type="button" className="secondary" onClick={onManage}>
          Manage attachments…
        </button>
      )}
    </div>
  );
}

const hiddenGaps = new Set<string>();

export function ManageAttachments({
  transport,
  onChanged,
  onOpenEntry,
  initialFilter = 'all',
}: {
  transport: Transport;
  initialFilter?: AttachmentFilter;
  onChanged: () => void;
  onOpenEntry: (docId: string) => void;
}) {
  const [listing, setListing] = useState<StoredAttachmentsResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [deleting, setDeleting] = useState<StoredAttachment | null>(null);
  const [replacing, setReplacing] = useState<(StoredAttachment & { readonly done?: boolean }) | null>(null);
  const [previewing, setPreviewing] = useState<StoredAttachment | null>(null);
  const [detailing, setDetailing] = useState<StoredAttachment | null>(null);
  const [showing, setShowing] = useState<{
    readonly blobId: string;
    readonly entries: AttachmentEntriesResponse['entries'] | null;
    readonly failed: boolean;
  } | null>(null);

  const showEntries = async (blobId: string): Promise<void> => {
    setShowing({ blobId, entries: null, failed: false });
    try {
      const got = await call<AttachmentEntriesResponse>(transport, 'GET', `/attachments/${blobId}/entries`);
      setShowing((was) => (was?.blobId === blobId ? { blobId, entries: got.entries, failed: false } : was));
    } catch {
      setShowing((was) => (was?.blobId === blobId ? { blobId, entries: null, failed: true } : was));
    }
  };
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [, setHid] = useState(0);
  const [working, setWorking] = useState<
    { verb: 'Deleting' | 'Removing metadata from' | 'Reducing the size of'; done: number; total: number } | null
  >(null);
  const [said, setSaid] = useState<string | null>(null);
  const [filter, setFilterState] = useState<AttachmentFilter>(initialFilter);
  const [sort, setSortState] = useState<AttachmentSort>('largest');
  const [tagFilter, setTagFilter] = useState('');
  const [page, setPage] = useState(0);
  const [query, setQueryState] = useState('');
  const setFilter = (next: AttachmentFilter): void => {
    setFilterState(next);
    setChosen(new Set());
    setPage(0);
  };
  const setQuery = (next: string): void => {
    setQueryState(next);
    setChosen(new Set());
    setPage(0);
  };
  const renameFile = async (blobId: string, next: string | null): Promise<void> => {
    const kept = await renameAttachment(transport, blobId, next);
    setListing((was) =>
      was === null ? was : { ...was, attachments: was.attachments.map((a) => (a.blobId === blobId ? { ...a, name: kept } : a)) },
    );
  };
  const describeFile = async (blobId: string, patch: { readonly description?: string | null; readonly tags?: readonly string[] }): Promise<void> => {
    const kept = await setFileDetails(transport, blobId, patch);
    setListing((was) =>
      was === null ? was : { ...was, attachments: was.attachments.map((a) => (a.blobId === blobId ? { ...a, details: kept } : a)) },
    );
  };
  const setSort = (next: AttachmentSort): void => {
    setSortState(next);
    setPage(0);
  };

  const load = useCallback(async () => {
    try {
      setListing(await call<StoredAttachmentsResponse>(transport, 'GET', '/attachments'));
    } catch {
      setFailed(true);
    }
  }, [transport]);

  useEffect(() => {
    void load();
  }, [load]);

  const replace = async (blobId: string): Promise<void> => {
    const file = await pickFile('image');
    if (file === null) return;
    setSaid(null);
    try {
      const result = await replaceFile(transport, { blobId, name: '' }, file);
      await load();
      onChanged();
      setSaid(
        result.entriesChanged === 0
          ? 'Replaced.'
          : `Replaced, in ${count(result.entriesChanged)} ${
              result.entriesChanged === 1 ? 'entry' : 'entries'
            }.`,
      );
    } catch (error) {
      setSaid(whyNotReplaced(error, file.name));
    }
  };

  const toggle = (blobId: string): void => {
    setChosen((was) => {
      const next = new Set(was);
      if (!next.delete(blobId)) next.add(blobId);
      return next;
    });
  };

  const unchoose = (ids: readonly string[]): void => {
    setChosen((was) => new Set([...was].filter((id) => !ids.includes(id))));
  };

  const removeFiles = async (ids: readonly string[]): Promise<void> => {
    if (ids.length === 0) return;

    setWorking({ verb: 'Deleting', done: 0, total: ids.length });
    setSaid(null);
    let freed = 0;
    let refused = 0;
    let changed = 0;
    let stoppedAt: number | null = null;

    for (let at = 0; at < ids.length; at += BATCH) {
      const batch = ids.slice(at, at + BATCH);
      try {
        const result = await call<DeleteAttachmentsResponse>(
          transport,
          'POST',
          '/attachments/delete',
          { blobIds: batch },
        );
        freed += result.freedBytes;
        refused += result.stillReferenced.length;
        changed += result.entriesChanged;
        setWorking({ verb: 'Deleting', done: Math.min(at + batch.length, ids.length), total: ids.length });
      } catch {
        stoppedAt = at;
        break;
      }
    }

    setWorking(null);
    unchoose(ids);
    await load();
    onChanged();

    const freedSaid = `${mb(freed)} freed.`;
    const alsoSaid =
      changed === 0 || freed === 0
        ? ''
        : ` Removed from ${count(changed)} ${changed === 1 ? 'entry' : 'entries'}.`;

    if (stoppedAt !== null) {
      setSaid(
        `Stopped after ${count(stoppedAt)} of ${count(ids.length)}. ${freedSaid}${alsoSaid} ` +
          'The rest are untouched. Select them and try again.',
      );
    } else if (refused > 0) {
      setSaid(
        `${freedSaid}${alsoSaid} ${count(refused)} could not be removed and ${
          refused === 1 ? 'was' : 'were'
        } left whole.`,
      );
    } else {
      setSaid(`${freedSaid}${alsoSaid}`);
    }
  };

  const scrubFiles = async (ids: readonly string[]): Promise<void> => {
    if (ids.length === 0) return;

    setWorking({ verb: 'Removing metadata from', done: 0, total: ids.length });
    setSaid(null);
    let removed = 0;
    let changed = 0;
    let cleaned = 0;
    let alreadyClean = 0;
    let offices = 0;
    const kindOfId = new Map((listing?.attachments ?? []).map((a) => [a.blobId, a]));
    let unreadable = 0;

    for (let at = 0; at < ids.length; at += BATCH) {
      const batch = ids.slice(at, at + BATCH);
      try {
        const result = await call<ScrubAttachmentsResponse>(
          transport,
          'POST',
          '/attachments/scrub',
          { blobIds: batch },
        );
        removed += result.removedBytes;
        changed += result.entriesChanged;
        for (const file of result.files) {
          if (file.outcome === 'scrubbed') {
            cleaned += 1;
            const was = kindOfId.get(file.was);
            if (was !== undefined && isOfficeDocument(was)) offices += 1;
          }
          else if (file.outcome === 'nothing-to-remove') alreadyClean += 1;
          else if (file.outcome === 'unrecognised') unreadable += 1;
        }
        setWorking({ verb: 'Removing metadata from', done: Math.min(at + batch.length, ids.length), total: ids.length });
      } catch {
        break;
      }
    }

    setWorking(null);
    unchoose(ids);
    await load();
    onChanged();

    const parts: string[] = [];
    if (cleaned > 0) {
      parts.push(
        `Metadata removed from ${count(cleaned)} ${cleaned === 1 ? 'file' : 'files'}` +
          `${removed > 0 ? ` (${mb(removed)})` : ''}.`,
      );
    }
    if (changed > 0) {
      parts.push(`Updated ${count(changed)} ${changed === 1 ? 'entry' : 'entries'}.`);
    }
    if (offices > 0) {
      parts.push(`${OFFICE_SCRUB_LIMIT}${offices === 1 ? '' : 's'}.`);
    }
    if (alreadyClean > 0) {
      parts.push(`${count(alreadyClean)} had none to remove.`);
    }
    if (unreadable > 0) {
      parts.push(
        `${count(unreadable)} could not be read, so ${
          unreadable === 1 ? 'it still carries whatever it came with' : 'they still carry whatever they came with'
        }.`,
      );
    }
    setSaid(parts.length === 0 ? 'Nothing was changed.' : parts.join(' '));
  };

  const optimiseFiles = async (
    ids: readonly string[],
    preset: Preset,
    alreadySmall = 0,
    run: (id: string) => Promise<ReduceAudioResult | OptimiseStoredResult> = (id) => optimiseStored(transport, id, preset),
  ): Promise<void> => {
    if (ids.length === 0) return;

    setWorking({ verb: 'Reducing the size of', done: 0, total: ids.length });
    setSaid(null);
    let smaller = 0;
    let saved = 0;
    let changed = 0;
    let noSaving = alreadySmall;
    let unreadable = 0;
    let tooLong = 0;
    let failed = 0;

    for (const [at, id] of ids.entries()) {
      const result = await run(id);
      if (result.outcome === 'optimised') {
        smaller += 1;
        saved += result.beforeBytes - result.afterBytes;
        changed += result.entriesChanged;
      } else if (result.outcome === 'failed') {
        failed += 1;
      } else if (result.why === 'unreadable-format') {
        unreadable += 1;
      } else if (result.why === 'too-long') {
        tooLong += 1;
      } else {
        noSaving += 1;
      }
      setWorking({ verb: 'Reducing the size of', done: at + 1, total: ids.length });
    }

    setWorking(null);
    unchoose(ids);
    await load();
    onChanged();

    const parts: string[] = [];
    if (smaller > 0) {
      parts.push(
        `${count(smaller)} ${smaller === 1 ? 'attachment' : 'attachments'} reduced in size, saving ${mb(saved)}.`,
      );
    }
    if (changed > 0) {
      parts.push(`Updated ${count(changed)} ${changed === 1 ? 'entry' : 'entries'}.`);
    }
    if (noSaving > 0) {
      parts.push(`${count(noSaving)} ${noSaving === 1 ? 'was' : 'were'} already as small as they get.`);
    }
    if (unreadable > 0) {
      parts.push(`${count(unreadable)} could not be read, so ${unreadable === 1 ? 'it was' : 'they were'} left alone.`);
    }
    if (tooLong > 0) {
      parts.push(
        `${count(tooLong)} ${tooLong === 1 ? 'is' : 'are'} longer than ${String(AUDIO_MAX_SECONDS / 60)} minutes, so ${tooLong === 1 ? 'it was' : 'they were'} left alone.`,
      );
    }
    if (failed > 0) parts.push(`${count(failed)} could not be changed.`);
    setSaid(parts.length === 0 ? 'Nothing was changed.' : parts.join(' '));
  };

  const fileTags = useMemo(
    () => [...new Set((listing?.attachments ?? []).flatMap((a) => a.details?.tags ?? []))].sort((a, b) => a.localeCompare(b)),
    [listing],
  );
  const shown = useMemo(
    () => (listing === null ? [] : arrange(listing.attachments, filter, sort, query, tagFilter)),
    [listing, filter, sort, query, tagFilter],
  );
  const pages = Math.max(1, Math.ceil(shown.length / PAGE_SIZE));
  const at = Math.min(page, pages - 1);
  const onPage = shown.slice(at * PAGE_SIZE, (at + 1) * PAGE_SIZE);

  if (listing === null) {
    return (
      <p className="hint">{failed ? `Could not read what this ${T.journal} holds.` : 'Loading…'}</p>
    );
  }

  const { attachments, missing } = listing;
  const choose = (files: readonly StoredAttachment[]): void => {
    setChosen((was) => new Set([...was, ...files.map((a) => a.blobId)]));
  };
  const chosenBytes = attachments
    .filter((a) => chosen.has(a.blobId))
    .reduce((sum, a) => sum + a.byteLength, 0);
  const chosenPictures = attachments.filter((a) => chosen.has(a.blobId) && a.mediaType.startsWith('image/'));
  const chosenScrubbable = attachments
    .filter((a) => chosen.has(a.blobId) && metadataOffer(a) === 'offer')
    .map((a) => a.blobId);

  return (
    <div className="manage-attachments">
      <p className="attachment-count">{attachmentCount(attachments)}</p>

      {said !== null && <p className="notice">{said}</p>}

      {missing.length > 0 && !missing.every((gap) => hiddenGaps.has(gap.blobId)) && (
        <article className="missing-refs" aria-labelledby="missing-refs-title">
          <svg className="missing-mark" viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M10.3 4.2 2.8 17.5A2 2 0 0 0 4.5 20.5h15a2 2 0 0 0 1.7-3L13.7 4.2a2 2 0 0 0-3.4 0Z" />
            <path d="M12 9.5v4M12 17h.01" />
          </svg>
          <div className="missing-body">
            <h2 id="missing-refs-title">
              {missing.length === 1 ? 'One image is missing' : `${count(missing.length)} images are missing`}
            </h2>
            <p>Entries refer to {missing.length === 1 ? 'an image' : 'images'} this {T.journal} does not have. Their writing is all there.</p>
            <ul className="missing-list">
              {missing.map((gap) => (
                <li key={gap.blobId} title={gap.blobId}>
                  <span className="missing-where">
                    In{' '}
                    {gap.entries.map((e, i) => (
                      <span key={e.docId}>
                        {i > 0 && ', '}
                        <button type="button" className="link" onClick={() => onOpenEntry(e.docId)}>
                          {e.title === '' ? 'an untitled entry' : e.title}
                        </button>
                      </span>
                    ))}
                  </span>
                  <button className="secondary missing-fill" disabled={working !== null} onClick={() => void replace(gap.blobId)}>
                    Choose an image…
                  </button>
                </li>
              ))}
            </ul>
            <details className="missing-why">
              <summary>Why this happens</summary>
              <p>
                Usually an import ran out of room, or the images were deleted from the export folder before it was
                brought in. Making room and bringing the same export in again collects them without duplicating
                anything. Restoring an older version of an entry can also bring back an image that has since been
                replaced.
              </p>
              <p>In the entry, the gap can be filled with another image or removed.</p>
            </details>
          </div>
          <button
            type="button"
            className="missing-hide"
            aria-label="Hide this notice"
            title={`Hide until the ${T.journal} is locked`}
            onClick={() => {
              for (const gap of missing) hiddenGaps.add(gap.blobId);
              setHid((n) => n + 1);
            }}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </article>
      )}

      {attachments.length > 0 && (
        <>
          <div className="row attachment-view">
            <label className="attachment-find">
              <span className="hint">Find</span>
              <input
                type="search"
                value={query}
                placeholder="Name, description or tag"
                aria-label="Find attachments by name"
                disabled={working !== null}
                onChange={(e) => setQuery(e.currentTarget.value)}
              />
            </label>
            <label>
              <span className="hint">Filter</span>
              <select
                value={filter}
                disabled={working !== null}
                onChange={(e) => setFilter(e.currentTarget.value as AttachmentFilter)}
              >
                {(Object.keys(FILTER_LABELS) as AttachmentFilter[]).map((key) => (
                  <option key={key} value={key}>
                    {FILTER_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
            {fileTags.length > 0 && (
              <label>
                <span className="hint">Tag</span>
                <select
                  value={tagFilter}
                  aria-label="Filter attachments by tag"
                  disabled={working !== null}
                  onChange={(e) => {
                    setTagFilter(e.currentTarget.value);
                    setPage(0);
                  }}
                >
                  <option value="">Any tag</option>
                  {fileTags.map((tag) => (
                    <option key={tag} value={tag}>
                      {tag}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <label>
              <span className="hint">Sort</span>
              <select
                value={sort}
                disabled={working !== null}
                onChange={(e) => setSort(e.currentTarget.value as AttachmentSort)}
              >
                {(Object.keys(SORT_LABELS) as AttachmentSort[]).map((key) => (
                  <option key={key} value={key}>
                    {SORT_LABELS[key]}
                  </option>
                ))}
              </select>
            </label>
            <span className="attachment-range">
              {shown.length > 0 && working === null && (
                <>
                  <button type="button" className="link" onClick={() => choose(onPage)}>
                    Select this page
                  </button>
                  {shown.length > onPage.length && (
                    <button type="button" className="link" onClick={() => choose(shown)}>
                      Select all {count(shown.length)}
                    </button>
                  )}
                </>
              )}
              <span className="hint">
                {shown.length === 0
                  ? 'Nothing matches.'
                  : `${count(at * PAGE_SIZE + 1)}–${count(at * PAGE_SIZE + onPage.length)} of ${count(shown.length)}`}
              </span>
            </span>
          </div>

          <div className={chosen.size > 0 || working !== null ? 'attachment-bar active' : 'attachment-bar'}>
            {working !== null ? (
              <span className="attachment-progress">
                <span className="hint">
                  {working.verb} {count(working.done)} of {count(working.total)}…
                </span>
                <progress value={working.done} max={working.total} />
              </span>
            ) : chosen.size === 0 ? (
              <span className="hint">Select files to act on several at once.</span>
            ) : (
              <>
                <span className="attachment-bar-count">
                  <svg className="attachment-bar-mark" viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="3.5" y="3.5" width="17" height="17" rx="3" />
                    <path d="M8 12.5l3 3 5-6" />
                  </svg>
                  <strong>{count(chosen.size)} selected</strong>
                  <span className="hint"> · up to {mb(chosenBytes)} can be freed</span>
                </span>
                <p className="hint attachment-bar-warn">
                  <strong className="warn">These changes cannot be undone.</strong>
                  <span>
                    Deleting removes the attachment from any entries using it. Reducing size or removing metadata
                    permanently replaces the stored copy.
                  </span>
                </p>
                <span className="attachment-bar-actions">
                  {(chosenPictures.some((a) => !presetsMet(a.storedAs).includes('maximum')) || chosenScrubbable.length > 0) && (
                    <MenuButton
                      label={
                        <>
                          Edit <span aria-hidden="true">▾</span>
                        </>
                      }
                      ariaLabel="Edit selected"
                      className="secondary"
                      items={[
                        ...(chosenPictures.some((a) => !presetsMet(a.storedAs).includes('maximum'))
                          ? [{ label: 'Reduce size', onSelect: () => undefined, heading: true }]
                          : []),
                        ...PRESETS.flatMap((preset) => {
                          const still = chosenPictures.filter((a) => !presetsMet(a.storedAs).includes(preset));
                          if (still.length === 0) return [];
                          return [
                            {
                              label: `${PRESET_LABELS[preset]} · ${presetKeeps(preset)}`,
                              inset: true,
                              onSelect: () =>
                                void optimiseFiles(
                                  still.map((a) => a.blobId),
                                  preset,
                                  chosenPictures.length - still.length,
                                ),
                            },
                          ];
                        }),
                        ...(chosenScrubbable.length > 0 ? [{ label: 'Remove metadata', onSelect: () => void scrubFiles(chosenScrubbable) }] : []),
                      ]}
                    />
                  )}
                  <button type="button" className="danger" onClick={() => void removeFiles([...chosen])}>
                    <BinIcon />
                    Delete
                  </button>
                  <button type="button" className="secondary attachment-bar-clear" onClick={() => setChosen(new Set())}>
                    Clear selection
                  </button>
                </span>
              </>
            )}
          </div>

          <ul className="attachment-list">
            {onPage.map((item) => (
              <AttachmentRow
                key={item.blobId}
                transport={transport}
                item={item}
                chosen={chosen.has(item.blobId)}
                busy={working !== null}
                onToggle={() => toggle(item.blobId)}
                onReplace={() => setReplacing(item)}
                onOptimise={(preset) => void optimiseFiles([item.blobId], preset)}
                onReduceAudio={(preset) =>
                  void optimiseFiles([item.blobId], 'maximum', 0, (id) => reduceAudio(transport, id, preset))
                }
                onScrub={() => void scrubFiles([item.blobId])}
                onDelete={() => setDeleting(item)}
                onShowEntries={() => void showEntries(item.blobId)}
                onRename={(next) => renameFile(item.blobId, next)}
                onDescribe={(patch) => describeFile(item.blobId, patch)}
                onPreview={() => setPreviewing(item)}
                onDetails={() => setDetailing(item)}
                onCopyLink={() =>
                  setSaid(
                    copyLink({ kind: 'file', docId: item.blobId })
                      ? `Link to the file copied. Paste it into any entry in this ${T.journal}.`
                      : 'The link could not be copied.',
                  )
                }
              />
            ))}
          </ul>

          {pages > 1 && (
            <nav className="row attachment-pager" aria-label="Pages">
              <button
                type="button"
                className="secondary"
                disabled={at === 0}
                onClick={() => setPage(at - 1)}
              >
                Previous
              </button>
              <span className="hint">
                Page {count(at + 1)} of {count(pages)}
              </span>
              <button
                type="button"
                className="secondary"
                disabled={at >= pages - 1}
                onClick={() => setPage(at + 1)}
              >
                Next
              </button>
            </nav>
          )}
        </>
      )}

      {detailing !== null && (
        <ImageMetadataDialog
          transport={transport}
          blobId={detailing.blobId}
          name={detailing.name ?? fileKindOf(detailing.mediaType).label}
          onChanged={() => {
            void load();
            onChanged();
          }}
          onClose={() => setDetailing(null)}
        />
      )}
      {previewing !== null && (
        <FilePreview
          file={{
            blobId: previewing.blobId,
            name: previewing.name ?? fileKindOf(previewing.mediaType).label,
            mediaType: previewing.mediaType,
          }}
          transport={transport}
          onClose={() => setPreviewing(null)}
          onReplaced={() => {
            void load();
            onChanged();
          }}
        />
      )}
      {replacing !== null && (
        <ReplaceFlow
          key={replacing.blobId}
          open={!replacing.done}
          transport={transport}
          blobId={replacing.blobId}
          name={replacing.name ?? fileKindOf(replacing.mediaType).label}
          mediaType={replacing.mediaType}
          accepts={acceptsFor(replacing.mediaType)}
          onReplaced={() => {
            void load();
            onChanged();
          }}
          onClose={() => setReplacing((was) => (was === null ? null : { ...was, done: true }))}
        />
      )}
      {deleting !== null && (
        <div className="scrim">
          <div
            className="ingest-prompt card"
            role="dialog"
            aria-modal="true"
            aria-label="Delete this attachment"
          >
            <h2 className="confirm-title">Delete this attachment?</h2>
            <p>
              {mb(deleting.byteLength)} · {kindOf(deleting.mediaType)} · {usedIn(deleting.references)}
            </p>
            {deleting.references > 0 && (
              <p>
                It will be removed from {deleting.references === 1 ? 'that entry' : 'those entries'}.
              </p>
            )}
            <p className="warn">This cannot be undone.</p>
            <div className="row modal-actions">
              <button type="button" className="secondary" onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                autoFocus
                onClick={() => {
                  const id = deleting.blobId;
                  setDeleting(null);
                  void removeFiles([id]);
                }}
              >
                <BinIcon />
                Delete attachment
              </button>
            </div>
          </div>
        </div>
      )}

      {showing !== null && (
        <div className="scrim" onClick={() => setShowing(null)}>
          <div
            className="ingest-prompt card attachment-entries"
            role="dialog"
            aria-modal="true"
            aria-label="About this attachment"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 className="confirm-title">About this attachment</h2>
            {(() => {
              const about = attachments.find((a) => a.blobId === showing.blobId);
              return about === undefined ? null : (
                <dl className="stored attachment-facts">
                  <div>
                    <dt>File type</dt>
                    <dd>
                      {kindOf(about.mediaType)} ({about.mediaType})
                    </dd>
                  </div>
                  <div>
                    <dt>Size</dt>
                    <dd>{size(about.byteLength)}</dd>
                  </div>
                  <div>
                    <dt>Added</dt>
                    <dd>{arrived(about.createdAt)}</dd>
                  </div>
                </dl>
              );
            })()}
            <h3>Used in</h3>
            {showing.entries === null ? (
              <p className="hint">{showing.failed ? 'Could not read which entries use it.' : 'Loading…'}</p>
            ) : showing.entries.length === 0 ? (
              <p className="hint">Not used in any entry.</p>
            ) : (
              <ul>
                {showing.entries.map((entry) => (
                  <li key={entry.docId}>
                    <button
                      type="button"
                      className="link"
                      onClick={() => {
                        setShowing(null);
                        onOpenEntry(entry.docId);
                      }}
                    >
                      {entry.title === '' ? 'Untitled' : entry.title}
                    </button>
                    {entry.trashed && <span className="hint"> · in the trash</span>}
                  </li>
                ))}
              </ul>
            )}
            <div className="row">
              <button type="button" className="secondary" autoFocus onClick={() => setShowing(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function usedIn(references: number): string {
  return references === 0
    ? 'not used in any entry'
    : `used in ${count(references)} ${references === 1 ? 'entry' : 'entries'}`;
}

function MenuButton({
  label,
  items,
  disabled = false,
  className,
  ariaLabel,
  note,
  align = 'end',
}: {
  label: ReactNode;
  items: readonly {
    readonly label: string;
    readonly onSelect: () => void;
    readonly danger?: boolean;
    readonly heading?: boolean;
    readonly inset?: boolean;
    readonly disabled?: boolean;
    readonly detail?: string;
  }[];
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
  note?: string;
  align?: 'start' | 'end';
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current?.contains(event.target as Node) === true) return;
      setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  return (
    <span className="menu-button" ref={box}>
      <button
        type="button"
        className={className}
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
      >
        {label}
      </button>
      {open && (
        <div
          className={align === 'start' ? 'tree-menu dropdown from-start' : 'tree-menu dropdown'}
          role="menu"
          aria-label={ariaLabel ?? String(label)}
        >
          {items.map((item, i) =>
            item.heading === true ? (
              <span key={item.label} className="menu-heading" role="presentation">
                {item.label}
              </span>
            ) : (
              <button
                key={item.label}
                type="button"
                role="menuitem"
                className={
                  [item.danger === true ? 'danger' : item.inset === true ? 'inset' : '', item.detail === undefined ? '' : 'with-detail']
                    .filter((name) => name !== '')
                    .join(' ') || undefined
                }
                disabled={item.disabled === true}
                autoFocus={i === items.findIndex((one) => one.heading !== true && one.disabled !== true)}
                onClick={() => {
                  setOpen(false);
                  item.onSelect();
                }}
              >
                {item.label}
                {item.detail !== undefined && <span className="menu-detail">{item.detail}</span>}
              </button>
            ),
          )}
          {note !== undefined && <span className="menu-note">{note}</span>}
        </div>
      )}
    </span>
  );
}

function AttachmentRow({
  transport,
  item,
  chosen,
  busy,
  onToggle,
  onReplace,
  onOptimise,
  onReduceAudio,
  onScrub,
  onDelete,
  onShowEntries,
  onRename,
  onDescribe,
  onPreview,
  onCopyLink,
  onDetails,
}: {
  transport: Transport;
  item: StoredAttachment;
  chosen: boolean;
  busy: boolean;
  onToggle: () => void;
  onReplace: () => void;
  onOptimise: (preset: Preset) => void;
  onReduceAudio: (preset: AudioPreset) => void;
  onScrub: () => void;
  onDelete: () => void;
  onShowEntries: () => void;
  onRename: (next: string | null) => Promise<void>;
  onDescribe: (patch: { readonly description?: string | null; readonly tags?: readonly string[] }) => Promise<void>;
  onPreview: () => void;
  onCopyLink: () => void;
  onDetails: () => void;
}) {
  const scrubOffer = metadataOffer(item);
  const offered = PRESETS.filter((preset) => !presetsMet(item.storedAs).includes(preset));
  const [saying, setSaying] = useState<'about' | 'tags' | null>(null);
  const [shrinking, setShrinking] = useState(false);
  const details = item.details ?? NO_DETAILS;
  const named = item.name ?? fileKindOf(item.mediaType).label;
  const picture = item.mediaType.startsWith('image/');
  const canShrink = picture ? offered.length > 0 : canReduceAudio(item.mediaType);
  return (
    <li className={chosen ? 'selected' : ''}>
      <label>
        <input type="checkbox" checked={chosen} disabled={busy} onChange={onToggle} />
        <AttachmentThumb transport={transport} blobId={item.blobId} mediaType={item.mediaType} />
        <span className="attachment-size">{mb(item.byteLength)}</span>
        <span className={item.name === null ? 'attachment-name unnamed' : 'attachment-name'} data-testid="attachment-name" title={named}>
          {named}
        </span>
        <span className="attachment-what">
          {kindOf(item.mediaType)}
          {' · '}
          {arrived(item.createdAt)}
          {' · '}
          {usedIn(item.references)}
        </span>
        <FileSaid details={details} />
      </label>
      <button
        type="button"
        className="link attachment-more"
        disabled={busy}
        aria-label="More info about this attachment"
        onClick={onShowEntries}
      >
        More info
      </button>
      <RowMenu disabled={busy}>
        {(close, editing, setEditing) => (
          <>
            {previewKind(item.mediaType, item.name) !== null && (
              <button type="button" role="menuitem" onClick={close(onPreview)}>
                Preview
              </button>
            )}
            <button type="button" role="menuitem" onClick={close(onCopyLink)}>
              Copy link
            </button>
            <EditBranch
              open={editing}
              setOpen={setEditing}
              items={[
                { label: 'Name and description…', onSelect: close(() => setSaying('about')) },
                { label: 'Tags…', onSelect: close(() => setSaying('tags')) },
                canShrink && { label: 'Reduce file size…', apart: true, onSelect: close(() => setShrinking(true)) },
                scrubOffer !== 'absent' && {
                  label: 'Remove metadata',
                  apart: !canShrink,
                  onSelect: close(onScrub),
                  ...(scrubOffer === 'offer'
                    ?
                      isOfficeDocument(item)
                      ? { detail: OFFICE_SCRUB_LIMIT }
                      : {}
                    : { disabled: true, detail: metadataOfferSaid(scrubOffer) ?? '' }),
                },
                { label: 'Replace…', apart: !canShrink && scrubOffer === 'absent', onSelect: close(onReplace) },
              ]}
            />
            {picture && scrubOffer === 'offer' && (
              <button type="button" role="menuitem" onClick={close(onDetails)}>
                Details…
              </button>
            )}
            <hr role="separator" />
            <button type="button" role="menuitem" className="danger" onClick={close(onDelete)}>
              Delete…
            </button>
            <span className="menu-note">Changes to this attachment cannot be undone.</span>
          </>
        )}
      </RowMenu>
      {saying !== null && (
        <FileDetailsDialog
          name={named}
          what={saying}
          naming="name"
          title={item.name}
          details={details}
          transport={transport}
          onSave={async ({ title, ...rest }) => {
            if (title !== undefined) await onRename(title);
            if (Object.keys(rest).length > 0) await onDescribe(rest);
          }}
          onClose={() => setSaying(null)}
        />
      )}
      {shrinking && (
        <ReduceSizeDialog
          name={named}
          what={
            picture
              ? 'Permanently replaces the stored image with a smaller copy. How large it looks on the page does not change.'
              : 'Permanently converts this recording to a smaller Opus copy and removes its tags. Some older Apple software does not play it.'
          }
          choices={
            picture
              ? offered.map((preset) => ({ key: preset, label: PRESET_LABELS[preset], keeps: presetKeeps(preset) }))
              : AUDIO_PRESET_ORDER.map((preset) => ({ key: preset, label: AUDIO_PRESETS[preset].label, keeps: AUDIO_PRESETS[preset].keeps }))
          }
          onPick={(key) => {
            setShrinking(false);
            if (picture) onOptimise(key as Preset);
            else onReduceAudio(key as AudioPreset);
          }}
          onClose={() => setShrinking(false)}
        />
      )}
    </li>
  );
}

function RowMenu({
  disabled,
  children,
}: {
  readonly disabled: boolean;
  readonly children: (close: (then: () => void) => () => void, editing: boolean, setEditing: (open: boolean) => void) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (box.current?.contains(event.target as Node) === true) return;
      setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (editing) setEditing(false);
      else setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key, true);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key, true);
    };
  }, [open, editing]);
  useEffect(() => {
    if (!open) setEditing(false);
  }, [open]);
  const close = (then: () => void) => (): void => {
    setOpen(false);
    then();
  };
  return (
    <span className="menu-button" ref={box}>
      <button
        type="button"
        className="secondary attachment-row-menu"
        aria-label="Actions for this file"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((was) => !was)}
      >
        ⋯
      </button>
      {open && (
        <div className="tree-menu dropdown" role="menu" aria-label="Actions for this file" onMouseOver={closeBranchOnHover(setEditing)}>
          {children(close, editing, setEditing)}
        </div>
      )}
    </span>
  );
}

function acceptsFor(mediaType: string): ReplaceAccepts {
  if (mediaType.startsWith('image/')) return 'image';
  if (mediaType.startsWith('audio/')) return 'audio';
  return 'any';
}
