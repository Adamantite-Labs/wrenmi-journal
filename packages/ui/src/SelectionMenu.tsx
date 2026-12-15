import { useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { Editor } from '@tiptap/core';
import { NodeSelection } from '@tiptap/pm/state';

import { copyLink, LinkContext, parseLink, type LinkCandidate, type LinkTarget } from './entry-link.js';
import { copyText } from './copy.js';
import { suggestionsFor, trailHere, type SectionChoice } from './link-suggest.js';
import { T } from './terms.js';
import { EntryIcon, NotebookIcon } from './marks.js';
import { FileKindIcon, fileKindOf } from './file-kinds.js';
import { anchorHere, sectionAtCursor, sectionsIn } from './sections.js';
import { call, pasteHere, type Transport } from './transport.js';
import { toEditorContent } from './markdown-paste.js';
import type { ReadMarkdownResponse } from '@wrenmi/api-contract';
import { misspellingAt, spelling } from './spell-plugin.js';
import { openWebLink } from './LinkQuestion.js';
import { Branch } from './Pinned.js';
import { Mark } from './attach-icons.js';
import { HIGHLIGHT_COLOURS, type HighlightColour } from './dialect-nodes.js';
import { attacher, type AttachKind } from './attach.js';
import { TABLE_ACTIONS, columnAlign, isInTable } from './table.js';
import { canAddNote } from './note-ref.js';

const ATTACH_WORDS: Readonly<Record<AttachKind, string>> = { image: 'Image…', audio: 'Audio…', file: 'File…', web: 'Web page…' };

interface Format {
  readonly mark: 'bold' | 'italic' | 'underline' | 'strike' | 'highlight' | 'superscript' | 'subscript' | 'code';
  readonly name: string;
  readonly glyph: string;
  readonly key: string | null;
  readonly extra?: true;
}

export const FORMATS: readonly Format[] = [
  { mark: 'bold', name: 'Bold', glyph: 'B', key: 'Mod+B' },
  { mark: 'italic', name: 'Italic', glyph: 'I', key: 'Mod+I' },
  { mark: 'underline', name: 'Underline', glyph: 'U', key: 'Mod+U' },
  { mark: 'strike', name: 'Strikethrough', glyph: 'S', key: null, extra: true },
  { mark: 'highlight', name: 'Highlight', glyph: 'H', key: null },
  { mark: 'superscript', name: 'Superscript', glyph: 'x²', key: 'Mod+.', extra: true },
  { mark: 'subscript', name: 'Subscript', glyph: 'x₂', key: 'Mod+,', extra: true },
  { mark: 'code', name: 'Code', glyph: '<>', key: null, extra: true },
];

export function labelOf(words: string): string | null {
  const trimmed = words.replace(/\s+/g, ' ').trim();
  return trimmed === '' || /[[\]\n]/u.test(words) ? null : trimmed;
}

export function webAddress(typed: string): string | null {
  const text = typed.trim();
  if (text === '' || /\s/u.test(text)) return null;
  if (/^(https?:\/\/[^/?#\s]+|mailto:[^\s@]+@[^\s@]+)/iu.test(text)) return text;
  if (/^[a-z][a-z0-9+.-]*:/iu.test(text)) return null;
  return /^[^/?#\s]+\.[a-z]{2,}([/?#].*)?$/iu.test(text) ? `https://${text}` : null;
}

function plainlyWeb(text: string): boolean {
  return /^(https?:\/\/|mailto:|www\.)\S+$/iu.test(text.trim()) && webAddress(text) !== null;
}

export function inOneBlock(editor: Editor): boolean {
  const { $from, $to, empty } = editor.state.selection;
  return !empty && $from.sameParent($to) && $from.parent.isTextblock && $from.parent.type.spec.code !== true;
}

function hasWords(editor: Editor): boolean {
  const { from, to, empty } = editor.state.selection;
  return !empty && editor.state.doc.textBetween(from, to, ' ', ' ').trim() !== '';
}

export interface SelectedChip {
  readonly pos: number;
  readonly kind: 'wrenmiLink' | 'wikiLink';
  readonly attrs: Readonly<Record<string, unknown>>;
}

export function chipAt(editor: Editor): SelectedChip | null {
  const { selection } = editor.state;
  if (!(selection instanceof NodeSelection)) return null;
  const name = selection.node.type.name;
  if (name !== 'wrenmiLink' && name !== 'wikiLink') return null;
  return { pos: selection.from, kind: name, attrs: selection.node.attrs };
}

function chipWordsShown(editor: Editor, chip: SelectedChip): string {
  const dom = editor.view.nodeDOM(chip.pos);
  const drawn = dom instanceof HTMLElement ? (dom.querySelector('.entry-link-label')?.textContent ?? '') : '';
  return drawn.trim();
}

export function webLinkAt(editor: Editor): { readonly href: string } | null {
  const href = editor.getAttributes('link').href as unknown;
  return typeof href === 'string' && editor.isActive('link') ? { href } : null;
}

function toggle(editor: Editor, mark: Format['mark']): void {
  editor.chain().focus().toggleMark(mark).run();
}

function highlightAt(editor: Editor): HighlightColour | null {
  if (!editor.isActive('highlight')) return null;
  return (editor.getAttributes('highlight')['colour'] as HighlightColour | null | undefined) ?? 'yellow';
}

function highlightIn(editor: Editor, colour: HighlightColour): void {
  if (highlightAt(editor) === colour) editor.chain().focus().unsetMark('highlight').run();
  else editor.chain().focus().setMark('highlight', { colour: colour === 'yellow' ? null : colour }).run();
}

function HighlightSwatches({
  editor,
  role,
  onPick,
}: {
  editor: Editor;
  role: 'menuitemradio' | undefined;
  onPick: (colour: HighlightColour) => void;
}) {
  const current = highlightAt(editor);
  return (
    <>
      {HIGHLIGHT_COLOURS.map((colour, i) => (
        <button
          key={colour.id}
          type="button"
          role={role}
          className="highlight-swatch"
          data-colour={colour.id}
          aria-label={colour.name}
          title={colour.name}
          aria-checked={role === undefined ? undefined : current === colour.id}
          aria-pressed={role === undefined ? current === colour.id : undefined}
          autoFocus={role !== undefined && i === 0}
          onMouseDown={keepFocus}
          onClick={() => onPick(colour.id)}
        />
      ))}
    </>
  );
}

const openWeb = openWebLink;

const keepFocus = (event: React.MouseEvent): void => event.preventDefault();

function useInWindow(box: React.RefObject<HTMLElement | null>, at: { x: number; y: number } | null, above: number | null) {
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (at === null || el === null) {
      setPlaced(null);
      return;
    }
    const rect = el.getBoundingClientRect();
    const margin = 8;
    let top = above === null ? at.y : above - rect.height - margin;
    if (top < margin) top = at.y + margin;
    if (top + rect.height > window.innerHeight - margin) top = Math.max(margin, window.innerHeight - margin - rect.height);
    const centred = above === null ? at.x : at.x - rect.width / 2;
    const left = Math.min(Math.max(margin, centred), Math.max(margin, window.innerWidth - margin - rect.width));
    setPlaced((was) => (was?.left === left && was.top === top ? was : { left, top }));
  });
  return placed;
}

export interface SelectionMenuProps {
  readonly editor: Editor;
  readonly docId: string;
  readonly onAddNote?: () => void;
}

type Mode = { readonly kind: 'bar' } | { readonly kind: 'link'; readonly tab: 'web' | 'here'; readonly for: string };

const keyOf = (editor: Editor): string => `${String(editor.state.selection.from)}:${String(editor.state.selection.to)}`;

export function SelectionBar({ editor, docId, onAddNote }: SelectionMenuProps) {
  const [, rerender] = useState(0);
  const [pointerDown, setPointerDown] = useState(false);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>({ kind: 'bar' });
  const [swatches, setSwatches] = useState(false);
  const box = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const again = () => rerender((n) => n + 1);
    const down = (event: PointerEvent) => {
      if (event.button === 0) setPointerDown(true);
    };
    const up = () => setPointerDown(false);
    editor.on('selectionUpdate', again);
    editor.on('transaction', again);
    editor.on('focus', again);
    editor.on('blur', again);
    editor.view.dom.addEventListener('pointerdown', down);
    document.addEventListener('pointerup', up);
    return () => {
      editor.off('selectionUpdate', again);
      editor.off('transaction', again);
      editor.off('focus', again);
      editor.off('blur', again);
      editor.view.dom.removeEventListener('pointerdown', down);
      document.removeEventListener('pointerup', up);
    };
  }, [editor]);

  const openBox = useCallback(() => {
    if (chipAt(editor) === null && editor.state.selection.empty && webLinkAt(editor) !== null) {
      editor.chain().extendMarkRange('link').run();
    }
    if (chipAt(editor) === null && !inOneBlock(editor)) return;
    const chip = chipAt(editor);
    setDismissed(null);
    setMode({ kind: 'link', tab: chip === null ? 'web' : 'here', for: keyOf(editor) });
  }, [editor]);
  useEffect(() => onLinkRequests(editor, openBox), [editor, openBox]);

  const { from, to, empty } = editor.state.selection;
  const key = `${String(from)}:${String(to)}`;
  const link = empty ? webLinkAt(editor) : null;
  const linking = mode.kind === 'link' && mode.for === key;
  const within = box.current?.contains(document.activeElement) === true;
  const showing =
    !editor.isDestroyed &&
    dismissed !== key &&
    (linking
      ? inOneBlock(editor) || link !== null || chipAt(editor) !== null
      : (editor.isFocused || within) &&
        !pointerDown &&
        ((hasWords(editor) && editor.state.selection.$from.parent.type.spec.code !== true) || link !== null));

  let at: { x: number; y: number } | null = null;
  let above: number | null = null;
  if (showing) {
    try {
      const start = editor.view.coordsAtPos(from);
      const end = editor.view.coordsAtPos(to);
      at = { x: (start.left + end.right) / 2, y: Math.max(start.bottom, end.bottom) };
      above = Math.min(start.top, end.top);
    } catch {
      at = null;
    }
  }
  const placed = useInWindow(box, at, above);

  const close = useCallback(() => {
    setMode({ kind: 'bar' });
    setDismissed(`${String(editor.state.selection.from)}:${String(editor.state.selection.to)}`);
    editor.commands.focus();
  }, [editor]);

  useEffect(() => {
    if (!linking) return;
    const away = (event: PointerEvent) => {
      if (box.current?.contains(event.target as Node) === true) return;
      setMode({ kind: 'bar' });
    };
    document.addEventListener('pointerdown', away, true);
    return () => document.removeEventListener('pointerdown', away, true);
  }, [linking]);

  useEffect(() => {
    if (!showing) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      if (!linking && !editor.isFocused && box.current?.contains(document.activeElement) !== true) return;
      if (editor.storage.linkSuggest?.controls?.active === true) return;
      event.preventDefault();
      close();
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [showing, linking, editor, close]);

  if (!showing || at === null) return null;

  if (linking) {
    return createPortal(
      <div className="scrim">
        <div ref={box} className="ingest-prompt card link-modal" role="dialog" aria-modal="true" aria-label={chipAt(editor) !== null || webLinkAt(editor) !== null ? 'Edit link' : 'Add link'}>
          <LinkBox
            editor={editor}
            docId={docId}
            tab={mode.kind === 'link' ? mode.tab : 'web'}
            onTab={(tab) => setMode({ kind: 'link', tab, for: key })}
            existing={webLinkAt(editor)?.href ?? null}
            onDone={close}
          />
        </div>
      </div>,
      document.body,
    );
  }

  return createPortal(
    <div
      ref={box}
      className="selection-bar"
      role="toolbar"
      aria-label={link !== null && !linking ? 'Link' : 'Selected text'}
      style={placed === null ? { visibility: 'hidden', left: 0, top: 0 } : { left: `${String(placed.left)}px`, top: `${String(placed.top)}px` }}
    >
      {link !== null ? (
        <>
          <span className="selection-bar-address" title={link.href}>
            {link.href}
          </span>
          <button type="button" onMouseDown={keepFocus} onClick={() => openWeb(link.href)}>
            Open
          </button>
          <button type="button" onMouseDown={keepFocus} onClick={openBox}>
            Edit
          </button>
          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => {
              copyText(link.href);
              close();
            }}
          >
            Copy address
          </button>
          <button
            type="button"
            onMouseDown={keepFocus}
            onClick={() => {
              editor.chain().focus().extendMarkRange('link').unsetLink().run();
            }}
          >
            Remove link
          </button>
        </>
      ) : (
        <>
          {FORMATS.filter((format) => format.extra !== true).map((format) => {
            const on = editor.isActive(format.mark);
            const button = (
              <button
                key={format.mark}
                type="button"
                className={`format-${format.mark}${on ? ' on' : ''}`}
                aria-label={format.name}
                aria-pressed={on}
                title={format.key === null ? format.name : `${format.name} (${format.key.replace('Mod', 'Ctrl')})`}
                onMouseDown={keepFocus}
                onClick={() => toggle(editor, format.mark)}
              >
                {format.glyph}
              </button>
            );
            if (format.mark !== 'highlight') return button;
            return (
              <span
                key={format.mark}
                className="highlight-hold"
                onMouseEnter={() => setSwatches(true)}
                onMouseLeave={() => setSwatches(false)}
                onFocus={() => setSwatches(true)}
                onBlur={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setSwatches(false);
                }}
              >
                {button}
                {swatches && (
                  <span className="highlight-swatches" role="group" aria-label="Highlight colours">
                    <HighlightSwatches editor={editor} role={undefined} onPick={(colour) => highlightIn(editor, colour)} />
                  </span>
                )}
              </span>
            );
          })}
          <span className="selection-bar-gap" aria-hidden="true" />
          <button
            type="button"
            className={editor.isActive('link') ? 'on' : ''}
            aria-label="Link"
            title={inOneBlock(editor) ? 'Link (Ctrl+K)' : 'Select words within one paragraph to make them a link'}
            disabled={!inOneBlock(editor)}
            onMouseDown={keepFocus}
            onClick={openBox}
          >
            <LinkGlyph />
          </button>
          {onAddNote !== undefined && (
            <button
              type="button"
              className="add-note"
              aria-label="Add note"
              title={canAddNote(editor) ? 'Add note' : 'Select words in the text to add a note'}
              disabled={!canAddNote(editor)}
              onMouseDown={keepFocus}
              onClick={onAddNote}
            >
              <NoteGlyph />
            </button>
          )}
          <span className="selection-bar-gap" aria-hidden="true" />
          {([1, 2, 3] as const).map((level) => {
            const on = editor.isActive('heading', { level });
            return (
              <button
                key={level}
                type="button"
                className={on ? 'on' : ''}
                aria-label={`Heading ${String(level)}`}
                aria-pressed={on}
                title={`Heading ${String(level)} (Ctrl+Alt+${String(level)})`}
                onMouseDown={keepFocus}
                onClick={() => editor.chain().focus().toggleHeading({ level }).run()}
              >
                H{level}
              </button>
            );
          })}
        </>
      )}
    </div>,
    document.body,
  );
}

function LinkGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7" />
      <path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7" />
    </svg>
  );
}

function placeLink(editor: Editor, target: { kind: 'entry' | 'notebook'; docId: string }, anchor: string | null, words: string): void {
  const { from, to } = editor.state.selection;
  editor
    .chain()
    .focus()
    .insertContentAt({ from, to }, { type: 'wrenmiLink', attrs: { kind: target.kind, docId: target.docId, label: labelOf(words), anchor } })
    .run();
}

export function LinkBox({
  editor,
  docId,
  tab,
  onTab,
  existing,
  onDone,
}: {
  editor: Editor;
  docId: string;
  tab: 'web' | 'here';
  onTab: (tab: 'web' | 'here') => void;
  existing: string | null;
  onDone: () => void;
}) {
  const world = useContext(LinkContext);
  const [chip] = useState(() => chipAt(editor));
  const [selected] = useState(() => editor.state.doc.textBetween(editor.state.selection.from, editor.state.selection.to, ' ', ' '));
  const [shown] = useState(() => (chip === null ? '' : chipWordsShown(editor, chip)));
  const ownWords = chip === null ? selected : typeof chip.attrs['label'] === 'string' ? (chip.attrs['label'] as string) : '';
  const [words, setWords] = useState(ownWords);
  const [address, setAddress] = useState(existing ?? '');
  const [said, setSaid] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [candidates, setCandidates] = useState<readonly LinkCandidate[]>([]);
  const [here, setHere] = useState<readonly string[]>([]);
  const [picked, setPicked] = useState<LinkCandidate | null>(null);
  const [choosing, setChoosing] = useState(chip === null);
  const fileBlob = chip?.kind === 'wrenmiLink' && chip.attrs['kind'] === 'file' && typeof chip.attrs['blobId'] === 'string' ? (chip.attrs['blobId'] as string) : null;
  const [file, setFile] = useState<{ readonly title: string; readonly mediaType: string; readonly path: readonly string[] } | null>(null);
  const [fileTarget, setFileTarget] = useState<{ readonly blobId: string; readonly entry: string | null } | null>(null);
  const [asked, setAsked] = useState<LinkTarget | null>(null);
  const [listed, setListed] = useState(false);
  const wantAnchor = useRef<string | null>(null);
  const [sections, setSections] = useState<readonly (SectionChoice & { readonly anchor: string | null })[] | null>(null);
  const [section, setSection] = useState(-1);
  const touched = useRef(false);
  const [index, setIndex] = useState(0);
  const field = useRef<HTMLInputElement | null>(null);
  const canLinkHere = inOneBlock(editor) || chip !== null;
  const editing = chip !== null || existing !== null;
  const openedOnChip = useRef(false);

  useEffect(() => {
    field.current?.focus();
  }, [tab, choosing]);

  useEffect(() => {
    if (fileBlob === null || world === null) return;
    let current = true;
    const entry = chip?.attrs['docId'];
    void Promise.resolve(world.resolve({ kind: 'file', docId: fileBlob, ...(typeof entry === 'string' ? { entry } : {}) })).then(
      (got) => {
        if (!current) return;
        const title = got.state === 'live' || got.state === 'trashed' ? got.title : shown;
        setFile({ title, mediaType: got.state === 'live' ? (got.mediaType ?? '') : '', path: got.state === 'live' || got.state === 'trashed' ? got.path : [] });
        setChoosing(false);
      },
      () => {
        if (current) setFile({ title: shown, mediaType: '', path: [] });
      },
    );
    return () => {
      current = false;
    };
  }, [fileBlob, world, chip, shown]);

  useEffect(() => {
    if (tab !== 'here' || world?.candidates === undefined) return;
    let current = true;
    void world.candidates().then(
      (all) => {
        if (!current) return;
        setHere(trailHere(all, docId));
        setCandidates(all);
        setListed(true);
        if (!openedOnChip.current && chip?.kind === 'wrenmiLink') {
          const mine = all.find((one) => one.kind === chip.attrs['kind'] && one.docId === chip.attrs['docId']);
          openedOnChip.current = true;
          if (mine !== undefined) {
            setPicked((was) => was ?? mine);
          } else if (fileBlob === null) {
            setChoosing(true);
          }
        }
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [tab, world, docId, chip, fileBlob]);

  useEffect(() => setSections(null), [picked]);

  useEffect(() => {
    if (picked === null || picked.kind !== 'entry') return;
    const take = (all: readonly { anchor: string | null; level: number; text: string }[]): void => {
      setSections(all.map((s, i) => ({ index: i, level: s.level, text: s.text, anchor: s.anchor })));
      if (wantAnchor.current !== null) {
        const at = all.findIndex((s) => s.anchor === wantAnchor.current);
        wantAnchor.current = null;
        if (at >= 0) setSection(at);
        return;
      }
      const anchor = chip?.attrs['anchor'];
      if (!touched.current && typeof anchor === 'string' && chip?.attrs['docId'] === picked.docId) {
        setSection(all.findIndex((s) => s.anchor === anchor));
      }
    };
    if (picked.docId === docId) {
      take(sectionsIn(editor.state.doc));
      return;
    }
    let current = true;
    void world?.sections?.(picked.docId, false).then(
      (all) => {
        if (current) take(all);
      },
      () => {
        if (current) setSections([]);
      },
    );
    return () => {
      current = false;
    };
  }, [picked, docId, world, editor, chip]);

  const found = useMemo(() => (choosing ? suggestionsFor(candidates, query, 6, here) : []), [candidates, query, here, choosing]);
  useEffect(() => setIndex(0), [query, choosing]);

  const choose = (candidate: LinkCandidate): void => {
    touched.current = true;
    setFile(null);
    setFileTarget(null);
    setPicked(candidate);
    setSection(-1);
    setChoosing(false);
    setQuery('');
    setSaid(null);
  };

  useEffect(() => {
    if (asked === null || tab !== 'here') return undefined;
    const gone = `Nothing in this ${T.journal} has that link.`;
    if (asked.kind === 'file') {
      let current = true;
      void Promise.resolve(world?.resolve({ kind: 'file', docId: asked.docId, ...(asked.entry === undefined ? {} : { entry: asked.entry }) })).then(
        (got) => {
          if (!current) return;
          setAsked(null);
          if (got?.state !== 'live') {
            setSaid(gone);
            return;
          }
          touched.current = true;
          setPicked(null);
          setFile({ title: got.title, mediaType: got.mediaType ?? '', path: got.path });
          setFileTarget({ blobId: asked.docId, entry: asked.entry ?? null });
          setChoosing(false);
          setSaid(null);
        },
        () => {
          if (!current) return;
          setAsked(null);
          setSaid(gone);
        },
      );
      return () => {
        current = false;
      };
    }
    if (!listed) return undefined;
    setAsked(null);
    const found = candidates.find((one) => one.kind === asked.kind && one.docId === asked.docId);
    if (found === undefined) setSaid(gone);
    else {
      choose(found);
      wantAnchor.current = asked.kind === 'entry' ? (asked.anchor ?? null) : null;
    }
    return undefined;
  }, [asked, tab, listed, candidates, world]);

  const takeLink = (text: string): boolean => {
    const target = canLinkHere ? parseLink(text) : null;
    if (target !== null) {
      setQuery('');
      setSaid(null);
      setAsked(target);
      if (tab !== 'here') onTab('here');
      return true;
    }
    if (tab === 'here' && plainlyWeb(text)) {
      setQuery('');
      setSaid(null);
      setAddress(text.trim());
      onTab('web');
      return true;
    }
    return false;
  };

  const applyWeb = (): void => {
    const href = webAddress(address);
    if (href === null) {
      setSaid('A web address looks like example.org or https://example.org.');
      return;
    }
    const { from, to } = editor.state.selection;
    const text = words.trim() !== '' ? words.trim() : chip !== null ? shown : selected;
    if (chip === null && text === selected.trim()) {
      editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
    } else {
      editor
        .chain()
        .focus()
        .insertContentAt({ from, to }, { type: 'text', text: text === '' ? href : text, marks: [{ type: 'link', attrs: { href } }] })
        .run();
    }
    onDone();
  };

  const applyHere = (): void => {
    if (words.trim() !== '' && labelOf(words) === null) {
      setSaid('A link’s words cannot hold [ ] or a line break.');
      return;
    }
    if (chip !== null && !touched.current) {
      editor.chain().focus().command(({ tr }) => {
        tr.setNodeAttribute(chip.pos, 'label', labelOf(words));
        return true;
      }).run();
      onDone();
      return;
    }
    if (picked === null && fileTarget !== null) {
      const { from, to } = editor.state.selection;
      editor
        .chain()
        .focus()
        .insertContentAt({ from, to }, { type: 'wrenmiLink', attrs: { kind: 'file', blobId: fileTarget.blobId, docId: fileTarget.entry, label: labelOf(words) } })
        .run();
      onDone();
      return;
    }
    if (picked === null) {
      setSaid(`Choose an entry or a notebook in this ${T.journal}.`);
      return;
    }
    if (picked.kind === 'notebook' || section < 0) {
      placeLink(editor, picked, null, words);
      onDone();
      return;
    }
    if (picked.docId === docId) {
      placeLink(editor, picked, anchorHere(editor, section), words);
      onDone();
      return;
    }
    const target = picked;
    void world?.sections?.(target.docId, true).then(
      (all) => {
        placeLink(editor, target, all[section]?.anchor ?? null, words);
        onDone();
      },
      () => {
        placeLink(editor, target, null, words);
        onDone();
      },
    );
  };

  const save = (): void => (tab === 'web' ? applyWeb() : applyHere());

  const onListKey = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (found.length === 0) return;
      setIndex((was) => (was + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length);
    } else if (event.key === 'Enter') {
      event.preventDefault();
      const row = found[index];
      if (row !== undefined) choose(row);
    } else if (event.key === 'Escape' && picked !== null) {
      event.preventDefault();
      event.stopPropagation();
      setChoosing(false);
    }
  };

  const href = webAddress(address);
  const placeholder = tab === 'web' ? (address.trim() === '' ? 'Words the link shows' : address.trim()) : picked !== null ? (picked.title === '' ? 'Untitled' : picked.title) : chip !== null && shown !== '' ? shown : 'Words the link shows';

  return (
    <form
      className="link-box"
      onKeyDown={(event) => event.stopPropagation()}
      onSubmit={(event) => {
        event.preventDefault();
        save();
      }}
    >
      <header className="link-box-head">
        <span className="link-box-mark" aria-hidden="true">
          <LinkGlyph />
        </span>
        <h2>{editing ? 'Edit link' : 'Add link'}</h2>
        <button type="button" className="link-box-close" aria-label="Close" title="Close" onClick={onDone}>
          <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      </header>

      <div className="link-kinds" role="radiogroup" aria-label={editing ? 'Goes to' : 'Link to'}>
        <label className={`link-kind${tab === 'here' ? ' on' : ''}${canLinkHere ? '' : ' off'}`}>
          <input type="radio" name="link-kind" checked={tab === 'here'} disabled={!canLinkHere} onChange={() => onTab('here')} />
          <span className="link-kind-mark" aria-hidden="true">
            <NotebookIcon />
          </span>
          <span className="link-kind-words">
            <span className="link-kind-name">{`${T.Journal} link`}</span>
            <span className="hint">An entry, a section, a notebook or a file</span>
          </span>
        </label>
        <label className={`link-kind${tab === 'web' ? ' on' : ''}`}>
          <input type="radio" name="link-kind" checked={tab === 'web'} onChange={() => onTab('web')} />
          <span className="link-kind-mark" aria-hidden="true">
            <OutIcon />
          </span>
          <span className="link-kind-words">
            <span className="link-kind-name">Web link</span>
            <span className="hint">A website address (URL)</span>
          </span>
        </label>
      </div>

      <div className="link-box-fields">
        <label className="link-field">
          <span className="link-field-name">
            <PenIcon /> Title
          </span>
          <input
            type="text"
            aria-label="Words the link shows"
            placeholder={placeholder}
            value={words}
            spellCheck={false}
            onChange={(event) => {
              setWords(event.target.value);
              setSaid(null);
            }}
          />
        </label>

        {tab === 'web' ? (
          <div className="link-field">
            <label className="link-field-name" htmlFor="link-box-address">
              <LinkGlyph /> URL
            </label>
            <div className="link-field-row">
              <input
                id="link-box-address"
                ref={field}
                type="text"
                inputMode="url"
                aria-label="Web address"
                placeholder="https://"
                value={address}
                spellCheck={false}
                aria-invalid={said === null ? undefined : true}
                onChange={(event) => {
                  if (takeLink(event.target.value)) return;
                  setAddress(event.target.value);
                  setSaid(null);
                }}
              />
              <button type="button" className="link-field-tool" aria-label="Open this address" title="Open this address" disabled={href === null} onClick={() => href !== null && openWeb(href)}>
                <OutIcon />
              </button>
              <button type="button" className="link-field-tool" aria-label="Copy this address" title="Copy this address" disabled={href === null} onClick={() => href !== null && copyText(href)}>
                <CopyIcon />
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="link-field">
              <span className="link-field-name">
                <EntryIcon /> Links to
              </span>
              {!choosing && file !== null && picked === null ? (
                <button type="button" className="link-target" aria-label={`Change where it goes: ${file.title}`} onClick={() => setChoosing(true)}>
                  <span className="link-suggestions-mark" aria-hidden="true">
                    <FileKindIcon icon={fileKindOf(file.mediaType, file.title).icon} size={16} />
                  </span>
                  <span className="link-target-title">{file.title}</span>
                  <span className="link-suggestions-path">{fileLabel(file.mediaType, file.title)}</span>
                  <svg className="link-target-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              ) : choosing || picked === null ? (
                <div className="link-target-find">
                  <input
                    ref={field}
                    type="text"
                    role="combobox"
                    aria-expanded="true"
                    aria-label="Entry or notebook to link to"
                    placeholder="Type a title"
                    value={query}
                    spellCheck={false}
                    onChange={(event) => {
                      if (takeLink(event.target.value)) return;
                      setQuery(event.target.value);
                    }}
                    onKeyDown={onListKey}
                  />
                  <div className="link-box-rows" role="listbox" aria-label="Entries and notebooks">
                    {found.length === 0 ? (
                      <p className="link-suggestions-none">{query.trim() === '' ? 'Type a title to look for.' : `Nothing called “${query.trim()}”.`}</p>
                    ) : (
                      found.map((candidate, i) => (
                        <button
                          type="button"
                          role="option"
                          key={`${candidate.kind}:${candidate.docId}`}
                          aria-selected={i === index}
                          className={i === index ? 'on' : ''}
                          onMouseEnter={() => setIndex(i)}
                          onClick={() => choose(candidate)}
                        >
                          <span className="link-suggestions-mark" aria-hidden="true">
                            {candidate.kind === 'entry' ? <EntryIcon /> : <NotebookIcon />}
                          </span>
                          <span className="link-suggestions-title">{candidate.title === '' ? 'Untitled' : candidate.title}</span>
                          {candidate.path.length > 0 && <span className="link-suggestions-path">{candidate.path.join(' / ')}</span>}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              ) : (
                <button type="button" className="link-target" aria-label={`Change where it goes: ${picked.title === '' ? 'Untitled' : picked.title}`} onClick={() => setChoosing(true)}>
                  <span className="link-suggestions-mark" aria-hidden="true">
                    {picked.kind === 'entry' ? <EntryIcon /> : <NotebookIcon />}
                  </span>
                  <span className="link-target-title">{picked.title === '' ? 'Untitled' : picked.title}</span>
                  {picked.path.length > 0 && <span className="link-suggestions-path">{picked.path.join(' / ')}</span>}
                  <svg className="link-target-chevron" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m6 9 6 6 6-6" />
                  </svg>
                </button>
              )}
            </div>
            {!choosing && picked?.kind === 'entry' && sections !== null && sections.length > 0 && (
              <label className="link-field">
                <span className="link-field-name">
                  <span className="link-field-hash" aria-hidden="true">#</span> Section
                </span>
                <select
                  aria-label="Section to link to"
                  value={section}
                  onChange={(event) => {
                    touched.current = true;
                    setSection(Number(event.target.value));
                  }}
                >
                  <option value={-1}>Default: start of the entry</option>
                  {sections.map((s) => (
                    <option key={s.index} value={s.index}>
                      {`${' '.repeat(Math.max(0, Math.min(s.level, 4) - 1))}${s.text === '' ? 'Untitled section' : s.text}`}
                    </option>
                  ))}
                </select>
              </label>
            )}
          </>
        )}
      </div>

      {said !== null && (
        <p className="link-box-said" role="alert">
          {said}
        </p>
      )}

      <div className="link-box-actions">
        <button type="button" className="secondary" onClick={onDone}>
          Cancel
        </button>
        <button type="submit" className="emphasis">
          Save
        </button>
      </div>
    </form>
  );
}

function fileLabel(mediaType: string, name: string): string {
  const kind = fileKindOf(mediaType, name);
  return kind.kind === 'file' ? 'Attachment' : kind.label;
}

function PenIcon() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M12 20h9" />
      <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
    </svg>
  );
}

function OutIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M14 4h6v6" />
      <path d="M20 4 11 13" />
      <path d="M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5" />
    </svg>
  );
}

function CopyIcon() {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </svg>
  );
}

const LINK_EVENT = 'wrenmi:link-box';

export function requestLinkBox(editor: Editor): void {
  editor.view.dom.dispatchEvent(new CustomEvent(LINK_EVENT));
}

function onLinkRequests(editor: Editor, open: () => void): () => void {
  const dom = editor.view.dom;
  dom.addEventListener(LINK_EVENT, open);
  return () => dom.removeEventListener(LINK_EVENT, open);
}

function keptAt(editor: Editor): { readonly pos: number; readonly size: number; readonly text: string } | null {
  const { $from } = editor.state.selection;
  for (let depth = $from.depth; depth > 0; depth -= 1) {
    const node = $from.node(depth);
    if (node.type.name === 'keptAsWritten') return { pos: $from.before(depth), size: node.nodeSize, text: node.textContent };
  }
  return null;
}

async function readAgain(editor: Editor, kept: { pos: number; size: number; text: string }, transport: Transport): Promise<void> {
  let read: ReadMarkdownResponse;
  try {
    read = await call<ReadMarkdownResponse>(transport, 'POST', '/markdown/document', { markdown: kept.text });
  } catch {
    return;
  }
  const content = toEditorContent(read.content);
  if (content.length === 0 || (content.length === 1 && content[0]?.type === 'keptAsWritten')) return;
  if (editor.isDestroyed || editor.state.doc.nodeAt(kept.pos)?.type.name !== 'keptAsWritten') return;
  editor.chain().focus().insertContentAt({ from: kept.pos, to: kept.pos + kept.size }, content).run();
}

export interface MenuAt {
  readonly x: number;
  readonly y: number;
}

export function EditorMenu({ editor, docId, at, onClose }: SelectionMenuProps & { at: MenuAt; onClose: () => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const placed = useInWindow(box, at, null);
  const { empty } = editor.state.selection;
  const link = webLinkAt(editor);
  const section = sectionAtCursor(editor);
  const words = inOneBlock(editor);
  const chip = chipAt(editor);
  const kept = keptAt(editor);
  const world = useContext(LinkContext);
  const miss = (() => {
    const { from, to } = editor.state.selection;
    const found = misspellingAt(editor.state, from);
    return found !== null && (empty || (found.from === from && found.to === to)) ? found : null;
  })();

  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (box.current?.contains(event.target as Node) === true) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        editor.commands.focus();
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [onClose, editor]);

  const [moreOpen, setMoreOpen] = useState(false);
  const [colourOpen, setColourOpen] = useState(false);
  const [attachOpen, setAttachOpen] = useState(false);
  const [tableOpen, setTableOpen] = useState(false);
  const inTable = isInTable(editor.state);
  const attaching = attacher();
  const formatItem = (format: Format, i: number) => (
    <button
      key={format.mark}
      type="button"
      role="menuitemcheckbox"
      aria-checked={editor.isActive(format.mark)}
      disabled={empty}
      autoFocus={format.extra === true && i === 0}
      onClick={run(() => toggle(editor, format.mark))}
    >
      {format.name}
      {format.key !== null && <kbd>{format.key.replace('Mod', 'Ctrl')}</kbd>}
    </button>
  );

  const run = (act: () => void) => () => {
    onClose();
    editor.commands.focus();
    act();
  };

  return createPortal(
    <div
      ref={box}
      className="tree-menu editor-menu"
      role="menu"
      aria-label="Writing"
      onMouseOver={(event) => {
        const over = (event.target as Element).closest('.menu-branch')?.querySelector(':scope > button')?.textContent ?? '';
        if (!over.startsWith('More styles')) setMoreOpen(false);
        if (!over.startsWith('Highlight')) setColourOpen(false);
        if (!over.startsWith('Attach')) setAttachOpen(false);
        if (!over.startsWith('Table')) setTableOpen(false);
      }}
      style={placed === null ? { visibility: 'hidden', left: 0, top: 0 } : { left: `${String(placed.left)}px`, top: `${String(placed.top)}px` }}
    >
      {miss !== null && (
        <>
          {miss.suggestions.length === 0 ? (
            <button type="button" role="menuitem" disabled>
              No spelling suggestions
            </button>
          ) : (
            miss.suggestions.map((suggestion) => (
              <button
                key={suggestion}
                type="button"
                role="menuitem"
                className="spelling-suggestion"
                onClick={run(() => editor.chain().insertContentAt({ from: miss.from, to: miss.to }, suggestion).run())}
              >
                {suggestion}
              </button>
            ))
          )}
          <button type="button" role="menuitem" onClick={run(() => void spelling.add(miss.word))}>
            Add “{miss.word}” to dictionary
          </button>
          <hr />
        </>
      )}
      {empty ? (
        <>
          <button type="button" role="menuitem" autoFocus onClick={run(() => void pasteHere())}>
            <Mark of="paste" className="menu-mark" />
            Paste <kbd>Ctrl+V</kbd>
          </button>
          <button type="button" role="menuitem" onClick={run(() => editor.commands.selectAll())}>
            <Mark of="selectAll" className="menu-mark" />
            Select all <kbd>Ctrl+A</kbd>
          </button>
        </>
      ) : (
        <>
          <button type="button" role="menuitem" onClick={run(() => document.execCommand('cut'))}>
            Cut <kbd>Ctrl+X</kbd>
          </button>
          <button type="button" role="menuitem" onClick={run(() => document.execCommand('copy'))}>
            Copy <kbd>Ctrl+C</kbd>
          </button>
          <button type="button" role="menuitem" onClick={run(() => void pasteHere())}>
            Paste <kbd>Ctrl+V</kbd>
          </button>
          <hr />
        </>
      )}
      {!empty && FORMATS.filter((format) => format.extra !== true).map((format, i) =>
        format.mark === 'highlight' ? (
          <Branch key={format.mark} label="Highlight" className="sub-menu highlight-swatches" open={colourOpen} setOpen={setColourOpen}>
            <HighlightSwatches editor={editor} role="menuitemradio" onPick={(colour) => run(() => highlightIn(editor, colour))()} />
          </Branch>
        ) : (
          formatItem(format, i)
        ),
      )}
      {!empty && (
        <Branch label="More styles" open={moreOpen} setOpen={setMoreOpen}>
          {FORMATS.filter((format) => format.extra === true).map(formatItem)}
          <button type="button" role="menuitem" onClick={run(() => editor.chain().focus().selectionToMath().run())}>
            Formula
          </button>
        </Branch>
      )}
      {(!empty || link !== null || kept !== null || section !== null) && <hr />}
      {chip !== null ? (
        <>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              onClose();
              const dom = editor.view.nodeDOM(chip.pos);
              if (dom instanceof HTMLElement) dom.querySelector('button')?.click();
            }}
          >
            Open link
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={run(() => {
              if (editor.state.doc.nodeAt(chip.pos)?.type.name === chip.kind) editor.commands.setNodeSelection(chip.pos);
              requestLinkBox(editor);
            })}
          >
            Edit link… <kbd>Ctrl+K</kbd>
          </button>
          {chip.kind === 'wrenmiLink' && (typeof chip.attrs['docId'] === 'string' || typeof chip.attrs['blobId'] === 'string') && (
            <button
              type="button"
              role="menuitem"
              onClick={run(() =>
                copyLink(
                  chip.attrs['kind'] === 'file' && typeof chip.attrs['blobId'] === 'string'
                    ? { kind: 'file', docId: chip.attrs['blobId'] as string, entry: chip.attrs['docId'] as string }
                    : {
                        kind: chip.attrs['kind'] === 'notebook' ? 'notebook' : 'entry',
                        docId: chip.attrs['docId'] as string,
                        anchor: typeof chip.attrs['anchor'] === 'string' ? (chip.attrs['anchor'] as string) : undefined,
                      },
                ),
              )}
            >
              Copy link
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            onClick={run(() => {
              const text = chipWordsShown(editor, chip);
              editor
                .chain()
                .focus()
                .insertContentAt({ from: chip.pos, to: chip.pos + 1 }, text === '' ? [] : [{ type: 'text', text }])
                .run();
            })}
          >
            Remove link
          </button>
        </>
      ) : link !== null ? (
        <>
          <button type="button" role="menuitem" onClick={run(() => openWeb(link.href))}>
            Open link
          </button>
          <button type="button" role="menuitem" onClick={run(() => requestLinkBox(editor))}>
            Edit link… <kbd>Ctrl+K</kbd>
          </button>
          <button type="button" role="menuitem" onClick={run(() => copyText(link.href))}>
            Copy address
          </button>
          <button type="button" role="menuitem" onClick={run(() => editor.chain().focus().extendMarkRange('link').unsetLink().run())}>
            Remove link
          </button>
        </>
      ) : (
        !empty && (
          <button type="button" role="menuitem" disabled={!words} onClick={run(() => requestLinkBox(editor))}>
            Link… <kbd>Ctrl+K</kbd>
          </button>
        )
      )}
      {kept !== null && world?.transport !== undefined && (
        <button
          type="button"
          role="menuitem"
          onClick={run(() => void readAgain(editor, kept, world.transport!))}
        >
          Read again
        </button>
      )}
      {section !== null && (
        <button
          type="button"
          role="menuitem"
          onClick={run(() => {
            const anchor = anchorHere(editor, section.index);
            if (anchor !== null) copyLink({ kind: 'entry', docId, anchor });
          })}
        >
          Copy link to this section
        </button>
      )}
      {inTable && (
        <>
          <hr />
          <Branch label="Table" mark={empty ? <Mark of="table" className="menu-mark" /> : undefined} open={tableOpen} setOpen={setTableOpen}>
            {TABLE_ACTIONS.map((group, g) => (
              <span key={group[0]!.name} style={{ display: 'contents' }}>
                {g > 0 && <hr />}
                {group.map((action, i) => {
                  const checked = action.align !== undefined ? columnAlign(editor.state) === action.align : null;
                  return (
                    <button
                      key={action.name}
                      type="button"
                      role={checked === null ? 'menuitem' : 'menuitemcheckbox'}
                      {...(checked === null ? {} : { 'aria-checked': checked })}
                      autoFocus={g === 0 && i === 0}
                      disabled={action.off?.(editor) === true}
                      onClick={run(() => action.run(editor))}
                    >
                      {action.name}
                    </button>
                  );
                })}
              </span>
            ))}
          </Branch>
        </>
      )}
      {attaching !== null && (
        <>
          <hr />
          <Branch label="Attach" mark={empty ? <Mark of="clip" className="menu-mark" /> : undefined} open={attachOpen} setOpen={setAttachOpen}>
            {attaching.kinds.map((kind, i) => (
              <button key={kind} type="button" role="menuitem" autoFocus={i === 0} onClick={run(() => attaching.attach(kind))}>
                <Mark of={kind} className="menu-mark" />
                {ATTACH_WORDS[kind]}
              </button>
            ))}
          </Branch>
        </>
      )}
    </div>,
    document.body,
  );
}

export function ReadingMenu({ editor, at, onClose }: Pick<SelectionMenuProps, 'editor'> & { at: MenuAt; onClose: () => void }) {
  const box = useRef<HTMLDivElement | null>(null);
  const placed = useInWindow(box, at, null);
  const { empty } = editor.state.selection;

  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (box.current?.contains(event.target as Node) === true) return;
      onClose();
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onClose();
        editor.commands.focus();
      }
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [onClose, editor]);

  const run = (act: () => void) => () => {
    onClose();
    editor.commands.focus();
    act();
  };

  return createPortal(
    <div
      ref={box}
      className="tree-menu editor-menu"
      role="menu"
      aria-label="Reading"
      style={placed === null ? { visibility: 'hidden', left: 0, top: 0 } : { left: `${String(placed.left)}px`, top: `${String(placed.top)}px` }}
    >
      <button type="button" role="menuitem" autoFocus disabled={empty} onClick={run(() => document.execCommand('copy'))}>
        Copy <kbd>Ctrl+C</kbd>
      </button>
      <button type="button" role="menuitem" onClick={run(() => editor.commands.selectAll())}>
        Select all <kbd>Ctrl+A</kbd>
      </button>
    </div>,
    document.body,
  );
}

function NoteGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 5h14a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1h-7l-4 3.5V16H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1z" />
      <path d="M8 9.5h8M8 12.5h5" />
    </svg>
  );
}
