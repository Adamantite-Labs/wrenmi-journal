import { Extension, type Editor } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state';
import { Fragment, Slice } from '@tiptap/pm/model';
import { CellSelection, TableMap, isInTable, selectedRect } from '@tiptap/pm/tables';
import { useState } from 'react';

export const MAX_COLUMNS = 12;
export const MAX_ROWS = 50;
const GRID_COLUMNS = 8;
const GRID_ROWS = 8;

export type Align = 'left' | 'center' | 'right' | null;

function shapeTable(tr: Transaction, table: PmNode, pos: number): void {
  const schema = tr.doc.type.schema;
  const header = schema.nodes['tableHeader']!;
  const cell = schema.nodes['tableCell']!;
  const map = TableMap.get(table);
  if (map.problems !== null && map.problems !== undefined && map.problems.length > 0) return;
  const start = pos + 1;
  const cellAt = (row: number, column: number) => table.nodeAt(map.map[row * map.width + column]!);
  const aligns = Array.from({ length: map.width }, (_, column) => {
    for (let row = 0; row < map.height; row += 1) {
      const align = cellAt(row, column)?.attrs['align'] as Align | undefined;
      if (align !== null && align !== undefined) return align;
    }
    return null;
  });
  for (let row = 0; row < map.height; row += 1) {
    for (let column = 0; column < map.width; column += 1) {
      const at = map.map[row * map.width + column]!;
      const node = table.nodeAt(at);
      if (node === null || !node.type.spec.tableRole?.toString().includes('cell')) continue;
      const want = row === 0 ? header : cell;
      const align = aligns[column]!;
      const spans = node.attrs['colspan'] !== 1 || node.attrs['rowspan'] !== 1 || node.attrs['colwidth'] !== null;
      if (node.type === want && node.attrs['align'] === align && !spans) continue;
      tr.setNodeMarkup(start + at, want, { ...node.attrs, align, colspan: 1, rowspan: 1, colwidth: null });
    }
  }
}

function unspanned(fragment: Fragment): Fragment {
  const nodes: PmNode[] = [];
  fragment.forEach((node) => {
    const isCell = node.type.name === 'tableCell' || node.type.name === 'tableHeader';
    const attrs = isCell ? { ...node.attrs, colspan: 1, rowspan: 1, colwidth: null } : node.attrs;
    nodes.push(node.isLeaf ? node : node.type.create(attrs, unspanned(node.content), node.marks));
  });
  return Fragment.from(nodes);
}

const rowsFull = (e: Editor) => (tableSize(e.state)?.rows ?? 0) >= MAX_ROWS;
const columnsFull = (e: Editor) => (tableSize(e.state)?.columns ?? 0) >= MAX_COLUMNS;

function selectTable(editor: Editor, table: PmNode, pos: number): boolean {
  const map = TableMap.get(table);
  const first = pos + 1 + map.map[0]!;
  const last = pos + 1 + map.map[map.map.length - 1]!;
  editor.view.dispatch(editor.state.tr.setSelection(CellSelection.create(editor.state.doc, last, first)).scrollIntoView());
  return true;
}

function tableBeside(state: EditorState, side: 'before' | 'after'): { table: PmNode; pos: number } | null {
  const { selection } = state;
  if (!selection.empty || isInTable(state)) return null;
  const $at = selection.$from;
  if ($at.depth < 1 || !$at.parent.isTextblock) return null;
  const edge = side === 'before' ? $at.parentOffset === 0 : $at.parentOffset === $at.parent.content.size;
  if (!edge) return null;
  const outer = $at.before(1);
  const block = state.doc.child($at.index(0));
  const $outer = state.doc.resolve(side === 'before' ? outer : outer + block.nodeSize);
  const node = side === 'before' ? $outer.nodeBefore : $outer.nodeAfter;
  if (node?.type.name !== 'table') return null;
  return { table: node, pos: side === 'before' ? $outer.pos - node.nodeSize : $outer.pos };
}

function inEmptyTable(state: EditorState): boolean {
  if (!state.selection.empty || !isInTable(state)) return false;
  const $at = state.selection.$from;
  for (let depth = $at.depth; depth > 0; depth -= 1) {
    const node = $at.node(depth);
    if (node.type.name !== 'table') continue;
    let empty = true;
    node.descendants((child) => {
      if (child.isInline) empty = false;
      return empty;
    });
    return empty;
  }
  return false;
}

