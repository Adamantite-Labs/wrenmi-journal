import { createContext, useContext, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import * as Y from 'yjs';
import { Node } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';

import type { ImportSourceApp } from '@wrenmi/api-contract';

import { NotebookIcon } from './marks.js';
import { FileKindIcon, fileKindOf } from './file-kinds.js';
import { copyText } from './copy.js';
import { T } from './terms.js';
import type { Transport } from './transport.js';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    wrenmiLink: {
      insertWrenmiLink: (target: LinkTarget) => ReturnType;
    };
  }
}

export type LinkKind = 'entry' | 'notebook' | 'file';

export interface LinkTarget {
  readonly kind: LinkKind;
  readonly docId: string;
  readonly anchor?: string | undefined;
  readonly entry?: string | undefined;
}

export type Resolved =
  | { readonly state: 'pending' }
  | {
      readonly state: 'live';
      readonly title: string;
      readonly notebookId: string | null;
      readonly path: readonly string[];
      readonly mediaType?: string;
    }
  | { readonly state: 'trashed'; readonly title: string; readonly path: readonly string[] }
  | { readonly state: 'missing' }
  | { readonly state: 'unknown' };

const PATTERN = /^wrenmi:(entry|notebook)\/([0-9a-f]{32})(?:#([0-9a-f]{12}))?$/u;
const FILE_PATTERN = /^wrenmi:file\/([0-9a-f]{32})(?:#([0-9a-f]{32}))?$/u;

export function linkText(target: LinkTarget): string {
  if (target.kind === 'file') return `wrenmi:file/${target.docId}${target.entry === undefined ? '' : `#${target.entry}`}`;
  const section = target.kind === 'entry' && target.anchor !== undefined ? `#${target.anchor}` : '';
  return `wrenmi:${target.kind}/${target.docId}${section}`;
}

export function parseLink(text: string): LinkTarget | null {
  const file = FILE_PATTERN.exec(text.trim());
  if (file !== null) return { kind: 'file', docId: file[1] as string, ...(file[2] === undefined ? {} : { entry: file[2] }) };
  const match = PATTERN.exec(text.trim());
  if (match === null) return null;
  const kind = match[1] as LinkKind;
  if (kind === 'notebook' && match[3] !== undefined) return null;
  return { kind, docId: match[2] as string, ...(match[3] === undefined ? {} : { anchor: match[3] }) };
}

function targetOf(attrs: Record<string, unknown>): LinkTarget | null {
  const { kind, docId, anchor } = attrs;
  if (kind === 'file') {
    const blobId = attrs['blobId'];
    if (typeof blobId !== 'string') return null;
    return parseLink(`wrenmi:file/${blobId}${typeof docId === 'string' ? `#${docId}` : ''}`) ?? parseLink(`wrenmi:file/${blobId}`);
  }
  if (typeof kind !== 'string' || typeof docId !== 'string') return null;
  const section = typeof anchor === 'string' && /^[0-9a-f]{12}$/u.test(anchor) ? `#${anchor}` : '';
  return parseLink(`wrenmi:${kind}/${docId}${section}`) ?? parseLink(`wrenmi:${kind}/${docId}`);
}

export function linkIdsIn(body: Y.XmlFragment): Set<string> {
  const ids = new Set<string>();
  const walk = (node: Y.XmlFragment | Y.XmlElement): void => {
    for (const child of node.toArray()) {
      if (!(child instanceof Y.XmlElement)) continue;
      if (child.nodeName === 'wrenmiLink') {
        const docId = child.getAttribute('docId');
        if (typeof docId === 'string') ids.add(docId);
        continue;
      }
      walk(child);
    }
  };
  walk(body);
  return ids;
}

export function copyLink(target: LinkTarget): boolean {
  return copyText(linkText(target));
}

export const FILE_LINK_COPIED_EVENT = 'wrenmi:file-link-copied';

export function copyFileLink(blobId: string, entry: string | null | undefined): boolean {
  const copied = copyLink({ kind: 'file', docId: blobId, ...(typeof entry === 'string' && entry !== '' ? { entry } : {}) });
  window.dispatchEvent(new CustomEvent<boolean>(FILE_LINK_COPIED_EVENT, { detail: copied }));
  return copied;
}

export interface LinkWorld {
  readonly resolve: (target: LinkTarget) => Resolved | Promise<Resolved>;
  readonly follow: (target: LinkTarget) => void;
  readonly addressOf?: (target: LinkTarget) => Waiting | null;
  readonly importFrom?: (app: ImportSourceApp) => void;
  readonly current?: string | null;
  readonly bodyOf?: (docId: string) => Promise<Uint8Array | null>;
  readonly transport?: Transport;
  readonly sectionOf?: (docId: string, anchor: string) => Promise<string | null>;
  readonly sections?: (docId: string, stamp: boolean) => Promise<readonly { anchor: string | null; level: number; text: string }[]>;
  readonly candidates?: () => Promise<readonly LinkCandidate[]>;
  readonly create?: (title: string, notebookId?: string) => Promise<LinkTarget | null>;
}

export interface LinkCandidate extends LinkTarget {
  readonly kind: 'entry' | 'notebook';
  readonly title: string;
  readonly path: readonly string[];
  readonly trail: readonly string[];
}

export interface Waiting {
  readonly address: string;
  readonly source: string;
  readonly app: ImportSourceApp | null;
}

export const LinkContext = createContext<LinkWorld | null>(null);

export function useSection(world: LinkWorld | null, target: LinkTarget | null): string | null | undefined {
  const [words, setWords] = useState<string | null | undefined>(undefined);
  const anchor = target?.anchor;
  useEffect(() => {
    setWords(undefined);
    if (world?.sectionOf === undefined || target === null || anchor === undefined) return;
    let current = true;
    void world.sectionOf(target.docId, anchor).then(
      (found) => {
        if (current) setWords(found);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [world, target?.docId, anchor]);
  return words;
}

export function withSection(
  words: { label: string; hint: string },
  section: string | null | undefined,
): { label: string; hint: string } {
  if (section === undefined) return words;
  if (section === null) return { label: words.label, hint: `${words.hint} — that section is no longer there; opens at the top` };
  const named = section === '' ? 'Untitled section' : section;
  return { label: `${words.label} › ${named}`, hint: `${words.hint} › ${named}` };
}

export function useResolved(world: LinkWorld | null, target: LinkTarget | null): Resolved {
  const [resolved, setResolved] = useState<Resolved>({ state: 'pending' });
  useEffect(() => {
    if (world === null || target === null) return;
    let current = true;
    void Promise.resolve(world.resolve(target)).then(
      (answer) => {
        if (current) setResolved(answer);
      },
      () => {
        if (current) setResolved({ state: 'unknown' });
      },
    );
    return () => {
      current = false;
    };
  }, [world, target?.kind, target?.docId]);
  return target === null ? { state: 'missing' } : resolved;
}

const named = (title: string): string => (title === '' ? 'Untitled' : title);

export function pathLine(path: readonly string[], title: string): string {
  return [...path.map(named), named(title)].join(' / ');
}

export function chipWords(kind: LinkKind, resolved: Resolved, waiting: Waiting | null = null): { label: string; hint: string } {
  const noun = kind === 'notebook' ? 'notebook' : kind;
  if (resolved.state === 'missing' && waiting !== null) {
    return {
      label: `${waiting.source} ${kind === 'entry' ? 'entry' : T.journal} not imported yet`,
      hint: `${waiting.address} — right-click to import it or copy the address`,
    };
  }
  switch (resolved.state) {
    case 'live':
      return { label: named(resolved.title), hint: pathLine(resolved.path, resolved.title) };
    case 'trashed':
      return {
        label: `${named(resolved.title)} (in the trash)`,
        hint: `In the trash: ${pathLine(resolved.path, resolved.title)}`,
      };
    case 'missing':
      return {
        label: `Missing ${noun}`,
        hint: `This ${noun} was deleted, or the link came from a different ${T.journal}`,
      };
    case 'unknown':
      return { label: `Linked ${noun}`, hint: `This ${noun} could not be looked up just now` };
    case 'pending':
    default:
      return { label: '…', hint: '' };
  }
}

function LinkChip({ node, editor, getPos }: ReactNodeViewProps) {
  const world = useContext(LinkContext);
  const target = targetOf(node.attrs);
  const resolved = useResolved(world, target);
  const section = useSection(world, resolved.state === 'live' || resolved.state === 'trashed' ? target : null);
  const kind: LinkKind = target?.kind ?? 'entry';
  const waiting = resolved.state === 'missing' && target !== null ? (world?.addressOf?.(target) ?? null) : null;
  const words = withSection(chipWords(kind, resolved, waiting), section);
  const own = typeof node.attrs.label === 'string' && node.attrs.label !== '' ? node.attrs.label : null;
  const label = own !== null && (resolved.state === 'live' || resolved.state === 'trashed') ? own : words.label;
  const { hint } = words;
  const [menu, setMenu] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const menuBox = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (menu === null) return;
    const away = (event: PointerEvent) => {
      if (menuBox.current?.contains(event.target as globalThis.Node) === true) return;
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
  useLayoutEffect(() => {
    const box = menuBox.current;
    if (menu === null || box === null) return;
    const rect = box.getBoundingClientRect();
    const margin = 8;
    const y = rect.bottom > window.innerHeight - margin ? Math.max(margin, menu.y - rect.height) : menu.y;
    const x = rect.right > window.innerWidth - margin ? Math.max(margin, window.innerWidth - margin - rect.width) : menu.x;
    if (x !== menu.x || y !== menu.y) setMenu({ x, y });
  }, [menu]);
  const openMenu = (event: React.MouseEvent<HTMLElement>): void => {
    event.preventDefault();
    const box = event.currentTarget.getBoundingClientRect();
    const keyed = event.clientX === 0 && event.clientY === 0;
    setMenu({ x: keyed ? box.left : event.clientX, y: keyed ? box.bottom : event.clientY });
  };
  const followable = resolved.state === 'live' || resolved.state === 'trashed';
  const hintId = useId();

  return (
    <NodeViewWrapper
      as="span"
      className={`entry-link ${waiting === null ? resolved.state : 'awaiting'}`}
      data-kind={kind}
      onContextMenu={waiting === null ? undefined : openMenu}
    >
      <button
        type="button"
        contentEditable={false}
        aria-label={`${label}, link to ${kind === 'entry' ? 'an entry' : kind === 'file' ? 'a file' : 'a notebook'}`}
        aria-describedby={hint === '' ? undefined : hintId}
        aria-disabled={followable || waiting !== null ? undefined : true}
        aria-haspopup={waiting === null ? undefined : 'menu'}
        onClick={(event) => {
          event.preventDefault();
          if (waiting !== null) openMenu(event);
          else if (followable && target !== null) world?.follow(target);
        }}
      >
        {kind === 'file' ? (
          <FileKindIcon icon={fileKindOf(resolved.state === 'live' ? (resolved.mediaType ?? '') : '', label).icon} size={14} />
        ) : kind === 'entry' ? null : (
          <NotebookIcon />
        )}
        <span className="entry-link-label">{label}</span>
      </button>
      {hint !== '' && menu === null && (
        <span className="entry-link-hint" id={hintId} role="tooltip" contentEditable={false}>
          {hint}
        </span>
      )}
      {menu !== null &&
        waiting !== null &&
        createPortal(
          <div
            ref={menuBox}
            className="tree-menu link-menu"
            role="menu"
            aria-label="Link not imported yet"
            style={{ left: `${String(menu.x)}px`, top: `${String(menu.y)}px` }}
          >
            <span className="menu-said">{waiting.address}</span>
            {waiting.app !== null && world?.importFrom !== undefined && (
              <button
                type="button"
                role="menuitem"
                autoFocus
                onClick={() => {
                  setMenu(null);
                  if (waiting.app !== null) world.importFrom?.(waiting.app);
                }}
              >
                Import from {waiting.source}…
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                copyText(waiting.address);
                setMenu(null);
              }}
            >
              Copy {waiting.source} address
            </button>
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                setMenu(null);
                const at = typeof getPos === 'function' ? getPos() : undefined;
                if (typeof at !== 'number') return;
                editor
                  .chain()
                  .focus()
                  .insertContentAt(
                    { from: at, to: at + node.nodeSize },
                    { type: 'text', text: waiting.address, marks: [{ type: 'link', attrs: { href: waiting.address } }] },
                  )
                  .run();
              }}
            >
              Keep as {waiting.source} address
            </button>
          </div>,
          document.body,
        )}
    </NodeViewWrapper>
  );
}

export const WrenmiLink = Node.create({
  name: 'wrenmiLink',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      kind: {
        default: null,
        parseHTML: (element) => {
          const kind = element.getAttribute('data-wrenmi-link');
          return kind === 'entry' || kind === 'notebook' || kind === 'file' ? kind : null;
        },
      },
      docId: {
        default: null,
        parseHTML: (element) => {
          const docId = element.getAttribute('data-doc-id') ?? '';
          return /^[0-9a-f]{32}$/u.test(docId) ? docId : null;
        },
      },
      blobId: {
        default: null,
        parseHTML: (element) => {
          const blobId = element.getAttribute('data-blob-id') ?? '';
          return /^[0-9a-f]{32}$/u.test(blobId) ? blobId : null;
        },
      },
      label: {
        default: null,
        parseHTML: (element) => element.getAttribute('data-label'),
      },
      anchor: {
        default: null,
        parseHTML: (element) => {
          const anchor = element.getAttribute('data-anchor') ?? '';
          return /^[0-9a-f]{12}$/u.test(anchor) ? anchor : null;
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-wrenmi-link]' }];
  },

  renderHTML({ node }) {
    return [
      'span',
      {
        'data-wrenmi-link': node.attrs.kind as string,
        ...(typeof node.attrs.docId === 'string' ? { 'data-doc-id': node.attrs.docId } : {}),
        ...(typeof node.attrs.blobId === 'string' ? { 'data-blob-id': node.attrs.blobId } : {}),
        ...(typeof node.attrs.label === 'string' ? { 'data-label': node.attrs.label } : {}),
        ...(typeof node.attrs.anchor === 'string' ? { 'data-anchor': node.attrs.anchor } : {}),
      },
    ];
  },

  renderText({ node }) {
    const target = targetOf(node.attrs);
    return target === null ? '' : linkText(target);
  },

  addNodeView() {
    return ReactNodeViewRenderer(LinkChip);
  },

  addCommands() {
    return {
      insertWrenmiLink:
        (target: LinkTarget) =>
        ({ commands }) =>
          commands.insertContent({
            type: this.name,
            attrs:
              target.kind === 'file'
                ? { kind: 'file', blobId: target.docId, docId: target.entry ?? null }
                : { kind: target.kind, docId: target.docId, anchor: target.anchor ?? null },
          }),
    };
  },
});

export interface Reveal {
  readonly docId: string;
  readonly nonce: number;
}

export const REVEAL_MS = 1_800;

export function useRevealFlash(reveal: Reveal | null): void {
  useEffect(() => {
    if (reveal === null) return;
    let frame = 0;
    let tries = 0;
    let clear: ReturnType<typeof setTimeout> | undefined;
    let row: Element | null = null;
    const look = (): void => {
      row = document.querySelector(`[data-reveal-id="${reveal.docId}"]`);
      if (row === null) {
        if (++tries < 120) frame = requestAnimationFrame(look);
        return;
      }
      row.scrollIntoView?.({ block: 'nearest' });
      row.classList.remove('revealed');
      void (row as HTMLElement).offsetWidth;
      row.classList.add('revealed');
      clear = setTimeout(() => row?.classList.remove('revealed'), REVEAL_MS);
    };
    look();
    return () => {
      cancelAnimationFrame(frame);
      if (clear !== undefined) clearTimeout(clear);
      row?.classList.remove('revealed');
    };
  }, [reveal]);
}
