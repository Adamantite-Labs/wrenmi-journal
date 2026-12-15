import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

import type { SettingsResponse } from '@wrenmi/api-contract';

import { call, documentExporter, type DocumentChoice, type ExportDocumentOutcome, type Transport } from './transport.js';

export const DOCUMENT_CHOICES: readonly { readonly format: DocumentChoice; readonly label: string; readonly noun: string }[] = [
  { format: 'pdf', label: 'PDF', noun: 'a PDF' },
  { format: 'odt', label: 'OpenDocument (.odt)', noun: 'an OpenDocument file' },
  { format: 'docx', label: 'Word (.docx)', noun: 'a Word document' },
  { format: 'html', label: 'Web page (.html)', noun: 'a web page' },
];

export function outcomeWords(
  format: DocumentChoice,
  outcome: ExportDocumentOutcome,
): { readonly failed: boolean; readonly title: string } | null {
  if (outcome.outcome === 'cancelled') return null;
  const noun = DOCUMENT_CHOICES.find((choice) => choice.format === format)?.noun ?? 'a file';
  return outcome.outcome === 'written'
    ? {
        failed: false,
        title:
          outcome.files === undefined
            ? `Exported as ${noun}`
            : `Exported as ${noun}, with ${String(outcome.files)} ${outcome.files === 1 ? 'attachment' : 'attachments'}`,
      }
    : { failed: true, title: `Could not export as ${noun}` };
}

export function ExportDocument({
  docId,
  transport,
  beforeExport,
  onOutcome,
  countFiles = () => 0,
  countNotes = () => 0,
}: {
  readonly docId: string;
  readonly transport: Transport;
  readonly countFiles?: () => number;
  readonly countNotes?: () => number;
  readonly beforeExport: () => Promise<unknown>;
  readonly onOutcome: (format: DocumentChoice, outcome: ExportDocumentOutcome) => void;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<{ readonly format: DocumentChoice; readonly attachments: boolean } | null>(null);
  const [files, setFiles] = useState(0);
  const [notes, setNotes] = useState(0);
  const [withNotes, setWithNotes] = useState(true);
  const [picking, setPicking] = useState<DocumentChoice | null>(null);
  const holders = useRef(new Map<DocumentChoice, HTMLDivElement>());
  const ref = useRef<HTMLDivElement | null>(null);
  const exporter = documentExporter();

  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node) === true) return;
      if ((event.target as Element | null)?.closest?.('.tree-menu.flyout') != null) return;
      setOpen(false);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [open]);

  if (exporter === undefined) return null;

  const run = async (format: DocumentChoice, attachments: boolean) => {
    setBusy(true);
    try {
      await beforeExport();
      onOutcome(format, await exporter({ docId, format, ...(attachments ? { withAttachments: true } : {}), ...(withNotes ? {} : { withNotes: false }) }));
    } catch {
      onOutcome(format, { outcome: 'failed', reason: 'The document could not be written. Nothing was saved.' });
    } finally {
      setBusy(false);
    }
  };

  const choose = async (format: DocumentChoice, attachments = false) => {
    setOpen(false);
    setPicking(null);
    let ask = true;
    try {
      ask = (await call<SettingsResponse>(transport, 'GET', '/settings')).documentExport.ask;
    } catch { /* ignored */ }
    if (ask) setAsking({ format, attachments });
    else void run(format, attachments);
  };

  return (
    <div className="menu-button" ref={ref}>
      <button
        type="button"
        className="secondary"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        onClick={() => {
          if (!open) {
            setFiles(countFiles());
            setNotes(countNotes());
            setWithNotes(true);
          }
          setPicking(null);
          setOpen((was) => !was);
        }}
      >
        {busy ? 'Exporting…' : 'Export as…'}
      </button>
      {open && (
        <div className="tree-menu dropdown upwards" role="menu" aria-label="Export as">
          {DOCUMENT_CHOICES.map((choice, i) => (
            <div
              key={choice.format}
              ref={(element) => {
                if (element === null) holders.current.delete(choice.format);
                else holders.current.set(choice.format, element);
              }}
              className="submenu-holder"
              onMouseEnter={() => setPicking(files > 0 ? choice.format : null)}
            >
              <button
                type="button"
                role="menuitem"
                autoFocus={i === 0}
                {...(files > 0 ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': picking === choice.format } : {})}
                onClick={() => (files > 0 ? setPicking(choice.format) : void choose(choice.format))}
                onKeyDown={(event) => {
                  if (files > 0 && event.key === 'ArrowRight') {
                    event.preventDefault();
                    setPicking(choice.format);
                  }
                }}
              >
                {choice.label}
                {files > 0 && <span className="menu-more" aria-hidden="true">›</span>}
              </button>
              {picking === choice.format && (
                <FlyOut
                  anchor={holders.current.get(choice.format) ?? null}
                  label={choice.label}
                  onBack={() => setPicking(null)}
                  items={[
                    { label: 'Document only', run: () => void choose(choice.format) },
                    {
                      label: 'With attachments (ZIP)',
                      detail: `${String(files)} ${files === 1 ? 'file' : 'files'}`,
                      run: () => void choose(choice.format, true),
                    },
                  ]}
                />
              )}
            </div>
          ))}
          {notes > 0 && (
            <button
              type="button"
              role="menuitemcheckbox"
              className="export-notes"
              aria-checked={withNotes}
              onMouseEnter={() => setPicking(null)}
              onClick={() => setWithNotes((was) => !was)}
            >
              <span className="menu-check" aria-hidden="true">
                {withNotes ? '✓' : ''}
              </span>
              Include notes
            </button>
          )}
        </div>
      )}
      {asking !== null && (
        <div className="scrim">
          <UnencryptedQuestion
            sentence={
              asking.attachments
                ? `This entry will be saved as ${DOCUMENT_CHOICES.find((choice) => choice.format === asking.format)?.noun ?? 'a file'}, with its ${String(files)} ${files === 1 ? 'attachment' : 'attachments'}, in a ZIP that is not encrypted. Anyone who has the file can open and read all of it.`
                : `This entry will be saved as ${DOCUMENT_CHOICES.find((choice) => choice.format === asking.format)?.noun ?? 'a file'} that is not encrypted. Anyone who has the file can read it.`
            }
            onAnswer={(go, dontShowAgain) => {
              const { format, attachments } = asking;
              setAsking(null);
              if (dontShowAgain) {
                void call(transport, 'PATCH', '/settings', { documentExport: { ask: false } }).catch(() => undefined);
              }
              if (go) void run(format, attachments);
            }}
          />
        </div>
      )}
    </div>
  );
}

export function UnencryptedQuestion({
  title = 'Export without encryption?',
  sentence,
  confirm = 'Export',
  onAnswer,
}: {
  readonly title?: string;
  readonly sentence: string;
  readonly confirm?: string;
  readonly onAnswer: (go: boolean, dontShowAgain: boolean) => void;
}) {
  const [remember, setRemember] = useState(false);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onAnswer(false, false);
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onAnswer]);
  return (
    <div className="ingest-prompt card" role="dialog" aria-modal="true" aria-label={title.replace(/\?$/, '')}>
      <h2>{title}</h2>
      <p>{sentence}</p>
      <label className="choice">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.currentTarget.checked)} />
        <span>
          <span className="choice-label">Don&apos;t show this again</span>
          <span className="hint">You can turn it back on in Settings, Privacy.</span>
        </span>
      </label>
      <div className="row modal-actions">
        <button className="secondary" onClick={() => onAnswer(false, false)}>
          Cancel
        </button>
        <button autoFocus onClick={() => onAnswer(true, remember)}>
          {confirm}
        </button>
      </div>
    </div>
  );
}

