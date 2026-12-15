import { dateTimeText } from './dates.js';
import { useEffect, useRef, useState } from 'react';

import type { EntrySummary, Notebook } from '@wrenmi/api-contract';

import { indentOf } from './indent.js';
import { EntryIcon, NotebookIcon } from './marks.js';
import { byPlace } from './NotebookTree.js';

export interface TrashNode {
  readonly notebook: Notebook;
  readonly trashed: boolean;
  readonly depth: number;
  readonly children: readonly TrashNode[];
  readonly entries: readonly EntrySummary[];
}

export function buildTrashTree(
  live: readonly Notebook[],
  trashed: readonly Notebook[],
  entries: readonly EntrySummary[],
): { readonly roots: readonly TrashNode[]; readonly loose: readonly EntrySummary[] } {
  const inTrash = new Set(trashed.map((n) => n.docId));
  const all = [...live, ...trashed];
  const byId = new Map(all.map((n) => [n.docId, n]));

  const childrenOf = new Map<string | null, Notebook[]>();
  for (const notebook of all) {
    const parent = notebook.parentId !== null && byId.has(notebook.parentId) ? notebook.parentId : null;
    const bucket = childrenOf.get(parent) ?? [];
    bucket.push(notebook);
    childrenOf.set(parent, bucket);
  }

  const entriesOf = new Map<string | null, EntrySummary[]>();
  for (const entry of entries) {
    const where = entry.notebookId !== null && byId.has(entry.notebookId) ? entry.notebookId : null;
    const bucket = entriesOf.get(where) ?? [];
    bucket.push(entry);
    entriesOf.set(where, bucket);
  }

  const build = (parent: string | null, depth: number): TrashNode[] =>
    [...(childrenOf.get(parent) ?? [])]
      .sort(byPlace)
      .map((notebook) => ({
        notebook,
        trashed: inTrash.has(notebook.docId),
        depth,
        children: build(notebook.docId, depth + 1),
        entries: entriesOf.get(notebook.docId) ?? [],
      }))
      .filter((node) => node.trashed || node.entries.length > 0 || node.children.length > 0);

  return { roots: build(null, 0), loose: entriesOf.get(null) ?? [] };
}

const MoreMark = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
    <circle cx="5.5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="18.5" cy="12" r="1.6" />
  </svg>
);

interface Pickable {
  readonly kind: 'entry' | 'notebook';
  readonly docId: string;
}

export function pickableInOrder(roots: readonly TrashNode[], loose: readonly EntrySummary[]): Pickable[] {
  const out: Pickable[] = [];
  const walk = (node: TrashNode): void => {
    if (node.trashed) out.push({ kind: 'notebook', docId: node.notebook.docId });
    node.children.forEach(walk);
    for (const entry of node.entries) out.push({ kind: 'entry', docId: entry.docId });
  };
  roots.forEach(walk);
  for (const entry of loose) out.push({ kind: 'entry', docId: entry.docId });
  return out;
}

export interface Many {
  readonly entries: readonly string[];
  readonly notebooks: readonly string[];
}

type MenuAt =
  | { readonly kind: 'entry' | 'notebook'; readonly docId: string; readonly label: string; readonly x: number; readonly y: number }
  | { readonly kind: 'many'; readonly docId: ''; readonly many: Many; readonly label: string; readonly x: number; readonly y: number };

export type Confirming =
  | { readonly kind: 'entry' | 'notebook'; readonly docId: string }
  | { readonly kind: 'many'; readonly many: Many }
  | null;

const items = (n: number) => `${String(n)} ${n === 1 ? 'item' : 'items'}`;

export interface TrashTreeProps {
  readonly liveNotebooks: readonly Notebook[];
  readonly trashedNotebooks: readonly Notebook[];
  readonly entries: readonly EntrySummary[];
  readonly onRestoreEntry: (docId: string) => void;
  readonly onRestoreNotebook: (docId: string) => void;
  readonly onRestoreMany?: (many: Many) => void;
  readonly onAskConfirm: (what: Confirming) => void;
  readonly listed: boolean;
  readonly reading?: string | null;
  readonly onRead?: (docId: string) => void;
}

const named = (title: string) => (title === '' ? 'Untitled' : title);

