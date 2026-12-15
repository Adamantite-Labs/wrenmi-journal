import { useEffect, useMemo, useState } from 'react';

import { MAX_NOTEBOOK_DEPTH, type EntrySummary, type Notebook } from '@wrenmi/api-contract';

import { MarkIcon } from './icons.js';
import { indentOf } from './indent.js';
import { EntryIcon, NotebookIcon } from './marks.js';
import { notebookChoices, sayRows, trailOf, type Dragged } from './NotebookTree.js';

const PREVIEW_ROWS = 6;
const MOVING_CHIPS = 4;

type Place = string | null;

interface Item {
  readonly kind: 'entry' | 'notebook';
  readonly docId: string;
  readonly title: string;
  readonly icon: string | null | undefined;
}

export function movingRows(rows: readonly Dragged[], notebooks: readonly Notebook[], entries: readonly EntrySummary[]): Dragged[] {
  const moving = new Set(rows.filter((row) => row.kind === 'notebook').map((row) => row.docId));
  const byId = new Map(notebooks.map((n) => [n.docId, n]));
  const carried = (parent: string | null): boolean => {
    let at = parent;
    for (let step = 0; at !== null && step <= MAX_NOTEBOOK_DEPTH + 1; step += 1) {
      if (moving.has(at)) return true;
      at = byId.get(at)?.parentId ?? null;
    }
    return false;
  };
  return rows.filter((row) =>
    row.kind === 'notebook'
      ? !carried(byId.get(row.docId)?.parentId ?? null)
      : !carried(entries.find((e) => e.docId === row.docId)?.notebookId ?? null),
  );
}

export function placesOf(rows: readonly Dragged[], notebooks: readonly Notebook[], entries: readonly EntrySummary[]): Map<Place, Dragged[]> {
  const out = new Map<Place, Dragged[]>();
  for (const row of rows) {
    const from =
      row.kind === 'notebook'
        ? (notebooks.find((n) => n.docId === row.docId)?.parentId ?? null)
        : (entries.find((e) => e.docId === row.docId)?.notebookId ?? null);
    out.set(from, [...(out.get(from) ?? []), row]);
  }
  return out;
}

