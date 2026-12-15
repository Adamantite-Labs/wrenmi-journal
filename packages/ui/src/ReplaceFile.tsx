import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import { MAX_UPLOAD_FILE_BYTES } from '@wrenmi/api-contract';
import type { AttachmentAbout, ReplaceAttachmentResponse, SettingsResponse, VaultUsageResponse } from '@wrenmi/api-contract';

import { ApiCallError, call, type Transport } from './transport.js';
import { renameAttachment } from './attachment-name.js';
import { base64Of } from './base64.js';
import { FileTile, fileKindOf } from './file-kinds.js';
import { dateTime, mb, size } from './format.js';
import { T } from './terms.js';
import { DoneMark, FailMark, Toast } from './Toast.js';

export type ReplaceAccepts = 'image' | 'audio' | 'any';

export function pickFile(accepts: ReplaceAccepts): Promise<File | null> {
  return new Promise((resolve) => {
    const picker = document.createElement('input');
    picker.type = 'file';
    if (accepts !== 'any') picker.accept = `${accepts}/*`;
    picker.addEventListener('change', () => resolve(picker.files?.[0] ?? null));
    picker.click();
  });
}

const extensionOf = (name: string): string | null => /\.([A-Za-z0-9]{1,8})$/.exec(name.trim())?.[1] ?? null;

export function renamedFor(kept: string, chosen: string): string | null {
  const name = kept.trim();
  const was = extensionOf(name);
  const now = extensionOf(chosen);
  if ((was ?? '').toLowerCase() === (now ?? '').toLowerCase()) return null;
  const stem = was === null ? name : name.slice(0, -(was.length + 1));
  if (stem === '') return null;
  return now === null ? stem : `${stem}.${now}`;
}

export function kindChange(
  kept: { readonly mediaType: string; readonly name: string },
  chosen: File,
): { readonly from: string; readonly to: string } | null {
  const from = fileKindOf(kept.mediaType, kept.name);
  const to = fileKindOf(chosen.type, chosen.name);
  return from.kind === to.kind ? null : { from: from.noun, to: to.noun };
}

export function accepted(accepts: ReplaceAccepts, file: File): boolean {
  return accepts === 'any' || file.type.startsWith(`${accepts}/`);
}

export class TooLarge extends Error {
  constructor(
    readonly bytes: number,
    readonly maxBytes: number,
    readonly overCap: boolean,
  ) {
    super('too large');
  }
}

export async function tooLargeFor(transport: Transport, file: File): Promise<TooLarge | null> {
  if (file.size > MAX_UPLOAD_FILE_BYTES) return new TooLarge(file.size, MAX_UPLOAD_FILE_BYTES, true);
  const room = (await call<VaultUsageResponse>(transport, 'GET', '/vault/usage')).maxAttachmentBytes;
  return room > 0 && file.size > room ? new TooLarge(file.size, room, false) : null;
}

export function sayTooLarge(name: string, why: TooLarge): string {
  return why.overCap
    ? `${name} is ${mb(why.bytes)}. ${T.App} keeps files up to ${mb(why.maxBytes)}.`
    : `${name} is ${mb(why.bytes)}, and this ${T.journal} has room for ${mb(why.maxBytes)} right now. Free up space in Settings › Storage, or choose a smaller file.`;
}

export type ReplaceStage = 'reading' | 'storing';

export async function replaceFile(
  transport: Transport,
  kept: { readonly blobId: string; readonly name: string },
  file: File,
  onStage?: (stage: ReplaceStage) => void,
): Promise<ReplaceAttachmentResponse & { readonly renamed: string | null }> {
  const big = await tooLargeFor(transport, file);
  if (big !== null) throw big;
  const setting = (await call<SettingsResponse>(transport, 'GET', '/settings')).attachmentMetadataPolicy;
  onStage?.('reading');
  const bytes = new Uint8Array(await file.arrayBuffer());
  onStage?.('storing');
  const result = await call<ReplaceAttachmentResponse>(transport, 'POST', '/attachments/replace', {
    blobId: kept.blobId,
    data: base64Of(bytes),
    mediaType: /^[a-z]+\/[a-z0-9.+-]+$/i.test(file.type) ? file.type : 'application/octet-stream',
    storedAs: 'as-supplied',
    metadataPolicy: setting === 'keep' ? 'keep' : 'remove',
  });
  const renamed = renamedFor(kept.name, file.name);
  if (renamed === null || result.now === kept.blobId) return { ...result, renamed: null };
  await renameAttachment(transport, result.now, renamed);
  return { ...result, renamed };
}

