import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { useContext, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { clock, useClip, type ClipControls } from './audio-playback.js';
import { requestSave } from './save-files.js';
import { renameAttachment, useFileAbout } from './attachment-name.js';
import { tileLabel } from './AttachmentFile.js';
import { FileDetailsDialog, NO_DETAILS, setFileDetails } from './file-details.js';
import { fileKindOf } from './file-kinds.js';
import { mb } from './format.js';
import { AUDIO_MAX_SECONDS, AUDIO_PRESETS, AUDIO_PRESET_ORDER, canReduceAudio, reduceAudio, type AudioPreset } from './optimise-audio.js';
import { T } from './terms.js';
import { attachmentSaver, type Transport } from './transport.js';
import { LinkContext, copyFileLink } from './entry-link.js';
import { repointOpen } from './repoint-open.js';
import { EditBranch, ReduceSizeDialog, closeBranchOnHover } from './attachment-menu.js';
import { ReplaceFlow } from './ReplaceFile.js';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    wrenmiAudio: {
      insertAudio: (blobId: string, name?: string) => ReturnType;
    };
  }
}

export const AUDIO_EXTENSIONS = ['mp3', 'm4a', 'aac', 'wav', 'flac', 'ogg', 'oga', 'opus', 'weba', 'webm'] as const;

export const AUDIO_ACCEPT = ['audio/*', ...AUDIO_EXTENSIONS.map((e) => `.${e}`)].join(',');

export function isAudioFile(file: File): boolean {
  if (file.type.startsWith('audio/')) return true;
  const extension = /\.([^.]+)$/.exec(file.name)?.[1]?.toLowerCase() ?? '';
  return (file.type === '' || file.type === 'video/webm' || file.type === 'video/ogg') &&
    (AUDIO_EXTENSIONS as readonly string[]).includes(extension);
}

export function clipName(name: string | null): string {
  return name === null || name.trim() === '' ? 'Audio' : name;
}

function PlayIcon({ playing }: { playing: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
      {playing ? (
        <>
          <rect x="6" y="5" width="4" height="14" rx="1" />
          <rect x="14" y="5" width="4" height="14" rx="1" />
        </>
      ) : (
        <path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.2-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z" />
      )}
    </svg>
  );
}

export interface AttachmentAudioOptions {
  readonly transport: Transport;
  readonly main?:
    | {
        readonly current: () => string | null;
        readonly choose: (blobId: string) => void;
        readonly remove: () => void;
        readonly subscribe: (changed: () => void) => () => void;
      }
    | undefined;
}

function holdStill(event: React.PointerEvent<HTMLElement>): void {
  const lifted: HTMLElement[] = [];
  for (let at = event.currentTarget.parentElement; at !== null; at = at.parentElement) {
    if (at.draggable) {
      at.draggable = false;
      lifted.push(at);
    }
  }
  const back = (): void => {
    for (const element of lifted) element.draggable = true;
    window.removeEventListener('pointerup', back, true);
    window.removeEventListener('pointercancel', back, true);
  };
  window.addEventListener('pointerup', back, true);
  window.addEventListener('pointercancel', back, true);
}