export function MoveDialog({
  rows,
  notebooks,
  entries,
  onMove,
  onClose,
  onNewNotebook,
  making,
}: {
  readonly making?: { readonly title: string; readonly here: string | null; readonly from: string } | undefined;
  readonly rows: readonly Dragged[];
  readonly notebooks: readonly Notebook[];
  readonly entries: readonly EntrySummary[];
  readonly onMove: (into: Place, title?: string) => void;
  readonly onClose: () => void;
  readonly onNewNotebook?: ((title: string) => Promise<string | null>) | undefined;
}) {
  const [query, setQuery] = useState('');
  const [chosen, setChosen] = useState<Place | undefined>(making?.here ?? undefined);
  const [named, setNamed] = useState(making?.title ?? '');
  const newTitle = named.trim() === '' ? (making?.title ?? '') : named.trim();
  const go = (into: Place): void => (making === undefined ? onMove(into) : onMove(into, newTitle));
  const [naming, setNaming] = useState<string | null>(null);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onClose]);

  const top = useMemo(() => movingRows(rows, notebooks, entries), [rows, notebooks, entries]);
  const moved: Item[] = top.flatMap((row): Item[] => {
    if (row.kind === 'notebook') {
      const n = notebooks.find((one) => one.docId === row.docId);
      return n === undefined ? [] : [{ kind: 'notebook', docId: n.docId, title: n.title, icon: n.icon }];
    }
    const e = entries.find((one) => one.docId === row.docId);
    return e === undefined ? [] : [{ kind: 'entry', docId: e.docId, title: e.title === '' ? 'Untitled' : e.title, icon: e.icon }];
  });
  const items: Item[] = making === undefined ? moved : [{ kind: 'entry', docId: '', title: newTitle, icon: null }];
  const hasEntries = making !== undefined || top.some((row) => row.kind === 'entry');
  const from = placesOf(top, notebooks, entries);

  const choices = useMemo(() => notebookChoices(notebooks).filter(({ notebook }) => notebook.role === null), [notebooks]);

  const { inside, moving, tallest } = useMemo(() => {
    const movingIds = new Set(top.filter((row) => row.kind === 'notebook').map((row) => row.docId));
    const childrenOf = new Map<string, string[]>();
    for (const n of notebooks) {
      if (n.parentId !== null) childrenOf.set(n.parentId, [...(childrenOf.get(n.parentId) ?? []), n.docId]);
    }
    const under = new Set<string>();
    const heightOf = (id: string, depth: number): number => {
      if (depth > MAX_NOTEBOOK_DEPTH) return depth;
      let most = 1;
      for (const child of childrenOf.get(id) ?? []) {
        under.add(child);
        most = Math.max(most, 1 + heightOf(child, depth + 1));
      }
      return most;
    };
    let tall = 0;
    for (const id of movingIds) tall = Math.max(tall, heightOf(id, 1));
    return { inside: under, moving: movingIds, tallest: tall };
  }, [top, notebooks]);

  const refusal = (place: Place, depth: number): string | null => {
    if (place !== null && moving.has(place)) return 'Being moved';
    if (place !== null && inside.has(place)) return 'Inside a notebook being moved';
    if (from.size === 1 && from.has(place)) return 'Already here';
    if (tallest > 0 && (place === null ? 0 : depth + 1) + tallest > MAX_NOTEBOOK_DEPTH) return 'Too many levels deep';
    return null;
  };

  const words = query.trim().toLocaleLowerCase();
  const shown = useMemo(() => {
    if (words === '') return choices;
    const keep = new Set<string>();
    for (const choice of choices) {
      if (!choice.notebook.title.toLocaleLowerCase().includes(words)) continue;
      for (const above of trailOf(notebooks, choice.notebook.docId)) keep.add(above.docId);
    }
    return choices.filter((choice) => keep.has(choice.notebook.docId));
  }, [choices, notebooks, words]);

  const offerTop = !hasEntries && words === '';
  const topRefused = offerTop ? refusal(null, -1) : null;
  const nameOf = (place: Place): string => (place === null ? 'the top level' : (notebooks.find((n) => n.docId === place)?.title ?? ''));
  const title =
    making !== undefined ? 'New entry from a file' : items.length === 1 ? `Move “${items[0]!.title}”` : `Move ${sayRows(top)}`;
  const verb = making === undefined ? 'Move' : 'Create entry';

  const pickFirst = (): void => {
    const first = shown.find(
      ({ notebook, depth }) => notebook.title.toLocaleLowerCase().includes(words) && refusal(notebook.docId, depth) === null,
    );
    if (first !== undefined) setChosen(first.notebook.docId);
  };

  return (
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="ingest-prompt card move-dialog" role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="confirm-title">{title}</h2>
        {making !== undefined && (
          <>
            <p className="hint move-making-what">
              A new entry with the writing in <strong>{making.from}</strong>. The file stays where it is.
            </p>
            <label className="field move-making-title">
              <span className="field-label">Title</span>
              <input
                autoFocus
                value={named}
                placeholder={making.title}
                maxLength={500}
                onFocus={(event) => event.currentTarget.select()}
                onChange={(event) => setNamed(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key !== 'Enter' || chosen === undefined) return;
                  event.preventDefault();
                  go(chosen);
                }}
              />
            </label>
            <span className="field-label move-making-where">Notebook</span>
          </>
        )}
        {items.length > 1 && (
          <ul className="move-chips" aria-label="Moving">
            {items.slice(0, MOVING_CHIPS).map((item) => (
              <li key={item.docId}>
                <MarkIcon icon={item.icon} fallback={item.kind === 'notebook' ? <NotebookIcon /> : <EntryIcon />} />
                <span>{item.title}</span>
              </li>
            ))}
            {items.length > MOVING_CHIPS && <li className="move-chips-more">and {String(items.length - MOVING_CHIPS)} more</li>}
          </ul>
        )}

        <div className="move-search">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4 4" />
          </svg>
          <input
            type="search"
            autoFocus={making === undefined}
            aria-label="Search notebooks"
            placeholder="Search notebooks…"
            value={query}
            onChange={(event) => {
              setQuery(event.currentTarget.value);
              setChosen(undefined);
            }}
            onKeyDown={(event) => {
              if (event.key !== 'Enter') return;
              event.preventDefault();
              if (chosen !== undefined) go(chosen);
              else pickFirst();
            }}
          />
        </div>

        <ul className="move-list move-tree" role="listbox" aria-label={making === undefined ? 'Move to another notebook' : 'Notebook to make it in'}>
          {offerTop && (
            <li>
              <button
                type="button"
                role="option"
                className="move-option"
                aria-selected={chosen === null}
                disabled={topRefused !== null}
                onClick={() => setChosen(null)}
              >
                <span className="move-name">Top level</span>
                {topRefused !== null && <span className="move-why">{topRefused}</span>}
              </button>
            </li>
          )}
          {shown.map(({ notebook, depth, path }) => {
            const why = refusal(notebook.docId, depth);
            return (
              <li key={notebook.docId}>
                <button
                  type="button"
                  role="option"
                  className="move-option"
                  aria-selected={chosen === notebook.docId}
                  disabled={why !== null}
                  style={{ '--depth': indentOf(depth) } as React.CSSProperties}
                  onClick={() => setChosen(notebook.docId)}
                  onDoubleClick={() => go(notebook.docId)}
                >
                  <MarkIcon icon={notebook.icon} fallback={<NotebookIcon />} />
                  <span className="move-name" aria-hidden="true">
                    {notebook.title}
                  </span>
                  <span className="sr-only">{[...path].reverse().join(', inside ')}</span>
                  {why !== null && <span className="move-why">{why}</span>}
                </button>
              </li>
            );
          })}
          {shown.length === 0 && <li className="move-none">No notebook is called that.</li>}
        </ul>

        {onNewNotebook !== undefined && (
          <div className="move-foot">
            {naming === null ? (
              <button type="button" className="move-new" onClick={() => setNaming(query.trim())}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M12 5.5v13M5.5 12h13" />
                </svg>
                New notebook…
              </button>
            ) : (
              <input
                autoFocus
                aria-label="Name for the new notebook"
                placeholder="Notebook name"
                value={naming}
                onChange={(event) => setNaming(event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Escape') {
                    event.stopPropagation();
                    event.nativeEvent.stopImmediatePropagation();
                    setNaming(null);
                  }
                  if (event.key !== 'Enter' || naming.trim() === '') return;
                  event.preventDefault();
                  void onNewNotebook(naming.trim()).then((made) => {
                    if (made !== null) go(made);
                  });
                }}
              />
            )}
          </div>
        )}

        {chosen !== undefined && (
          <Preview place={chosen} items={items} notebooks={notebooks} entries={entries} after={making === undefined ? 'After the move' : 'It will be in'} />
        )}

        <div className="row modal-actions">
          <button type="button" className="secondary" onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="emphasis" disabled={chosen === undefined} onClick={() => chosen !== undefined && go(chosen)}>
            {chosen === undefined ? verb : making === undefined ? `Move to ${nameOf(chosen)}` : `Create entry in ${nameOf(chosen)}`}
          </button>
        </div>
      </div>
    </div>
  );
}

