// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { Editor } from '@tiptap/core';
import Collaboration from '@tiptap/extension-collaboration';
import StarterKit from '@tiptap/starter-kit';
import { useEffect, useState } from 'react';
import * as Y from 'yjs';

import { DIALECT_EXTENSIONS } from './dialect-nodes.js';
import { MAX_COLUMNS, MAX_ROWS, TableMenu, TableSizePicker, alignColumn, insertTable, tableSize } from './table.js';

// An editor left open can fire a timer after the test environment is gone.
const made: Editor[] = [];
afterEach(() => {
  cleanup();
  for (const ed of made.splice(0)) ed.destroy();
});

function editor(): { ed: Editor; body: () => string } {
  const doc = new Y.Doc();
  const ed = new Editor({
    extensions: [StarterKit.configure({ undoRedo: false }), Collaboration.configure({ document: doc, field: 'body' }), ...DIALECT_EXTENSIONS],
  });
  made.push(ed);
  return { ed, body: () => doc.getXmlFragment('body').toJSON().replace(/(<paragraph><\/paragraph>)+$/, '') };
}

const H = (text = '', align = '') => `<tableheader${align === '' ? '' : ` align="${align}"`} colspan="1" rowspan="1"><paragraph>${text}</paragraph></tableheader>`;
const C = (text = '', align = '') => `<tablecell${align === '' ? '' : ` align="${align}"`} colspan="1" rowspan="1"><paragraph>${text}</paragraph></tablecell>`;
const table = (...rows: string[][]) => `<table>${rows.map((r) => `<tablerow>${r.join('')}</tablerow>`).join('')}</table>`;

const type = (ed: Editor, text: string) => ed.chain().insertContent(text).run();
const cell = (ed: Editor, n: number) => {
  let seen = -1;
  let at = 0;
  ed.state.doc.descendants((node, pos) => {
    if (node.type.name === 'paragraph' && (ed.state.doc.resolve(pos).parent.type.name.startsWith('table') ?? false)) {
      seen += 1;
      if (seen === n) at = pos + 1;
    }
    return seen < n;
  });
  ed.commands.setTextSelection(at);
};

describe('a table added in the editor', () => {
  it('is a header row and its rows, written as the converter writes `| | |` and `| --- | --- |`', () => {
    const { ed, body } = editor();
    insertTable(ed, 2, 2);
    expect(body()).toBe(table([H(), H()], [C(), C()]));
  });

  it('goes after the line the cursor is in, and in place of an empty one', () => {
    const { ed, body } = editor();
    type(ed, 'Before');
    insertTable(ed, 1, 1);
    expect(body()).toBe(`<paragraph>Before</paragraph>${table([H()])}`);
    type(ed, 'a');
    expect(body()).toBe(`<paragraph>Before</paragraph>${table([H('a')])}`);
  });

  it('aligns a whole column, which Markdown says once under the header', () => {
    const { ed, body } = editor();
    insertTable(ed, 2, 2);
    cell(ed, 3);
    alignColumn(ed, 'right');
    expect(body()).toBe(table([H(), H('', 'right')], [C(), C('', 'right')]));
  });

  it('keeps the first row the header when a row is added above it or it is deleted, and the column’s alignment with it', () => {
    const { ed, body } = editor();
    insertTable(ed, 2, 2);
    type(ed, 'h');
    cell(ed, 1);
    alignColumn(ed, 'center');
    cell(ed, 0);
    ed.commands.addRowBefore();
    expect(body()).toBe(table([H(), H('', 'center')], [C('h'), C('', 'center')], [C(), C('', 'center')]));
    cell(ed, 0);
    ed.commands.deleteRow();
    expect(body()).toBe(table([H('h'), H('', 'center')], [C(), C('', 'center')]));
  });

  it('never holds a merged cell or a width: a pasted one comes in as one cell each', () => {
    const { ed, body } = editor();
    type(ed, 'x');
    ed.view.pasteHTML(
      '<table><tr><th colspan="2" data-colwidth="200">wide</th></tr><tr><td>a</td><td rowspan="2">b</td></tr><tr><td>c</td></tr></table>',
      new Event('paste') as ClipboardEvent,
    );
    expect(body()).not.toMatch(/colspan="[^1]|rowspan="[^1]|colwidth/);
    expect(body()).toContain(H('wide'));
  });
});