export function TrashTree({
  liveNotebooks,
  trashedNotebooks,
  entries,
  onRestoreEntry,
  onRestoreNotebook,
  onRestoreMany,
  onAskConfirm,
  listed,
  reading = null,
  onRead,
}: TrashTreeProps) {
  const { roots, loose } = buildTrashTree(liveNotebooks, trashedNotebooks, entries);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const order = pickableInOrder(roots, loose);

  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const marked = new Set(order.filter((row) => picked.has(row.docId)).map((row) => row.docId));
  const manyOf = (ids: ReadonlySet<string>): Many => ({
    entries: order.filter((row) => row.kind === 'entry' && ids.has(row.docId)).map((row) => row.docId),
    notebooks: order.filter((row) => row.kind === 'notebook' && ids.has(row.docId)).map((row) => row.docId),
  });

  useEffect(() => {
    if (picked.size === 0) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) setPicked(new Set());
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [picked]);

  const pressRow = (event: React.MouseEvent, docId: string, plain: () => void): void => {
    if (event.shiftKey) {
      event.preventDefault();
      const from = order.findIndex((row) => row.docId === (anchor ?? docId));
      const to = order.findIndex((row) => row.docId === docId);
      const [low, high] = from <= to ? [from, to] : [to, from];
      if (anchor === null) setAnchor(docId);
      setPicked(new Set(order.slice(Math.max(0, low), high + 1).map((row) => row.docId)));
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      setPicked((was) => {
        const next = new Set([...was].filter((id) => marked.has(id)));
        if (next.has(docId)) next.delete(docId);
        else next.add(docId);
        return next;
      });
      setAnchor(docId);
      return;
    }
    setPicked(new Set());
    setAnchor(docId);
    plain();
  };

  useEffect(() => {
    if (menu === null) return;
    const away = (event: PointerEvent) => {
      if (menuRef.current?.contains(event.target as Node) === true) return;
      setMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setMenu(null);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [menu]);

  const menuAt = (at: Pickable & { readonly label: string }, x: number, y: number): MenuAt => {
    if (marked.has(at.docId) && marked.size > 1) {
      return { kind: 'many', docId: '', many: manyOf(marked), label: items(marked.size), x, y };
    }
    if (!marked.has(at.docId)) setPicked(new Set());
    return { ...at, x, y };
  };

  const menuFor = (at: Pickable & { readonly label: string }) => ({
    onContextMenu: (event: React.MouseEvent) => {
      event.preventDefault();
      setMenu(menuAt(at, event.clientX, event.clientY));
    },
  });

  const moreButton = (at: Pickable & { readonly label: string }) => (
    <button
      type="button"
      className="tree-more"
      aria-haspopup="menu"
      aria-expanded={menu?.docId === at.docId}
      aria-label={`Actions for ${at.label}`}
      title="Actions"
      onClick={(event) => {
        event.stopPropagation();
        const box = event.currentTarget.getBoundingClientRect();
        setMenu((was) => (was?.docId === at.docId ? null : menuAt(at, box.left, box.bottom)));
      }}
    >
      <MoreMark />
    </button>
  );

  const entryRow = (entry: EntrySummary, depth: number) => (
    <li
      key={entry.docId}
      className={marked.has(entry.docId) ? 'trash-entry marked' : 'trash-entry'}
      style={{ '--depth': indentOf(depth) } as React.CSSProperties}
      data-reveal-id={entry.docId}
      {...menuFor({ kind: 'entry', docId: entry.docId, label: named(entry.title) })}
    >
      {(
        <>
          <button
            type="button"
            className="trash-row"
            aria-current={reading === entry.docId ? 'true' : undefined}
            aria-selected={marked.has(entry.docId) ? true : undefined}
            onClick={(event) => pressRow(event, entry.docId, () => onRead?.(entry.docId))}
          >
            <EntryIcon />
            <span className="entry-text">
              <span className="entry-title">{named(entry.title)}</span>
              <span className="when">{dateTimeText(entry.updatedAt)}</span>
            </span>
          </button>
          <span className="row-actions">
            <button
              type="button"
              className="trash"
              onClick={() => onRestoreEntry(entry.docId)}
              aria-label={`Restore ${named(entry.title)}`}
              title="Restore"
            >
              ↩
            </button>
            <button
              type="button"
              className="trash danger"
              onClick={() => onAskConfirm({ kind: 'entry', docId: entry.docId })}
              aria-label={`Delete ${named(entry.title)} forever`}
              title="Delete forever"
            >
              ⌫
            </button>
            {moreButton({ kind: 'entry', docId: entry.docId, label: named(entry.title) })}
          </span>
        </>
      )}
    </li>
  );

  const notebookRow = (node: TrashNode): React.ReactNode => {
    const { notebook, depth, trashed } = node;
    const label = named(notebook.title);
    return (
      <li
        key={notebook.docId}
        style={{ '--depth': indentOf(depth) } as React.CSSProperties}
        data-reveal-id={trashed ? notebook.docId : undefined}
      >
        {trashed ? (
          <div
            className={marked.has(notebook.docId) ? 'trash-book marked' : 'trash-book'}
            {...menuFor({ kind: 'notebook', docId: notebook.docId, label })}
          >
            <button
              type="button"
              className="trash-row"
              aria-haspopup="menu"
              aria-selected={marked.has(notebook.docId) ? true : undefined}
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                const keyed = event.clientX === 0 && event.clientY === 0;
                const at = { kind: 'notebook' as const, docId: notebook.docId, label };
                pressRow(event, notebook.docId, () => setMenu(menuAt(at, keyed ? box.left : event.clientX, keyed ? box.bottom : event.clientY)));
              }}
            >
              <NotebookIcon />
              <span className="tree-label">{notebook.title}</span>
            </button>
            <span className="row-actions">
              <button
                type="button"
                className="trash"
                onClick={() => onRestoreNotebook(notebook.docId)}
                aria-label={`Restore ${label} and everything in it`}
                title="Restore"
              >
                ↩
              </button>
              <button
                type="button"
                className="trash danger"
                onClick={() => onAskConfirm({ kind: 'notebook', docId: notebook.docId })}
                aria-label={`Delete ${label} and everything in it forever`}
                title="Delete forever"
              >
                ⌫
              </button>
              {moreButton({ kind: 'notebook', docId: notebook.docId, label })}
            </span>
          </div>
        ) : (
          <p className="trash-path">
            {notebook.title}
            <span className="sr-only">, not in the trash</span>
          </p>
        )}
        {(node.children.length > 0 || node.entries.length > 0) && (
          <ul className="tree-children">
            {node.children.map(notebookRow)}
            {node.entries.map((entry) => entryRow(entry, depth + 1))}
          </ul>
        )}
      </li>
    );
  };

  const menuView = menu !== null && (
    <div
      ref={menuRef}
      className="tree-menu"
      role="menu"
      aria-label={menu.label}
      style={{ left: `${String(menu.x)}px`, top: `${String(menu.y)}px` }}
    >
      <button
        type="button"
        role="menuitem"
        autoFocus
        onClick={() => {
          setMenu(null);
          if (menu.kind === 'many') {
            setPicked(new Set());
            onRestoreMany?.(menu.many);
          } else if (menu.kind === 'entry') onRestoreEntry(menu.docId);
          else onRestoreNotebook(menu.docId);
        }}
      >
        {menu.kind === 'many' ? `Restore ${menu.label}` : menu.kind === 'entry' ? 'Restore' : 'Restore, with everything in it'}
      </button>
      <button
        type="button"
        role="menuitem"
        className="danger"
        onClick={() => {
          setMenu(null);
          if (menu.kind === 'many') onAskConfirm({ kind: 'many', many: menu.many });
          else onAskConfirm({ kind: menu.kind, docId: menu.docId });
        }}
      >
        {menu.kind === 'many' ? `Delete ${menu.label} forever` : 'Delete forever'}
      </button>
    </div>
  );

  return (
    <>
    <ul className="tree trash-tree" aria-label="Entries in the trash">
      {roots.map(notebookRow)}
      {loose.map((entry) => entryRow(entry, 0))}
      {roots.length === 0 &&
        loose.length === 0 &&
        (listed ? (
          <li className="empty">Trash is empty.</li>
        ) : (
          <li className="empty" aria-hidden="true">
            <span className="skeleton skeleton-line" />
            <span className="skeleton skeleton-line short" />
            <span className="skeleton skeleton-line" />
          </li>
        ))}
    </ul>
    {menuView}
    </>
  );
}
