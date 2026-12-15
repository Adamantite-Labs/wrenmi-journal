import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { AttachmentAbout } from '@wrenmi/api-contract';

import { renameAttachment, useRenames } from './attachment-name.js';

import { downloadLabel, FileTile, fileKindOf } from './file-kinds.js';
import { mb } from './format.js';
import { FileDetailsDialog, NO_DETAILS, setFileDetails, siteOfSource, useDetailChanges } from './file-details.js';
import { LinkQuestion, openWebLink } from './LinkQuestion.js';
import { copyText } from './copy.js';
import { requestPreview, requestSave } from './save-files.js';
import { T } from './terms.js';
import { ApiCallError, attachmentSaver, call, pdfViewer, type Transport } from './transport.js';
import { LinkContext, copyFileLink } from './entry-link.js';
import { repointOpen } from './repoint-open.js';
import { EditBranch, closeBranchOnHover } from './attachment-menu.js';
import { ReplaceFlow } from './ReplaceFile.js';
import { isTextCandidate } from './text-preview.js';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    wrenmiFile: {
      insertFile: (blobId: string, name?: string) => ReturnType;
    };
  }
}

const GLOBE = (
  <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round">
    <circle cx="12" cy="12" r="9" />
    <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
  </svg>
);

export { tileLabel } from './file-kinds.js';

export function fileName(name: string | null): string {
  return name === null || name.trim() === '' ? 'Attachment' : name;
}

type About = { readonly state: 'loading' } | { readonly state: 'missing' } | ({ readonly state: 'ready' } & AttachmentAbout);

function useAbout(transport: Transport, blobId: string): About {
  const [about, setAbout] = useState<About>({ state: 'loading' });
  const via = useRef(transport);
  via.current = transport;
  useEffect(() => {
    let live = true;
    call<AttachmentAbout>(via.current, 'GET', `/attachments/${blobId}/about`)
      .then((got) => {
        if (live) setAbout({ state: 'ready', ...got });
      })
      .catch((error: unknown) => {
        if (live && error instanceof ApiCallError && error.status === 404) setAbout({ state: 'missing' });
      });
    return () => {
      live = false;
    };
  }, [blobId]);
  useRenames(blobId, (name) => setAbout((was) => (was.state === 'ready' ? { ...was, name } : was)));
  useDetailChanges(blobId, (details) => setAbout((was) => (was.state === 'ready' ? { ...was, details } : was)));
  return about;
}

export interface AttachmentFileOptions {
  readonly transport: Transport;
}

