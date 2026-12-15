import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';

import { WrenmiLink } from './entry-link.js';
import { LinkBox, inOneBlock, webLinkAt } from './SelectionMenu.js';
import { TagField } from './TagField.js';
import { colourOf, type TagColours } from './tags.js';
import {
  allowedHref,
  changeNote,
  cleanNote,
  deleteNote,
  goToPlace,
  numberedNotes,
  boundDoc,
  type NoteContent,
  type NoteItem,
} from './note-ref.js';
import { NOTES_MAP } from '@wrenmi/api-contract';

export * from './note-ref.js';

export const NoteTagsContext = createContext<{ readonly known: readonly string[]; readonly colours: TagColours }>({ known: [], colours: new Map() });

function noteExtensions() {
  return [
    StarterKit.configure({
      heading: false,
      codeBlock: false,
      blockquote: false,
      horizontalRule: false,
      link: { openOnClick: false, autolink: true, protocols: ['mailto'], isAllowedUri: (url) => allowedHref(url) },
    }),
    WrenmiLink,
  ];
}

export function NoteBody({ content }: { content: NoteContent }) {
  const editor = useEditor(
    {
      editable: false,
      injectCSS: false,
      extensions: noteExtensions(),
      content: { type: 'doc', content: [...content] },
      editorProps: { attributes: { class: 'prose note-body' } },
    },
    [JSON.stringify(content)],
  );
  return <EditorContent editor={editor} />;
}

export function NoteBox({
  docId,
  initial,
  initialTags = [],
  number,
  onSave,
  onCancel,
}: {
  readonly docId: string;
  readonly initial: NoteContent | null;
  readonly initialTags?: readonly string[];
  readonly number: number | null;
  readonly onSave: (content: NoteContent, tags: readonly string[]) => void;
  readonly onCancel: () => void;
}) {
  const [empty, setEmpty] = useState(initial === null);
  const [tags, setTags] = useState<readonly string[]>(initialTags);
  const journalTags = useContext(NoteTagsContext);
  const [linking, setLinking] = useState<'web' | 'here' | null>(null);
  const [refused, setRefused] = useState(false);
  const [, rerender] = useState(0);
  const editor = useEditor({
    injectCSS: false,
    autofocus: 'end',
    extensions: noteExtensions(),
    content: initial === null ? '' : { type: 'doc', content: [...initial] },
    editorProps: {
      attributes: { class: 'prose note-box-text', role: 'textbox', 'aria-multiline': 'true', 'aria-label': 'Note' },
      handlePaste: (_view, event) => {
        if ((event.clipboardData?.files.length ?? 0) === 0) return false;
        setRefused(true);
        return true;
      },
      handleDrop: (_view, event) => {
        if (((event as DragEvent).dataTransfer?.files.length ?? 0) === 0) return false;
        setRefused(true);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => setEmpty(cleanNote(e.getJSON().content) === null),
    onSelectionUpdate: () => rerender((n) => n + 1),
  });

  const save = useCallback(() => {
    if (editor === null) return;
    const content = cleanNote(editor.getJSON().content);
    if (content !== null) onSave(content, tags);
  }, [editor, onSave, tags]);

  const closeLink = useCallback(() => {
    setLinking(null);
    editor?.commands.focus();
  }, [editor]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        if (linking !== null) closeLink();
        else onCancel();
      } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && linking === null) {
        event.preventDefault();
        save();
      }
    };
    document.addEventListener('keydown', key, true);
    return () => document.removeEventListener('keydown', key, true);
  }, [linking, onCancel, save, closeLink]);

  if (editor === null) return null;
  const title = number === null ? 'Add note' : `Note ${String(number)}`;
  const tool = (label: string, glyph: ReactNode, active: boolean, run: () => void, disabled = false, hint = label) => (
    <button
      type="button"
      className={`note-tool${active ? ' on' : ''}`}
      aria-label={label}
      title={hint}
      aria-pressed={active}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={run}
    >
      {glyph}
    </button>
  );
  const onChip = editor.state.selection instanceof NodeSelection && editor.state.selection.node.type.name === 'wrenmiLink';
  const canLink = onChip || editor.isActive('link') || (!editor.state.selection.empty && inOneBlock(editor));

  return createPortal(
    <div className="scrim">
      <div className="ingest-prompt card note-box" role="dialog" aria-modal="true" aria-label={title}>
        <h2>{title}</h2>
        <div className="note-tools" role="toolbar" aria-label="Note formatting">
          {tool('Bold', <b>B</b>, editor.isActive('bold'), () => editor.chain().focus().toggleBold().run())}
          {tool('Italic', <i>I</i>, editor.isActive('italic'), () => editor.chain().focus().toggleItalic().run())}
          {tool('Bulleted list', '•', editor.isActive('bulletList'), () => editor.chain().focus().toggleBulletList().run())}
          {tool('Numbered list', '1.', editor.isActive('orderedList'), () => editor.chain().focus().toggleOrderedList().run())}
          {tool(
            'Link',
            <LinkGlyph />,
            editor.isActive('link') || onChip,
            () => {
              if (!onChip && editor.state.selection.empty && webLinkAt(editor) !== null) editor.chain().extendMarkRange('link').run();
              setLinking(onChip ? 'here' : 'web');
            },
            !canLink,
            canLink ? 'Link' : 'Select words in the note to make them a link',
          )}
        </div>
        <EditorContent editor={editor} className="note-box-body" />
        <div className="note-box-tags">
          <TagField tags={tags} known={journalTags.known} colours={journalTags.colours} onChange={setTags} listLabel="Tags on this note" />
        </div>
        {refused && <p className="hint note-refused">A note holds words and links only. Add pictures and files to the entry itself.</p>}
        <div className="row modal-actions">
          <button type="button" className="secondary" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" disabled={empty} onClick={save}>
            {number === null ? 'Add note' : 'Save'}
          </button>
        </div>
      </div>
      {linking !== null && (
        <div className="scrim note-link-scrim">
          <div className="ingest-prompt card link-modal" role="dialog" aria-modal="true" aria-label={onChip || webLinkAt(editor) !== null ? 'Edit link' : 'Add link'}>
            <LinkBox editor={editor} docId={docId} tab={linking} onTab={setLinking} existing={webLinkAt(editor)?.href ?? null} onDone={closeLink} />
          </div>
        </div>
      )}
    </div>,
    document.body,
  );
}

function LinkGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a4 4 0 0 0 5.66 0l3-3a4 4 0 0 0-5.66-5.66l-1 1" />
      <path d="M14 11a4 4 0 0 0-5.66 0l-3 3a4 4 0 0 0 5.66 5.66l1-1" />
    </svg>
  );
}

export function EntryNotes({
  editor,
  docId,
  readOnly,
  onLink,
}: {
  readonly editor: Editor;
  readonly docId: string;
  readonly readOnly: boolean;
  readonly onLink: (href: string) => void;
}) {
  const doc = boundDoc(editor);
  const [notes, setNotes] = useState<NoteItem[]>(() => (doc === null ? [] : numberedNotes(editor.state, doc)));
  const [editing, setEditing] = useState<NoteItem | null>(null);
  const [deleting, setDeleting] = useState<NoteItem | null>(null);
  const journalTags = useContext(NoteTagsContext);

  useEffect(() => {
    if (doc === null) return;
    let last = '';
    const again = (): void => {
      if (editor.isDestroyed) return;
      const next = numberedNotes(editor.state, doc);
      const key = JSON.stringify(next);
      if (key === last) return;
      last = key;
      setNotes(next);
    };
    again();
    const map = doc.getMap(NOTES_MAP);
    editor.on('update', again);
    map.observe(again);
    return () => {
      editor.off('update', again);
      map.unobserve(again);
    };
  }, [editor, doc]);

  if (notes.length === 0) return null;
  return (
    <section className="entry-notes" aria-label="Notes">
      <h2 className="entry-notes-heading">Notes</h2>
      <ol className="entry-notes-list">
        {notes.map((note) => (
          <li key={note.id} id={`note-${note.id}`} className={`entry-note${note.placed ? '' : ' unplaced'}`}>
            <span className="note-number">{note.number}.</span>
            {note.placed ? (
              <button type="button" className="note-back" aria-label={`Back to note ${String(note.number)} in the text`} title="Back to the text" onClick={() => goToPlace(editor, note.id)}>
                ↑
              </button>
            ) : (
              <span className="note-back-gap" aria-hidden="true" />
            )}
            <div
              className="note-words"
              tabIndex={-1}
              onClick={(event) => {
                const anchor = (event.target as Element).closest('a[href]');
                if (anchor === null) return;
                event.preventDefault();
                onLink(anchor.getAttribute('href') ?? '');
              }}
            >
              {!note.placed && <span className="note-unplaced">On text since removed</span>}
              <NoteBody content={note.content} />
              {note.tags.length > 0 && (
                <ul className="note-tags" aria-label={`Tags on note ${String(note.number)}`}>
                  {note.tags.map((tag) => (
                    <li key={tag} className="tag-chip" data-colour={colourOf(journalTags.colours, tag)}>
                      {tag}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {!readOnly && (
              <span className="note-actions">
                <button type="button" className="note-edit" aria-label={`Edit note ${String(note.number)}`} onClick={() => setEditing(note)}>
                  Edit
                </button>
                <button type="button" className="note-delete" aria-label={`Delete note ${String(note.number)}`} onClick={() => setDeleting(note)}>
                  Delete
                </button>
              </span>
            )}
          </li>
        ))}
      </ol>
      {editing !== null && (
        <NoteBox
          docId={docId}
          initial={editing.content}
          initialTags={editing.tags}
          number={editing.number}
          onCancel={() => setEditing(null)}
          onSave={(content, tags) => {
            changeNote(editor, editing.id, content, tags);
            setEditing(null);
          }}
        />
      )}
      {deleting !== null &&
        createPortal(
          <div className="scrim">
            <div className="ingest-prompt card" role="dialog" aria-modal="true" aria-label={`Delete note ${String(deleting.number)}`}>
              <h2>Delete note {deleting.number}?</h2>
              <p>{deleting.placed ? 'The note and its number in the text are removed.' : 'The note is removed.'}</p>
              <div className="row modal-actions">
                <button type="button" className="secondary" autoFocus onClick={() => setDeleting(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  className="danger note-delete-confirm"
                  onClick={() => {
                    deleteNote(editor, deleting.id);
                    setDeleting(null);
                  }}
                >
                  Delete
                </button>
              </div>
            </div>
          </div>,
          document.body,
        )}
    </section>
  );
}
