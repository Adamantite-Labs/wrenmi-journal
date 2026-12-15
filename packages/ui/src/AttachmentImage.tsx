import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { AttachmentResponse } from '@wrenmi/api-contract';

import { ApiCallError, attachmentSaver, call, type Transport } from './transport.js';
import { requestSave } from './save-files.js';
import { FileKindIcon, fileKindOf } from './file-kinds.js';
import { QUALITY_PRESETS, type ImageOptimisation } from '@wrenmi/api-contract';

import { PRESETS, applySaving, measureSavings, type Preset, type Saving } from './optimise-stored.js';
import { PRESET_SPENT } from './attachment-offers.js';
import { ImageMetadataDialog, useHasImageMetadata } from './ImageMetadata.js';
import { renameAttachment, useFileAbout } from './attachment-name.js';
import { FileDetailsDialog, NO_DETAILS, setFileDetails } from './file-details.js';
import { mb } from './format.js';
import { webPictureSrc } from './web-picture.js';
import { LinkContext, copyFileLink } from './entry-link.js';
import { repointOpen, useEditable } from './repoint-open.js';
import { EditBranch, ReduceSizeDialog } from './attachment-menu.js';
import { Branch } from './Pinned.js';
import { ImageViewer } from './image-viewer.js';
import { removePicture } from './image-move.js';
import { ReplaceFlow } from './ReplaceFile.js';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    wrenmiImage: {
      insertAttachment: (blobId: string, alt?: string) => ReturnType;
    };
  }
}

const HELD_MS = 5_000;

interface Held {
  readonly url: string;
  users: number;
  release?: ReturnType<typeof setTimeout> | undefined;
}

const held = new Map<string, Held>();

type AttachmentState = 'loading' | 'ready' | 'missing';

export function useAttachment(
  transport: Transport,
  blobId: string,
): { readonly url: string | null; readonly state: AttachmentState } {
  const [url, setUrl] = useState<string | null>(() => held.get(blobId)?.url ?? null);
  const [state, setState] = useState<AttachmentState>(() =>
    held.has(blobId) ? 'ready' : 'loading',
  );

  useEffect(() => {
    let live = true;

    const existing = held.get(blobId);
    if (existing !== undefined) {
      if (existing.release !== undefined) clearTimeout(existing.release);
      existing.release = undefined;
      existing.users += 1;
      setUrl(existing.url);
      setState('ready');
    } else {
      void call<AttachmentResponse>(transport, 'GET', `/attachments/${blobId}`)
        .then((got) => {
          const bytes = Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0));
          const created = URL.createObjectURL(new Blob([bytes], { type: got.mediaType }));
          const already = held.get(blobId);
          if (already !== undefined) {
            URL.revokeObjectURL(created);
            already.users += live ? 1 : 0;
            if (live) {
              setUrl(already.url);
              setState('ready');
            }
            return;
          }
          held.set(blobId, { url: created, users: live ? 1 : 0 });
          if (live) {
            setUrl(created);
            setState('ready');
          } else scheduleRelease(blobId);
        })
        .catch((error: unknown) => {
          if (!live) return;
          setUrl(null);
          const missing = error instanceof ApiCallError && error.status === 404;
          setState(missing ? 'missing' : 'loading');
        });
    }

    return () => {
      live = false;
      scheduleRelease(blobId);
    };
  }, [transport, blobId]);

  return { url, state };
}

export function AttachmentThumb({
  transport,
  blobId,
  mediaType,
}: {
  transport: Transport;
  blobId: string;
  mediaType: string;
}) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');

  useEffect(() => {
    if (near || box.current === null) return;
    const watch = new IntersectionObserver(
      (seen) => {
        if (seen.some((one) => one.isIntersecting)) setNear(true);
      },
      { rootMargin: '200px' },
    );
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [near]);

  return (
    <span ref={box} className="file-thumb" aria-hidden="true">
      {mediaType.startsWith('image/') && mediaType !== 'image/svg+xml' ? (
        near ? <ThumbImage transport={transport} blobId={blobId} /> : null
      ) : (
        <FileKindIcon icon={fileKindOf(mediaType).icon} size={28} />
      )}
    </span>
  );
}