describe('the Table control', () => {
  it('adds the size pointed at in the grid, or the size typed', () => {
    const asked: [number, number][] = [];
    render(<TableSizePicker onInsert={(c, r) => asked.push([c, r])} />);
    const panel = screen.getByRole('dialog', { name: 'Add a table' });
    const squares = within(panel).getAllByTestId('table-grid-square');
    fireEvent.mouseEnter(squares[2 * 8 + 3]!);
    expect(within(panel).getByText('4 × 3')).toBeTruthy();
    fireEvent.click(squares[2 * 8 + 3]!);
    fireEvent.change(within(panel).getByLabelText('Columns'), { target: { value: '10' } });
    fireEvent.change(within(panel).getByLabelText('Rows'), { target: { value: '20' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add table' }));
    fireEvent.change(within(panel).getByLabelText('Columns'), { target: { value: '99' } });
    fireEvent.change(within(panel).getByLabelText('Rows'), { target: { value: '0' } });
    fireEvent.click(within(panel).getByRole('button', { name: 'Add table' }));
    expect(asked).toEqual([
      [4, 3],
      [10, 20],
      [12, 1],
    ]);
  });

  it('offers, inside a table, only what a Markdown table can hold, and no delete that would leave none', async () => {
    const { ed, body } = editor();
    insertTable(ed, 1, 1);
    function Menu() {
      const [, force] = useState(0);
      useEffect(() => {
        const again = () => force((n) => n + 1);
        ed.on('transaction', again);
        return () => void ed.off('transaction', again);
      }, []);
      return <TableMenu editor={ed} onDone={() => undefined} />;
    }
    render(<Menu />);
    const menu = screen.getByRole('menu', { name: 'Table' });
    expect([...menu.querySelectorAll('button')].map((b) => b.textContent)).toEqual([
      'Add row above',
      'Add row below',
      'Add column left',
      'Add column right',
      'Align column left',
      'Align column centre',
      'Align column right',
      'Delete row',
      'Delete column',
      'Delete table',
    ]);
    expect(within(menu).getByRole('menuitem', { name: 'Delete row' })).toHaveProperty('disabled', true);
    expect(within(menu).getByRole('menuitem', { name: 'Delete column' })).toHaveProperty('disabled', true);
    const user = userEvent.setup();
    await user.click(within(menu).getByRole('menuitem', { name: 'Add column right' }));
    await user.click(within(menu).getByRole('menuitemcheckbox', { name: 'Align column right' }));
    expect(within(menu).getByRole('menuitemcheckbox', { name: /Align column right/ }).getAttribute('aria-checked')).toBe('true');
    expect(body()).toBe(table([H('', 'right'), H()]));
    await user.click(within(menu).getByRole('menuitemcheckbox', { name: /Align column right/ }));
    expect(body()).toBe(table([H(), H()]));
    await user.click(within(menu).getByRole('menuitem', { name: 'Delete table' }));
    expect(body()).not.toContain('<table>');
  });
});

describe('a table removed from the keyboard', () => {
  const press = (ed: Editor, key: string) =>
    ed.view.someProp('handleKeyDown', (handle) => handle(ed.view, new KeyboardEvent('keydown', { key })));
  const kept = (ed: Editor) => {
    const blocks: string[] = [];
    ed.state.doc.forEach((node) => blocks.push(node.type.name));
    return blocks;
  };

  it('is selected by Backspace from the start of the line after it, and goes with the next', () => {
    const { ed } = editor();
    type(ed, 'Before');
    insertTable(ed, 2, 2);
    type(ed, 'kept');
    ed.commands.setTextSelection(ed.state.doc.content.size - 1);
    type(ed, 'After');
    ed.commands.setTextSelection(ed.state.doc.content.size - 1 - 'After'.length);
    press(ed, 'Backspace');
    expect(kept(ed)).toEqual(['paragraph', 'table', 'paragraph']);
    expect(ed.state.selection.constructor.name).toBe('CellSelection');
    press(ed, 'Backspace');
    expect(kept(ed)).toEqual(['paragraph', 'paragraph']);
    expect(ed.state.doc.textContent).toBe('BeforeAfter');
  });

  it('is selected by Delete from the end of the line before it', () => {
    const { ed } = editor();
    type(ed, 'Before');
    insertTable(ed, 2, 2);
    type(ed, 'kept');
    ed.commands.setTextSelection('Before'.length + 1);
    press(ed, 'Delete');
    expect(ed.state.selection.constructor.name).toBe('CellSelection');
    press(ed, 'Delete');
    expect(kept(ed).includes('table')).toBe(false);
  });

  it('goes with one Backspace when nothing is in it, and stays while a cell holds anything', () => {
    const { ed } = editor();
    type(ed, 'Before');
    insertTable(ed, 2, 2);
    type(ed, 'x');
    cell(ed, 3);
    press(ed, 'Backspace');
    expect(kept(ed)).toContain('table');
    cell(ed, 0);
    ed.commands.deleteRange({ from: ed.state.selection.from, to: ed.state.selection.from + 1 });
    press(ed, 'Backspace');
    expect(kept(ed)).not.toContain('table');
    expect(ed.state.doc.textContent).toBe('Before');
  });
});

describe('a table at its largest', () => {
  it('offers no more columns or rows, and Tab in its last cell adds none', async () => {
    const { ed } = editor();
    insertTable(ed, MAX_COLUMNS, MAX_ROWS);
    render(<TableMenu editor={ed} onDone={() => undefined} />);
    const menu = screen.getByRole('menu', { name: 'Table' });
    for (const name of ['Add row above', 'Add row below', 'Add column left', 'Add column right']) {
      expect(within(menu).getByRole('menuitem', { name })).toHaveProperty('disabled', true);
    }
    cell(ed, MAX_COLUMNS * MAX_ROWS - 1);
    ed.view.someProp('handleKeyDown', (handle) => handle(ed.view, new KeyboardEvent('keydown', { key: 'Tab' })));
    expect(tableSize(ed.state)).toEqual({ columns: MAX_COLUMNS, rows: MAX_ROWS });
  });

  it('still adds one below the most', () => {
    const { ed } = editor();
    insertTable(ed, MAX_COLUMNS - 1, 2);
    render(<TableMenu editor={ed} onDone={() => undefined} />);
    expect(screen.getByRole('menuitem', { name: 'Add column right' })).toHaveProperty('disabled', false);
  });
});