function FileView(props: ReactNodeViewProps) {
  const blobId = String(props.node.attrs.blobId ?? '');
  const links = useContext(LinkContext);
  const { transport } = props.extension.options as AttachmentFileOptions;
  const about = useAbout(transport, blobId);
  const name = fileName((about.state === 'ready' ? about.name : null) ?? ((props.node.attrs.name as string | null | undefined) ?? null));
  const [saying, setSaying] = useState<'about' | 'tags' | null>(null);
  const [replacing, setReplacing] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const details = about.state === 'ready' ? (about.details ?? NO_DETAILS) : NO_DETAILS;
  const web = details.source;
  const site = siteOfSource(details);
  const pdf = about.state === 'ready' && about.mediaType === 'application/pdf';
  const kind = fileKindOf(about.state === 'ready' ? about.mediaType : '', name);
  const canShowPdf = pdf && pdfViewer() !== undefined;
  const text = about.state === 'ready' && !pdf && isTextCandidate(about.mediaType, name) ? { mediaType: about.mediaType } : undefined;
  const canPreview = canShowPdf || text !== undefined;
  const canSave = about.state === 'ready' && attachmentSaver() !== undefined;
  const onReplaced = (now: string): void => repointOpen(props.editor, blobId, now);

  const [menu, setMenu] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (menu === null) setEditing(false);
  }, [menu]);
  const locked = !props.editor.isEditable;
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

  return (
    <NodeViewWrapper
      as="span"
      className={`file-card${props.selected ? ' selected' : ''}`}
      data-state={about.state}
      onContextMenu={(event: React.MouseEvent<HTMLSpanElement>) => {
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const keyed = event.clientX === 0 && event.clientY === 0;
        setMenu({ x: keyed ? box.left : event.clientX, y: keyed ? box.bottom : event.clientY });
      }}
    >
      <span className="file-card-body" contentEditable={false} data-file-control="" role="group" aria-label={`File: ${name}`}>
        <FileTile kind={kind.kind} name={name}>
          {web !== null && <span className="file-tile-web">{GLOBE}</span>}
        </FileTile>
        <span className="file-card-text">
          <span className="file-card-top">
            {canPreview ? (
              <button type="button" className="link file-card-name" title={`Preview ${name}`} onClick={() => requestPreview({ blobId, name, onReplaced, ...(text === undefined ? {} : { text }) })}>
                {name}
              </button>
            ) : (
              <span className="file-card-name" title={name}>
                {name}
              </span>
            )}
          </span>
          <span className="file-card-what">
            {site !== null && web !== null && (
              <>
                <button type="button" className="link file-site" title={web.address} onClick={() => setOpening(web.address)}>
                  {GLOBE}
                  {site}
                  <span aria-hidden="true"> ↗</span>
                </button>
                <span className="file-card-rule" aria-hidden="true">
                  |
                </span>
              </>
            )}
            {about.state === 'ready'
              ? `${kind.label} · ${mb(about.byteLength)}`
              : about.state === 'missing'
                ? `Missing from this ${T.journal}`
                : '…'}
          </span>
          {details.description !== null && <span className="file-description">{details.description}</span>}
          {details.tags.length > 0 && (
            <span className="file-tags" aria-label="Tags">
              {details.tags.map((tag) => (
                <span key={tag} className="tag-chip">
                  {tag}
                </span>
              ))}
            </span>
          )}
        </span>
        <span className="file-card-side">
          {web !== null && (
            <span className="file-from-web">
              {GLOBE}
              From web
            </span>
          )}
        <span className="file-card-actions">
          {canPreview && (
            <button type="button" className="file-action" aria-label={`Preview ${name}`} title="Preview" onClick={() => requestPreview({ blobId, name, onReplaced, ...(text === undefined ? {} : { text }) })}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </button>
          )}
          {canSave && (
            <button type="button" className="file-action" aria-label={`${downloadLabel(kind).replace('…', '')}: ${name}`} title={downloadLabel(kind)} onClick={() => requestSave({ files: [{ blobId, name }] })}>
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 4v11M7 10.5l5 5 5-5M5 19.5h14" />
              </svg>
            </button>
          )}
          <button
            type="button"
            className="file-action file-card-more"
            aria-label={`More for ${name}`}
            aria-haspopup="menu"
            title="More"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setMenu({ x: box.left, y: box.bottom + 4 });
            }}
          >
            <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="currentColor">
              <circle cx="5" cy="12" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="19" cy="12" r="1.8" />
            </svg>
          </button>
        </span>
        </span>
      </span>
      {menu !== null &&
        createPortal(
          <div
            ref={menuBox}
            className="tree-menu file-menu"
            role="menu"
            aria-label="File"
            style={{ left: `${String(menu.x)}px`, top: `${String(menu.y)}px` }}
            onMouseOver={closeBranchOnHover(setEditing)}
          >
            {canPreview && (
              <button
                type="button"
                role="menuitem"
                autoFocus
                onClick={() => {
                  setMenu(null);
                  requestPreview({ blobId, name, onReplaced, ...(text === undefined ? {} : { text }) });
                }}
              >
                Preview
              </button>
            )}
            <button
              type="button"
              role="menuitem"
              {...(canPreview ? {} : { autoFocus: true })}
              onClick={() => {
                setMenu(null);
                copyFileLink(blobId, links?.current);
              }}
            >
              Copy link
            </button>
            {canSave && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  requestSave({ files: [{ blobId, name }] });
                }}
              >
                {downloadLabel(kind)}
              </button>
            )}
            {web !== null && (
              <>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    setOpening(web.address);
                  }}
                >
                  Open web page…
                </button>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenu(null);
                    copyText(web.address);
                  }}
                >
                  Copy web address
                </button>
              </>
            )}
            <EditBranch
              open={editing}
              setOpen={setEditing}
              items={[
                about.state === 'ready' && {
                  label: 'Name and description…',
                  disabled: locked,
                  onSelect: () => {
                    setMenu(null);
                    setSaying('about');
                  },
                },
                about.state === 'ready' && {
                  label: 'Tags…',
                  disabled: locked,
                  onSelect: () => {
                    setMenu(null);
                    setSaying('tags');
                  },
                },
                about.state === 'ready' && {
                  label: 'Replace…',
                  disabled: locked,
                  apart: true,
                  onSelect: () => {
                    setMenu(null);
                    setReplacing(true);
                  },
                },
                canShowPdf && {
                  label: 'Choose pages…',
                  disabled: locked,
                  onSelect: () => {
                    setMenu(null);
                    requestPreview({ blobId, name, choose: true, onReplaced });
                  },
                },
              ]}
            />
            <hr role="separator" />
            <button
              type="button"
              role="menuitem"
              className="danger"
              disabled={locked}
              onClick={() => {
                setMenu(null);
                props.deleteNode();
              }}
            >
              Remove from entry
            </button>
          </div>,
          document.body,
        )}
      {saying !== null &&
        createPortal(
          <FileDetailsDialog
            name={name}
            what={saying}
            naming="name"
            title={name}
            details={details}
            transport={transport}
            onSave={async ({ title, ...rest }) => {
              if (title !== undefined) await renameAttachment(transport, blobId, title);
              if (Object.keys(rest).length > 0) await setFileDetails(transport, blobId, rest);
            }}
            onClose={() => setSaying(null)}
          />,
          document.body,
        )}
      <ReplaceFlow
        open={replacing && about.state === 'ready'}
        transport={transport}
        blobId={blobId}
        name={name}
        mediaType={about.state === 'ready' ? about.mediaType : ''}
        accepts="any"
        onReplaced={(result) => onReplaced(result.now)}
        onClose={() => setReplacing(false)}
      />
      {opening !== null &&
        createPortal(
          <LinkQuestion
            href={opening}
            canStopAsking={false}
            onAnswer={({ open }) => {
              setOpening(null);
              if (open) openWebLink(opening);
            }}
          />,
          document.body,
        )}
    </NodeViewWrapper>
  );
}

export const AttachmentFile = Node.create<AttachmentFileOptions>({
  name: 'attachmentFile',
  group: 'inline',
  inline: true,
  atom: true,
  draggable: true,

  addOptions() {
    return { transport: { request: () => Promise.reject(new Error('no transport')) } };
  },

  addAttributes() {
    return {
      blobId: { default: null },
      name: { default: null },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-file-id]',
        getAttrs: (element) => {
          const id = (element as HTMLElement).getAttribute('data-file-id') ?? '';
          return /^[0-9a-f]{32}$/.test(id) ? { blobId: id, name: (element as HTMLElement).getAttribute('data-name') } : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return ['span', mergeAttributes({ 'data-file-id': HTMLAttributes.blobId, 'data-name': HTMLAttributes.name })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(FileView, {
      stopEvent: ({ event }) => event.target instanceof Element && event.target.closest('[data-file-control]') !== null,
    });
  },

  addCommands() {
    return {
      insertFile:
        (blobId: string, name?: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { blobId, name: name ?? null } }),
    };
  },
});