export const REPLACE_SAYS = "Puts a file from your computer in this one's place, everywhere it appears. Its name, description and tags stay.";

export async function readable(file: File): Promise<boolean> {
  try {
    await file.slice(0, 1).arrayBuffer();
    return true;
  } catch {
    return false;
  }
}

export function whyNotReplaced(error: unknown, chosen: string): string {
  if (error instanceof TooLarge) return sayTooLarge(chosen, error);
  if (error instanceof ApiCallError) {
    if (error.status === 413) return `It is too large for this ${T.journal}.`;
    if (error.status === 404) return `This file is no longer in the ${T.journal}.`;
    if (error.status === 401 || error.status === 423) return `The ${T.journal} is locked.`;
    return `The ${T.journal} could not store it (${error.code}). Nothing was changed.`;
  }
  return 'It could not be read. Nothing was changed.';
}

type Told =
  | {
      readonly ok: true;
      readonly name: string;
      readonly chosen: string;
      readonly bytes: number;
      readonly renamed: string | null;
      readonly entries: number;
    }
  | { readonly ok: false; readonly name: string; readonly why: string };

export function ReplaceFlow({
  open,
  transport,
  blobId,
  name,
  mediaType,
  accepts,
  onReplaced,
  onClose,
}: {
  readonly open: boolean;
  readonly transport: Transport;
  readonly blobId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly accepts: ReplaceAccepts;
  readonly onReplaced: (result: ReplaceAttachmentResponse) => void;
  readonly onClose: () => void;
}) {
  const [told, setTold] = useState<(Told & { readonly n: number }) | null>(null);
  const counter = useRef(0);
  const tell = (one: Told): void => {
    counter.current += 1;
    setTold({ ...one, n: counter.current });
  };
  return (
    <>
      {open &&
        createPortal(
          <ReplaceDialog
            transport={transport}
            blobId={blobId}
            name={name}
            mediaType={mediaType}
            accepts={accepts}
            onReplaced={(result, chosen) => {
              tell({ ok: true, name, chosen: chosen.name, bytes: chosen.size, renamed: result.renamed, entries: result.entriesChanged });
              onReplaced(result);
            }}
            onFailed={(why) => tell({ ok: false, name, why })}
            onClose={onClose}
          />,
          document.body,
        )}
      {told !== null && (
        <Toast
          key={told.n}
          tone={told.ok ? 'good' : 'bad'}
          mark={told.ok ? <DoneMark /> : <FailMark />}
          title={told.ok ? 'File replaced' : 'File not replaced'}
          lifeMs={told.ok ? 10_000 : null}
          onClose={() => setTold(null)}
        >
          <span className="toast-line toast-name" title={told.name}>
            {told.name}
          </span>
          <span className="toast-line">
            {told.ok
              ? `Now holds ${told.chosen} (${size(told.bytes)})${told.entries > 1 ? `, in ${String(told.entries)} entries` : ''}.`
              : told.why}
          </span>
          {told.ok && told.renamed !== null && (
            <span className="toast-line toast-name" title={told.renamed}>
              Renamed {told.renamed}
            </span>
          )}
        </Toast>
      )}
    </>
  );
}

