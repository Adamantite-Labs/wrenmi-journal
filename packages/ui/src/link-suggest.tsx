import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Extension, InputRule, type Editor } from '@tiptap/core';
import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';

import { LinkContext, pathLine, type LinkCandidate, type LinkWorld } from './entry-link.js';
import { EntryIcon, NotebookIcon } from './marks.js';
import { anchorHere, sectionsIn } from './sections.js';

export const MAX_SUGGESTIONS = 8;

const fold = (text: string): string => text.normalize('NFC').toLocaleLowerCase();

export function nearness(candidate: LinkCandidate, here: readonly string[]): number {
  let shared = 0;
  while (shared < here.length && candidate.trail[shared] === here[shared]) shared += 1;
  return shared;
}

export function suggestionsFor(
  candidates: readonly LinkCandidate[],
  query: string,
  limit = MAX_SUGGESTIONS,
  here: readonly string[] = [],
): LinkCandidate[] {
  const wanted = fold(query.trim());
  const rank = (candidate: LinkCandidate): number => {
    const title = fold(candidate.title);
    if (wanted.includes('/')) {
      const whole = fold([...candidate.path, candidate.title].join('/'));
      return whole.endsWith(wanted) ? 1 : whole.includes(wanted) ? 3 : -1;
    }
    if (wanted === '') return 3;
    if (title === wanted) return 0;
    if (title.startsWith(wanted)) return 1;
    if (title.split(/[\s\-_/.,]+/u).some((word) => word.startsWith(wanted))) return 2;
    return title.includes(wanted) ? 3 : -1;
  };
  return candidates
    .map((candidate) => ({ candidate, at: rank(candidate), near: nearness(candidate, here) }))
    .filter(({ at }) => at >= 0)
    .sort(
      (a, b) =>
        Number(b.at === 0) - Number(a.at === 0) ||
        b.near - a.near ||
        a.at - b.at ||
        (a.candidate.kind === b.candidate.kind ? 0 : a.candidate.kind === 'entry' ? -1 : 1) ||
        a.candidate.path.length - b.candidate.path.length ||
        a.candidate.title.localeCompare(b.candidate.title) ||
        a.candidate.path.join('/').localeCompare(b.candidate.path.join('/')),
    )
    .slice(0, limit)
    .map(({ candidate }) => candidate);
}

export function named(candidates: readonly LinkCandidate[], name: string, here: readonly string[] = []): LinkCandidate[] {
  const wanted = fold(name.trim());
  return candidates
    .filter((candidate) => fold(candidate.title) === wanted)
    .sort(
      (a, b) =>
        nearness(b, here) - nearness(a, here) ||
        (a.kind === b.kind ? 0 : a.kind === 'entry' ? -1 : 1) ||
        a.path.length - b.path.length ||
        a.path.join('/').localeCompare(b.path.join('/')),
    );
}

export function nearestNamed(candidates: readonly LinkCandidate[], name: string, here: readonly string[]): LinkCandidate | null {
  const [first, second] = named(candidates, name, here);
  if (first === undefined) return null;
  if (second === undefined || nearness(first, here) > nearness(second, here)) return first;
  return null;
}

export function trailHere(candidates: readonly LinkCandidate[], docId: string | null | undefined): readonly string[] {
  return candidates.find((candidate) => candidate.kind === 'entry' && candidate.docId === docId)?.trail ?? [];
}

export interface OpenBrackets {
  readonly from: number;
  readonly to: number;
  readonly query: string;
  readonly label: string | null;
  readonly embed: boolean;
}

