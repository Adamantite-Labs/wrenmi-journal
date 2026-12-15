import { useEffect, useRef, useState } from 'react';

import { requestEditorFocus, useRovingFocus, type RovingOptions } from './keyboard.js';

import {
  MAX_NOTEBOOK_DEPTH,
  type EntryLayout,
  type EntrySort,
  type EntrySummary,
  type Notebook,
  type PinItem as PinItemType,
} from '@wrenmi/api-contract';

import { EntryCard, startsDay } from './EntryCard.js';
import type { LinkTarget, Reveal } from './entry-link.js';
import { indentOf } from './indent.js';
import { Branch, PinBranch, PinMenuItems } from './Pinned.js';
import { NotebookIcon } from './marks.js';
import { MarkIcon, type IconSubject } from './icons.js';
import type { Transport } from './transport.js';
import { T } from './terms.js';

export interface TreeNode {
  readonly notebook: Notebook;
  readonly children: readonly TreeNode[];
  readonly entries: readonly EntrySummary[];
  readonly depth: number;
}

export interface Dragged {
  readonly kind: 'entry' | 'notebook';
  readonly docId: string;
}

export function sayRows(rows: readonly Dragged[]): string {
  const entries = rows.filter((row) => row.kind === 'entry').length;
  const books = rows.length - entries;
  if (books === 0) return entries === 1 ? `1 ${T.journal} entry` : `${String(entries)} ${T.journal} entries`;
  if (entries === 0) return books === 1 ? '1 notebook' : `${String(books)} notebooks`;
  return `${String(rows.length)} things`;
}

const packRows = (rows: readonly Dragged[]): string =>
  rows.map((row) => `${row.kind}:${row.docId}`).join(';');

export function unpackRows(raw: string): Dragged[] {
  if (raw === '') return [];
  const out: Dragged[] = [];
  for (const piece of raw.split(';')) {
    const [kind, docId] = piece.split(':');
    if ((kind === 'entry' || kind === 'notebook') && docId !== undefined && docId !== '') {
      out.push({ kind, docId });
    }
  }
  return out;
}

export function rowsInDrawnOrder(
  roots: readonly TreeNode[],
  loose: readonly EntrySummary[],
  closed: ReadonlySet<string>,
): Dragged[] {
  const out: Dragged[] = [];
  const walk = (nodes: readonly TreeNode[]): void => {
    for (const node of nodes) {
      if (node.notebook.role === null) out.push({ kind: 'notebook', docId: node.notebook.docId });
      if (closed.has(node.notebook.docId)) continue;
      walk(node.children);
      for (const entry of node.entries) out.push({ kind: 'entry', docId: entry.docId });
    }
  };
  walk(roots);
  for (const entry of loose) out.push({ kind: 'entry', docId: entry.docId });
  return out;
}

export function rangeBetween(
  rows: readonly Dragged[],
  anchor: string,
  to: string,
): readonly Dragged[] {
  const from = rows.findIndex((row) => row.docId === anchor);
  const until = rows.findIndex((row) => row.docId === to);
  if (from === -1 || until === -1) {
    const only = rows.find((row) => row.docId === to);
    return only === undefined ? [] : [only];
  }
  return rows.slice(Math.min(from, until), Math.max(from, until) + 1);
}

export const dateShown = (entry: EntrySummary, sort: EntrySort): number =>
  sort === 'edited-desc' || sort === 'edited-asc' ? entry.updatedAt : entry.createdAt;

export const byPlace = (a: Notebook, b: Notebook): number =>
  (a.position ?? Number.MAX_SAFE_INTEGER) - (b.position ?? Number.MAX_SAFE_INTEGER) ||
  a.title.localeCompare(b.title) ||
  a.docId.localeCompare(b.docId);

const named = (title: string): string => (title === '' ? 'Untitled' : title);

export const ENTRY_SORT_LABELS: Readonly<Record<EntrySort, string>> = Object.freeze({
  'created-desc': 'Created, newest first',
  'created-asc': 'Created, oldest first',
  'edited-desc': 'Last edited, newest first',
  'edited-asc': 'Last edited, oldest first',
  'name-asc': 'Name, A to Z',
  'name-desc': 'Name, Z to A',
});