function ClipView(props: ReactNodeViewProps) {
  const blobId = String(props.node.attrs.blobId ?? '');
  const links = useContext(LinkContext);
  const loop = props.node.attrs.loop === true;
  const { transport, main } = props.extension.options as AttachmentAudioOptions;
  const about = useFileAbout(transport, blobId);
  const name = clipName(about?.name ?? ((props.node.attrs.name as string | null | undefined) ?? null));
  const [saying, setSaying] = useState<'about' | 'tags' | null>(null);
  const details = about?.details ?? NO_DETAILS;
  const [reducing, setReducing] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    if (said === null) return;
    const gone = setTimeout(() => setSaid(null), 6_000);
    return () => clearTimeout(gone);
  }, [said]);

  const reduce = async (preset: AudioPreset): Promise<void> => {
    setMenu(null);
    setReducing(true);
    try {
      const result = await reduceAudio(transport, blobId, preset);
      if (result.outcome === 'optimised') {
        const wasMain = main?.current() === blobId;
        repointOpen(props.editor, blobId, result.now);
        if (wasMain) main?.choose(result.now);
        setSaid(`Saved ${mb(result.beforeBytes - result.afterBytes)}`);
      } else if (result.outcome === 'failed') {
        setSaid('Could not change it');
      } else {
        setSaid(
          result.why === 'too-long'
            ? `Longer than ${String(AUDIO_MAX_SECONDS / 60)} minutes: left as it is`
            : result.why === 'unreadable-format'
              ? 'Could not read this recording'
              : 'Already as small as this makes it',
        );
      }
    } finally {
      setReducing(false);
    }
  };
  const clip = useClip(transport, blobId, loop);

  const [isMain, setIsMain] = useState(() => main?.current() === blobId);
  useEffect(() => {
    if (main === undefined) return;
    const read = (): void => setIsMain(main.current() === blobId);
    read();
    return main.subscribe(read);
  }, [main, blobId]);

  const [menu, setMenu] = useState<{ readonly x: number; readonly y: number } | null>(null);
  const [editing, setEditing] = useState(false);
  const [shrinking, setShrinking] = useState(false);
  const [replacing, setReplacing] = useState(false);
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

  const openMenu = (at: { x: number; y: number }): void => setMenu(at);
  const kind = fileKindOf(about?.mediaType ?? '', name);
  const played = clip.duration === null || clip.duration === 0 ? 0 : Math.min(1, clip.time / clip.duration);

  return (
    <NodeViewWrapper
      as="span"
      className={`file-card audio-clip${props.selected ? ' selected' : ''}${isMain ? ' main' : ''}`}
      data-clip={blobId}
      data-state={clip.state}
      data-playing={clip.playing ? 'true' : 'false'}
      onContextMenu={(event: React.MouseEvent<HTMLSpanElement>) => {
        event.preventDefault();
        const box = event.currentTarget.getBoundingClientRect();
        const keyed = event.clientX === 0 && event.clientY === 0;
        openMenu({ x: keyed ? box.left : event.clientX, y: keyed ? box.bottom : event.clientY });
      }}
    >
      <span className="file-card-body audio-player" contentEditable={false} data-audio-control="" role="group" aria-label={`Audio: ${name}`}>
        <span className="file-tile" data-kind="audio" aria-hidden="true">
          <svg className="file-tile-page" viewBox="0 0 24 28" width="30" height="35" aria-hidden="true">
            <path d="M3 2.5A1.5 1.5 0 0 1 4.5 1h10L21 7.5v18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 25.5Z" />
            <path className="file-tile-fold" d="M14.5 1v5a1.5 1.5 0 0 0 1.5 1.5h5" />
            <path className="file-tile-wave" d="M7 11.5v3M9.5 9.5v7M12 11v4M14.5 8.5v9M17 10.5v5" />
          </svg>
          <span className="file-tile-label">{tileLabel('audio', name) === 'AUD' && kind.label !== 'Audio file' ? kind.label.split(' ')[0] : tileLabel('audio', name)}</span>
        </span>
        <span className="file-card-text">
          <span className="file-card-top">
            <span className="file-card-name audio-name" title={name}>
              {reducing ? 'Making it smaller…' : said ?? name}
            </span>
            {isMain && (
              <span className="audio-main-badge">
                <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="currentColor">
                  <path d="M5 3.5a1 1 0 0 1 1 1v.6h11.6a.8.8 0 0 1 .64 1.28L16 10.6l3.24 4.22a.8.8 0 0 1-.64 1.28H6V20.5a1 1 0 0 1-2 0v-16a1 1 0 0 1 1-1Z" />
                </svg>
                Main audio
              </span>
            )}
          </span>
          <span className="file-card-what">
            {clip.state === 'missing'
              ? `Audio missing from this ${T.journal}`
              : clip.state === 'unplayable'
                ? 'This file cannot be played here'
                : [
                    kind.label,
                    ...(clip.duration === null ? [] : [clock(clip.duration)]),
                    ...(about === null ? [] : [mb(about.byteLength)]),
                  ].join(' · ')}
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
          <span className="audio-bar">
            {clip.state !== 'missing' && clip.state !== 'unplayable' && (
              <>
                <button
                  type="button"
                  className="audio-play"
                  aria-label={clip.playing ? `Pause ${name}` : `Play ${name}`}
                  title={clip.playing ? 'Pause' : 'Play'}
                  disabled={clip.state !== 'ready'}
                  onClick={clip.toggle}
                >
                  <PlayIcon playing={clip.playing} />
                </button>
                <span className="audio-time" aria-hidden="true">
                  {clock(clip.time)}
                </span>
                <Wave clip={clip} label={`Position in ${name}`} played={played} />
                <span className="audio-time" aria-hidden="true">
                  {clip.duration === null ? '' : clock(clip.duration)}
                </span>
                <button
                  type="button"
                  className={`audio-repeat${loop ? ' on' : ''}`}
                  aria-label={`Repeat ${name}`}
                  aria-pressed={loop}
                  title={loop ? 'Repeat is on' : 'Repeat'}
                  onClick={() => props.updateAttributes({ loop: !loop })}
                >
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="m17 2 4 4-4 4" />
                    <path d="M3 11v-1a4 4 0 0 1 4-4h14" />
                    <path d="m7 22-4-4 4-4" />
                    <path d="M21 13v1a4 4 0 0 1-4 4H3" />
                  </svg>
                </button>
                <span className="audio-rule" aria-hidden="true" />
              </>
            )}
            <button
              type="button"
              className="audio-more"
              aria-label={`More for ${name}`}
              aria-haspopup="menu"
              title="More"
              onClick={(event) => {
                const box = event.currentTarget.getBoundingClientRect();
                openMenu({ x: box.left, y: box.bottom + 4 });
              }}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="currentColor">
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
            className="tree-menu audio-menu"
            role="menu"
            aria-label="Audio"
            style={{ left: `${String(menu.x)}px`, top: `${String(menu.y)}px` }}
            onMouseOver={closeBranchOnHover(setEditing)}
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
            {attachmentSaver() !== undefined && clip.state !== 'missing' && (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenu(null);
                  requestSave({ files: [{ blobId, name }] });
                }}
              >
                Download audio…
              </button>
            )}
            {main !== undefined &&
              (isMain ? (
                <button
                  type="button"
                  role="menuitem"
                  disabled={locked}
                  onClick={() => {
                    main.remove();
                    setMenu(null);
                  }}
                >
                  Remove as main audio
                </button>
              ) : (
                <button
                  type="button"
                  role="menuitem"
                  disabled={locked || clip.state === 'missing'}
                  onClick={() => {
                    main.choose(blobId);
                    setMenu(null);
                  }}
                >
                  Make main audio
                </button>
              ))}
            <EditBranch
              open={editing}
              setOpen={setEditing}
              items={[
                about !== null && {
                  label: 'Name and description…',
                  disabled: locked,
                  onSelect: () => {
                    setMenu(null);
                    setSaying('about');
                  },
                },
                about !== null && {
                  label: 'Tags…',
                  disabled: locked,
                  onSelect: () => {
                    setMenu(null);
                    setSaying('tags');
                  },
                },
                clip.state !== 'missing' &&
                  about !== null &&
                  canReduceAudio(about.mediaType) &&
                  !reducing && {
                    label: 'Reduce file size…',
                    disabled: locked,
                    apart: true,
                    onSelect: () => {
                      setMenu(null);
                      setShrinking(true);
                    },
                  },
                about !== null && {
                  label: 'Replace…',
                  disabled: locked,
                  apart: true,
                  onSelect: () => {
                    setMenu(null);
                    setReplacing(true);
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
      <ReplaceFlow
        open={replacing}
        transport={transport}
        blobId={blobId}
        name={name}
        mediaType={about?.mediaType ?? ''}
        accepts="audio"
        onReplaced={(result) => {
          const wasMain = main?.current() === blobId;
          repointOpen(props.editor, blobId, result.now);
          if (wasMain) main?.choose(result.now);
        }}
        onClose={() => setReplacing(false)}
      />
      {shrinking &&
        createPortal(
          <ReduceSizeDialog
            name={name}
            what="Permanently converts this recording to a smaller Opus copy and removes its tags. Some older Apple software does not play it."
            choices={AUDIO_PRESET_ORDER.map((preset) => ({
              key: preset,
              label: AUDIO_PRESETS[preset].label,
              keeps: AUDIO_PRESETS[preset].keeps,
            }))}
            onPick={(preset) => {
              setShrinking(false);
              void reduce(preset as AudioPreset);
            }}
            onClose={() => setShrinking(false)}
          />,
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
    </NodeViewWrapper>
  );
}

export const AttachmentAudio = Node.create<AttachmentAudioOptions>({
  name: 'attachmentAudio',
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
      loop: {
        default: false,
        parseHTML: (element) => element.getAttribute('data-loop') === 'true',
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-audio-id]',
        getAttrs: (element) => {
          const id = (element as HTMLElement).getAttribute('data-audio-id') ?? '';
          return /^[0-9a-f]{32}$/.test(id)
            ? {
                blobId: id,
                name: (element as HTMLElement).getAttribute('data-name'),
                loop: (element as HTMLElement).getAttribute('data-loop') === 'true',
              }
            : false;
        },
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    return [
      'span',
      mergeAttributes({
        'data-audio-id': HTMLAttributes.blobId,
        'data-name': HTMLAttributes.name,
        'data-loop': HTMLAttributes.loop === true ? 'true' : null,
      }),
    ];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ClipView, {
      stopEvent: ({ event }) =>
        event.target instanceof Element && event.target.closest('[data-audio-control]') !== null,
    });
  },

  addCommands() {
    return {
      insertAudio:
        (blobId: string, name?: string) =>
        ({ commands }) =>
          commands.insertContent({ type: this.name, attrs: { blobId, name: name ?? null } }),
    };
  },
});

function clipCard(blobId: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`.audio-clip[data-clip="${blobId}"]`);
}

function Wave({ clip, label, played }: { clip: ClipControls; label: string; played: number }) {
  return (
    <span className="audio-wave" style={{ '--played': `${String(played * 100)}%` } as React.CSSProperties}>
      <span className="audio-bars" aria-hidden="true">
        {clip.peaks?.map((peak, at) => (
          <span
            key={at}
            className={`audio-peak${(at + 0.5) / clip.peaks!.length <= played ? ' played' : ''}`}
            style={{ height: `${String(Math.max(10, Math.round(peak * 100)))}%` }}
          />
        ))}
      </span>
      <input
        type="range"
        className="audio-timeline"
        aria-label={label}
        aria-valuetext={`${clock(clip.time)}${clip.duration === null ? '' : ` of ${clock(clip.duration)}`}`}
        min={0}
        max={clip.duration ?? 0}
        step={0.1}
        value={Math.min(clip.time, clip.duration ?? clip.time)}
        disabled={clip.state !== 'ready' || clip.duration === null}
        draggable={false}
        onPointerDown={holdStill}
        onDragStart={(event) => {
          event.preventDefault();
          event.stopPropagation();
        }}
        onChange={(event) => clip.seek(Number(event.target.value))}
      />
    </span>
  );
}

export function MainAudioBar({
  transport,
  blobId,
  name,
  loop,
  autoplay = false,
  onAutoplayed,
  onRemove,
}: {
  transport: Transport;
  blobId: string;
  name: string | null;
  loop: boolean;
  autoplay?: boolean;
  onAutoplayed?: () => void;
  onRemove?: () => void;
}) {
  const clip = useClip(transport, blobId, loop);
  const about = useFileAbout(transport, blobId);
  const shown = clipName(about?.name ?? name);
  const { state, playing, toggle } = clip;
  const tried = useRef(false);
  useEffect(() => {
    if (!autoplay || tried.current || state === 'loading') return;
    tried.current = true;
    if (state === 'ready' && !playing) toggle();
    onAutoplayed?.();
  }, [autoplay, state, playing, toggle, onAutoplayed]);
  if (clip.state === 'missing' || clip.state === 'unplayable') return null;
  const show = (): void => {
    const card = clipCard(blobId);
    card?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    card?.querySelector<HTMLElement>('.audio-play')?.focus({ preventScroll: true });
  };
  return (
    <div className={`main-audio${clip.playing ? ' playing' : ''}`} role="group" aria-label={`Main audio: ${shown}`}>
      <button
        type="button"
        className="audio-play"
        aria-label={clip.playing ? `Pause main audio, ${shown}` : `Play main audio, ${shown}`}
        title={clip.playing ? 'Pause' : 'Play'}
        disabled={clip.state !== 'ready'}
        onClick={clip.toggle}
      >
        <PlayIcon playing={clip.playing} />
      </button>
      <button type="button" className="main-audio-name" aria-label={`Show ${shown} in the entry`} title={`${shown}: show in the entry`} onClick={show}>
        {shown}
      </button>
      <span className="audio-time" aria-hidden="true">
        {clock(clip.time)}
        {clip.duration !== null && ` / ${clock(clip.duration)}`}
      </span>
      {onRemove !== undefined && (
        <>
          <span className="audio-rule" aria-hidden="true" />
          <button type="button" className="main-audio-remove" aria-label="Remove as main audio" title="Remove as main audio" onClick={onRemove}>
            <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </>
      )}
    </div>
  );
}