const glyph = (paths: readonly string[], size = 16) => (
  <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {paths.map((d) => (
      <path key={d} d={d} />
    ))}
  </svg>
);
const SWAP = ['M8 3 4 7l4 4', 'M4 7h16', 'm16 21 4-4-4-4', 'M20 17H4'];
const KIND = ['M3 5a9 3 0 0 0 18 0a9 3 0 0 0-18 0', 'M3 5v14a9 3 0 0 0 18 0V5', 'M3 12a9 3 0 0 0 18 0'];
const SIZE = ['M22 12H2', 'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11', 'M6 16h.01', 'M10 16h.01'];
const FOLDER = ['m6 14 1.5-2.9A2 2 0 0 1 9.24 10H20a2 2 0 0 1 1.94 2.5l-1.54 6a2 2 0 0 1-1.95 1.5H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H18a2 2 0 0 1 2 2v2'];
const PENCIL = ['M21.17 6.81a1 1 0 0 0-3.99-3.99L3.84 16.17a2 2 0 0 0-.5.83l-1.32 4.35a.5.5 0 0 0 .62.62l4.35-1.32a2 2 0 0 0 .83-.5z', 'm15 5 4 4'];
const CLOCK = ['M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20', 'M12 6v6l4 2'];
const INFO = ['M12 2a10 10 0 1 0 0 20a10 10 0 1 0 0-20', 'M12 16v-4', 'M12 8h.01'];
const ARROW = ['M5 12h14', 'm12 5 7 7-7 7'];
const PLUS = ['M12 5v14', 'M5 12h14'];
const CLOSE = ['M18 6 6 18', 'm6 6 12 12'];

function FileSide({
  label,
  fresh,
  name,
  mediaType,
  bytes,
  at,
  atSays,
}: {
  readonly label: string;
  readonly fresh: boolean;
  readonly name: string;
  readonly mediaType: string;
  readonly bytes: number | null;
  readonly at: number | null;
  readonly atSays: string;
}) {
  const kind = fileKindOf(mediaType, name);
  return (
    <div className={`replace-side${fresh ? ' fresh' : ''}`} role="group" aria-label={`${label}: ${name}`}>
      <span className="replace-side-label">{label}</span>
      <div className="replace-side-body">
        <span className="replace-side-tile">
          <FileTile kind={kind.kind} name={name} />
        </span>
        <div className="replace-side-text">
          <span className="replace-side-name" title={name}>
            {name}
          </span>
          <span className="replace-side-meta" title="Kind">
            {glyph(KIND)}
            <span>{kind.label}</span>
          </span>
          <span className="replace-side-meta" title="Size">
            {glyph(SIZE)}
            <span>{bytes === null ? '…' : size(bytes)}</span>
          </span>
          <span className="replace-side-meta" title={at === null ? atSays : `${atSays} ${dateTime(at)}`}>
            {glyph(CLOCK)}
            <span>{at === null ? '…' : `${atSays} ${dateTime(at)}`}</span>
          </span>
        </div>
      </div>
    </div>
  );
}

