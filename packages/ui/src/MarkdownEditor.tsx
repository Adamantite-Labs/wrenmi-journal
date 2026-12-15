import { useEffect, useRef } from 'react';
import { Compartment, EditorState } from '@codemirror/state';
import { EditorView, drawSelection, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from '@codemirror/view';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { HighlightStyle, Language, defineLanguageFacet, syntaxHighlighting } from '@codemirror/language';
import { GFM, parser } from '@lezer/markdown';
import { tags } from '@lezer/highlight';

const markdownLanguage = new Language(defineLanguageFacet(), parser.configure(GFM), [], 'markdown');

const colours = HighlightStyle.define([
  { tag: tags.heading, fontWeight: 'var(--weight-bold)', color: 'var(--text)' },
  { tag: tags.strong, fontWeight: 'var(--weight-bold)' },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strikethrough, textDecoration: 'line-through' },
  { tag: [tags.link, tags.url], color: 'var(--accent-text)' },
  { tag: tags.monospace, backgroundColor: 'var(--sunken)', borderRadius: 'var(--radius-sm)' },
  { tag: tags.quote, color: 'var(--text-quiet)' },
  { tag: [tags.processingInstruction, tags.contentSeparator, tags.comment], color: 'var(--text-faint)' },
]);

const look = EditorView.theme({
  '&': {
    minHeight: '40vh',
    fontSize: 'var(--text-base)',
    color: 'var(--text)',
    backgroundColor: 'transparent',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: 'var(--leading-prose)' },
  '.cm-content': { caretColor: 'var(--text)', padding: '0 0 0 var(--s-4)' },
  '.cm-gutters': {
    backgroundColor: 'var(--sunken)',
    color: 'var(--text-faint)',
    border: 'none',
    borderRight: '1px solid var(--line)',
    borderRadius: 'var(--radius-sm) 0 0 var(--radius-sm)',
  },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '3ch', padding: '0 var(--s-3) 0 var(--s-4)', fontVariantNumeric: 'tabular-nums' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in srgb, var(--text) 6%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--text) 8%, transparent)', color: 'var(--text)' },
  '.cm-line': { padding: '0' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--text)' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: 'var(--accent-quiet)',
  },
});

export function MarkdownEditor({
  docId,
  text,
  onChange,
  readOnly = false,
}: {
  readOnly?: boolean;
  docId: string;
  text: string;
  onChange: (text: string) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const lock = useRef(new Compartment());
  const viewRef = useRef<EditorView | null>(null);
  const reading = (on: boolean) => [EditorState.readOnly.of(on), EditorView.editable.of(!on)];
  const readOnlyAtMount = useRef(readOnly);
  readOnlyAtMount.current = readOnly;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const initial = useRef(text);
  initial.current = text;

  useEffect(() => {
    const element = host.current;
    if (element === null) return;
    const shadow = element.shadowRoot ?? element.attachShadow({ mode: 'open' });
    const view = new EditorView({
      parent: shadow,
      root: shadow,
      state: EditorState.create({
        doc: initial.current,
        extensions: [
          history(),
          drawSelection(),
          lineNumbers(),
          highlightActiveLine(),
          highlightActiveLineGutter(),
          keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
          markdownLanguage,
          syntaxHighlighting(colours),
          look,
          EditorView.lineWrapping,
          lock.current.of(reading(readOnlyAtMount.current)),
          EditorView.contentAttributes.of({ 'aria-label': 'Entry text as Markdown', spellcheck: 'false' }),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) onChangeRef.current(update.state.doc.toString());
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (!readOnlyAtMount.current) view.focus();
    return () => {
      viewRef.current = null;
      view.destroy();
    };
  }, [docId]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: lock.current.reconfigure(reading(readOnly)) });
  }, [readOnly]);

  return <div className="editor-body markdown-body" data-testid="markdown-editor" ref={host} />;
}