export const ENTRY_SORT_ORDER: readonly EntrySort[] = Object.freeze([
  'created-desc',
  'created-asc',
  'edited-desc',
  'edited-asc',
  'name-asc',
  'name-desc',
]);

export function byEntrySort(sort: EntrySort): (a: EntrySummary, b: EntrySummary) => number {
  const tie = (a: EntrySummary, b: EntrySummary): number => a.docId.localeCompare(b.docId);
  switch (sort) {
    case 'created-asc':
      return (a, b) => a.createdAt - b.createdAt || tie(a, b);
    case 'edited-desc':
      return (a, b) => b.updatedAt - a.updatedAt || tie(a, b);
    case 'edited-asc':
      return (a, b) => a.updatedAt - b.updatedAt || tie(a, b);
    case 'name-asc':
      return (a, b) => named(a.title).localeCompare(named(b.title)) || tie(a, b);
    case 'name-desc':
      return (a, b) => named(b.title).localeCompare(named(a.title)) || tie(a, b);
    case 'created-desc':
    default:
      return (a, b) => b.createdAt - a.createdAt || tie(a, b);
  }
}

export function drawnNotebooks(
  notebooks: readonly Notebook[],
  entries: readonly EntrySummary[],
): readonly Notebook[] {
  const holdsSomething = (docId: string): boolean =>
    entries.some((e) => e.notebookId === docId) || notebooks.some((n) => n.parentId === docId);
  return notebooks.filter((n) => n.role !== 'uncategorised' || holdsSomething(n.docId));
}

export function buildTree(
  all: readonly Notebook[],
  entries: readonly EntrySummary[],
  sort: EntrySort = 'created-desc',
): { readonly roots: readonly TreeNode[]; readonly loose: readonly EntrySummary[] } {
  const notebooks = drawnNotebooks(all, entries);
  const byId = new Map(notebooks.map((n) => [n.docId, n]));
  const childrenOf = new Map<string | null, Notebook[]>();
  for (const notebook of notebooks) {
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

  const order = byEntrySort(sort);
  const build = (parent: string | null, depth: number): TreeNode[] =>
    [...(childrenOf.get(parent) ?? [])].sort(byPlace).map((notebook) => ({
      notebook,
      depth,
      children: build(notebook.docId, depth + 1),
      entries: [...(entriesOf.get(notebook.docId) ?? [])].sort(order),
    }));

  return { roots: build(null, 0), loose: [...(entriesOf.get(null) ?? [])].sort(order) };
}

export function trailOf(
  notebooks: readonly Notebook[],
  notebookId: string | null,
): readonly Notebook[] {
  if (notebookId === null) return [];
  const byId = new Map(notebooks.map((n) => [n.docId, n]));
  const trail: Notebook[] = [];
  let at: string | null = notebookId;
  while (at !== null && trail.length <= notebooks.length) {
    const here: Notebook | undefined = byId.get(at);
    if (here === undefined) return trail.length === 0 ? [] : trail.reverse();
    trail.push(here);
    at = here.parentId;
  }
  return trail.reverse();
}

export function NotebookTrail({ trail }: { trail: readonly Notebook[] }) {
  return (
    <>
      {trail.map((notebook, at) => (
        <span key={notebook.docId} className="crumb">
          {at > 0 && (
            <span className="crumb-sep" aria-hidden="true">
              ›
            </span>
          )}
          <span
            className={at === trail.length - 1 ? 'crumb-name parent' : 'crumb-name'}
            aria-current={at === trail.length - 1 ? 'location' : undefined}
          >
            {notebook.title}
          </span>
        </span>
      ))}
    </>
  );
}

export interface NotebookChoice {
  readonly notebook: Notebook;
  readonly depth: number;
  readonly path: readonly string[];
}

export function notebookChoices(notebooks: readonly Notebook[]): readonly NotebookChoice[] {
  const byId = new Map(notebooks.map((n) => [n.docId, n]));
  const childrenOf = new Map<string | null, Notebook[]>();
  for (const notebook of notebooks) {
    const parent = notebook.parentId !== null && byId.has(notebook.parentId) ? notebook.parentId : null;
    const bucket = childrenOf.get(parent) ?? [];
    bucket.push(notebook);
    childrenOf.set(parent, bucket);
  }

  const out: NotebookChoice[] = [];
  const walk = (parent: string | null, depth: number, path: readonly string[]): void => {
    for (const notebook of [...(childrenOf.get(parent) ?? [])].sort(byPlace)) {
      const here = [...path, notebook.title];
      out.push({ notebook, depth, path: here });
      walk(notebook.docId, depth + 1, here);
    }
  };
  walk(null, 0, []);
  return out;
}

export function newEntryGoesIn(
  selectedNotebook: string | null,
  openEntry: EntrySummary | undefined,
  notebooks: readonly Notebook[],
): string | null {
  const ordinary = (docId: string | null | undefined): string | null => {
    if (docId == null) return null;
    const found = notebooks.find((n) => n.docId === docId);
    return found !== undefined && found.role === null ? found.docId : null;
  };
  return (
    ordinary(selectedNotebook) ??
    ordinary(openEntry?.notebookId) ??
    notebookChoices(notebooks).find(({ notebook }) => notebook.role === null)?.notebook.docId ??
    null
  );
}

export function newNotebookGoesIn(
  selectedNotebook: string | null,
  openEntry: EntrySummary | undefined,
  notebooks: readonly Notebook[],
): string | null {
  const ordinary = (docId: string | null | undefined): string | null => {
    if (docId == null) return null;
    const found = notebooks.find((n) => n.docId === docId);
    return found !== undefined && found.role === null ? found.docId : null;
  };
  return ordinary(selectedNotebook) ?? ordinary(openEntry?.notebookId);
}

const Chevron = ({ open }: { open: boolean }) => (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none"
       stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"
       className={open ? 'chev open' : 'chev'}>
    <path d="m9 6 6 6-6 6" />
  </svg>
);

const MoreMark = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
    <circle cx="5.5" cy="12" r="1.6" />
    <circle cx="12" cy="12" r="1.6" />
    <circle cx="18.5" cy="12" r="1.6" />
  </svg>
);

