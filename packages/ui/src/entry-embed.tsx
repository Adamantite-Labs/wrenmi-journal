import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Node } from '@tiptap/core';
import { EditorContent, NodeViewWrapper, ReactNodeViewRenderer, useEditor, type ReactNodeViewProps } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Collaboration from '@tiptap/extension-collaboration';
import * as Y from 'yjs';

import { AttachmentImage } from './AttachmentImage.js';
import { DIALECT_EXTENSIONS } from './dialect-nodes.js';
import { WrenmiLink, LinkContext, chipWords, useResolved, type LinkTarget } from './entry-link.js';
import { EntryIcon } from './marks.js';
import { T } from './terms.js';
import type { Transport } from './transport.js';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    entryEmbed: {
      insertEntryEmbed: (docId: string) => ReturnType;
    };
  }
}

const EmbedDepth = createContext(0);

export function ReadOnlyBody({ state, transport, title }: { state: Uint8Array; transport: Transport | undefined; title: string }) {
  const doc = useMemo(() => {
    const made = new Y.Doc();
    if (state.length > 0) Y.applyUpdate(made, state);
    return made;
  }, [state]);
  const editor = useEditor(
    {
      editable: false,
      injectCSS: false,
      extensions: [
        StarterKit.configure({ undoRedo: false }),
        ...DIALECT_EXTENSIONS,
        Collaboration.configure({ document: doc, field: 'body' }),
        AttachmentImage.configure(transport === undefined ? {} : { transport }),
        WrenmiLink,
        EntryEmbed,
      ],
      editorProps: {
        attributes: { class: 'prose', role: 'textbox', 'aria-multiline': 'true', 'aria-readonly': 'true', 'aria-label': `Text of ${title}` },
      },
    },
    [doc],
  );
  return <EditorContent editor={editor} className="entry-embed-body" />;
}

function EmbedView({ node }: ReactNodeViewProps) {
  const world = useContext(LinkContext);
  const depth = useContext(EmbedDepth);
  const docId = typeof node.attrs.docId === 'string' && /^[0-9a-f]{32}$/u.test(node.attrs.docId) ? node.attrs.docId : null;
  const target = useMemo<LinkTarget | null>(() => (docId === null ? null : { kind: 'entry', docId }), [docId]);
  const resolved = useResolved(world, target);
  const { label } = chipWords('entry', resolved);
  const asLink = depth > 0 || (docId !== null && world?.current === docId);
  const [body, setBody] = useState<Uint8Array | null | 'pending'>('pending');
  useEffect(() => {
    if (asLink || docId === null || resolved.state !== 'live' || world?.bodyOf === undefined) return;
    let current = true;
    void world.bodyOf(docId).then(
      (state) => {
        if (current) setBody(state);
      },
      () => {
        if (current) setBody(null);
      },
    );
    return () => {
      current = false;
    };
  }, [world, docId, asLink, resolved.state]);

  const follow = (): void => {
    if (target !== null && (resolved.state === 'live' || resolved.state === 'trashed')) world?.follow(target);
  };
  const followable = resolved.state === 'live' || resolved.state === 'trashed';
  const title = resolved.state === 'live' || resolved.state === 'trashed' ? label : 'Embedded entry';

  return (
    <NodeViewWrapper
      as="div"
      className={`entry-embed ${resolved.state}${asLink ? ' as-link' : ''}`}
      contentEditable={false}
      role="group"
      aria-label={`Embedded entry: ${label}`}
      data-doc-id={docId ?? undefined}
    >
      <div className="entry-embed-head">
        <span className="entry-embed-mark" aria-hidden="true">
          <EntryIcon />
        </span>
        <span className="entry-embed-from">From</span>
        <button type="button" className="entry-embed-title" disabled={!followable} onClick={follow}>
          {title}
        </button>
        {resolved.state === 'live' && !asLink && (
          <button type="button" className="entry-embed-open" onClick={follow}>
            Open to edit
          </button>
        )}
      </div>
      {resolved.state === 'trashed' && <p className="entry-embed-said">This entry is in the trash, so its writing is not shown.</p>}
      {resolved.state === 'missing' && (
        <p className="entry-embed-said">The entry shown here was deleted, or the embed came from a different {T.journal}.</p>
      )}
      {resolved.state === 'live' && !asLink && body instanceof Uint8Array && (
        <EmbedDepth.Provider value={depth + 1}>
          <ReadOnlyBody state={body} transport={world?.transport} title={label} />
        </EmbedDepth.Provider>
      )}
      {resolved.state === 'live' && !asLink && body === null && (
        <p className="entry-embed-said">Its writing could not be read just now.</p>
      )}
    </NodeViewWrapper>
  );
}

export const EntryEmbed = Node.create({
  name: 'entryEmbed',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: true,

  addAttributes() {
    return {
      docId: {
        default: null,
        parseHTML: (element) => {
          const docId = element.getAttribute('data-entry-embed') ?? '';
          return /^[0-9a-f]{32}$/u.test(docId) ? docId : null;
        },
      },
    };
  },

  parseHTML() {
    return [{ tag: 'div[data-entry-embed]' }];
  },

  renderHTML({ node }) {
    return ['div', { 'data-entry-embed': node.attrs.docId as string }];
  },

  addNodeView() {
    return ReactNodeViewRenderer(EmbedView, { stopEvent: () => true });
  },

  addCommands() {
    return {
      insertEntryEmbed:
        (docId: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { docId } }),
    };
  },
});