function ThumbImage({ transport, blobId }: { transport: Transport; blobId: string }) {
  const { url } = useAttachment(transport, blobId);
  const [broken, setBroken] = useState(false);
  return url === null || broken ? null : <img src={url} alt="" onError={() => setBroken(true)} />;
}

const SMALL_PX = 128;

interface Small {
  url: string | null;
  users: number;
  ready: Promise<void>;
  release?: ReturnType<typeof setTimeout> | undefined;
}

const small = new Map<string, Small>();

async function shrink(transport: Transport, blobId: string): Promise<string | null> {
  if (typeof createImageBitmap !== 'function') return null;
  const got = await call<AttachmentResponse>(transport, 'GET', `/attachments/${blobId}`);
  if (!got.mediaType.startsWith('image/')) return null;
  const bytes = Uint8Array.from(atob(got.data), (c) => c.charCodeAt(0));
  const bitmap = await createImageBitmap(new Blob([bytes], { type: got.mediaType }));
  const scale = Math.min(1, SMALL_PX / Math.min(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  canvas.getContext('2d')?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  const out = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/jpeg', 0.7));
  return out === null ? null : URL.createObjectURL(out);
}

export function SmallThumb({ transport, blobId }: { transport: Transport; blobId: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [near, setNear] = useState(() => typeof IntersectionObserver === 'undefined');
  const [url, setUrl] = useState<string | null>(() => small.get(blobId)?.url ?? null);
  const [gone, setGone] = useState(false);

  useEffect(() => {
    if (near || box.current === null) return;
    const watch = new IntersectionObserver(
      (seen) => {
        if (seen.some((one) => one.isIntersecting)) setNear(true);
      },
      { rootMargin: '200px' },
    );
    watch.observe(box.current);
    return () => watch.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    let live = true;
    let entry = small.get(blobId);
    if (entry === undefined) {
      const made: Small = { url: null, users: 0, ready: Promise.resolve() };
      made.ready = shrink(transport, blobId)
        .then((got) => {
          made.url = got;
        })
        .catch(() => undefined);
      small.set(blobId, made);
      entry = made;
    }
    if (entry.release !== undefined) clearTimeout(entry.release);
    entry.release = undefined;
    entry.users += 1;
    const mine = entry;
    void mine.ready.then(() => {
      if (!live) return;
      setUrl(mine.url);
      setGone(mine.url === null && typeof createImageBitmap === 'function');
    });
    return () => {
      live = false;
      mine.users = Math.max(0, mine.users - 1);
      if (mine.users > 0) return;
      mine.release = setTimeout(() => {
        if (mine.users > 0) return;
        if (mine.url !== null) URL.revokeObjectURL(mine.url);
        small.delete(blobId);
      }, HELD_MS);
    };
  }, [near, transport, blobId]);

  if (gone) return null;
  return (
    <span ref={box} className="card-thumb" aria-hidden="true" data-thumbnail={blobId}>
      {url !== null && <img src={url} alt="" />}
    </span>
  );
}

function scheduleRelease(blobId: string): void {
  const entry = held.get(blobId);
  if (entry === undefined) return;
  entry.users = Math.max(0, entry.users - 1);
  if (entry.users > 0 || entry.release !== undefined) return;
  entry.release = setTimeout(() => {
    const still = held.get(blobId);
    if (still === undefined || still.users > 0) return;
    URL.revokeObjectURL(still.url);
    held.delete(blobId);
  }, HELD_MS);
}

export const WIDTHS = ['small', 'medium'] as const;
export type Width = (typeof WIDTHS)[number];

export const MIN_WIDTH_PX = 300;
export const WIDTH_STEP_PX = 10;

export function parseWidth(value: unknown): Width | number | null {
  if (typeof value === 'number') {
    return Number.isInteger(value) && value >= 50 && value <= 10_000 ? value : null;
  }
  if (typeof value !== 'string') return null;
  if (WIDTHS.includes(value as Width)) return value as Width;
  return /^\d{2,5}$/.test(value) ? parseWidth(Number(value)) : null;
}

export function settleWidth(px: number, widest: number): number | null {
  const narrowest = Math.min(MIN_WIDTH_PX, widest);
  const settled = Math.max(narrowest, Math.round(px / WIDTH_STEP_PX) * WIDTH_STEP_PX);
  return settled >= widest - WIDTH_STEP_PX / 2 ? null : settled;
}

export const PAGE_LABELS = {
  handle: 'Width on the page',
  menu: 'Size on page',
} as const;

export const PAGE_SIZES = [
  { label: 'Small', px: 300 },
  { label: 'Medium', px: 480 },
  { label: 'Large', px: 720 },
  { label: 'Full size', px: null },
] as const;

export const PRESET_LABELS = {
  high: 'High quality',
  balanced: 'Balanced',
  maximum: 'Maximum saving',
} as const;

export function presetKeeps(preset: keyof typeof PRESET_LABELS): string {
  const { quality, maxEdge } = QUALITY_PRESETS[preset];
  return `up to ${String(maxEdge)} px · ${String(Math.round(quality * 100))}% quality`;
}

export function savingSaid(beforeBytes: number, afterBytes: number): string {
  const share = beforeBytes === 0 ? 0 : Math.round(((beforeBytes - afterBytes) / beforeBytes) * 100);
  const saved = beforeBytes - afterBytes;
  const amount = saved < 100 * 1024 ? `${String(Math.max(1, Math.round(saved / 1024)))} KB` : mb(saved);
  return `${String(share)}% smaller file · saves ${amount}`;
}

const HANDLES = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'] as const;
type Handle = (typeof HANDLES)[number];
const PULL: Readonly<Record<Handle, { readonly axis: 'x' | 'y'; readonly sign: 1 | -1 }>> = {
  nw: { axis: 'x', sign: -1 },
  w: { axis: 'x', sign: -1 },
  sw: { axis: 'x', sign: -1 },
  ne: { axis: 'x', sign: 1 },
  e: { axis: 'x', sign: 1 },
  se: { axis: 'x', sign: 1 },
  n: { axis: 'y', sign: -1 },
  s: { axis: 'y', sign: 1 },
};

function ImageView(props: ReactNodeViewProps) {
  const blobId = String(props.node.attrs.blobId ?? '');
  const links = useContext(LinkContext);
  const alt = props.node.attrs.alt === null ? '' : String(props.node.attrs.alt);
  const width = parseWidth(props.node.attrs.width);
  const source = webPictureSrc((props.node.attrs.source as string | null | undefined) ?? null);
  const { transport, imageOptimisation, onReplaceMissing, thumbnail } =
    props.extension.options as AttachmentImageOptions;
  const { url, state } = useAttachment(transport, blobId);
  const about = useFileAbout(transport, blobId);
  const own = about?.name ?? null;
  const details = about?.details ?? NO_DETAILS;
  const [saying, setSaying] = useState<'about' | 'tags' | null>(null);

  const picture = useRef<HTMLImageElement | null>(null);
  const [dragging, setDragging] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const locked = !useEditable(props.editor);
  const menuBox = useRef<HTMLDivElement | null>(null);

  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [savings, setSavings] = useState<Saving[] | null>(null);
  const [noSaving, setNoSaving] = useState<readonly Preset[]>([]);
  const [met, setMet] = useState<readonly Preset[]>([]);
  const [detailing, setDetailing] = useState(false);
  const [editing, setEditing] = useState(false);
  const [shrinking, setShrinking] = useState(false);
  const [replacing, setReplacing] = useState(false);
  const [sizing, setSizing] = useState(false);
  const [viewing, setViewing] = useState(false);
  const [hovered, setHovered] = useState(false);
  useEffect(() => {
    if (menu !== null) return;
    setEditing(false);
    setSizing(false);
  }, [menu]);
  const hasMetadata = useHasImageMetadata(transport, blobId, menu !== null);
  useLayoutEffect(() => {
    const box = menuBox.current;
    if (menu === null || box === null) return;
    const rect = box.getBoundingClientRect();
    const margin = 8;
    const x = Math.max(margin, Math.min(menu.x, window.innerWidth - margin - rect.width));
    const y = Math.max(margin, Math.min(menu.y, window.innerHeight - margin - rect.height));
    if (x !== menu.x || y !== menu.y) setMenu({ x, y });
  }, [menu, hasMetadata]);
  const [notice, setNotice] = useState<string | null>(null);
  useEffect(() => {
    if (notice === null) return;
    const gone = setTimeout(() => setNotice(null), 5_000);
    return () => clearTimeout(gone);
  }, [notice]);

  const widest = (): number => {
    const img = picture.current;
    const natural = img?.naturalWidth ?? 0;
    const column = img?.closest('.ProseMirror')?.clientWidth ?? 0;
    if (natural === 0) return column;
    return column === 0 ? natural : Math.min(natural, column);
  };

  const setWidth = (next: number | null): void => {
    props.updateAttributes({ width: next });
    const at = props.getPos();
    if (typeof at === 'number') props.editor.commands.setNodeSelection(at);
  };

  const commit = (px: number): void => {
    setWidth(settleWidth(px, widest()));
  };

  const startDrag = (handle: Handle, event: React.PointerEvent<HTMLSpanElement>): void => {
    const img = picture.current;
    if (img === null || locked) return;
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    const startX = event.clientX;
    const startY = event.clientY;
    const { width: startWidth, height: startHeight } = img.getBoundingClientRect();
    const { axis, sign } = PULL[handle];
    const aspect = startHeight === 0 ? 1 : startWidth / startHeight;
    const most = widest();
    const least = Math.min(MIN_WIDTH_PX, most);
    let now = startWidth;

    const move = (moved: PointerEvent): void => {
      const delta = axis === 'x' ? moved.clientX - startX : (moved.clientY - startY) * aspect;
      now = Math.min(most, Math.max(least, startWidth + delta * sign));
      setDragging(now);
    };
    const end = (): void => {
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      setDragging(null);
      if (Math.abs(now - startWidth) >= 1) commit(now);
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
  };

  const nudge = (event: React.KeyboardEvent<HTMLSpanElement>): void => {
    const img = picture.current;
    if (img === null || locked) return;
    const most = widest();
    const least = Math.min(MIN_WIDTH_PX, most);
    const current = img.getBoundingClientRect().width;
    const step = event.shiftKey ? 100 : 20;
    const next =
      event.key === 'ArrowRight' || event.key === 'ArrowUp'
        ? current + step
        : event.key === 'ArrowLeft' || event.key === 'ArrowDown'
          ? current - step
          : event.key === 'Home'
            ? least
            : event.key === 'End'
              ? most
              : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    commit(Math.min(most, Math.max(least, next)));
  };

  useEffect(() => {
    if ((menu === null && !shrinking) || imageOptimisation === undefined || savings !== null) return;
    let live = true;
    setBusy(true);
    void measureSavings(transport, blobId)
      .then((measured) => {
        if (!live) return;
        setSavings(measured.savings);
        setNoSaving(measured.noSaving);
        setMet(measured.met);
        if (measured.why === 'unreadable-format') setSaid('Nothing here can read this format');
        else if (measured.why === 'failed') setSaid('Could not read this file');
      })
      .finally(() => {
        if (live) setBusy(false);
      });
    return () => {
      live = false;
    };
  }, [menu, shrinking, imageOptimisation, savings, transport, blobId]);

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

  const apply = async (saving: Saving): Promise<void> => {
    if (busy) return;
    setMenu(null);
    setBusy(true);
    try {
      const result = await applySaving(transport, blobId, saving);
      if (result.outcome === 'optimised') {
        follow(result.now);
        setNotice(`Saved ${mb(result.beforeBytes - result.afterBytes)}`);
        setSavings(null);
        setNoSaving([]);
        setMet([]);
        setSaid(null);
      } else {
        setNotice('Could not change it');
      }
    } finally {
      setBusy(false);
    }
  };

  const follow = (now: string): void => {
    if (thumbnail?.current() === blobId) thumbnail.choose(now);
    repointOpen(props.editor, blobId, now);
  };

  const spent = savings !== null && said === null && savings.length === 0;
  const canShrink = imageOptimisation !== undefined && !(savings !== null && (spent || said !== null));

  const shown = dragging ?? (typeof width === 'number' ? width : null);
  const legacy = typeof width === 'string' && dragging === null ? ` w-${width}` : '';

  return (
    <NodeViewWrapper
      as="span"
      className={`inline-image${legacy}${props.selected ? ' selected' : ''}${dragging === null ? '' : ' resizing'}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onContextMenu={(event: React.MouseEvent<HTMLSpanElement>) => {
        if (url === null || (imageOptimisation === undefined && thumbnail === undefined && attachmentSaver() === undefined)) return;
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const keyed = event.clientX === 0 && event.clientY === 0;
        setMenu({ x: keyed ? box.left : event.clientX, y: keyed ? box.bottom : event.clientY });
      }}
    >
      {state === 'missing' ? (
        <span className="image-missing" contentEditable={false}>
          <span className="image-missing-title">Image missing</span>
          <span className="image-missing-id" title={blobId}>
            {blobId.slice(0, 8)}
          </span>
          {onReplaceMissing !== undefined && (
            <button
              type="button"
              onClick={() => {
                onReplaceMissing((replacement) => props.updateAttributes({ blobId: replacement }));
              }}
            >
              Choose an image…
            </button>
          )}
          <button type="button" onClick={() => props.deleteNode()}>
            Remove it
          </button>
        </span>
      ) : url === null ? (
        <span className="image-pending">[image]</span>
      ) : (
        <img
          ref={picture}
          src={url}
          alt={own ?? alt}
          style={shown === null ? undefined : { width: `${String(shown)}px` }}
          onClick={(event) => {
            if (event.button === 0 && !event.shiftKey && !event.ctrlKey && !event.metaKey) setViewing(true);
          }}
        />
      )}
      {(props.selected || hovered || dragging !== null) && url !== null && !locked && menu === null && !viewing && (
        <span className="image-handles" contentEditable={false} data-image-control="">
          {HANDLES.map((handle) =>
            handle === 'e' ? (
              <span
                key={handle}
                className={`image-handle h-${handle}`}
                role="slider"
                tabIndex={0}
                aria-label={PAGE_LABELS.handle}
                aria-valuemin={Math.min(MIN_WIDTH_PX, widest())}
                aria-valuemax={widest()}
                aria-valuenow={Math.round(shown ?? picture.current?.getBoundingClientRect().width ?? 0)}
                aria-valuetext={shown === null ? 'Full size' : `${String(Math.round(shown))} pixels`}
                onPointerDown={(event) => startDrag(handle, event)}
                onKeyDown={nudge}
              />
            ) : (
              <span
                key={handle}
                className={`image-handle h-${handle}`}
                aria-hidden="true"
                onPointerDown={(event) => startDrag(handle, event)}
              />
            ),
          )}
        </span>
      )}
      {url !== null && menu === null && dragging === null && (own !== null || details.description !== null) && (
        <span className="image-hint" role="tooltip" contentEditable={false}>
          {own !== null && <span className="image-hint-title">{own}</span>}
          {details.description !== null && <span className="image-hint-description">{details.description}</span>}
        </span>
      )}
      {notice !== null && (
        <span className="image-said" role="status" contentEditable={false}>
          {notice}
        </span>
      )}
      {menu !== null &&
        createPortal(
          <div
            ref={menuBox}
            className="tree-menu image-menu"
            role="menu"
            aria-label="Image"
            style={{ left: `${String(menu.x)}px`, top: `${String(menu.y)}px` }}
            onMouseOver={(event) => {
              const branch = (event.target as Element).closest('.menu-branch');
              const on = branch?.querySelector(':scope > button')?.textContent ?? null;
              if (on?.startsWith('Edit') !== true) setEditing(false);
              if (on?.startsWith(PAGE_LABELS.menu) !== true) setSizing(false);
            }}
          >
            <button
              type="button"
              role="menuitem"
              autoFocus
              onClick={() => {
                setMenu(null);
                copyFileLink(blobId, links?.current);
              }}
            >
              Copy link
            </button>
            {attachmentSaver() !== undefined && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  requestSave({ files: [{ blobId, name: own ?? (alt === '' ? 'Picture' : alt) }] });
                }}
              >
                Download image…
              </button>
            )}
            {source !== null && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  window.open(source, '_blank', 'noopener,noreferrer');
                  setMenu(null);
                }}
              >
                View original source (online)
              </button>
            )}
            {thumbnail !== undefined &&
              (thumbnail.current() === blobId ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={locked}
                  onClick={() => {
                    thumbnail.remove();
                    setMenu(null);
                  }}
                >
                  Remove thumbnail image
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  disabled={locked}
                  onClick={() => {
                    thumbnail.choose(blobId);
                    setMenu(null);
                  }}
                >
                  Make this the entry's thumbnail
                </button>
              ))}
            <Branch label={PAGE_LABELS.menu} open={sizing} setOpen={setSizing} disabled={locked} className="sub-menu size-menu">
              {PAGE_SIZES.map((size, i) => (
                <button
                  key={size.label}
                  type="button"
                  role="menuitemradio"
                  aria-checked={size.px === width}
                  autoFocus={i === 0}
                  disabled={size.px !== null && size.px >= widest() - WIDTH_STEP_PX / 2}
                  onClick={() => {
                    setMenu(null);
                    setWidth(size.px);
                  }}
                >
                  {size.label}
                </button>
              ))}
            </Branch>
            <EditBranch
              open={editing}
              setOpen={setEditing}
              items={[
                {
                  label: 'Title and description…',
                  disabled: locked,
                  onSelect: () => {
                    setMenu(null);
                    setSaying('about');
                  },
                },
                {
                  label: 'Tags…',
                  disabled: locked,
                  onSelect: () => {
                    setMenu(null);
                    setSaying('tags');
                  },
                },
                canShrink && {
                  label: 'Reduce file size…',
                  disabled: locked,
                  apart: true,
                  onSelect: () => {
                    setMenu(null);
                    setShrinking(true);
                  },
                },
                {
                  label: 'Replace…',
                  disabled: locked,
                  apart: !canShrink,
                  onSelect: () => {
                    setMenu(null);
                    setReplacing(true);
                  },
                },
              ]}
            />
            {hasMetadata && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  setDetailing(true);
                }}
              >
                Details…
              </button>
            )}
            <hr role="separator" />
            <button
              type="button"
              role="menuitem"
              className="danger"
              disabled={locked}
              onClick={() => {
                setMenu(null);
                const at = props.getPos();
                if (typeof at === 'number') removePicture(props.editor.view, at);
              }}
            >
              Remove from entry
            </button>
          </div>,
          document.body,
        )}
      {viewing && url !== null && (
        <ImageViewer url={url} title={own ?? (alt === '' ? null : alt)} description={details.description} onClose={() => setViewing(false)} />
      )}
      <ReplaceFlow
        open={replacing}
        transport={transport}
        blobId={blobId}
        name={own ?? (alt === '' ? 'Picture' : alt)}
        mediaType=""
        accepts="image"
        onReplaced={(result) => {
          follow(result.now);
          setSavings(null);
          setNoSaving([]);
          setMet([]);
          setSaid(null);
        }}
        onClose={() => setReplacing(false)}
      />
      {shrinking &&
        createPortal(
          <ReduceSizeDialog
            name={own ?? (alt === '' ? 'Picture' : alt)}
            what="Permanently replaces the stored image with a smaller copy. How large it looks on the page does not change."
            choices={
              savings === null
                ? []
                : PRESETS.flatMap((preset) => {
                    if (met.includes(preset)) return [];
                    const saving = savings.find((one) => one.preset === preset);
                    if (saving === undefined && !noSaving.includes(preset)) return [];
                    return [
                      {
                        key: preset,
                        label: PRESET_LABELS[preset],
                        keeps: presetKeeps(preset),
                        result: saving === undefined ? PRESET_SPENT : savingSaid(saving.beforeBytes, saving.afterBytes),
                        disabled: locked || busy || saving === undefined,
                      },
                    ];
                  })
            }
            said={[
              ...(said !== null ? [said] : []),
              ...(said === null && busy ? ['Working out the savings…'] : []),
              ...(spent ? ['This image is already as small as these settings can make it.'] : []),
              ...(!spent && noSaving.some((preset) => !met.includes(preset))
                ? ['Already made smaller. Doing it again would lose quality and save almost nothing.']
                : []),
            ]}
            onPick={(preset) => {
              const saving = savings?.find((one) => one.preset === preset);
              setShrinking(false);
              if (saving !== undefined) void apply(saving);
            }}
            onClose={() => setShrinking(false)}
          />,
          document.body,
        )}
      {saying !== null &&
        createPortal(
          <FileDetailsDialog
            name={own ?? (alt === '' ? 'Picture' : alt)}
            what={saying}
            details={details}
            title={own}
            transport={transport}
            onSave={async ({ title, ...rest }) => {
              if (title !== undefined) await renameAttachment(transport, blobId, title);
              if (Object.keys(rest).length > 0) await setFileDetails(transport, blobId, rest);
            }}
            onClose={() => setSaying(null)}
          />,
          document.body,
        )}
      {detailing &&
        createPortal(
          <ImageMetadataDialog
            transport={transport}
            locked={locked}
            blobId={blobId}
            name={own ?? (alt === '' ? 'Picture' : alt)}
            onChanged={(now) => {
              follow(now);
              setSavings(null);
              setNoSaving([]);
              setMet([]);
              setSaid(null);
            }}
            onClose={() => setDetailing(false)}
          />,
          document.body,
        )}
    </NodeViewWrapper>
  );
}

export interface AttachmentImageOptions {
  readonly transport: Transport;
  readonly imageOptimisation?: ImageOptimisation | undefined;
  readonly onReplaceMissing?: ((apply: (blobId: string) => void) => void) | undefined;
  readonly thumbnail?:
    | {
        readonly current: () => string | null;
        readonly choose: (blobId: string) => void;
        readonly remove: () => void;
      }
    | undefined;
}

export const AttachmentImage = Node.create<AttachmentImageOptions>({
  name: 'attachmentImage',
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
      alt: { default: null },
      width: {
        default: null,
        parseHTML: (element) => parseWidth(element.getAttribute('data-width')),
      },
      source: {
        default: null,
        parseHTML: (element) => webPictureSrc(element.getAttribute('data-source')),
      },
    };
  },

  parseHTML() {
    return [{ tag: 'span[data-blob-id]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes({
        'data-blob-id': HTMLAttributes.blobId,
        'data-alt': HTMLAttributes.alt,
        'data-width': HTMLAttributes.width,
        'data-source': HTMLAttributes.source,
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageView, {
      stopEvent: ({ event }) =>
        event.target instanceof Element && event.target.closest('[data-image-control]') !== null,
    });
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { selection } = editor.state;
        const node = (selection as { node?: { type: { name: string } } }).node;
        if (node?.type.name !== this.name) return false;
        return editor.chain().setTextSelection(selection.to).splitBlock().scrollIntoView().run();
      },
    };
  },

  addCommands() {
    return {
      insertAttachment:
        (blobId: string, alt?: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { blobId, alt: alt ?? null } }),
    };
  },
});