type MenuAt = { readonly x: number; readonly y: number } & (
  | {
      readonly kind: 'notebook';
      readonly notebook: Notebook;
      readonly depth: number;
    }
  | { readonly kind: 'entry'; readonly entry: EntrySummary }
);

const menuIsOn = (menu: MenuAt | null, docId: string): boolean =>
  menu !== null && (menu.kind === 'notebook' ? menu.notebook.docId : menu.entry.docId) === docId;

export interface NotebookTreeProps {
  readonly notebooks: readonly Notebook[];
  readonly entries: readonly EntrySummary[];
  readonly sort: EntrySort;
  readonly open: string | null;
  readonly selected: string | null;
  readonly onSelectNotebook: (docId: string | null) => void;
  readonly onOpenEntry: (docId: string) => void;
  readonly onDrop: (dragged: readonly Dragged[], into: string | null) => void;
  readonly onPlace?: (notebooks: readonly string[], beside: string, where: 'before' | 'after') => void;
  readonly onRename: (docId: string, title: string) => void;
  readonly onAddNotebookIn: (parentId: string) => void;
  readonly onAddEntryIn: (notebookId: string) => void;
  readonly onDelete: (docId: string) => void;
  readonly onDissolve?: (docId: string) => void;
  readonly onTrashEntry: (docId: string) => void;
  readonly onTrashMany: (rows: readonly Dragged[]) => void;
  readonly onAskMove: (rows: readonly Dragged[]) => void;
  readonly listed: boolean;
  readonly onCopyLink: (target: LinkTarget) => void;
  readonly reveal?: (Reveal & { readonly within: string | null }) | null;
  readonly transport: Transport;
  readonly layout?: EntryLayout;
  readonly pinned?: ReadonlySet<string>;
  readonly pinGroups?: readonly Extract<PinItemType, { type: 'group' }>[];
  readonly onPin?: (docId: string, groupId: string | null) => void;
  readonly onChooseIcon?: (subject: IconSubject, at: { readonly x: number; readonly y: number }) => void;
  readonly onUnpin?: (docId: string) => void;
  readonly onExportNotebook?: (notebook: { readonly docId: string; readonly title: string }) => void;
}

export const TRASH_ENTRY_EVENT = 'wrenmi:trash-entry';

