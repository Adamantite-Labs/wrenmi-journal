import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  ListEntriesResponse,
  TagColour,
  TagOverviewItem,
  TagOverviewResponse,
} from '@wrenmi/api-contract';

import { IconPicker } from './IconPicker.js';
import { MarkIcon } from './icons.js';
import { TAG_COLOUR_CHOICES, foldTag } from './tags.js';
import { call, type Transport } from './transport.js';
import { BinIcon } from './BinIcon.js';

type Sort = 'name' | 'most';

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

const plural = (n: number, one: string, many: string): string => `${String(n)} ${n === 1 ? one : many}`;

export function sayCarriers(tag: Pick<TagOverviewItem, 'live' | 'trashed' | 'files'>): string {
  if (tag.live === 0 && tag.files === 0) return `In the trash only (${plural(tag.trashed, 'entry', 'entries')})`;
  const parts: string[] = [];
  if (tag.live > 0) parts.push(plural(tag.live, 'entry', 'entries'));
  if (tag.trashed > 0) parts.push(`${String(tag.trashed)} in the trash`);
  if (tag.files > 0) parts.push(plural(tag.files, 'file', 'files'));
  return parts.join(' · ');
}

export function sayTagOn(tag: Pick<TagOverviewItem, 'live' | 'trashed' | 'files'>): string {
  const parts: string[] = [];
  if (tag.live > 0) parts.push(plural(tag.live, 'entry', 'entries'));
  if (tag.trashed > 0) parts.push(`${tag.live > 0 ? String(tag.trashed) : plural(tag.trashed, 'entry', 'entries')} in the trash`);
  if (tag.files > 0) parts.push(plural(tag.files, 'file', 'files'));
  if (parts.length === 0) return 'Nothing carries it.';
  const last = parts.pop()!;
  return `It is on ${parts.length === 0 ? last : `${parts.join(', ')} and ${last}`}.`;
}

export const tidyTagName = (typed: string): string => typed.trim().replace(/\s+/g, ' ');

