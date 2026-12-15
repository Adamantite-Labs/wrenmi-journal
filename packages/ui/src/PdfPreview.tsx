import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { COVER_EVENT, isCovered } from './cover.js';
import { LinkQuestion, openWebLink } from './LinkQuestion.js';
import type { ReplaceAttachmentResponse } from '@wrenmi/api-contract';

import { base64Of } from './base64.js';
import { T } from './terms.js';
import { requestSave, type PreviewRequest } from './save-files.js';
import { VIEWER_ICONS, ViewerHead, ViewerTool } from './viewer-head.js';
import { ApiCallError, attachmentSaver, call, pdfViewer, type PdfViewBounds, type PdfViewColours, type PdfViewState, type Transport } from './transport.js';
import { useFileAbout } from './attachment-name.js';
import { size } from './format.js';

const ZOOMS = [0.5, 0.67, 0.8, 1, 1.25, 1.5, 2, 3] as const;

function hexOf(computed: string): string | undefined {
  const rgb = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/.exec(computed);
  const srgb = /^color\(srgb\s+([\d.]+)\s+([\d.]+)\s+([\d.]+)/.exec(computed);
  const parts = rgb !== null ? rgb.slice(1, 4).map(Number) : srgb !== null ? srgb.slice(1, 4).map((n) => Number(n) * 255) : null;
  if (parts === null || parts.some((n) => !Number.isFinite(n))) return undefined;
  return `#${parts.map((n) => Math.round(Math.min(255, Math.max(0, n))).toString(16).padStart(2, '0')).join('')}`;
}

function viewerColours(): PdfViewColours {
  const probe = document.createElement('span');
  document.body.append(probe);
  const read = (token: string): string | undefined => {
    probe.style.color = `var(${token})`;
    return hexOf(getComputedStyle(probe).color);
  };
  const colours = { back: read('--sunken'), ink: read('--text'), accent: read('--accent'), onAccent: read('--surface') };
  probe.remove();
  return Object.fromEntries(Object.entries(colours).filter(([, value]) => value !== undefined)) as PdfViewColours;
}

export function PdfPreview({
  file,
  transport,
  onClose,
  obscured,
  download = true,
  locked = false,
}: {
  readonly file: PreviewRequest;
  readonly transport: Transport;
  readonly onClose: () => void;
  readonly obscured: boolean;
  readonly download?: boolean;
  readonly locked?: boolean;
}) {
  const viewer = pdfViewer();
  const area = useRef<HTMLDivElement | null>(null);
  const [state, setState] = useState<'opening' | 'shown' | 'not-a-pdf' | 'failed'>('opening');
  const [zoom, setZoom] = useState(3);
  const [covered, setCovered] = useState(isCovered);
  const [link, setLink] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<number | null>(null);
  const [keeping, setKeeping] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const askedToChoose = useRef(file.choose === true && !locked);
  const [where, setWhere] = useState<PdfViewState | null>(null);
  const [typing, setTyping] = useState<string | null>(null);
  const about = useFileAbout(transport, file.blobId);
  const pages = where?.pages ?? 0;
  const current = Math.max(1, where?.page ?? 1);
  const goTo = (page: number): void => {
    void viewer?.request({ action: 'page', to: Math.min(Math.max(1, page), Math.max(1, pages)) }).catch(() => undefined);
  };
  const all = (kept: boolean): void => {
    void viewer?.request({ action: 'all', kept }).catch(() => undefined);
  };

  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  const bounds = useCallback((): PdfViewBounds => {
    const r = area.current?.getBoundingClientRect();
    return r === undefined ? { x: 0, y: 0, width: 0, height: 0 } : { x: r.left, y: r.top, width: r.width, height: r.height };
  }, []);

  useEffect(() => {
    if (viewer === undefined) return;
    let live = true;
    void viewer.request({ action: 'open', blobId: file.blobId, bounds: bounds(), colours: viewerColours() }).then(
      (reply) => {
        if (!live) return;
        setState(reply.outcome === 'shown' ? 'shown' : reply.outcome === 'not-a-pdf' ? 'not-a-pdf' : 'failed');
      },
      () => {
        if (live) setState('failed');
      },
    );
    const stop = viewer.onClosed(() => closeRef.current());
    const stopLinks = viewer.onLink((address) => setLink((asking) => asking ?? address));
    const stopState = viewer.onState((now) => setWhere(now));
    return () => {
      live = false;
      stop();
      stopLinks();
      stopState();
      void viewer.request({ action: 'close' }).catch(() => undefined);
    };
  }, [file.blobId, bounds]);

  useEffect(() => {
    if (viewer === undefined || area.current === null) return;
    const place = (): void => void viewer.request({ action: 'bounds', bounds: bounds() }).catch(() => undefined);
    const observer = new ResizeObserver(place);
    observer.observe(area.current);
    window.addEventListener('resize', place);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
    };
  }, [bounds]);

  useEffect(() => {
    const changed = (): void => setCovered(isCovered());
    window.addEventListener(COVER_EVENT, changed);
    return () => window.removeEventListener(COVER_EVENT, changed);
  }, []);
  useEffect(() => {
    if (viewer === undefined || state !== 'shown') return;
    void viewer.request({ action: 'visible', visible: !(covered || obscured || link !== null) }).catch(() => undefined);
  }, [covered, obscured, state, link]);

  useEffect(() => {
    if (viewer === undefined || state !== 'shown') return;
    void viewer.request({ action: 'zoom', factor: ZOOMS[zoom] ?? 1 }).catch(() => undefined);
  }, [zoom, state]);

  const choose = useCallback((on: boolean): void => {
    if (viewer === undefined) return;
    setSaid(null);
    void viewer.request({ action: 'choose', on }).then(
      (reply) => {
        setChoosing(on && reply.outcome === 'choosing' ? reply.pages : null);
        if (reply.outcome === 'choosing') setWhere((was) => (was === null ? was : { ...was, kept: reply.pages }));
      },
      () => setChoosing(null),
    );
  }, []);

  useEffect(() => {
    if (state === 'shown' && askedToChoose.current) {
      askedToChoose.current = false;
      choose(true);
    }
  }, [state, choose]);

  const keep = async (): Promise<void> => {
    if (viewer === undefined || keeping) return;
    setKeeping(true);
    setSaid(null);
    try {
      const reply = await viewer.request({ action: 'keep' });
      if (reply.outcome === 'unchanged') {
        setSaid('Leave out at least one page, and keep at least one.');
        return;
      }
      if (reply.outcome !== 'kept') {
        setSaid('The pages could not be kept. Nothing was changed.');
        return;
      }
      const replaced = await call<ReplaceAttachmentResponse>(transport, 'POST', '/attachments/replace', {
        blobId: file.blobId,
        mediaType: 'application/pdf',
        data: base64Of(reply.pdf),
        storedAs: 'as-supplied',
      });
      file.onReplaced?.(replaced.now);
      closeRef.current();
    } catch (error) {
      setSaid(
        error instanceof ApiCallError && (error.status === 413 || error.status === 507)
          ? `There is not enough room in this ${T.journal} to keep the new copy. Nothing was changed.`
          : 'The pages could not be kept. Nothing was changed.',
      );
    } finally {
      setKeeping(false);
    }
  };

  useEffect(() => {
    const key = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || obscured || link !== null) return;
      event.preventDefault();
      closeRef.current();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [obscured, link]);

  if (viewer === undefined) return null;
  const canSave = download && attachmentSaver() !== undefined;

  return createPortal(
    <div className="scrim pdf-scrim">
      <div className="pdf-preview card" role="dialog" aria-modal="true" aria-label={`Preview: ${file.name}`}>
        <ViewerHead
          name={file.name}
          mediaType="application/pdf"
          detail={[
            ...(where !== null && where.pages > 0 ? [`${String(where.pages)} ${where.pages === 1 ? 'page' : 'pages'}`] : []),
            ...(about !== null ? [size(about.byteLength)] : []),
          ].join(' · ')}
          onClose={() => closeRef.current()}
          centre={
            <span className="pdf-preview-controls">
              {choosing === null && pages > 1 && (
                <span className="pdf-preview-pager" role="group" aria-label="Page">
                  <ViewerTool label="Previous page" disabled={current <= 1} onClick={() => goTo(current - 1)}>
                    {VIEWER_ICONS.left}
                  </ViewerTool>
                  <input
                    className="pdf-preview-page"
                    inputMode="numeric"
                    aria-label="Page number"
                    value={typing ?? String(current)}
                    onFocus={(event) => {
                      setTyping(String(current));
                      event.currentTarget.select();
                    }}
                    onChange={(event) => setTyping(event.currentTarget.value.replace(/[^0-9]/g, ''))}
                    onBlur={() => setTyping(null)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter') return;
                      event.preventDefault();
                      const to = Number(typing);
                      if (Number.isInteger(to) && to >= 1) goTo(Math.min(pages, to));
                      event.currentTarget.blur();
                    }}
                  />
                  <span className="pdf-preview-of">/ {String(pages)}</span>
                  <ViewerTool label="Next page" disabled={current >= pages} onClick={() => goTo(current + 1)}>
                    {VIEWER_ICONS.right}
                  </ViewerTool>
                </span>
              )}
              {choosing === null && pages > 1 && <span className="viewer-rule" aria-hidden="true" />}
              <span className="pdf-preview-zoom" role="group" aria-label="Zoom">
                <button type="button" className="viewer-tool" aria-label="Zoom out" disabled={zoom === 0 || state !== 'shown'} onClick={() => setZoom((z) => Math.max(0, z - 1))}>
                  −
                </button>
                <span className="pdf-preview-percent" aria-live="polite">
                  {Math.round((ZOOMS[zoom] ?? 1) * 100)}%
                </span>
                <button
                  type="button"
                  className="viewer-tool"
                  aria-label="Zoom in"
                  disabled={zoom === ZOOMS.length - 1 || state !== 'shown'}
                  onClick={() => setZoom((z) => Math.min(ZOOMS.length - 1, z + 1))}
                >
                  +
                </button>
              </span>
            </span>
          }
          tools={
            choosing === null && (state === 'shown' || canSave) ? (
              <>
                {state === 'shown' && (
                  <button
                    type="button"
                    className="viewer-close viewer-choose"
                    disabled={locked}
                    title={locked ? 'Switch to editing to choose pages' : undefined}
                    onClick={() => choose(true)}
                  >
                    {VIEWER_ICONS.pages}
                    Choose pages…
                  </button>
                )}
                {canSave && (
                  <ViewerTool label="Download PDF…" onClick={() => requestSave({ files: [{ blobId: file.blobId, name: file.name }] })}>
                    {VIEWER_ICONS.download}
                  </ViewerTool>
                )}
              </>
            ) : undefined
          }
        />
        {choosing !== null && (
          <div className="pdf-choose-bar" role="toolbar" aria-label="Choose pages">
            <span className="pdf-choose-mark" aria-hidden="true">
              {VIEWER_ICONS.pages}
            </span>
            <span className="pdf-choose-count" role="status">
              {String(where?.kept ?? choosing)} of {String(where?.pages || choosing)} pages kept
            </span>
            <span className="pdf-choose-hint">Click a page to leave it out, or to keep it again.</span>
            <span className="pdf-choose-actions">
              <button type="button" className="emphasis" disabled={keeping} onClick={() => void keep()}>
                {VIEWER_ICONS.tick}
                {keeping ? 'Keeping…' : 'Keep selected pages'}
              </button>
              <button type="button" className="secondary" disabled={keeping} onClick={() => choose(false)}>
                Cancel
              </button>
              <span className="viewer-rule" aria-hidden="true" />
              <button type="button" className="viewer-bar-tool" disabled={keeping} onClick={() => all(true)}>
                {VIEWER_ICONS.tick}
                Keep all
              </button>
              <button type="button" className="viewer-bar-tool" disabled={keeping} onClick={() => all(false)}>
                {VIEWER_ICONS.close}
                Leave out all
              </button>
            </span>
          </div>
        )}
        {said !== null && (
          <p className="failed pdf-preview-said" role="alert">
            {said}
          </p>
        )}
        <div ref={area} className="pdf-preview-area" data-state={state}>
          {state === 'opening' && <p className="hint">Opening…</p>}
          {state === 'not-a-pdf' && <p className="hint">This file is not a PDF, so it is not shown. Download it to open it elsewhere.</p>}
          {state === 'failed' && <p className="hint">This file could not be shown. Download it to open it elsewhere.</p>}
        </div>
      </div>
      {link !== null && (
        <LinkQuestion
          href={link}
          canStopAsking={false}
          onAnswer={({ open }) => {
            setLink(null);
            if (open) openWebLink(link);
          }}
        />
      )}
    </div>,
    document.body,
  );
}
