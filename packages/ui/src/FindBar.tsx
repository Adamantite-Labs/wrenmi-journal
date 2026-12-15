import { useEffect, useRef, useState } from 'react';
import type { Editor } from '@tiptap/react';

import { FIND_FIELD_ID, findMatches, setFound, type Match } from './find.js';

export const JUMP_MS = 4000;

export function highlight(
  editor: Editor,
  text: string,
  mode: 'anywhere' | 'words',
  current: number,
  flash = false,
): readonly Match[] {
  const matches = text.trim() === '' ? [] : findMatches(editor.state.doc, text, mode);
  const at = matches.length === 0 ? -1 : ((current % matches.length) + matches.length) % matches.length;
  editor.view.dispatch(setFound(editor.state.tr, { matches, current: at, flash }));
  if (at >= 0) {
    const now = editor.view.dom.querySelector('.find-now');
    now?.scrollIntoView?.({ block: 'center' });
  }
  return matches;
}

export function unhighlight(editor: Editor): void {
  if (editor.isDestroyed) return;
  editor.view.dispatch(setFound(editor.state.tr, { matches: [], current: -1, flash: false }));
}

export function FindBar({
  editor,
  initial,
  onQuery,
  onClose,
}: {
  editor: Editor;
  initial: string;
  onQuery: (text: string) => void;
  onClose: () => void;
}) {
  const [text, setText] = useState(initial);
  const [current, setCurrent] = useState(0);
  const [count, setCount] = useState(0);
  const field = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  useEffect(() => {
    onQuery(text);
    setCount(highlight(editor, text, 'anywhere', current).length);
  }, [editor, text, current, onQuery]);

  const step = (by: number) => {
    if (count === 0) return;
    setCurrent((was) => (((was + by) % count) + count) % count);
  };

  const close = () => {
    onQuery('');
    unhighlight(editor);
    onClose();
    if (editor.isEditable) editor.commands.focus();
    else editor.view.dom.focus({ preventScroll: true });
  };

  return (
    <div className="find-bar" role="search" aria-label="Find in this entry">
      <label className="sr-only" htmlFor={FIND_FIELD_ID}>
        Find in this entry
      </label>
      <svg className="find-mark" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <circle cx="11" cy="11" r="6.5" />
        <path d="m16 16 4 4" />
      </svg>
      <input
        ref={field}
        id={FIND_FIELD_ID}
        type="search"
        value={text}
        placeholder="Find in this entry"
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => {
          setText(event.target.value);
          setCurrent(0);
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter') {
            event.preventDefault();
            step(event.shiftKey ? -1 : 1);
          }
          if (event.key === 'Escape') {
            event.preventDefault();
            close();
          }
        }}
      />
      <span className="find-count" role="status">
        {text.trim() === '' ? '' : count === 0 ? 'No matches' : `${String(current + 1)} of ${String(count)}`}
      </span>
      <button type="button" className="find-step" aria-label="Previous match" title="Previous (Shift+Enter)" disabled={count === 0} onClick={() => step(-1)}>
        ↑
      </button>
      <button type="button" className="find-step" aria-label="Next match" title="Next (Enter)" disabled={count === 0} onClick={() => step(1)}>
        ↓
      </button>
      <button type="button" className="find-close" aria-label="Close find" title="Close (Esc)" onClick={close}>
        ×
      </button>
    </div>
  );
}
