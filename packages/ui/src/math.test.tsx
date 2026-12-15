// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { Editor } from '@tiptap/core';
import * as Y from 'yjs';

import { fakeBackend } from './fake-backend.js';
import { drawTex, isInlineTex } from './math.js';
import { openJournal } from './test-nav.js';

afterEach(cleanup);

const toBase64 = (bytes: Uint8Array): string => btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));
function body(text: string): string {
  const doc = new Y.Doc();
  const p = new Y.XmlElement('paragraph');
  p.insert(0, [new Y.XmlText(text)]);
  doc.getXmlFragment('body').insert(0, [p]);
  return toBase64(Y.encodeStateAsUpdate(doc));
}

async function open(): Promise<Editor> {
  const backend = fakeBackend();
  backend.seed({ docId: 'a'.repeat(32), title: 'Sums', bodyState: body('Working out.') });
  await openJournal(backend);
  await userEvent.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByRole('button', { name: /^Sums/ }));
  return waitFor(() => {
    const all = [...document.querySelectorAll('.editor-body .ProseMirror')] as unknown as { editor?: Editor }[];
    const prose = all.find((one) => one.editor !== undefined && !one.editor.isDestroyed && one.editor.getText() === 'Working out.');
    if (prose?.editor === undefined) throw new Error('not yet');
    return prose.editor;
  });
}

function type(editor: Editor, text: string): void {
  editor.commands.focus('end');
  for (const ch of text) {
    const { view } = editor;
    const { from, to } = view.state.selection;
    const handled = view.someProp('handleTextInput', (f) => f(view, from, to, ch, () => view.state.tr.insertText(ch, from, to)));
    if (handled !== true) view.dispatch(view.state.tr.insertText(ch, from, to));
  }
}

const settled = (): Promise<void> => new Promise((r) => setTimeout(r, 300));

async function sourceField(): Promise<HTMLElement> {
  await settled();
  const open = screen.queryByRole('textbox', { name: 'Formula, as TeX' });
  if (open !== null) return open;
  await userEvent.click(screen.getAllByRole('button', { name: /^Empty formula/ }).at(-1)!);
  return screen.findByRole('textbox', { name: 'Formula, as TeX' });
}

type Plain = { readonly type: string; readonly attrs?: Record<string, unknown>; readonly content?: Plain[]; readonly marks?: Plain[]; readonly text?: string };
const blocksOf = (editor: Editor): Plain[] => (editor.getJSON() as Plain).content ?? [];
const inlineOf = (editor: Editor): Plain[] => blocksOf(editor).flatMap((b) => b.content ?? []);

describe('drawing a formula', () => {
  it('draws TeX as MathML, and says what is wrong with a source it cannot read', () => {
    const into = document.createElement('span');
    expect(drawTex('\\frac{a}{b}', into, false)).toBeNull();
    expect(into.querySelector('math mfrac')).not.toBeNull();
    expect(drawTex('\\frac{a', into, false)).not.toBeNull();
    expect(into.childNodes).toHaveLength(0);
  });

  it('draws no link, however a formula asks for one', () => {
    const into = document.createElement('span');
    drawTex('\\href{https://example.org}{x}', into, false);
    expect(into.querySelector('[href]')).toBeNull();
    drawTex('\\htmlClass{evil}{x}', into, false);
    expect(into.querySelector('.evil')).toBeNull();
  });

  it('holds a formula in a sentence to what `$…$` can carry', () => {
    expect(isInlineTex('x^2')).toBe(true);
    for (const tex of ['', ' x', 'x ', 'a$b', 'a\nb']) expect(isInlineTex(tex)).toBe(false);
  });
});