export function useTrashKey(list: React.RefObject<HTMLElement | null>, trash: (docId: string) => void): void {
  useEffect(() => {
    const node = list.current;
    if (node === null) return;
    const on = (event: Event) => trash((event as CustomEvent<string>).detail);
    node.addEventListener(TRASH_ENTRY_EVENT, on);
    return () => node.removeEventListener(TRASH_ENTRY_EVENT, on);
  });
}

export const TREE_KEYS: RovingOptions = {
  items: 'button[data-entry], .tree-book > button.tree-name',
  quiet: '.tree-twist, .tree-more, .row-actions button, button.trash, button.restore',
  onKey: (event, item, move) => {
    const modified = event.ctrlKey || event.metaKey || event.altKey;
    if (modified && event.key !== 'Delete') return false;
    const book = item.classList.contains('tree-name') ? item.closest('.tree-book') : null;
    const twist = book?.querySelector<HTMLButtonElement>('.tree-twist') ?? null;
    const expanded = twist !== null && twist.getAttribute('aria-expanded') === 'true' && !twist.disabled;
    const row = item.closest('li');
    if (event.key === 'ArrowRight' && twist !== null && !twist.disabled) {
      if (!expanded) twist.click();
      else {
        const first = row?.querySelector<HTMLElement>(':scope > ul button[data-entry], :scope > ul .tree-book > button.tree-name');
        if (first) move(first);
      }
      return true;
    }
    if (event.key === 'ArrowLeft') {
      if (expanded) {
        twist.click();
        return true;
      }
      const parent = row?.parentElement?.closest('li')?.querySelector<HTMLElement>(':scope > .tree-book > button.tree-name');
      if (parent) move(parent);
      return true;
    }
    const docId = item.getAttribute('data-entry');
    if (docId !== null && event.key === 'Delete' && (event.ctrlKey || event.metaKey) && !event.altKey) {
      item.dispatchEvent(new CustomEvent(TRASH_ENTRY_EVENT, { bubbles: true, detail: docId }));
      return true;
    }
    if (modified) return false;
    if (docId !== null && (event.key === 'Enter' || event.key === ' ')) {
      requestEditorFocus(docId);
      if (item.getAttribute('aria-current') === 'true') {
        document.querySelector<HTMLElement>('.editor .ProseMirror')?.focus();
        return true;
      }
    }
    return false;
  },
};