export function openBracketsIn(editor: Editor): OpenBrackets | null {
  const { selection } = editor.state;
  if (!selection.empty) return null;
  const { $from } = selection;
  if ($from.parent.type.spec.code === true || $from.marks().some((mark) => mark.type.name === 'code')) return null;
  const before = $from.parent.textBetween(0, $from.parentOffset, undefined, '￼');
  const match = /(!?)\[\[([^[\]\n￼]{0,200})$/u.exec(before);
  if (match === null) return null;
  const typed = match[2] as string;
  const bar = typed.indexOf('|');
  const label = bar === -1 ? null : typed.slice(bar + 1).trim();
  return {
    from: $from.pos - match[0].length,
    to: $from.pos,
    query: bar === -1 ? typed : typed.slice(0, bar),
    label: label === '' ? null : label,
    embed: match[1] === '!',
  };
}

interface SuggestControls {
  active: boolean;
  count: number;
  move: (by: number) => void;
  accept: () => boolean;
  dismiss: () => void;
}

declare module '@tiptap/core' {
  interface Storage {
    linkSuggest: { controls: SuggestControls | null; candidates: readonly LinkCandidate[]; here: readonly string[] };
  }
}

export function sectionQueryOf(open: OpenBrackets): { readonly name: string; readonly words: string } | null {
  if (open.embed) return null;
  const hash = open.query.indexOf('#');
  if (hash === -1) return null;
  return { name: open.query.slice(0, hash).trim(), words: open.query.slice(hash + 1) };
}

export interface SectionChoice {
  readonly index: number;
  readonly level: number;
  readonly text: string;
}

export function sectionsFor(sections: readonly SectionChoice[], words: string, limit = MAX_SUGGESTIONS): SectionChoice[] {
  const wanted = fold(words.trim());
  return sections.filter((section) => wanted === '' || fold(section.text).includes(wanted)).slice(0, limit);
}

export function insertChosen(editor: Editor, open: OpenBrackets, chosen: LinkCandidate, anchor: string | null = null): void {
  const after = editor.state.doc.textBetween(open.to, Math.min(open.to + 2, editor.state.selection.$from.end()), undefined, '￼');
  const to = after === ']]' ? open.to + 2 : open.to;
  const chain = editor.chain().focus().deleteRange({ from: open.from, to });
  if (open.embed && chosen.kind === 'entry') {
    chain.insertContent({ type: 'entryEmbed', attrs: { docId: chosen.docId } }).run();
    return;
  }
  const attrs = { kind: chosen.kind, docId: chosen.docId, label: open.label, anchor };
  chain.insertContent([{ type: 'wrenmiLink', attrs }, { type: 'text', text: ' ' }]).run();
}

export const LinkSuggest = Extension.create({
  name: 'linkSuggest',
  priority: 1000,

  addStorage() {
    return { controls: null as SuggestControls | null, candidates: [] as readonly LinkCandidate[], here: [] as readonly string[] };
  },

  addKeyboardShortcuts() {
    const controls = (): SuggestControls | null => {
      const held = this.storage.controls;
      return held !== null && held.active ? held : null;
    };
    return {
      ArrowDown: () => {
        const c = controls();
        if (c === null || c.count === 0) return false;
        c.move(1);
        return true;
      },
      ArrowUp: () => {
        const c = controls();
        if (c === null || c.count === 0) return false;
        c.move(-1);
        return true;
      },
      Tab: () => controls()?.accept() ?? false,
      Enter: () => controls()?.accept() ?? false,
      Escape: () => {
        const c = controls();
        if (c === null) return false;
        c.dismiss();
        return true;
      },
    };
  },

  addInputRules() {
    const storage = this.storage;
    return [
      new InputRule({
        find: /(!?)\[\[([^[\]|#\n]+)(?:\|([^[\]\n]+))?\]\]$/u,
        handler: ({ state, range, match, chain }) => {
          const embed = match[1] === '!';
          const name = (match[2] ?? '').trim();
          const label = match[3]?.trim() || null;
          const only = nearestNamed(storage.candidates, name, storage.here);
          if (only !== null && embed && only.kind === 'entry') {
            chain().deleteRange(range).insertContent({ type: 'entryEmbed', attrs: { docId: only.docId } }).run();
            return;
          }
          const start = embed ? range.from + 1 : range.from;
          if (only !== null) {
            chain().deleteRange({ from: start, to: range.to }).insertContent({ type: 'wrenmiLink', attrs: { kind: only.kind, docId: only.docId, label } }).run();
            return;
          }
          const wiki = state.schema.nodes['wikiLink'];
          if (wiki === undefined) return null;
          chain().deleteRange({ from: start, to: range.to }).insertContent({ type: 'wikiLink', attrs: { target: name, heading: null, label } }).run();
          return;
        },
      }),
    ];
  },
});

export function LinkSuggestions({ editor }: { editor: Editor | null }) {
  const world = useContext(LinkContext);
  const [open, setOpen] = useState<OpenBrackets | null>(null);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [candidates, setCandidates] = useState<readonly LinkCandidate[]>([]);
  const [here, setHere] = useState<readonly string[]>([]);
  const [index, setIndex] = useState(-1);
  const listId = useId();

  useEffect(() => {
    if (editor === null) return;
    const look = (): void => setOpen(openBracketsIn(editor));
    editor.on('transaction', look);
    return () => {
      editor.off('transaction', look);
    };
  }, [editor]);

  const active = open !== null && open.from !== dismissed;
  useEffect(() => {
    if (!active || world?.candidates === undefined) return;
    let current = true;
    void world.candidates().then(
      (all) => {
        if (!current) return;
        setHere(trailHere(all, world.current));
        setCandidates(all.filter((candidate) => candidate.docId !== world.current));
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [active, world]);

  useEffect(() => {
    if (editor === null) return;
    editor.storage.linkSuggest.candidates = candidates;
    editor.storage.linkSuggest.here = here;
  }, [editor, candidates, here]);
  useEffect(() => {
    if (editor === null || world?.candidates === undefined) return;
    void world.candidates().then((all) => {
      editor.storage.linkSuggest.candidates = all;
      editor.storage.linkSuggest.here = trailHere(all, world.current);
    }, () => undefined);
  }, [editor, world]);

  const sectionQuery = active && open !== null ? sectionQueryOf(open) : null;
  const sectionEntry = useMemo((): LinkCandidate | null => {
    if (sectionQuery === null) return null;
    if (sectionQuery.name === '') {
      return world?.current == null ? null : { kind: 'entry', docId: world.current, title: '', path: [], trail: here };
    }
    const found = nearestNamed(candidates, sectionQuery.name, here);
    return found?.kind === 'entry' ? found : null;
  }, [sectionQuery?.name, candidates, here, world]);
  const [sections, setSections] = useState<readonly SectionChoice[]>([]);
  const sectionTarget = sectionEntry?.docId ?? null;
  useEffect(() => {
    setSections([]);
    if (sectionTarget === null || editor === null) return;
    if (sectionTarget === world?.current) {
      setSections(sectionsIn(editor.state.doc).map((section, index) => ({ index, level: section.level, text: section.text })));
      return;
    }
    if (world?.sections === undefined) return;
    let current = true;
    void world.sections(sectionTarget, false).then(
      (all) => {
        if (current) setSections(all.map((section, index) => ({ index, level: section.level, text: section.text })));
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [sectionTarget, editor, world]);

  const shown = useMemo(() => {
    if (!active || open === null || sectionQuery !== null) return [];
    const matches = suggestionsFor(candidates, open.query, MAX_SUGGESTIONS, here);
    return open.embed ? matches.filter((candidate) => candidate.kind === 'entry') : matches;
  }, [active, open, candidates, here, sectionQuery]);
  const shownSections = useMemo(
    () => (sectionQuery === null ? [] : sectionsFor(sections, sectionQuery.words)),
    [sections, sectionQuery?.words],
  );
  useEffect(() => setIndex(-1), [open?.query, open?.from]);
  useEffect(() => {
    if (open === null) setDismissed(null);
  }, [open]);

  const choose = (candidate: LinkCandidate): void => {
    if (editor === null || open === null) return;
    insertChosen(editor, open, candidate);
    setOpen(null);
  };
  const chooseSection = (choice: SectionChoice): void => {
    const entry = sectionEntry;
    if (editor === null || entry === null) return;
    const place = (anchor: string | null): void => {
      const now = openBracketsIn(editor);
      if (now === null || editor.isDestroyed) return;
      insertChosen(editor, now, entry, anchor);
      setOpen(null);
    };
    if (entry.docId === world?.current) {
      place(anchorHere(editor, choice.index));
      return;
    }
    void world?.sections?.(entry.docId, true).then(
      (all) => place(all[choice.index]?.anchor ?? null),
      () => place(null),
    );
  };
  const rows = sectionQuery === null ? shown.length : shownSections.length;
  const choiceRef = useRef({ shown, index, choose, open, dismissed, shownSections, chooseSection, rows });
  choiceRef.current = { shown, index, choose, open, dismissed, shownSections, chooseSection, rows };

  useEffect(() => {
    if (editor === null) return;
    editor.storage.linkSuggest.controls = {
      get active() {
        const { open: at, dismissed: away } = choiceRef.current;
        return at !== null && at.from !== away;
      },
      get count() {
        return choiceRef.current.rows;
      },
      move: (by) =>
        setIndex((was) => {
          const count = choiceRef.current.rows;
          return count === 0 ? -1 : (was + by + count) % count;
        }),
      accept: () => {
        const { shown: list, index: at, choose: pick, shownSections: parts, chooseSection: pickSection, rows: count } = choiceRef.current;
        const i = at < 0 ? 0 : at;
        if (count === parts.length && parts.length > 0 && list.length === 0) {
          const part = parts[i];
          if (part === undefined) return false;
          pickSection(part);
          return true;
        }
        const row = list[i];
        if (row === undefined) return false;
        pick(row);
        return true;
      },
      dismiss: () => setDismissed(choiceRef.current.open?.from ?? null),
    };
    return () => {
      editor.storage.linkSuggest.controls = null;
    };
  }, [editor]);

  if (editor === null || !active || open === null) return null;
  let at: { left: number; bottom: number };
  const sectionList = sectionQuery !== null;
  try {
    at = editor.view.coordsAtPos(open.from);
  } catch {
    return null;
  }
  return createPortal(
    <div
      className="link-suggestions"
      role="listbox"
      id={listId}
      aria-label={sectionList ? 'Sections to link to' : open.embed ? 'Entries to embed' : 'Entries and notebooks to link to'}
      style={{ left: `${String(Math.max(8, at.left))}px`, top: `${String(at.bottom + 4)}px` }}
      onMouseDown={(event) => event.preventDefault()}
    >
      {sectionList ? (
        shownSections.length === 0 ? (
          <p className="link-suggestions-none">
            {sectionEntry === null
              ? `No entry called “${sectionQuery.name}” to link into.`
              : sections.length === 0
                ? 'That entry has no headings. A heading is a section a link can go to.'
                : `No section with “${sectionQuery.words.trim()}” in it.`}
          </p>
        ) : (
          shownSections.map((section, i) => (
            <button
              type="button"
              role="option"
              key={section.index}
              aria-selected={i === index}
              className={`section level-${String(Math.min(section.level, 4))}${i === index ? ' on' : ''}`}
              onMouseEnter={() => setIndex(i)}
              onClick={() => chooseSection(section)}
            >
              <span className="link-suggestions-mark" aria-hidden="true">
                #
              </span>
              <span className="link-suggestions-title">{section.text === '' ? 'Untitled section' : section.text}</span>
              {sectionEntry !== null && sectionEntry.title !== '' && (
                <span className="link-suggestions-path">{sectionEntry.title}</span>
              )}
              <span className="sr-only">, section</span>
            </button>
          ))
        )
      ) : shown.length === 0 ? (
        <p className="link-suggestions-none">
          {open.query.trim() === ''
            ? 'Type a title to look for.'
            : open.embed
              ? `No entry called “${open.query.trim()}”.`
              : `Nothing called “${open.query.trim()}” yet. Type ]] to link to it anyway; Ctrl+click the link to write it.`}
        </p>
      ) : (
        shown.map((candidate, i) => (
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
            <span className="sr-only">{candidate.kind === 'entry' ? ', entry' : ', notebook'}</span>
          </button>
        ))
      )}
    </div>,
    document.body,
  );
}

function useNamed(world: LinkWorld | null, name: string): LinkCandidate[] | null {
  const [found, setFound] = useState<LinkCandidate[] | null>(null);
  useEffect(() => {
    if (world?.candidates === undefined) return;
    let current = true;
    void world.candidates().then(
      (all) => {
        if (current) setFound(named(all, name, trailHere(all, world.current)));
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [world, name]);
  return found;
}

export function WikiChip({ node, editor, getPos }: ReactNodeViewProps) {
  const world = useContext(LinkContext);
  const name = String(node.attrs.target ?? '');
  const label = typeof node.attrs.label === 'string' ? node.attrs.label : name;
  const found = useNamed(world, name);
  const target = found?.[0] ?? null;
  const [making, setMaking] = useState(false);
  const hintId = useId();
  const hint =
    target !== null
      ? pathLine(target.path, target.title)
      : found === null
        ? ''
        : `Not written yet — Ctrl+click to write “${name}” beside this entry`;

  const make = async (): Promise<void> => {
    if (world?.create === undefined || making) return;
    setMaking(true);
    const made = await world.create(name);
    setMaking(false);
    if (made === null) return;
    const at = typeof getPos === 'function' ? getPos() : undefined;
    if (typeof at === 'number') {
      const words = typeof node.attrs.label === 'string' ? node.attrs.label : null;
      editor.chain().insertContentAt({ from: at, to: at + node.nodeSize }, { type: 'wrenmiLink', attrs: { ...made, label: words } }).run();
    }
    world.follow(made);
  };

  const followNamed = async (to: LinkCandidate): Promise<void> => {
    const heading = typeof node.attrs.heading === 'string' ? node.attrs.heading.trim().toLocaleLowerCase() : '';
    if (heading === '' || to.kind !== 'entry' || world?.sections === undefined) {
      world?.follow(to);
      return;
    }
    const found = await world.sections(to.docId, false).catch(() => []);
    const anchor = found.find((section) => section.text.toLocaleLowerCase() === heading)?.anchor ?? undefined;
    world.follow({ kind: to.kind, docId: to.docId, anchor: anchor ?? undefined });
  };

  return (
    <NodeViewWrapper as="span" className={`entry-link wiki ${target !== null ? 'live' : 'unwritten'}`} data-kind={target?.kind ?? 'entry'}>
      <button
        type="button"
        contentEditable={false}
        aria-label={target !== null ? `${label}, link to ${target.kind === 'entry' ? 'an entry' : 'a notebook'}` : `${label}, not written yet`}
        aria-describedby={hint === '' ? undefined : hintId}
        aria-busy={making || undefined}
        onClick={(event) => {
          event.preventDefault();
          if (target !== null) void followNamed(target);
          else if (event.ctrlKey || event.metaKey) void make();
        }}
      >
        {target?.kind === 'notebook' ? <NotebookIcon /> : <EntryIcon />}
        <span className="entry-link-label">{label}</span>
      </button>
      {hint !== '' && (
        <span className="entry-link-hint" id={hintId} role="tooltip" contentEditable={false}>
          {hint}
        </span>
      )}
    </NodeViewWrapper>
  );
}