export const MarkdownTables = Extension.create({
  name: 'markdownTables',
  priority: 200,
  addKeyboardShortcuts() {
    const beside = (side: 'before' | 'after') => () => {
      const found = tableBeside(this.editor.state, side);
      return found !== null && selectTable(this.editor, found.table, found.pos);
    };
    const backspace = () => {
      if (inEmptyTable(this.editor.state)) return this.editor.commands.deleteTable();
      return beside('before')();
    };
    const tab = () => isInTable(this.editor.state) && rowsFull(this.editor) && !this.editor.can().goToNextCell();
    return { Backspace: backspace, Delete: beside('after'), Tab: tab };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('markdownTables'),
        props: {
          transformPasted: (slice) => new Slice(unspanned(slice.content), slice.openStart, slice.openEnd),
        },
        appendTransaction: (transactions, _old, state) => {
          if (!transactions.some((t) => t.docChanged)) return null;
          const tr = state.tr;
          state.doc.descendants((node, pos) => {
            if (node.type.name === 'table') {
              shapeTable(tr, node, pos);
              return false;
            }
            return !node.isTextblock;
          });
          return tr.docChanged ? tr.setMeta('addToHistory', false) : null;
        },
      }),
    ];
  },
});

export function insertTable(editor: Editor, columns: number, rows: number): boolean {
  const { state } = editor;
  const schema = state.schema;
  const cells = (type: 'tableHeader' | 'tableCell') =>
    Array.from({ length: columns }, () => schema.nodes[type]!.create({ align: null }, schema.nodes['paragraph']!.create()));
  const table = schema.nodes['table']!.create(
    null,
    Array.from({ length: rows }, (_, r) => schema.nodes['tableRow']!.create(null, cells(r === 0 ? 'tableHeader' : 'tableCell'))),
  );
  const $from = state.selection.$from;
  const top = $from.depth === 0 ? null : $from.node(1);
  const topStart = $from.depth === 0 ? $from.pos : $from.before(1);
  const empty = top !== null && top.type.name === 'paragraph' && top.content.size === 0;
  const tr = state.tr;
  let at: number;
  if (empty) {
    tr.replaceWith(topStart, topStart + top.nodeSize, table);
    at = topStart;
  } else {
    at = top === null ? topStart : topStart + top.nodeSize;
    tr.insert(at, table);
  }
  if (at + table.nodeSize === tr.doc.content.size) tr.insert(tr.doc.content.size, schema.nodes['paragraph']!.create());
  tr.setSelection(TextSelection.near(tr.doc.resolve(at + 4))).scrollIntoView();
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

export function columnAlign(state: EditorState): Align {
  if (!isInTable(state)) return null;
  const rect = selectedRect(state);
  return (rect.table.nodeAt(rect.map.map[rect.left]!)?.attrs['align'] ?? null) as Align;
}

export function alignColumn(editor: Editor, align: Align): boolean {
  const { state } = editor;
  if (!isInTable(state)) return false;
  const rect = selectedRect(state);
  const tr = state.tr;
  for (let column = rect.left; column < rect.right; column += 1) {
    for (let row = 0; row < rect.map.height; row += 1) {
      const at = rect.map.map[row * rect.map.width + column]!;
      const node = rect.table.nodeAt(at);
      if (node !== null) tr.setNodeMarkup(rect.tableStart + at, null, { ...node.attrs, align });
    }
  }
  editor.view.dispatch(tr);
  editor.view.focus();
  return true;
}

export function tableSize(state: EditorState): { columns: number; rows: number } | null {
  if (!isInTable(state)) return null;
  const { map } = selectedRect(state);
  return { columns: map.width, rows: map.height };
}

export { isInTable };

const clamp = (value: number, most: number): number => Math.min(most, Math.max(1, Math.round(Number.isFinite(value) ? value : 1)));

export function TableSizePicker({ onInsert }: { onInsert: (columns: number, rows: number) => void }) {
  const [columns, setColumns] = useState('3');
  const [rows, setRows] = useState('3');
  const [hover, setHover] = useState<{ columns: number; rows: number } | null>(null);
  const typed = { columns: clamp(Number(columns), MAX_COLUMNS), rows: clamp(Number(rows), MAX_ROWS) };
  const shown = hover ?? typed;
  return (
    <div className="tool-panel table-panel" role="dialog" aria-label="Add a table">
      <p className="tool-panel-title">Add a table</p>
      <div className="table-grid" aria-hidden="true" onMouseLeave={() => setHover(null)}>
        {Array.from({ length: GRID_ROWS }, (_, r) =>
          Array.from({ length: GRID_COLUMNS }, (_, c) => (
            <span
              key={`${String(r)}-${String(c)}`}
              data-testid="table-grid-square"
              className={[
                'table-grid-cell',
                c < shown.columns && r < shown.rows ? 'on' : '',
                r === 0 ? 'head' : '',
              ].join(' ')}
              onMouseEnter={() => setHover({ columns: c + 1, rows: r + 1 })}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onInsert(c + 1, r + 1)}
            />
          )),
        )}
      </div>
      <p className="table-size" aria-live="polite">
        {shown.columns} × {shown.rows}
      </p>
      <form
        className="table-size-fields"
        noValidate
        onSubmit={(event) => {
          event.preventDefault();
          onInsert(typed.columns, typed.rows);
        }}
      >
        <label>
          Columns
          <input
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_COLUMNS}
            value={columns}
            autoFocus
            onChange={(event) => setColumns(event.target.value)}
          />
        </label>
        <label>
          Rows
          <input type="number" inputMode="numeric" min={1} max={MAX_ROWS} value={rows} onChange={(event) => setRows(event.target.value)} />
        </label>
        <button type="submit">Add table</button>
      </form>
      <p className="hint">The first row is the header.</p>
    </div>
  );
}

