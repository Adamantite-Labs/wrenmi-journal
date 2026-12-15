import { useEffect, useRef, useState } from 'react';

import type { ExportLockResponse, ExportResponse, VaultUsageResponse, VerifyResponse } from '@wrenmi/api-contract';

import {
  call,
  canChooseBackupFile,
  canChooseExportPlace,
  chooseBackupFile,
  chooseExportFile,
  chooseExportFolder,
  copyContainer,
  onBackupProgress,
  type BackupProgress,
  documentsExporter,
  onExportProgress,
  type ExportProgress,
  type Transport,
} from './transport.js';
import { Callout } from './Callout.js';
import { CheckFindings } from './CheckJournal.js';
import { DoneMark, Toast } from './Toast.js';
import { copyText } from './copy.js';
import { mb } from './format.js';
import { FolderMark, SaveLocation, ZipMark, useDestinationCheck } from './SaveLocation.js';
import { NEEDS_KEY_PIN, PasswordConfirm, needsKeyPin, onPassword } from './PasswordConfirm.js';
import { causeOf } from './failure-words.js';
import { T } from './terms.js';
import { WorkModal, sayProgress, type Work } from './WorkModal.js';

type Format = 'markdown' | 'json' | 'pdf' | 'odt' | 'docx' | 'html';

const DOCUMENT_FORMATS: readonly ('pdf' | 'odt' | 'docx' | 'html')[] = ['pdf', 'odt', 'docx', 'html'];
const isDocument = (format: Format): format is 'pdf' | 'odt' | 'docx' | 'html' =>
  (DOCUMENT_FORMATS as readonly string[]).includes(format);

const FORMAT_NAMES: Readonly<Record<Format, string>> = {
  json: 'JSON',
  markdown: 'Markdown',
  pdf: 'PDF',
  odt: 'OpenDocument',
  docx: 'Word',
  html: 'web page',
};

const FORMAT_CHOICES: readonly {
  readonly format: Format;
  readonly label: string;
  readonly hint: string;
  readonly each: string;
}[] = [
  { format: 'json', label: 'JSON', each: 'JSON file', hint: 'Structured data for other apps. Can be imported back.' },
  { format: 'markdown', label: 'Markdown', each: 'Markdown file', hint: 'Plain text, one file per entry. Can be imported back, without bookmarks, icons or earlier versions.' },
  { format: 'pdf', label: 'PDF', each: 'PDF', hint: 'One file per entry, with its pictures. For reading or printing.' },
  { format: 'odt', label: 'ODT', each: 'OpenDocument file', hint: 'OpenDocument, to edit in LibreOffice and other editors.' },
  { format: 'docx', label: 'DOCX', each: 'Word document', hint: 'Microsoft Word document, to edit in Word.' },
  { format: 'html', label: 'HTML', each: 'web page', hint: 'One web page per entry, with its pictures. Opens in any browser.' },
];

const FORMAT_MARKS: Readonly<Record<Format, readonly string[]>> = {
  json: ['M10 12a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1', 'M14 18a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1 1 1 0 0 1-1-1v-1a1 1 0 0 0-1-1'],
  markdown: ['M7.5 17.5v-5l2 2.5 2-2.5v5', 'M15 12.5v5', 'm13.25 15.75 1.75 1.75 1.75-1.75'],
  pdf: ['M8 18.5c2-1.2 4.2-5.4 3.8-7-.3-1-1.4-.6-1.2.6.4 2.6 3.2 5.6 5.6 5.4 1-.1.8-1.3-.2-1.3-2.3 0-5.6 1-8 2.3Z'],
  odt: ['M10 9H8', 'M16 13H8', 'M16 17H8'],
  docx: ['m8.5 12.5 1.25 5L12 13.5l2.25 4 1.25-5'],
  html: ['M9.5 12.5 7.5 15l2 2.5', 'm14.5 12.5 2 2.5-2 2.5', 'm12.75 12-1.5 6'],
};