function FlyOut({
  anchor,
  label,
  items,
  onBack,
}: {
  readonly anchor: HTMLElement | null;
  readonly label: string;
  readonly items: readonly { readonly label: string; readonly detail?: string; readonly run: () => void }[];
  readonly onBack: () => void;
}) {
  const box = useRef<HTMLDivElement | null>(null);
  const [place, setPlace] = useState<{ readonly left: number; readonly bottom: number } | null>(null);
  useLayoutEffect(() => {
    const item = anchor?.getBoundingClientRect();
    const own = box.current?.getBoundingClientRect();
    if (item === undefined || own === undefined) return;
    const right = item.right + own.width <= window.innerWidth - 8;
    setPlace({ left: right ? item.right : Math.max(8, item.left - own.width), bottom: Math.max(8, window.innerHeight - item.bottom) });
  }, [anchor]);
  return createPortal(
    <div
      ref={box}
      className="tree-menu flyout"
      role="menu"
      aria-label={label}
      style={place === null ? { visibility: 'hidden', left: 0, bottom: 0 } : { left: place.left, bottom: place.bottom }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onBack();
        }
      }}
    >
      {items.map((item, i) => (
        <button type="button" role="menuitem" key={item.label} autoFocus={i === 0} onClick={item.run}>
          {item.label}
          {item.detail !== undefined && <span className="hint"> · {item.detail}</span>}
        </button>
      ))}
    </div>,
    document.body,
  );
}