function Preview({
  place,
  items,
  notebooks,
  entries,
  after,
}: {
  readonly after: string;
  readonly place: Place;
  readonly items: readonly Item[];
  readonly notebooks: readonly Notebook[];
  readonly entries: readonly EntrySummary[];
}) {
  const coming = new Set(items.map((item) => item.docId));
  const there: Item[] = [
    ...notebookChoices(notebooks)
      .filter(({ notebook }) => notebook.parentId === place && !coming.has(notebook.docId))
      .map(({ notebook }): Item => ({ kind: 'notebook', docId: notebook.docId, title: notebook.title, icon: notebook.icon })),
    ...(place === null
      ? []
      : entries
          .filter((e) => e.notebookId === place && !coming.has(e.docId))
          .map((e): Item => ({ kind: 'entry', docId: e.docId, title: e.title === '' ? 'Untitled' : e.title, icon: e.icon }))),
  ];
  const trail = place === null ? [] : trailOf(notebooks, place).map((n) => n.title);
  const incoming = items.slice(0, PREVIEW_ROWS);
  const room = Math.max(0, PREVIEW_ROWS - incoming.length);
  const rest = there.length - room;
  return (
    <section className="move-preview" aria-label={after}>
      <p className="move-preview-head">
        {after}: <strong>{trail.length === 0 ? 'Top level' : trail.join(' › ')}</strong>
      </p>
      <ul>
        {incoming.map((item) => (
          <li key={item.docId} className="move-coming">
            <MarkIcon icon={item.icon} fallback={item.kind === 'notebook' ? <NotebookIcon /> : <EntryIcon />} />
            <span className="move-name">{item.title}</span>
            <span className="move-badge">New</span>
          </li>
        ))}
        {there.slice(0, room).map((item) => (
          <li key={item.docId}>
            <MarkIcon icon={item.icon} fallback={item.kind === 'notebook' ? <NotebookIcon /> : <EntryIcon />} />
            <span className="move-name">{item.title}</span>
          </li>
        ))}
        {items.length > incoming.length && <li className="move-more">and {String(items.length - incoming.length)} more coming</li>}
        {rest > 0 && <li className="move-more">and {String(rest)} more already there</li>}
        {there.length === 0 && <li className="move-more">Nothing else is here yet.</li>}
      </ul>
    </section>
  );
}
