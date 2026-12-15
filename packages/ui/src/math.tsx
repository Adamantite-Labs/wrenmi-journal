/** Keep `trust` off. Never render from markup. */
import { useEffect, useRef, useState } from 'react';
import { InputRule, Mark, Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import temml from 'temml';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    wrenmiMath: {
      insertMathBlock: () => ReturnType;
      selectionToMath: () => ReturnType;
    };
  }
}

export function isInlineTex(tex: string): boolean {
  return tex !== '' && tex.length <= 4000 && !/[$\n\r]/.test(tex) && tex.trim() === tex;
}
export function isBlockTex(tex: string): boolean {
  return tex.trim() !== '' && tex.length <= 20000 && !tex.includes('$$') && !/^\n|\n$/.test(tex);
}

export function drawTex(tex: string, into: HTMLElement, display: boolean): string | null {
  into.textContent = '';
  try {
    temml.render(tex, into, { displayMode: display, throwOnError: true, trust: false, strict: false, maxExpand: 1000, maxSize: [-10, 10] });
    return null;
  } catch (error) {
    into.textContent = '';
    return error instanceof Error ? error.message.replace(/^Temml parse error:\s*/u, '') : 'This formula could not be read.';
  }
}

function Drawn({ tex, display }: { tex: string; display: boolean }) {
  const box = useRef<HTMLSpanElement | null>(null);
  const [wrong, setWrong] = useState<string | null>(null);
  useEffect(() => {
    if (box.current !== null) setWrong(drawTex(tex, box.current, display));
  }, [tex, display]);
  return (
    <>
      <span ref={box} className="math-drawn" aria-hidden={wrong !== null ? true : undefined} />
      {wrong !== null && (
        <span className="math-wrong" title={wrong}>
          {tex}
        </span>
      )}
    </>
  );
}

function MathView({ node, editor, getPos, updateAttributes, deleteNode, selected }: ReactNodeViewProps) {
  const display = node.type.name === 'mathBlock';
  const tex = String(node.attrs.tex ?? '');
  const [editing, setEditing] = useState(tex === '' && editor.isEditable);
  const [draft, setDraft] = useState(tex);
  const field = useRef<HTMLTextAreaElement & HTMLInputElement>(null);

  useEffect(() => {
    if (editing) {
      setDraft(tex);
      setTimeout(() => field.current?.focus(), 0);
    }
  }, [editing]);

  const done = (how: 'keep' | 'leave' | 'blur'): void => {
    setEditing(false);
    const next = display ? draft.replace(/^\n+|\n+$/g, '') : draft.trim();
    if (how === 'blur') {
      if (next !== '' && next !== tex && (display ? isBlockTex(next) : isInlineTex(next))) updateAttributes({ tex: next });
      return;
    }
    if ((how === 'keep' && next === '') || (how === 'leave' && tex === '')) {
      deleteNode();
      return;
    }
    if (how === 'keep' && next !== tex && (display ? isBlockTex(next) : isInlineTex(next))) updateAttributes({ tex: next });
    const at = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof at === 'number') editor.chain().focus().setTextSelection(at + node.nodeSize).run();
  };

  const fits = display ? draft.trim() === '' || isBlockTex(draft.replace(/^\n+|\n+$/g, '')) : draft.trim() === '' || isInlineTex(draft.trim());
  const label = tex === '' ? 'Empty formula' : `Formula: ${tex}`;

  return (
    <NodeViewWrapper as={display ? 'div' : 'span'} className={`math ${display ? 'block' : 'inline'}${selected ? ' selected' : ''}`}>
      <span
        role="button"
        tabIndex={-1}
        contentEditable={false}
        className="math-show"
        aria-label={`${label}, press to change`}
        title="Press to change the formula"
        onClick={() => {
          if (editor.isEditable) setEditing(true);
        }}
      >
        {tex === '' ? <span className="math-empty">Formula</span> : <Drawn tex={tex} display={display} />}
      </span>
      {editing && (
        <span className="math-edit" contentEditable={false}>
          {display ? (
            <textarea
              ref={field}
              aria-label="Formula, as TeX"
              rows={Math.min(8, Math.max(2, draft.split('\n').length))}
              value={draft}
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Escape') done('leave');
                else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
                  event.preventDefault();
                  done('keep');
                }
              }}
              onBlur={() => done('blur')}
            />
          ) : (
            <input
              ref={field}
              aria-label="Formula, as TeX"
              value={draft}
              spellCheck={false}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Escape') done('leave');
                else if (event.key === 'Enter') {
                  event.preventDefault();
                  done('keep');
                }
              }}
              onBlur={() => done('blur')}
            />
          )}
          <span className="math-preview" aria-hidden="true">
            {draft.trim() === '' ? null : <Drawn tex={display ? draft : draft.trim()} display={display} />}
          </span>
          <span className="math-hint">
            {fits
              ? display
                ? 'Ctrl+Enter to keep, Escape to leave it as it was.'
                : 'Enter to keep, Escape to leave it as it was.'
              : display
                ? 'A formula block cannot hold $$.'
                : 'A formula in a sentence cannot hold $, a line break, or a space at either end.'}
          </span>
        </span>
      )}
    </NodeViewWrapper>
  );
}