export function TagsSettings({
  transport,
  initialQuery = '',
  onChanged,
  onOpenEntry,
}: {
  transport: Transport;
  initialQuery?: string | undefined;
  onChanged?: (() => void) | undefined;
  onOpenEntry?: ((docId: string) => void) | undefined;
}) {
  const [tags, setTags] = useState<readonly TagOverviewItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState(initialQuery);
  const [sort, setSort] = useState<Sort>('name');
  const [open, setOpen] = useState<string | null>(null);
  const [renaming, setRenamingState] = useState<string | null>(null);
  const renamingRef = useRef<string | null>(null);
  const setRenaming = (tag: string | null): void => {
    renamingRef.current = tag;
    setRenamingState(tag);
  };
  const [colouring, setColouring] = useState<string | null>(null);
  const [picking, setPicking] = useState<{ readonly tag: TagOverviewItem; readonly x: number; readonly y: number } | null>(null);
  const [merging, setMerging] = useState<{ readonly from: string; readonly into: string } | null>(null);
  const [deleting, setDeleting] = useState<TagOverviewItem | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const read = useCallback(async () => {
    try {
      setTags((await call<TagOverviewResponse>(transport, 'GET', '/entries/tags/overview')).tags);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [transport]);
  useEffect(() => void read(), [read]);

  const act = async (run: () => Promise<unknown>, failure: string): Promise<void> => {
    setProblem(null);
    try {
      await run();
    } catch {
      setProblem(failure);
    }
    await read();
    onChanged?.();
  };

  const shown = useMemo(() => {
    const wanted = foldTag(query);
    const list = (tags ?? []).filter((tag) => wanted === '' || foldTag(tag.name).includes(wanted));
    if (sort === 'most') return [...list].sort((a, b) => b.live + b.trashed + b.files - (a.live + a.trashed + a.files) || byName.compare(a.name, b.name));
    return [...list].sort((a, b) => byName.compare(a.name, b.name));
  }, [tags, query, sort]);

  const rename = (from: string, typed: string): void => {
    if (renamingRef.current !== from) return;
    setRenaming(null);
    const to = tidyTagName(typed);
    if (to === '' || to === from) return;
    if (to.includes(',')) {
      setProblem('A tag cannot contain a comma, so it was not renamed.');
      return;
    }
    const existing = tags?.find((tag) => foldTag(tag.name) === foldTag(to) && foldTag(tag.name) !== foldTag(from));
    if (existing !== undefined) {
      setMerging({ from, into: existing.name });
      return;
    }
    void act(() => call(transport, 'POST', '/entries/tags/rename', { from, to }), 'The tag could not be renamed. Nothing was changed.');
  };

  const colour = (tag: string, to: TagColour | null): void => {
    setColouring(null);
    void act(() => call(transport, 'POST', '/entries/tags/colour', { tag, colour: to }), 'The colour could not be changed.');
  };

  if (tags === null) {
    return <p className="hint">{failed ? 'Could not read the tags.' : 'Loading…'}</p>;
  }

  return (
    <div className="tags-settings">
      <p className="hint">A tag lasts as long as an entry or a file carries it. Add one by typing it on an entry.</p>

      {tags.length === 0 ? (
        <p className="hint">No tags yet.</p>
      ) : (
        <>
          <div className="tags-tools">
            <input
              type="search"
              className="tags-find"
              placeholder="Find a tag…"
              aria-label="Find a tag"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
            <label className="tags-sort">
              <span>Sort by</span>
              <select value={sort} onChange={(event) => setSort(event.currentTarget.value as Sort)}>
                <option value="name">Name</option>
                <option value="most">Most used</option>
              </select>
            </label>
          </div>
          {shown.length === 0 && (
            <p className="hint" role="status">
              No tag matches “{query.trim()}”.
            </p>
          )}
          <ul className="fields-list tags-list" aria-label="Tags">
            {shown.map((tag) => (
              <li key={tag.name} className="fields-item tags-item">
                <div className="tags-row">
                  {renaming === tag.name ? (
                    <input
                      className="tag-rename"
                      aria-label={`New name for the tag ${tag.name}`}
                      autoFocus
                      defaultValue={tag.name}
                      maxLength={128}
                      onFocus={(event) => event.target.select()}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter') {
                          event.preventDefault();
                          rename(tag.name, event.currentTarget.value);
                        }
                        if (event.key === 'Escape') setRenaming(null);
                      }}
                      onBlur={(event) => rename(tag.name, event.target.value)}
                    />
                  ) : (
                    <span className="card-tag tags-chip" data-testid="tag-name" data-colour={tag.colour ?? undefined}>
                      <MarkIcon icon={tag.icon} size={13} />
                      {tag.name}
                    </span>
                  )}
                  <span className="hint tags-carriers">{sayCarriers(tag)}</span>
                  <span className="fields-actions tags-actions">
                    {tag.live > 0 && (
                      <button
                        type="button"
                        className="link"
                        aria-expanded={open === tag.name}
                        aria-label={`Entries tagged ${tag.name}`}
                        onClick={() => setOpen((was) => (was === tag.name ? null : tag.name))}
                      >
                        Entries
                      </button>
                    )}
                    <button type="button" className="link" aria-label={`Rename ${tag.name}`} onClick={() => setRenaming(tag.name)}>
                      Rename
                    </button>
                    <button
                      type="button"
                      className="link"
                      aria-label={`${tag.icon === null ? 'Add an icon to' : 'Change the icon of'} ${tag.name}`}
                      onClick={(event) => {
                        const box = event.currentTarget.getBoundingClientRect();
                        setPicking({ tag, x: box.left, y: box.bottom });
                      }}
                    >
                      Icon
                    </button>
                    <button
                      type="button"
                      className="link"
                      aria-expanded={colouring === tag.name}
                      aria-label={`Colour of ${tag.name}`}
                      onClick={() => setColouring((was) => (was === tag.name ? null : tag.name))}
                    >
                      Colour
                    </button>
                    <button type="button" className="link danger" aria-label={`Delete ${tag.name}`} onClick={() => setDeleting(tag)}>
                      Delete
                    </button>
                  </span>
                </div>
                {colouring === tag.name && (
                  <div className="tags-colours colour-menu" role="radiogroup" aria-label={`Colour of ${tag.name}`}>
                    {TAG_COLOUR_CHOICES.map((choice) => (
                      <button
                        key={choice.id}
                        type="button"
                        role="radio"
                        aria-checked={tag.colour === choice.id}
                        title={choice.name}
                        aria-label={choice.name}
                        onClick={() => colour(tag.name, choice.id)}
                      >
                        <span className="swatch" data-colour={choice.id} aria-hidden="true" />
                      </button>
                    ))}
                    <button type="button" role="radio" className="no-colour" aria-checked={tag.colour === null} aria-label="No colour" title="No colour" onClick={() => colour(tag.name, null)}>
                      <span className="swatch" aria-hidden="true" />
                    </button>
                  </div>
                )}
                {open === tag.name && <TagEntries transport={transport} tag={tag.name} onOpenEntry={onOpenEntry} />}
              </li>
            ))}
          </ul>
        </>
      )}

      {problem !== null && (
        <p className="field-problem" role="alert">
          {problem}
        </p>
      )}

      {picking !== null && (
        <IconPicker
          at={picking}
          forName={picking.tag.name}
          current={picking.tag.icon}
          onChoose={(icon) => {
            const { tag } = picking;
            setPicking(null);
            void act(() => call(transport, 'POST', '/entries/tags/icon', { tag: tag.name, icon }), 'The icon could not be changed.');
          }}
          onClose={() => setPicking(null)}
        />
      )}

      {merging !== null && (
        <MergeTagsDialog
          from={merging.from}
          into={merging.into}
          onCancel={() => setMerging(null)}
          onConfirm={() => {
            const { from, into } = merging;
            setMerging(null);
            void act(() => call(transport, 'POST', '/entries/tags/rename', { from, to: into }), 'The tags could not be merged. Nothing was changed.');
          }}
        />
      )}

      {deleting !== null && (
        <div className="scrim">
          <div className="ingest-prompt card" role="dialog" aria-modal="true" aria-label={`Delete the tag ${deleting.name}`}>
            <h2 className="confirm-title">Delete the tag “{deleting.name}”?</h2>
            <p>{sayTagOn(deleting)}</p>
            <p>It will be removed from all of them. The entries and files themselves are kept.</p>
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
                  const { name } = deleting;
                  setDeleting(null);
                  if (open === name) setOpen(null);
                  void act(() => call(transport, 'POST', '/entries/tags/delete', { tag: name }), 'The tag could not be deleted. Nothing was changed.');
                }}
              >
                <BinIcon />
                Delete tag
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function TagEntries({
  transport,
  tag,
  onOpenEntry,
}: {
  transport: Transport;
  tag: string;
  onOpenEntry?: ((docId: string) => void) | undefined;
}) {
  const [entries, setEntries] = useState<ListEntriesResponse['entries'] | null>(null);
  useEffect(() => {
    let live = true;
    void call<ListEntriesResponse>(transport, 'GET', `/entries?tag=${encodeURIComponent(tag)}`)
      .then((got) => {
        if (live) setEntries(got.entries);
      })
      .catch(() => {
        if (live) setEntries([]);
      });
    return () => {
      live = false;
    };
  }, [transport, tag]);
  if (entries === null) return <p className="hint tags-entries">Loading…</p>;
  return (
    <ul className="tags-entries" aria-label={`Entries tagged ${tag}`}>
      {entries.map((entry) => (
        <li key={entry.docId}>
          <button type="button" className="link" onClick={() => onOpenEntry?.(entry.docId)}>
            <MarkIcon icon={entry.icon} size={13} />
            {entry.title === '' ? 'Untitled' : entry.title}
          </button>
        </li>
      ))}
    </ul>
  );
}

export function MergeTagsDialog({
  from,
  into,
  onCancel,
  onConfirm,
}: {
  from: string;
  into: string;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  return (
    <div className="scrim">
      <div
        className="ingest-prompt card"
        role="dialog"
        aria-modal="true"
        aria-label={`Merge ${from} into ${into}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.preventDefault();
            onCancel();
          }
        }}
      >
        <h2 className="confirm-title">Merge “{from}” into “{into}”?</h2>
        <p>
          There is already a tag called “{into}”. Everything tagged “{from}” will be tagged “{into}” instead, and “{from}”
          will be gone.
        </p>
        <p className="warn">The two cannot be separated again.</p>
        <div className="row">
          <button type="button" className="secondary" autoFocus onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={onConfirm}>
            Merge tags
          </button>
        </div>
      </div>
    </div>
  );
}