describe('formulas in the editor', () => {
  it('makes `$x^2$` a formula as it is typed, and leaves money as money', async () => {
    const editor = await open();
    type(editor, ' It cost $5 and $10.');
    expect(inlineOf(editor).some((n) => n.type === 'mathInline')).toBe(false);
    type(editor, ' Area $\\pi r^2$');
    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'mathInline')?.attrs).toEqual({ tex: '\\pi r^2' }));
    await waitFor(() => expect(document.querySelector('.math.inline math')).not.toBeNull());
  });

  it('opens a formula’s source on a press, keeps a change on Enter, and leaves it on Escape', async () => {
    const editor = await open();
    type(editor, ' $x^2$');
    const shown = await screen.findByRole('button', { name: /^Formula: x\^2/ });
    await userEvent.click(shown);
    const field = await screen.findByRole('textbox', { name: 'Formula, as TeX' });
    await userEvent.clear(field);
    await userEvent.type(field, 'x^3{Escape}');
    expect(inlineOf(editor).find((n) => n.type === 'mathInline')?.attrs).toEqual({ tex: 'x^2' });

    await userEvent.click(await screen.findByRole('button', { name: /^Formula: x\^2/ }));
    const again = await screen.findByRole('textbox', { name: 'Formula, as TeX' });
    await userEvent.clear(again);
    await userEvent.type(again, '\\sqrt{{x}{Enter}');
    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'mathInline')?.attrs).toEqual({ tex: '\\sqrt{x}' }));
  });

  it('makes a formula block from `$$` and a space, or the toolbar, kept on Ctrl+Enter', async () => {
    const editor = await open();
    editor.commands.focus('end');
    editor.commands.enter();
    type(editor, '$$ ');
    const field = await sourceField();
    await userEvent.type(field, '\\int_0^1 x\\,dx');
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(blocksOf(editor).find((b) => b.type === 'mathBlock')?.attrs).toEqual({ tex: '\\int_0^1 x\\,dx' }));

    await userEvent.click(screen.getByRole('button', { name: /^Format:/ }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'Format' })).getByRole('menuitemradio', { name: /Formula/ }));
    const empty = await sourceField();
    fireEvent.keyDown(empty, { key: 'Enter', ctrlKey: true });
    await waitFor(() => expect(blocksOf(editor).filter((b) => b.type === 'mathBlock')).toHaveLength(1));
  });

  it('turns selected words into a formula, and raises and lowers words, from the right-click menu', async () => {
    const editor = await open();
    type(editor, ' E = mc^2');
    const from = editor.state.doc.content.size - 'E = mc^2'.length - 1;
    editor.chain().focus().setTextSelection({ from, to: from + 'E = mc^2'.length }).run();
    expect(within(await screen.findByRole('toolbar', { name: 'Selected text' })).queryByRole('button', { name: 'Formula' })).toBeNull();
    fireEvent.contextMenu(editor.view.dom, { clientX: 40, clientY: 40 });
    await userEvent.click(within(await screen.findByRole('menu', { name: 'Writing' })).getByRole('menuitem', { name: /^More styles/ }));
    await userEvent.click(within(screen.getByRole('menu', { name: 'More styles' })).getByRole('menuitem', { name: 'Formula' }));
    expect(inlineOf(editor).find((n) => n.type === 'mathInline')?.attrs).toEqual({ tex: 'E = mc^2' });

    editor.chain().focus().setTextSelection({ from: 1, to: 8 }).run();
    const bar = await screen.findByRole('toolbar', { name: 'Selected text' });
    for (const rare of ['Strikethrough', 'Superscript', 'Subscript', 'Code']) expect(within(bar).queryByRole('button', { name: rare })).toBeNull();
    const fromMenu = async (name: string) => {
      fireEvent.contextMenu(editor.view.dom, { clientX: 40, clientY: 40 });
      await userEvent.click(within(await screen.findByRole('menu', { name: 'Writing' })).getByRole('menuitem', { name: /^More styles/ }));
      await userEvent.click(within(screen.getByRole('menu', { name: 'More styles' })).getByRole('menuitemcheckbox', { name: new RegExp(`^${name}`) }));
    };
    await fromMenu('Superscript');
    expect(inlineOf(editor).find((n) => n.text === 'Working')?.marks?.map((m) => m.type)).toEqual(['superscript']);
    await fromMenu('Subscript');
    expect(inlineOf(editor).find((n) => n.text === 'Working')?.marks?.map((m) => m.type)).toEqual(['subscript']);
  });
});

