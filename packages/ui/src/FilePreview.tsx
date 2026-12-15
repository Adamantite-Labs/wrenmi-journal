import { useEffect, useRef, useState } from 'react';

import type { AttachmentAbout } from '@wrenmi/api-contract';
import { createPortal } from 'react-dom';

import { useAttachment } from './AttachmentImage.js';
import { clock, useClip } from './audio-playback.js';
import { PdfPreview } from './PdfPreview.js';
import { ViewerHead } from './viewer-head.js';
import { TextPreview } from './TextPreview.js';
import { isTextCandidate } from './text-preview.js';
import { T } from './terms.js';
import { fileKindOf } from './file-kinds.js';
import { call, pdfViewer, type Transport } from './transport.js';

export type PreviewKind = 'image' | 'audio' | 'pdf' | 'text';

const DRAWN = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']);

export function previewKind(mediaType: string, name?: string | null): PreviewKind | null {
  if (DRAWN.has(mediaType)) return 'image';
  if (mediaType.startsWith('audio/')) return 'audio';
  if (mediaType === 'application/pdf') return pdfViewer() !== undefined ? 'pdf' : null;
  if (isTextCandidate(mediaType, name)) return 'text';
  return null;
}

export interface PreviewFile {
  readonly blobId: string;
  readonly name: string;
  readonly mediaType: string;
}

export function FilePreview({
  file,
  transport,
  onClose,
  onReplaced,
}: {
  readonly file: PreviewFile;
  readonly transport: Transport;
  readonly onClose: () => void;
  readonly onReplaced?: (now: string) => void;
}) {
  const kind = previewKind(file.mediaType, file.name);
  if (kind === 'text') return <TextPreview file={file} transport={transport} onClose={onClose} download={false} />;
  if (kind === 'pdf') {
    return (
      <PdfPreview
        file={{ blobId: file.blobId, name: file.name, ...(onReplaced === undefined ? {} : { onReplaced }) }}
        transport={transport}
        onClose={onClose}
        obscured={false}
        download={false}
      />
    );
  }
  return <MediaPreview file={file} kind={kind} transport={transport} onClose={onClose} />;
}

function MediaPreview({
  file,
  kind,
  transport,
  onClose,
}: {
  readonly file: PreviewFile;
  readonly kind: PreviewKind | null;
  readonly transport: Transport;
  readonly onClose: () => void;
}) {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, []);

  return createPortal(
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && closeRef.current()}>
      <div className="pdf-preview file-preview card" role="dialog" aria-modal="true" aria-label={`Preview: ${file.name}`}>
        <ViewerHead name={file.name} mediaType={file.mediaType} onClose={() => closeRef.current()} />
        <div className="file-preview-area">
          {kind === 'image' && <PicturePreview transport={transport} blobId={file.blobId} name={file.name} />}
          {kind === 'audio' && <AudioPreview transport={transport} blobId={file.blobId} />}
          {kind === null && <p className="hint">This file cannot be shown here.</p>}
        </div>
      </div>
    </div>,
    document.body,
  );
}

function PicturePreview({ transport, blobId, name }: { transport: Transport; blobId: string; name: string }) {
  const { url, state } = useAttachment(transport, blobId);
  if (state === 'missing') return <p className="hint">This picture is missing from this {T.journal}.</p>;
  if (url === null) return <p className="hint">Opening…</p>;
  return <img className="file-preview-picture" src={url} alt={name} />;
}

function AudioPreview({ transport, blobId }: { transport: Transport; blobId: string }) {
  const clip = useClip(transport, blobId);
  const stop = useRef(clip);
  stop.current = clip;
  useEffect(
    () => () => {
      if (stop.current.playing) stop.current.toggle();
    },
    [],
  );
  if (clip.state === 'missing') return <p className="hint">This recording is missing from this {T.journal}.</p>;
  if (clip.state === 'unplayable') return <p className="hint">This recording cannot be played here.</p>;
  const ready = clip.state === 'ready';
  return (
    <div className="file-preview-audio">
      <button type="button" className="secondary" disabled={!ready} onClick={clip.toggle}>
        {clip.playing ? 'Pause' : 'Play'}
      </button>
      <input
        type="range"
        aria-label="Position"
        min={0}
        max={clip.duration ?? 0}
        step="any"
        value={clip.time}
        disabled={!ready || clip.duration === null}
        onChange={(event) => clip.seek(Number(event.currentTarget.value))}
      />
      <span className="file-preview-time">
        {clock(clip.time)}
        {clip.duration !== null && ` / ${clock(clip.duration)}`}
      </span>
    </div>
  );
}

const PREVIEW_FILE_EVENT = 'wrenmi:preview-file';

export function requestFilePreview(blobId: string): void {
  window.dispatchEvent(new CustomEvent<string>(PREVIEW_FILE_EVENT, { detail: blobId }));
}

export function AskedPreview({ transport, onSay }: { transport: Transport; onSay: (said: string) => void }) {
  const [file, setFile] = useState<PreviewFile | null>(null);
  useEffect(() => {
    const asked = (event: Event): void => {
      const blobId = (event as CustomEvent<string>).detail;
      void call<AttachmentAbout>(transport, 'GET', `/attachments/${blobId}/about`).then(
        (about) => {
          const name = about.name ?? fileKindOf(about.mediaType).label;
          if (previewKind(about.mediaType, name) === null) {
            onSay('That file cannot be shown here. Find it in Settings › Storage › Files.');
            return;
          }
          setFile({ blobId, name, mediaType: about.mediaType });
        },
        () => onSay(`That file is not in this ${T.journal}.`),
      );
    };
    window.addEventListener(PREVIEW_FILE_EVENT, asked);
    return () => window.removeEventListener(PREVIEW_FILE_EVENT, asked);
  }, [transport, onSay]);
  return file === null ? null : <FilePreview file={file} transport={transport} onClose={() => setFile(null)} />;
}