function FormatIcon({ format }: { format: Format }) {
  return (
    <svg
      className="format-icon"
      viewBox="0 0 24 24"
      width="30"
      height="30"
      aria-hidden="true"
      focusable="false"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      {FORMAT_MARKS[format].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

function normalise(input: string): string {
  return input.trim().toLowerCase().split(/\s+/u).join(' ');
}

function writtenLine(done: ExportResponse): string {
  const out = done.linksOut ?? 0;
  return (
    `Written: ${String(done.files)} ${done.files === 1 ? 'file' : 'files'}, ` +
    `${String(Math.max(1, Math.round(done.bytes / 1024)))} KB` +
    (done.encrypted ? ', encrypted.' : done.locked ? ', locked with your passphrase.' : ', readable by anyone.') +
    (out === 0 ? '' : ` ${String(out)} ${out === 1 ? 'link to an entry outside the notebook is' : 'links to entries outside the notebook are'} written as words.`)
  );
}

export interface ExportedNotebook {
  readonly docId: string;
  readonly title: string;
}

function useExportEstimate(transport: Transport): { bytes: number; known: boolean } | undefined {
  const [estimate, setEstimate] = useState<{ bytes: number; known: boolean } | undefined>();
  useEffect(() => {
    let live = true;
    void call<VaultUsageResponse>(transport, 'GET', '/vault/usage')
      .then((usage) => {
        if (!live) return;
        const known = typeof usage.usedBytes === 'number' && usage.usedBytes > 0;
        setEstimate({ bytes: known ? usage.usedBytes : 1, known });
      })
      .catch(() => {
        if (live) setEstimate({ bytes: 1, known: false });
      });
    return () => {
      live = false;
    };
  }, [transport]);
  return estimate;
}

const REFUSED = onPassword(`That password did not open this ${T.journal}, or the file could not be written.`);

export function BackUpContainer({ transport, onSaved }: { transport: Transport; onSaved?: () => void }) {
  const [place, setPlace] = useState<{ path: string; bytes: number } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [checking, setChecking] = useState(false);
  const [found, setFound] = useState<VerifyResponse | 'failed' | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const [progress, setProgress] = useState<BackupProgress | null>(null);
  useEffect(() => {
    if (!saving) return undefined;
    setProgress(null);
    return onBackupProgress(setProgress);
  }, [saving]);
  const path = place?.path ?? '';

  const checkThenAsk = (): void => {
    setSaid(null);
    setFound(null);
    setChecking(true);
    void call<VerifyResponse>(transport, 'POST', '/vault/verify').then(
      (report) => {
        setChecking(false);
        if (report.healthy) setAsking(true);
        else setFound(report);
      },
      () => {
        setChecking(false);
        setFound('failed');
      },
    );
  };

  const copy = async (password: string, keyPin?: string): Promise<string | null> => {
    setSaid(null);
    setSaved(null);
    const asked = copyContainer(path, password, keyPin);
    if (asked === undefined) {
      setAsking(false);
      setSaid('This build cannot save a backup.');
      return null;
    }
    setSaving(true);
    const outcome = await asked;
    setSaving(false);
    if (outcome === 'wrong-password') return onPassword(`That password did not open this ${T.journal}.`);
    if (outcome === 'key-pin') return NEEDS_KEY_PIN;
    const name = path.slice(Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1);
    setAsking(false);
    setPlace(null);
    if (outcome === 'saved') {
      setSaved(name);
      onSaved?.();
    } else if (outcome === 'failed') {
      setSaid(`The backup could not be completed. Nothing was kept at “${name}”. The ${T.container} is unchanged.`);
    } else {
      setSaid('The backup could not be saved there.');
    }
    return null;
  };
  const { destination, showing } = useDestinationCheck(transport, path, place?.bytes, 'file');

  return (
    <article className="card">
      <h4>Back up this {T.container}</h4>
      <p className="hint">
        Save a complete copy of the {T.container} file, with every {T.journal} in it. Each {T.journal} in the copy opens with the same password as the original.
      </p>
      <SaveLocation
        path={path}
        kind="file"
        showing={showing}
        destination={destination}
        onPick={
          canChooseBackupFile()
            ? () => {
                setSaid(null);
                void chooseBackupFile()?.then((chosen) => {
                  if (chosen !== null && chosen !== undefined) setPlace(chosen);
                });
              }
            : undefined
        }
        mark={(size) => <FolderMark size={size} />}
        pickLabel="Select backup location…"
        pickAgainLabel="Select different backup location…"
        sizeLine={place === null ? undefined : `Backup copy, ${mb(place.bytes)}`}
        cannotPick="This build cannot save a backup."
        action={
          <button type="button" className="emphasis" disabled={checking} onClick={checkThenAsk}>
            {checking ? 'Checking…' : 'Save backup'}
          </button>
        }
      />
      {saved !== null && (
        <Toast key={saved} tone="good" mark={<DoneMark />} title="Backup saved" lifeMs={8_000} onClose={() => setSaved(null)}>
          <span>
            Saved as “{saved}” and checked. It opens with the passwords your {T.journals} have now.
          </span>
        </Toast>
      )}
      {found !== null && (
        <>
          {found === 'failed' ? (
            <p className="failed" role="alert">
              The check before the backup could not run.
            </p>
          ) : (
            <CheckFindings report={found} />
          )}
          <div className="row">
            <button type="button" className="secondary" onClick={() => setFound(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setFound(null);
                setAsking(true);
              }}
            >
              Back up anyway
            </button>
          </div>
        </>
      )}
      {said !== null && (
        <p className="failed" role="alert">
          {said}
        </p>
      )}

      {saving && (
        <WorkModal
          work={{
            title: 'Saving your backup',
            lead:
              progress === null
                ? 'Getting ready…'
                : `${progress.phase === 'copying' ? `Copying the ${T.container}` : 'Checking the copy'}: ${String(progress.percent)}%`,
            steps: ['Copying', 'Checking the copy'],
            step: progress?.phase === 'checking' ? 1 : 0,
            progress: {
              done: progress === null ? 0 : (progress.phase === 'checking' ? 50 : 0) + progress.percent / 2,
              total: 100,
              say: progress === null ? 'Getting ready' : `${progress.phase === 'copying' ? 'Copying' : 'Checking the copy'}, ${String(progress.percent)}%`,
            },
            ifInterrupted: `Locking stops the backup and removes the unfinished copy. The ${T.container} is not changed either way.`,
          }}
        />
      )}

      {asking && (
        <PasswordConfirm
          title="Save backup"
          lead="Confirm to continue saving your backup."
          confirmLabel="Save backup"
          busyLabel="Checking…"
          onConfirm={copy}
          onCancel={() => setAsking(false)}
        />
      )}
    </article>
  );
}

export function EncryptedArchive({
  transport,
  notebook,
}: {
  transport: Transport;
  notebook?: ExportedNotebook | undefined;
}) {
  const [path, setPath] = useState('');
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState('');
  const [done, setDone] = useState<ExportResponse | null>(null);
  const wholeEstimate = useExportEstimate(transport);
  const estimate = notebook === undefined || wholeEstimate === undefined ? wholeEstimate : { bytes: 1, known: false };
  const { destination, showing } = useDestinationCheck(transport, path, estimate?.bytes, 'file');

  const pick = (): void => {
    setFailed('');
    void chooseExportFile()?.then((chosen) => {
      if (chosen !== null && chosen !== undefined) setPath(chosen);
    });
  };

  const run = async (password: string, keyPin?: string): Promise<string | null> => {
    setDone(null);
    try {
      const report = await call<ExportResponse>(transport, 'POST', '/vault/export', {
        password,
        ...(keyPin === undefined ? {} : { keyPin }),
        destination: path,
        format: 'json',
        encrypted: true,
        acknowledgedPlaintext: false,
        packaging: 'zip',
        ...(notebook === undefined ? {} : { notebookId: notebook.docId }),
      });
      setDone(report);
      setAsking(false);
      setPath('');
      return null;
    } catch (error) {
      if (needsKeyPin(error) !== null) return NEEDS_KEY_PIN;
      const cause = causeOf(error);
      if (cause !== null) return `The file could not be written. ${cause}`;
      return REFUSED;
    }
  };

  return (
    <article className="card">
      <h4>Move or copy to another {T.journal}</h4>
      <p className="hint">
        {notebook === undefined
          ? `Create an encrypted ${T.App} transfer file containing your entries, notebooks, tags and images.`
          : `Create an encrypted ${T.App} transfer file containing ${notebook.title}: its entries, the notebooks inside it, their tags and images.`}{' '}
        You can import this file into another {T.journal} later.
      </p>
      <SaveLocation
        path={path}
        kind="file"
        showing={showing}
        destination={destination}
        onPick={canChooseExportPlace('zip') ? pick : undefined}
        mark={(size) => <ZipMark size={size} locked />}
        pickLabel="Select where to save the transfer file…"
        pickAgainLabel="Select a different place…"
        sizeLine={
          estimate === undefined
            ? undefined
            : `Encrypted transfer file${estimate.known ? `, about ${mb(estimate.bytes)}` : ''}`
        }
        unknownDetail="This place could not be checked in advance. Creating the file may still work."
        action={
          <button type="button" className="emphasis" onClick={() => setAsking(true)}>
            Create transfer file
          </button>
        }
      />
      <p className="hint">The transfer file keeps the password used when it was created.</p>
      {failed !== '' && (
        <p className="failed" role="alert">
          {failed}
        </p>
      )}
      {done !== null && (
        <p className="hint" role="status">
          {writtenLine(done)}
        </p>
      )}

      {asking && (
        <PasswordConfirm
          title="Create transfer file"
          lead="Confirm to continue creating your transfer file."
          confirmLabel="Create file"
          busyLabel="Creating…"
          onConfirm={run}
          onCancel={() => setAsking(false)}
        />
      )}
    </article>
  );
}

function exportWork(format: Format, packaging: 'zip' | 'folder', progress: ExportProgress | null): Work {
  const choice = FORMAT_CHOICES.find((c) => c.format === format);
  const label = choice?.label ?? format;
  const each = choice?.each ?? format;
  const place = packaging === 'zip' ? 'the ZIP file' : 'the folder';
  const ifInterrupted = `Stopping it part-way leaves the export unfinished; your ${T.journal} is not changed.`;
  if (!isDocument(format)) {
    return {
      title: 'Exporting your data',
      lead: `Writing your ${T.journal} as ${label} to ${place}.`,
      steps: ['Exporting'],
      step: 0,
      ifInterrupted,
    };
  }
  const steps = ['Checking your password', `Making each ${each}`, `Writing ${place}`];
  if (progress === null) return { title: 'Exporting your data', lead: `Checking your password.`, steps, step: 0, ifInterrupted };
  if (progress.phase === 'writing') {
    return { title: 'Exporting your data', lead: `Writing ${place}.`, steps, step: 2, ifInterrupted };
  }
  const counted = { done: progress.done, total: progress.total };
  return {
    title: 'Exporting your data',
    lead: `Making each ${each}… ${sayProgress(counted)} entries`,
    steps,
    step: 1,
    ifInterrupted,
    progress: counted,
  };
}

export function ReadableExport({
  transport,
  notebook,
}: {
  transport: Transport;
  notebook?: ExportedNotebook | undefined;
}) {
  const [format, setFormat] = useState<Format>('json');
  const exportDocuments = documentsExporter();
  const offered = FORMAT_CHOICES.filter(
    (choice) => !isDocument(choice.format) || (exportDocuments !== undefined && notebook === undefined),
  );
  const [packaging, setPackaging] = useState<'zip' | 'folder'>('zip');
  const [encryptZip, setEncryptZip] = useState(true);
  const [passphrase, setPassphrase] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState('');
  const [copied, setCopied] = useState(false);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState('');
  const [done, setDone] = useState<ExportResponse | null>(null);
  const [working, setWorking] = useState<Work | null>(null);

  const [path, setPath] = useState('');
  const wholeEstimate = useExportEstimate(transport);
  const estimate = notebook === undefined || wholeEstimate === undefined ? wholeEstimate : { bytes: 1, known: false };

  const { destination, showing } = useDestinationCheck(transport, path, estimate?.bytes, packaging === 'zip' ? 'file' : 'folder');

  const locking = packaging === 'zip' && encryptZip;
  const confirmed = passphrase !== null && normalise(confirmation) === passphrase;
  const owed = locking && !confirmed;

  const confirmField = useRef<HTMLInputElement>(null);
  const [nudged, setNudged] = useState(false);
  const [flashing, setFlashing] = useState(false);
  const exportPressed = (): void => {
    if (!owed) {
      setAsking(true);
      return;
    }
    setNudged(true);
    setFlashing(true);
    if (typeof confirmField.current?.scrollIntoView === 'function') {
      confirmField.current.scrollIntoView({ block: 'center', behavior: 'smooth' });
    }
    confirmField.current?.focus({ preventScroll: true });
  };

  const choosePackaging = (next: 'zip' | 'folder'): void => {
    if (next !== packaging) setPath('');
    setPackaging(next);
    if (next === 'zip' && packaging !== 'zip') lockOn();
  };

  const mint = async (): Promise<void> => {
    setFailed('');
    try {
      const minted = await call<ExportLockResponse>(transport, 'POST', '/vault/export/lock-passphrase');
      setPassphrase(minted.passphrase);
      setConfirmation('');
      setCopied(false);
    } catch {
      setEncryptZip(false);
      setFailed('A passphrase could not be made. The ZIP can still be written without one.');
    }
  };

  const unlock = (): void => {
    setEncryptZip(false);
    setPassphrase(null);
    setConfirmation('');
    setCopied(false);
  };

  const lockOn = (): void => {
    setEncryptZip(true);
    setPassphrase(null);
    setConfirmation('');
    setCopied(false);
    void mint();
  };

  useEffect(() => lockOn(), []);

  const pick = (): void => {
    setFailed('');
    void (packaging === 'folder' ? chooseExportFolder() : chooseExportFile())?.then((chosen) => {
      if (chosen !== null && chosen !== undefined) setPath(chosen);
    });
  };

  const run = async (password: string, keyPin?: string): Promise<string | null> => {
    setFailed('');
    setDone(null);
    if (isDocument(format)) return runDocuments(password, format, keyPin);
    setWorking(exportWork(format, packaging, null));
    try {
      const report = await call<ExportResponse>(transport, 'POST', '/vault/export', {
        password,
        ...(keyPin === undefined ? {} : { keyPin }),
        destination: path,
        format,
        encrypted: false,
        acknowledgedPlaintext: true,
        packaging,
        ...(locking && passphrase !== null ? { zipPassphrase: passphrase } : {}),
        ...(notebook === undefined ? {} : { notebookId: notebook.docId }),
      });
      setDone(report);
      setAsking(false);
      if (packaging === 'zip') lockOn();
      else unlock();
      setPath('');
      return null;
    } catch (error) {
      if (needsKeyPin(error) !== null) return NEEDS_KEY_PIN;
      const cause = causeOf(error);
      if (cause !== null) return `The files could not be written. ${cause}`;
      return REFUSED;
    } finally {
      setWorking(null);
    }
  };

  const runDocuments = async (
    password: string,
    documentFormat: 'pdf' | 'odt' | 'docx' | 'html',
    keyPin?: string,
  ): Promise<string | null> => {
    if (exportDocuments === undefined) return REFUSED;
    setWorking(exportWork(documentFormat, packaging, null));
    const stop = onExportProgress((progress) => setWorking(exportWork(documentFormat, packaging, progress)));
    const reply = await exportDocuments({
      password,
      ...(keyPin === undefined ? {} : { keyPin }),
      destination: path,
      format: documentFormat,
      packaging,
      ...(locking && passphrase !== null ? { zipPassphrase: passphrase } : {}),
    }).finally(() => {
      stop();
      setWorking(null);
    });
    if (reply.outcome === 'refused') return REFUSED;
    if (reply.outcome === 'key-pin') return NEEDS_KEY_PIN;
    setAsking(false);
    if (reply.outcome === 'failed') {
      setFailed(reply.reason);
      return null;
    }
    setDone({ files: reply.files, bytes: reply.bytes, encrypted: false, locked: reply.locked });
    if (packaging === 'zip') lockOn();
    else unlock();
    setPath('');
    return null;
  };

  return (
    <article className="card">
      <h4>Use your data outside {T.App}</h4>
      <p className="hint">
        {notebook === undefined ? (
          <>Export your {T.journal} in standard formats that other apps can open and use.</>
        ) : (
          `Export ${notebook.title} in standard formats that other apps can open and use.`
        )}
      </p>

      <fieldset className="choices">
        <legend className="choice-label">Format</legend>
        <div className="export-formats">
          {offered.map((choice) => (
            <label className="choice" key={choice.format}>
              <input type="radio" name="export-format" checked={format === choice.format} onChange={() => setFormat(choice.format)} />
              <span>
                <FormatIcon format={choice.format} />
                <span className="choice-label">{choice.label}</span>
                <span className="hint">{choice.hint}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <fieldset className="choices">
        <legend className="choice-label">Save as</legend>
        <div className="choice-card">
          <label className="choice">
            <input type="radio" name="export-packaging" checked={packaging === 'zip'} onChange={() => choosePackaging('zip')} />
            <span>
              <span className="choice-label">ZIP file</span>
              <span className="hint">Saves everything together in one file.</span>
            </span>
          </label>
          {packaging === 'zip' && (
            <div className="choice-body">
              <label className="setting-switch">
                <span>
                  <span className="choice-label">Protect the ZIP with a passphrase</span>
                  <span className="hint">Encrypts the ZIP so a passphrase is required to open it.</span>
                  <span className="hint">Uses AES-256 encryption.</span>
                </span>
                <input
                  type="checkbox"
                  role="switch"
                  className="switch"
                  checked={encryptZip}
                  onChange={(event) => {
                    if (event.currentTarget.checked) {
                      setEncryptZip(true);
                      void mint();
                    } else {
                      unlock();
                    }
                  }}
                />
              </label>
              {encryptZip && (
                <div className="choices nested">
                  <label>
                    Passphrase
                    <span className="passphrase-row">
                      <input
                        type="text"
                        readOnly
                        value={passphrase ?? 'Making one…'}
                        className="passphrase"
                        aria-describedby="passphrase-note"
                      />
                      <button
                        type="button"
                        className="secondary"
                        disabled={passphrase === null}
                        onClick={() => {
                          if (passphrase === null) return;
                          setCopied(copyText(passphrase));
                        }}
                      >
                        {copied ? 'Copied' : 'Copy'}
                      </button>
                    </span>
                  </label>
                  <button
                    type="button"
                    className="link regenerate"
                    disabled={passphrase === null}
                    onClick={() => {
                      setPassphrase(null);
                      void mint();
                    }}
                  >
                    <svg viewBox="0 0 24 24" width="14" height="14" aria-hidden="true" fill="none"
                         stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="M20 11a8 8 0 1 0-2.3 5.7" />
                      <path d="M20 4v7h-7" />
                    </svg>
                    Generate new passphrase
                  </button>
                  <p className="hint" id="passphrase-note">
                    Keep this passphrase somewhere safe. {T.App} does not save it and cannot recover
                    it.
                  </p>
                  <label>
                    Confirm passphrase
                    <input
                      ref={confirmField}
                      type="text"
                      value={confirmation}
                      autoComplete="off"
                      spellCheck={false}
                      aria-invalid={nudged && !confirmed}
                      aria-describedby={nudged && !confirmed ? 'confirm-owed' : undefined}
                      className={flashing ? 'nudge-flash' : undefined}
                      onAnimationEnd={() => setFlashing(false)}
                      onChange={(event) => setConfirmation(event.target.value)}
                    />
                  </label>
                  {nudged && !confirmed ? (
                    <p className="failed" id="confirm-owed" role="alert">
                      {confirmation === ''
                        ? 'Type the passphrase again to continue.'
                        : 'That is not the same passphrase yet. Type it again to continue.'}
                    </p>
                  ) : (
                    confirmation !== '' &&
                    !confirmed && <p className="hint">That is not the same passphrase yet.</p>
                  )}
                  <p className="hint">
                    Encrypted ZIP files may require an app such as 7-Zip, Keka, WinRAR or PeaZip.
                  </p>
                  <p className="hint">
                    The names of the files inside stay readable. Only their contents are locked.
                  </p>
                </div>
              )}
              {!encryptZip && (
                <Callout
                  tone="warn"
                  title="Without a passphrase"
                  aside="For extra privacy, you can turn on passphrase protection."
                >
                  Anyone who has access to this ZIP can open and read its contents.
                </Callout>
              )}
            </div>
          )}
        </div>
        <div className="choice-card">
          <label className="choice">
            <input
              type="radio"
              name="export-packaging"
              checked={packaging === 'folder'}
              onChange={() => {
                choosePackaging('folder');
                unlock();
              }}
            />
            <span>
              <span className="choice-label">Folder</span>
              <span className="hint">Saves the exported files directly into a folder.</span>
            </span>
          </label>
          {packaging === 'folder' && (
            <div className="choice-body bare">
              <Callout
                tone="warn"
                title="Files in this folder are not locked"
                aside="If you prefer one protected file, choose ZIP with a passphrase."
              >
                They are saved as regular files, so anyone who can access this folder may be able to
                open them.
              </Callout>
            </div>
          )}
        </div>
      </fieldset>

      <fieldset className="choices">
        <legend className="choice-label">Save to</legend>
        <SaveLocation
          path={path}
          kind={packaging === 'zip' ? 'file' : 'folder'}
          showing={showing}
          destination={destination}
          onPick={canChooseExportPlace(packaging) ? pick : undefined}
          mark={(size) =>
            packaging === 'zip' ? <ZipMark size={size} locked={locking} /> : <FolderMark size={size} />
          }
          pickLabel={packaging === 'zip' ? 'Select where to save the ZIP…' : 'Select export folder…'}
          pickAgainLabel={packaging === 'zip' ? 'Select a different place…' : 'Select a different folder…'}
          sizeLine={
            estimate === undefined
              ? undefined
              : `${packaging === 'zip' ? (locking ? 'Protected ZIP file' : 'ZIP file') : `${FORMAT_NAMES[format]} files`}${
                  estimate.known ? `, about ${mb(estimate.bytes)}` : ''
                }`
          }
          unknownDetail="This place could not be checked in advance. Exporting may still work."
          owed={passphrase !== null && owed ? 'Confirm the passphrase above to export.' : undefined}
          action={
            <button type="button" className="emphasis" onClick={exportPressed}>
              {packaging === 'folder'
                ? 'Export as folder'
                : `Export ${FORMAT_NAMES[format]} in ${locking ? 'locked' : 'unlocked'} ZIP`}
            </button>
          }
        />
      </fieldset>

      {failed !== '' && (
        <p className="failed" role="alert">
          {failed}
        </p>
      )}
      {done !== null && (
        <p className="hint" role="status">
          {writtenLine(done)}
        </p>
      )}
      {asking && (
        <PasswordConfirm
          title="Export your data"
          lead="Confirm to continue exporting your data."
          confirmLabel="Export"
          busyLabel="Exporting…"
          onConfirm={run}
          onCancel={() => setAsking(false)}
        />
      )}
      {working !== null && <WorkModal work={working} />}
    </article>
  );
}