const INLINE_TYPED = /(?:^|[^$\\])\$(?=\S)([^$\n]*?\S)\$$/u;

export const MathInline = Node.create({
  name: 'mathInline',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      tex: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-tex') ?? '',
        renderHTML: (attrs) => ({ 'data-tex': String(attrs.tex ?? '') }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'span[data-math-inline]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes(HTMLAttributes, { 'data-math-inline': '' })];
  },
  renderText({ node }) {
    return `$${String(node.attrs.tex ?? '')}$`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathView);
  },
  addInputRules() {
    return [
      new InputRule({
        find: INLINE_TYPED,
        handler: ({ range, match, chain }) => {
          const tex = match[1] ?? '';
          if (!isInlineTex(tex)) return null;
          const from = range.from + (match[0].startsWith('$') ? 0 : 1);
          chain().deleteRange({ from, to: range.to }).insertContentAt(from, { type: this.name, attrs: { tex } }).run();
          return;
        },
      }),
    ];
  },
  addCommands() {
    return {
      selectionToMath:
        () =>
        ({ state, chain }) => {
          const { from, to, empty } = state.selection;
          const tex = state.doc.textBetween(from, to, ' ', ' ').trim();
          if (empty || !isInlineTex(tex)) return false;
          return chain().insertContentAt({ from, to }, { type: this.name, attrs: { tex } }).run();
        },
    };
  },
});

export const MathBlock = Node.create({
  name: 'mathBlock',
  group: 'block',
  atom: true,
  selectable: true,

  addAttributes() {
    return {
      tex: {
        default: '',
        parseHTML: (element) => element.getAttribute('data-tex') ?? '',
        renderHTML: (attrs) => ({ 'data-tex': String(attrs.tex ?? '') }),
      },
    };
  },
  parseHTML() {
    return [{ tag: 'div[data-math-block]' }];
  },
  renderHTML({ HTMLAttributes }) {
    return ['div', mergeAttributes(HTMLAttributes, { 'data-math-block': '' })];
  },
  renderText({ node }) {
    return `$$\n${String(node.attrs.tex ?? '')}\n$$`;
  },
  addNodeView() {
    return ReactNodeViewRenderer(MathView);
  },
  addInputRules() {
    return [
      new InputRule({
        find: /^\$\$\s$/u,
        handler: ({ range, chain }) => {
          chain().deleteRange(range).insertMathBlock().run();
        },
      }),
    ];
  },
  addCommands() {
    return {
      insertMathBlock:
        () =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { tex: '' } }),
    };
  },
});

export const Superscript = Mark.create({
  name: 'superscript',
  excludes: 'subscript',
  parseHTML: () => [{ tag: 'sup' }],
  renderHTML: ({ HTMLAttributes }) => ['sup', mergeAttributes(HTMLAttributes), 0],
  addKeyboardShortcuts() {
    return { 'Mod-.': () => this.editor.commands.toggleMark(this.name) };
  },
});

export const Subscript = Mark.create({
  name: 'subscript',
  excludes: 'superscript',
  parseHTML: () => [{ tag: 'sub' }],
  renderHTML: ({ HTMLAttributes }) => ['sub', mergeAttributes(HTMLAttributes), 0],
  addKeyboardShortcuts() {
    return { 'Mod-,': () => this.editor.commands.toggleMark(this.name) };
  },
});

export const MATH_EXTENSIONS = [MathInline, MathBlock, Superscript, Subscript];