export type TableAction = { readonly name: string; readonly run: (editor: Editor) => void; readonly off?: (editor: Editor) => boolean; readonly align?: Align };

export const TABLE_ACTIONS: readonly (readonly TableAction[])[] = [
  [
    { name: 'Add row above', run: (e) => void e.chain().focus().addRowBefore().run(), off: rowsFull },
    { name: 'Add row below', run: (e) => void e.chain().focus().addRowAfter().run(), off: rowsFull },
    { name: 'Add column left', run: (e) => void e.chain().focus().addColumnBefore().run(), off: columnsFull },
    { name: 'Add column right', run: (e) => void e.chain().focus().addColumnAfter().run(), off: columnsFull },
  ],
  [
    { name: 'Align column left', align: 'left', run: (e) => void alignColumn(e, columnAlign(e.state) === 'left' ? null : 'left') },
    { name: 'Align column centre', align: 'center', run: (e) => void alignColumn(e, columnAlign(e.state) === 'center' ? null : 'center') },
    { name: 'Align column right', align: 'right', run: (e) => void alignColumn(e, columnAlign(e.state) === 'right' ? null : 'right') },
  ],
  [
    { name: 'Delete row', run: (e) => void e.chain().focus().deleteRow().run(), off: (e) => (tableSize(e.state)?.rows ?? 0) <= 1 },
    { name: 'Delete column', run: (e) => void e.chain().focus().deleteColumn().run(), off: (e) => (tableSize(e.state)?.columns ?? 0) <= 1 },
    { name: 'Delete table', run: (e) => void e.chain().focus().deleteTable().run() },
  ],
];

export function TableMenu({ editor, onDone }: { editor: Editor; onDone: () => void }) {
  const align = columnAlign(editor.state);
  return (
    <div
      className="tree-menu tool-panel format-menu table-menu"
      role="menu"
      aria-label="Table"
      onKeyDown={(event) => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
        event.preventDefault();
        event.stopPropagation();
        const items = [...event.currentTarget.querySelectorAll<HTMLElement>('button:not(:disabled)')];
        const at = items.indexOf(document.activeElement as HTMLElement);
        items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
      }}
    >
      {TABLE_ACTIONS.map((group, g) => (
        <span key={group[0]!.name} style={{ display: 'contents' }}>
          {g > 0 && <hr />}
          {group.map((action, i) => {
            const checkable = action.align !== undefined;
            return (
              <button
                key={action.name}
                type="button"
                role={checkable ? 'menuitemcheckbox' : 'menuitem'}
                className="panel-item"
                {...(checkable ? { 'aria-checked': align === action.align } : {})}
                disabled={action.off?.(editor) === true}
                autoFocus={g === 0 && i === 0}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  onDone();
                  action.run(editor);
                }}
              >
                {action.name}
                {checkable && align === action.align && (
                  <span className="format-tick" aria-hidden="true">
                    ✓
                  </span>
                )}
              </button>
            );
          })}
        </span>
      ))}
    </div>
  );
}