function ReplaceDialog({
  transport,
  blobId,
  name,
  mediaType,
  accepts,
  onReplaced,
  onFailed,
  onClose,
}: {
  readonly transport: Transport;
  readonly blobId: string;
  readonly name: string;
  readonly mediaType: string;
  readonly accepts: ReplaceAccepts;
  readonly onReplaced: (result: ReplaceAttachmentResponse & { readonly renamed: string | null }, chosen: File) => void;
  readonly onFailed: (why: string) => void;
  readonly onClose: () => void;
}) {
  const heading = useId();
  const [now, setNow] = useState<{ readonly bytes: number; readonly at: number | null } | null>(null);
  const [chosen, setChosen] = useState<File | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [stage, setStage] = useState<'checking' | ReplaceStage | null>(null);
  const busy = stage !== null;

  useEffect(() => {
    let live = true;
    call<AttachmentAbout>(transport, 'GET', `/attachments/${blobId}/about`)
      .then((about) => {
        if (live) setNow({ bytes: about.byteLength, at: about.createdAt ?? null });
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [transport, blobId]);

  const change = chosen === null || accepts !== 'any' ? null : kindChange({ mediaType, name }, chosen);
  const renamed = chosen === null ? null : renamedFor(name, chosen.name);

  const store = async (file: File): Promise<void> => {
    setStage('checking');
    setSaid(null);
    try {
      const result = await replaceFile(transport, { blobId, name }, file, setStage);
      onReplaced(result, file);
      onClose();
    } catch (error) {
      if (error instanceof TooLarge) {
        setChosen(null);
        setSaid(sayTooLarge(file.name, error));
      } else onFailed(whyNotReplaced(error, file.name));
    } finally {
      setStage(null);
    }
  };

  const choose = async (): Promise<void> => {
    const file = await pickFile(accepts);
    if (file === null) return;
    setSaid(null);
    setChosen(null);
    if (!(await readable(file))) {
      setSaid(`${file.name} could not be read. If it is a folder, choose a file inside it.`);
      return;
    }
    setStage('checking');
    let big: TooLarge | null;
    try {
      big = await tooLargeFor(transport, file);
    } catch (error) {
      onFailed(whyNotReplaced(error, file.name));
      return;
    } finally {
      setStage(null);
    }
    if (big !== null) {
      setSaid(sayTooLarge(file.name, big));
      return;
    }
    if (!accepted(accepts, file)) {
      setSaid(accepts === 'image' ? 'Choose an image to replace an image.' : 'Choose a recording to replace a recording.');
      return;
    }
    setChosen(file);
  };

  return (
    <div className="scrim">
      <div
        className="ingest-prompt card replace-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape' && !busy) onClose();
        }}
      >
        <div className="replace-head">
          <span className="replace-head-mark">{glyph(SWAP, 22)}</span>
          <h2 id={heading}>Replace</h2>
          <button type="button" className="replace-close" aria-label="Close" disabled={busy} onClick={onClose}>
            {glyph(CLOSE)}
          </button>
        </div>
        <p className="hint">{REPLACE_SAYS}</p>

        <div className="replace-pair">
          <FileSide label="Current file" fresh={false} name={name} mediaType={mediaType} bytes={now?.bytes ?? null} at={now?.at ?? null} atSays="Added" />
          <span className="replace-arrow" aria-hidden="true">
            {glyph(ARROW, 20)}
          </span>
          {chosen === null ? (
            <button type="button" className="replace-pick" autoFocus disabled={busy} onClick={() => void choose()}>
              <span className="replace-pick-mark">{glyph(PLUS, 22)}</span>
              Choose file…
            </button>
          ) : (
            <FileSide
              label="New file"
              fresh
              name={chosen.name}
              mediaType={chosen.type}
              bytes={chosen.size}
              at={chosen.lastModified > 0 ? chosen.lastModified : null}
              atSays="Modified"
            />
          )}
          {chosen !== null && (
            <button type="button" className="link replace-again" disabled={busy} onClick={() => void choose()}>
              {glyph(FOLDER)}
              Choose another file…
            </button>
          )}
        </div>

        {chosen !== null && (change !== null || renamed !== null) && (
          <div className="replace-note replace-change">
            <span className="replace-note-mark">{glyph(PENCIL)}</span>
            <p role="note">
              {change !== null && `This is ${aKind(change.from)}, and ${chosen.name} is ${aKind(change.to)}. `}
              {renamed !== null && (
                <>
                  It will be called <strong title={renamed}>{renamed}</strong>.
                </>
              )}
            </p>
          </div>
        )}
        {said !== null && (
          <p className="failed" role="alert">
            {said}
          </p>
        )}
        {stage !== null && (
          <>
            <div className="wait-band" aria-hidden="true">
              <span />
            </div>
            <p className="hint" role="status" aria-live="polite">
              {stage === 'checking'
                ? 'Checking it fits…'
                : stage === 'reading'
                  ? 'Reading the file…'
                  : `Storing it in the ${T.journal}. A large file takes a moment.`}
            </p>
          </>
        )}
        <div className="replace-note">
          <span className="replace-note-mark">{glyph(INFO, 18)}</span>
          <p>
            The current file is deleted, and the new one takes its place everywhere it appears. <strong>This cannot be undone.</strong>
          </p>
        </div>
        <div className="row">
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="emphasis replace-go" disabled={busy || chosen === null} onClick={() => chosen !== null && void store(chosen)}>
            {glyph(SWAP)}
            Replace
          </button>
        </div>
      </div>
    </div>
  );
}

const article = (noun: string): string => (/^[aeiou]/i.test(noun) ? 'an' : 'a');

const aKind = (noun: string): string => {
  const counted = noun === 'audio' ? 'audio file' : noun;
  return `${article(counted)} ${counted}`;
};