describe('a block an older import kept as written', () => {
  it('reads it again as a formula from the right-click menu', async () => {
    const doc = new Y.Doc();
    const kept = new Y.XmlElement('keptAsWritten');
    kept.setAttribute('reason', 'math');
    kept.insert(0, [new Y.XmlText('$\\frac{1}{2}$')]);
    doc.getXmlFragment('body').insert(0, [kept]);
    const backend = fakeBackend();
    backend.seed({ docId: 'b'.repeat(32), title: 'Imported', bodyState: toBase64(Y.encodeStateAsUpdate(doc)) });
    await openJournal(backend);
    await userEvent.click(await within(screen.getByRole('list', { name: 'Notebooks and entries' })).findByRole('button', { name: /^Imported/ }));
    const editor = await waitFor(() => {
      const prose = document.querySelector('.editor-body .ProseMirror') as unknown as { editor?: Editor } | null;
      if (prose?.editor === undefined || prose.editor.getText() === '') throw new Error('not yet');
      return prose.editor;
    });
    editor.chain().focus().setTextSelection(3).run();
    fireEvent.contextMenu(editor.view.dom, { clientX: 0, clientY: 0 });
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Read again' }));
    await waitFor(() => expect(inlineOf(editor).find((n) => n.type === 'mathInline')?.attrs).toEqual({ tex: '\\frac{1}{2}' }));
    expect(blocksOf(editor).some((b) => b.type === 'keptAsWritten')).toBe(false);
  });
});

describe('the toolbar (2026-11-11)', () => {
  it('keeps Bold, Italic, Attach and Find in entry on the bar, and every block style under Format', async () => {
    const editor = await open();
    const bar = await screen.findByRole('toolbar', { name: 'Formatting' });
    for (const name of ['Bold', 'Italic', 'Attach', 'Find in this entry']) expect(within(bar).getByRole('button', { name })).toBeTruthy();
    for (const gone of ['Heading 1', 'Quote', 'Bulleted list', 'Code block', 'Formula block', 'Due date']) {
      expect(within(bar).queryByRole('button', { name: gone })).toBeNull();
    }

    const format = within(bar).getByRole('button', { name: 'Format: Normal text' });
    await userEvent.click(format);
    const menu = screen.getByRole('menu', { name: 'Format' });
    const words = (item: HTMLElement) => Array.from(item.childNodes, (n) => (n.nodeType === Node.TEXT_NODE ? n.textContent : '')).join('').trim();
    expect(within(menu).getAllByRole('menuitemradio').map(words)).toEqual([
      'Normal text',
      'Heading 1',
      'Heading 2',
      'Quote',
      'Bulleted list',
      'Numbered list',
      'Checklist',
      'Code block',
      'Formula',
    ]);
    expect(within(menu).getByRole('menuitemradio', { name: /Normal text/ }).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(within(menu).getByRole('menuitemradio', { name: /Heading 1/ }));
    expect(editor.isActive('heading', { level: 1 })).toBe(true);
    await userEvent.click(within(bar).getByRole('button', { name: 'Format: Heading 1' }));
    expect(within(screen.getByRole('menu', { name: 'Format' })).getByRole('menuitemradio', { name: /Heading 1/ }).getAttribute('aria-checked')).toBe('true');
    await userEvent.click(within(screen.getByRole('menu', { name: 'Format' })).getByRole('menuitemradio', { name: /Checklist/ }));
    expect(editor.isActive('taskList')).toBe(true);
  });
});