export function NotebookTree({
  notebooks,
  entries,
  sort,
  open,
  selected,
  onSelectNotebook,
  onOpenEntry,
  onDrop,
  onPlace,
  onRename,
  onAddNotebookIn,
  onAddEntryIn,
  onDelete,
  onDissolve,
  onTrashEntry,
  onTrashMany,
  onAskMove,
  listed,
  onCopyLink,
  reveal = null,
  transport,
  layout = 'detailed',
  pinned = new Set<string>(),
  pinGroups = [],
  onPin,
  onUnpin,
  onChooseIcon,
  onExportNotebook,
}: NotebookTreeProps) {
  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [over, setOver] = useState<string | null | undefined>(undefined);
  const [edge, setEdge] = useState<{ readonly docId: string; readonly where: 'before' | 'after' } | null>(null);
  const [menu, setMenu] = useState<MenuAt | null>(null);
  const [branch, setBranch] = useState<'new' | 'pin' | 'more' | null>(null);
  useEffect(() => setBranch(null), [menu]);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [dragging, setDragging] = useState<'entry' | 'notebook' | null>(null);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const treeList = useRef<HTMLUListElement | null>(null);
  useRovingFocus(treeList, TREE_KEYS);
  useTrashKey(treeList, onTrashEntry);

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

  useEffect(() => {
    if (reveal === null || reveal.within === null) return;
    const parents = new Map(notebooks.map((notebook) => [notebook.docId, notebook.parentId]));
    const opening = new Set<string>();
    for (let at: string | null | undefined = reveal.within; at != null && !opening.has(at); ) {
      opening.add(at);
      at = parents.get(at);
    }
    setClosed((was) => {
      if (![...opening].some((docId) => was.has(docId))) return was;
      return new Set([...was].filter((docId) => !opening.has(docId)));
    });
  }, [reveal]);

  const toggle = (docId: string) =>
    setClosed((was) => {
      const next = new Set(was);
      if (next.has(docId)) next.delete(docId);
      else next.add(docId);
      return next;
    });

  const { roots, loose } = buildTree(notebooks, entries, sort);

  const markedRows = rowsInDrawnOrder(roots, loose, closed).filter((row) => marked.has(row.docId));

  const clearMarks = () => {
    setMarked(new Set());
    setAnchor(null);
  };

  useEffect(() => {
    if (marked.size === 0) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && menu === null) clearMarks();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [marked, menu]);

  const pressRow = (event: React.MouseEvent, row: Dragged, plain: () => void): void => {
    if (event.shiftKey) {
      event.preventDefault();
      const rows = rowsInDrawnOrder(roots, loose, closed);
      const span = anchor === null ? [row] : rangeBetween(rows, anchor, row.docId);
      if (anchor === null) setAnchor(row.docId);
      setMarked(new Set(span.map((one) => one.docId)));
      return;
    }
    if (event.metaKey || event.ctrlKey) {
      event.preventDefault();
      setMarked((was) => {
        const next = new Set(was);
        if (next.has(row.docId)) next.delete(row.docId);
        else next.add(row.docId);
        return next;
      });
      setAnchor(row.docId);
      return;
    }
    setMarked(new Set());
    setAnchor(row.docId);
    plain();
  };

  const dragPayload = (row: Dragged): readonly Dragged[] => {
    if (marked.has(row.docId) && markedRows.length > 1) return markedRows;
    return [row];
  };

  const menuRow = menu === null ? null : menu.kind === 'entry' ? menu.entry.docId : menu.notebook.docId;
  const bulkMenu =
    menuRow !== null && marked.has(menuRow) && markedRows.length > 1 ? markedRows : null;

  const draggedFrom = (event: React.DragEvent): readonly Dragged[] =>
    unpackRows(event.dataTransfer.getData('application/wrenmi'));

  const edgeOf = (event: React.DragEvent): 'before' | 'after' | null => {
    const box = event.currentTarget.getBoundingClientRect();
    const band = box.height / 4;
    if (event.clientY < box.top + band) return 'before';
    if (event.clientY > box.bottom - band) return 'after';
    return null;
  };

  const dragProps = (into: string | null, placeable = false) => ({
    onDragOver: (event: React.DragEvent) => {
      if (into === null && dragging === 'entry') return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = 'move';
      const where = placeable && into !== null && dragging === 'notebook' && onPlace !== undefined ? edgeOf(event) : null;
      if (where !== null && into !== null) {
        setOver(undefined);
        setEdge((was) => (was?.docId === into && was.where === where ? was : { docId: into, where }));
        return;
      }
      setEdge((was) => (was?.docId === into ? null : was));
      setOver(into);
    },
    onDragLeave: () => {
      setOver((was) => (was === into ? undefined : was));
      setEdge((was) => (was?.docId === into ? null : was));
    },
    onDrop: (event: React.DragEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const placing = edge !== null && edge.docId === into ? edge.where : null;
      setOver(undefined);
      setEdge(null);
      setDragging(null);
      const dragged = draggedFrom(event);
      if (dragged.length === 0) return;
      clearMarks();
      if (placing !== null && into !== null) {
        const books = dragged.filter((row) => row.kind === 'notebook' && row.docId !== into).map((row) => row.docId);
        if (books.length > 0) onPlace?.(books, into, placing);
        return;
      }
      const taken = into === null ? dragged.filter((row) => row.kind === 'notebook') : dragged;
      if (taken.length === 0) return;
      onDrop(taken, into);
    },
  });

  const entryRows = (list: readonly EntrySummary[], depth: number) => {
    const fresh = startsDay(list, (entry) => dateShown(entry, sort));
    return list.map((entry, at) => entryRow(entry, depth, fresh[at] === true));
  };

  const entryRow = (entry: EntrySummary, depth: number, showDate: boolean) => (
    <li
      key={entry.docId}
      className={[
        'tree-entry',
        open === entry.docId ? 'on' : '',
        marked.has(entry.docId) ? 'marked' : '',
        showDate ? 'new-day' : '',
        layout === 'compact' ? 'compact' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={{ '--depth': indentOf(depth) } as React.CSSProperties}
      data-reveal-id={entry.docId}
      onContextMenu={(event) => {
        event.preventDefault();
        setMenu({ kind: 'entry', entry, x: event.clientX, y: event.clientY });
      }}
    >
      <button
        type="button"
        draggable
        onDragStart={(event) => {
          const rows = dragPayload({ kind: 'entry', docId: entry.docId });
          event.dataTransfer.setData('application/wrenmi', packRows(rows));
          event.dataTransfer.effectAllowed = 'move';
          setDragging(rows.some((row) => row.kind === 'entry') ? 'entry' : 'notebook');
        }}
        onDragEnd={() => {
          setDragging(null);
          setEdge(null);
        }}
        aria-current={open === entry.docId ? 'true' : undefined}
        aria-selected={marked.has(entry.docId) ? true : undefined}
        data-entry={entry.docId}
        onClick={(event) =>
          pressRow(event, { kind: 'entry', docId: entry.docId }, () => onOpenEntry(entry.docId))
        }
      >
        <EntryCard
          entry={entry}
          at={dateShown(entry, sort)}
          showDate={showDate}
          transport={transport}
          layout={layout}
        />
      </button>
    </li>
  );

  const commitRename = (notebook: Notebook, value: string) => {
    const title = value.trim();
    setRenaming(null);
    if (title === '' || title === notebook.title) return;
    onRename(notebook.docId, title);
  };

  const notebookRow = (node: TreeNode): React.ReactNode => {
    const { notebook, depth } = node;
    const isOpen = !closed.has(notebook.docId);
    const hasChildren = node.children.length > 0 || node.entries.length > 0;
    const isShelter = notebook.role !== null;
    const direct = node.entries.length;
    const count =
      direct === 0 ? null : (
        <span className="tree-count">{direct === 1 ? '1 entry' : `${String(direct)} entries`}</span>
      );
    return (
      <li key={notebook.docId} style={{ '--depth': indentOf(depth) } as React.CSSProperties}>
        <div
          className={[
            'tree-book',
            selected === notebook.docId ? 'on' : '',
            over === notebook.docId ? 'over' : '',
            edge?.docId === notebook.docId ? `drop-${edge.where}` : '',
            marked.has(notebook.docId) ? 'marked' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          {...dragProps(notebook.docId, true)}
          data-reveal-id={notebook.docId}
          onContextMenu={(event) => {
            event.preventDefault();
            setMenu({
              kind: 'notebook',
              notebook,
              depth: depth + 1,
              x: event.clientX,
              y: event.clientY,
            });
          }}
        >
          <button
            type="button"
            className="tree-twist"
            aria-expanded={isOpen}
            aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${notebook.title}`}
            disabled={!hasChildren}
            onClick={() => toggle(notebook.docId)}
          >
            <Chevron open={isOpen} />
          </button>
          {renaming === notebook.docId ? (
            <span className="tree-rename">
              <label className="sr-only" htmlFor={`rename-${notebook.docId}`}>
                New name for {notebook.title}
              </label>
              <input
                id={`rename-${notebook.docId}`}
                autoFocus
                defaultValue={notebook.title}
                onFocus={(event) => event.target.select()}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitRename(notebook, event.currentTarget.value);
                  if (event.key === 'Escape') setRenaming(null);
                }}
                onBlur={(event) => commitRename(notebook, event.target.value)}
              />
            </span>
          ) : isShelter ? (
            <span className="tree-name is-shelter">
              <NotebookIcon />
              <span className="tree-label">{notebook.title}</span>
              <span className="sr-only">, things with nowhere else to go</span>
              {count}
            </span>
          ) : (
            <button
              type="button"
              className="tree-name"
              draggable
              onDragStart={(event) => {
                const rows = dragPayload({ kind: 'notebook', docId: notebook.docId });
                event.dataTransfer.setData('application/wrenmi', packRows(rows));
                event.dataTransfer.effectAllowed = 'move';
                setDragging(rows.some((row) => row.kind === 'entry') ? 'entry' : 'notebook');
              }}
              onDragEnd={() => {
          setDragging(null);
          setEdge(null);
        }}
              aria-current={selected === notebook.docId ? 'true' : undefined}
              aria-selected={marked.has(notebook.docId) ? true : undefined}
              onClick={(event) =>
                pressRow(event, { kind: 'notebook', docId: notebook.docId }, () =>
                  onSelectNotebook(selected === notebook.docId ? null : notebook.docId),
                )
              }
            >
              <MarkIcon icon={notebook.icon} fallback={<NotebookIcon />} />
              <span className="tree-label">{notebook.title}</span>
              {count}
            </button>
          )}
          <button
            type="button"
            className="tree-more"
            aria-haspopup="menu"
            aria-expanded={menuIsOn(menu, notebook.docId)}
            aria-label={`Actions for ${notebook.title}`}
            title="Actions"
            onClick={(event) => {
              event.stopPropagation();
              const box = event.currentTarget.getBoundingClientRect();
              setMenu((was) =>
                menuIsOn(was, notebook.docId)
                  ? null
                  : {
                      kind: 'notebook',
                      notebook,
                      depth: depth + 1,
                      x: box.left,
                      y: box.bottom,
                    },
              );
            }}
          >
            <MoreMark />
          </button>
        </div>
        {isOpen && hasChildren && (
          <ul className="tree-children">
            {node.children.map(notebookRow)}
            {entryRows(node.entries, depth + 1)}
          </ul>
        )}
      </li>
    );
  };

  return (
    <>
      <ul ref={treeList} className="tree" aria-label="Notebooks and entries" {...dragProps(null)}>
        {roots.map(notebookRow)}
        {entryRows(loose, 0)}
        {roots.length === 0 &&
          loose.length === 0 &&
          (listed ? (
            <li className="empty">Nothing here yet.</li>
          ) : (
            <li className="empty" aria-hidden="true">
              <span className="skeleton skeleton-line" />
              <span className="skeleton skeleton-line short" />
              <span className="skeleton skeleton-line" />
            </li>
          ))}
      </ul>
      {menu !== null && (
        <div
          ref={menuRef}
          className="tree-menu"
          role="menu"
          onMouseOver={(event) => {
            if ((event.target as Element).closest('.menu-branch') === null) setBranch(null);
          }}
          aria-label={
            menu.kind === 'notebook'
              ? menu.notebook.title
              : menu.entry.title === ''
                ? 'Untitled'
                : menu.entry.title
          }
          style={{ left: `${String(menu.x)}px`, top: `${String(menu.y)}px` }}
        >
          {bulkMenu !== null ? (
              <>
                <button
                  type="button"
                  role="menuitem"
                  autoFocus
                  onClick={() => {
                    const rows = bulkMenu;
                    setMenu(null);
                    clearMarks();
                    onAskMove(rows);
                  }}
                >
                  Move {sayRows(bulkMenu)} to another notebook…
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="danger"
                  onClick={() => {
                    const rows = bulkMenu;
                    setMenu(null);
                    clearMarks();
                    onTrashMany(rows);
                  }}
                >
                  Move {sayRows(bulkMenu)} to the trash
                </button>
              </>
          ) :
          menu.kind === 'entry' ? (
            <>
              <button
                type="button"
                role="menuitem"
                autoFocus
                onClick={() => {
                  setMenu(null);
                  onCopyLink({ kind: 'entry', docId: menu.entry.docId });
                }}
              >
                Copy link to entry
              </button>
              {onChooseIcon !== undefined && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    onChooseIcon({ kind: 'entry', docId: menu.entry.docId, name: menu.entry.title, current: menu.entry.icon ?? null }, menu);
                  }}
                >
                  {menu.entry.icon == null ? 'Add icon…' : 'Change icon…'}
                </button>
              )}
              {onPin !== undefined && onUnpin !== undefined && (
                <PinMenuItems
                  docId={menu.entry.docId}
                  pinned={pinned.has(menu.entry.docId)}
                  groups={pinGroups}
                  onPin={onPin}
                  onUnpin={onUnpin}
                  close={() => setMenu(null)}
                />
              )}
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  onAskMove([{ kind: 'entry', docId: menu.entry.docId }]);
                }}
              >
                Move to…
              </button>
              <button
                type="button"
                role="menuitem"
                className="danger"
                onClick={() => {
                  setMenu(null);
                  onTrashEntry(menu.entry.docId);
                }}
              >
                Move to trash
              </button>
            </>
          ) : (
            <>
              {menu.notebook.role === null && (
                <Branch label="New" open={branch === 'new'} setOpen={(on) => setBranch(on ? 'new' : null)}>
                  <button
                    type="button"
                    role="menuitem"
                    autoFocus
                    onClick={() => {
                      setMenu(null);
                      onAddEntryIn(menu.notebook.docId);
                    }}
                  >
                    {T.Journal} entry here
                  </button>
                  {menu.depth < MAX_NOTEBOOK_DEPTH && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenu(null);
                        onAddNotebookIn(menu.notebook.docId);
                      }}
                    >
                      Notebook inside
                    </button>
                  )}
                </Branch>
              )}
              {menu.notebook.role === null && (
                <button
                  type="button"
                  role="menuitem"
                  autoFocus
                  onClick={() => {
                    setMenu(null);
                    setRenaming(menu.notebook.docId);
                  }}
                >
                  Rename
                </button>
              )}
              {menu.notebook.role === null && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    onAskMove([{ kind: 'notebook', docId: menu.notebook.docId }]);
                  }}
                >
                  Move to…
                </button>
              )}
              {menu.notebook.role === null && onPin !== undefined && onUnpin !== undefined && (
                <PinBranch
                  docId={menu.notebook.docId}
                  pinned={pinned.has(menu.notebook.docId)}
                  groups={pinGroups}
                  onPin={onPin}
                  onUnpin={onUnpin}
                  close={() => setMenu(null)}
                  open={branch === 'pin'}
                  setOpen={(on) => setBranch(on ? 'pin' : null)}
                />
              )}
              {menu.notebook.role === null && (
                <Branch label="More" open={branch === 'more'} setOpen={(on) => setBranch(on ? 'more' : null)}>
                  {onChooseIcon !== undefined && (
                    <button
                      type="button"
                      role="menuitem"
                      autoFocus
                      onClick={() => {
                        setMenu(null);
                        onChooseIcon(
                          { kind: 'notebook', docId: menu.notebook.docId, name: menu.notebook.title, current: menu.notebook.icon ?? null },
                          menu,
                        );
                      }}
                    >
                      {menu.notebook.icon == null ? 'Add icon…' : 'Change icon…'}
                    </button>
                  )}
                  <button
                    type="button"
                    role="menuitem"
                    onClick={() => {
                      setMenu(null);
                      onCopyLink({ kind: 'notebook', docId: menu.notebook.docId });
                    }}
                  >
                    Copy link to notebook
                  </button>
                  {onExportNotebook !== undefined && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenu(null);
                        onExportNotebook({ docId: menu.notebook.docId, title: menu.notebook.title });
                      }}
                    >
                      Export this notebook…
                    </button>
                  )}
                  {onDissolve !== undefined && (
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenu(null);
                        onDissolve(menu.notebook.docId);
                      }}
                    >
                      Unpack notebook
                    </button>
                  )}
                </Branch>
              )}
              {menu.notebook.role === null && <hr />}
              <button
                type="button"
                role="menuitem"
                autoFocus={menu.notebook.role !== null}
                className="danger"
                onClick={() => {
                  setMenu(null);
                  onDelete(menu.notebook.docId);
                }}
              >
                Delete notebook
              </button>
            </>
          )}
        </div>
      )}
    </>
  );
}

export function SortEntries({
  sort,
  onSort,
}: {
  sort: EntrySort;
  onSort: (next: EntrySort) => void;
}) {
  const [open, setOpen] = useState(false);
  const holder = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent): void => {
      if (!(e.target instanceof Node) || holder.current?.contains(e.target) !== true) setOpen(false);
    };
    const escape = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className="shelf-sort" ref={holder}>
      <button
        type="button"
        className="shelf-add"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`Sort entries: ${ENTRY_SORT_LABELS[sort].toLowerCase()}`}
        title={`Sort entries: ${ENTRY_SORT_LABELS[sort].toLowerCase()}`}
        onClick={() => setOpen((was) => !was)}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none"
             stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M7 4v16M7 20l-3-3M7 20l3-3" />
          <path d="M17 20V4M17 4l-3 3M17 4l3 3" />
        </svg>
      </button>

      {open && (
        <div className="sort-menu" role="menu" aria-label="Sort entries by">
          {ENTRY_SORT_ORDER.map((id) => (
            <button
              key={id}
              type="button"
              role="menuitemradio"
              aria-checked={id === sort}
              className={id === sort ? 'on' : ''}
              onClick={() => {
                setOpen(false);
                if (id !== sort) onSort(id);
              }}
            >
              {ENTRY_SORT_LABELS[id]}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
