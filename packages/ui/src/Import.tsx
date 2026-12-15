import type { ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { IMPORT_SOURCES, IMPORT_SOURCE_ORDER, type ImportSourceApp } from '@wrenmi/api-contract';
import type {
  ConnectWaitingResponse,
  ListNotebooksResponse,
  ImportIdentifyResponse,
  ImportPreviewResponse,
  ImportResponse,
  ImportRunList,
  ImportRunSummary,
  ImportWaitingResponse,
  UndoImportResponse,
  WaitingJournal,
} from '@wrenmi/api-contract';

import { ImportReview } from './ImportReview.js';
import { DoneMark, FailMark, Toast } from './Toast.js';
import { WorkModal, type Work } from './WorkModal.js';
import { BATCH, COUNTED_FROM, deletingWork, inBatches } from './batches.js';
import { CheckCard, ChosenPath, FileMark, FolderMark, ZipMark, type Showing } from './SaveLocation.js';
import { ApiCallError, call, chooseArchive, chooseImportFolder, chooseImports, type Transport } from './transport.js';
import { T } from './terms.js';
import { count, dateTime } from './format.js';
import { PasswordInput } from './PasswordInput.js';
import { Disclosure } from './Settings.js';
import { copyText } from './copy.js';

const WRONG_SECRET = new Set(['ARCHIVE_DID_NOT_OPEN', 'IMPORT_PASSPHRASE_WRONG', 'IMPORT_SOURCE_LOCKED']);

type Refusal = { wrongSecret: boolean; code: string; said: string };

function refusalOf(error: unknown, app: ImportSourceApp): Refusal {
  const code = error instanceof ApiCallError ? error.code : '';
  const detail = error instanceof ApiCallError ? error.detail : '';
  return { wrongSecret: WRONG_SECRET.has(code), code, said: explain(code, app, detail) };
}

function joplinRefusal(detail: string): string {
  if (/Joplin seems to be open/.test(detail)) return 'Joplin seems to be open. Quit Joplin, then choose its folder again.';
  if (/database is version/.test(detail)) {
    return 'This version of Joplin is not supported. Export a JEX file from Joplin instead: File › Export all › JEX.';
  }
  if (/sync folder is format/.test(detail)) {
    return 'This Joplin sync folder is not supported. Choose Joplin’s own folder on this computer, or a JEX file: File › Export all › JEX.';
  }
  if (/newer Joplin/.test(detail)) {
    return 'These notes use a newer Joplin encryption that is not supported. Choose Joplin’s own folder on this computer, or a JEX file: File › Export all › JEX. Neither needs a password.';
  }
  if (/older Joplin/.test(detail)) {
    return `These notes were encrypted by an older version of Joplin, which ${T.App} cannot read from a sync folder yet. If Joplin is on this computer, choose its own folder (.config/joplin-desktop) or a JEX export instead: neither needs a password. If it is not, install Joplin, connect it to this sync folder with your password, let it finish syncing, then do the same.`;
  }
  if (/damaged|does not decrypt|cut short/.test(detail)) return 'Some of this Joplin data is damaged, so nothing was read from it.';
  if (/Markdown export comes in as Obsidian/.test(detail)) {
    return 'This is not Joplin’s profile folder, sync folder or RAW export. For Joplin’s Markdown export, choose Markdown under Import from.';
  }
  return `This is not a Joplin export, sync folder or profile folder that ${T.App} can read.`;
}

function explain(code: string, app: ImportSourceApp, detail = ''): string {
  if (code === 'NOT_AN_EXPORT' && app === 'joplin') return joplinRefusal(detail);
  if (code === 'IMPORT_WRONG_SOURCE') {
    return `This is not ${SOURCES[app].an} export. Choose the app it came from under Import from.`;
  }
  if (code === 'IMPORT_OUT_OF_BOUNDS') {
    return 'This file is beyond what any export holds, so nothing was read from it. Check that you chose the export itself.';
  }
  if (code === 'NOT_AN_EXPORT') {
    return `That is not ${T.aApp} transfer file or JSON export. For ${T.aApp} Markdown export, choose Markdown under Import from.`;
  }
  if (code === 'IMPORT_TOO_LARGE') {
    return `This ${T.journal} does not have room for the writing in that export. Make the ${T.container} bigger, or import fewer entries.`;
  }
  return 'That export could not be read.';
}

interface Route {
  readonly name: string;
  readonly how: string;
  readonly asks: string | null;
}

export const SOURCES: Readonly<
  Record<
    ImportSourceApp,
    {
      readonly name: string;
      readonly an: string;
      readonly line: string;
      readonly routes: readonly Route[];
      readonly brings: string;
      readonly leaves?: string;
      readonly note?: string;
      readonly several?: boolean;
      readonly folder?: boolean;
    }
  >
> = {
  wrenmi: {
    name: T.App,
    an: T.aApp,
    line: `Another ${T.journal}: a transfer file or a JSON export.`,
    routes: [
      {
        name: 'A transfer file',
        how: `In the other ${T.journal}: Settings › Export › Encrypted copy.`,
        asks: `the other ${T.journal}’s password`,
      },
      {
        name: 'A JSON export, or the ZIP it came in',
        how: 'Settings › Export › Readable copy, as JSON. No need to unzip it first.',
        asks: `the passphrase ${T.App} showed, if the ZIP is protected`,
      },
    ],
    brings: 'Everything: entries, notebooks, tags, pictures, bookmarks, icons and earlier versions.',
    note: `${T.AApp} Markdown export comes in under Markdown.`,
  },
  dayone: {
    name: 'Day One',
    an: 'a Day One',
    line: 'Day One’s JSON export, with its pictures.',
    routes: [
      {
        name: 'Day One’s JSON export',
        how: `In Day One, export as JSON: the ZIP it makes, or the folder it unzips to. Day One makes one ZIP for each ${T.journal}: select them all at once to bring them in together, with the links between them.`,
        asks: null,
      },
    ],
    brings: 'Entries, with their pictures.',
    leaves: 'Videos, audio and PDFs. Each stays in its entry as written.',
    several: true,
  },
  markdown: {
    name: 'Markdown',
    an: 'a Markdown',
    line: 'Markdown notes from any app: the files, their folder or a ZIP.',
    routes: [
      {
        name: 'The folder they are in',
        how: 'Folders inside it become notebooks inside the import’s notebook.',
        asks: null,
      },
      {
        name: 'A ZIP of that folder',
        how: 'No need to unzip it first.',
        asks: 'its passphrase, if the ZIP is protected',
      },
      {
        name: 'The .md files themselves',
        how: 'Select one or several. Pictures they show come only with the folder.',
        asks: null,
      },
    ],
    brings: `Notes, the links between them, and the pictures they show. From ${T.aApp} Markdown export, also its notebooks, dates, tags, custom fields and trash.`,
    leaves: 'Bookmarks, icons and earlier versions.',
    several: true,
    folder: true,
  },
  obsidian: {
    name: 'Obsidian',
    an: 'an Obsidian',
    line: 'An Obsidian vault, with its links, properties and bookmarks.',
    routes: [
      {
        name: 'The Obsidian vault’s folder',
        how: 'The folder your Obsidian vault is kept in, which Obsidian shows when you switch between them.',
        asks: null,
      },
      {
        name: 'A ZIP of the Obsidian vault',
        how: 'No need to unzip it first.',
        asks: 'its passphrase, if the ZIP is protected',
      },
    ],
    brings: 'Notes, folders as notebooks, links, pictures, and bookmarks.',
    leaves: 'Canvas files and Obsidian’s own settings.',
    folder: true,
  },
  joplin: {
    name: 'Joplin',
    an: 'a Joplin',
    line: 'Notes, notebooks, tags and pictures, from a JEX file or Joplin itself.',
    routes: [
      {
        name: 'Joplin on this computer',
        how: 'Quit Joplin, then select its folder: the folder chooser opens on it, .config/joplin-desktop in your home folder.',
        asks: null,
      },
      {
        name: 'A JEX file',
        how: 'In Joplin: File › Export all › JEX.',
        asks: null,
      },
      {
        name: 'The folder Joplin syncs to, or a ZIP of it',
        how: 'For when Joplin is not on this computer.',
        asks: 'your Joplin password, if Joplin’s encryption is on',
      },
    ],
    brings: 'Notes, notebooks with their emoji, tags, links and pictures.',
    note: 'Joplin’s Markdown export comes in under Markdown.',
    folder: true,
  },
};

function WhereToFind({ app }: { app: ImportSourceApp }) {
  const { routes, brings, leaves, note } = SOURCES[app];
  return (
    <section className="import-routes" aria-label="Where to find it">
      <h5>Where to find it</h5>
      <ol>
        {routes.map((route) => (
          <li key={route.name}>
            <strong>{route.name}.</strong> {route.how}{' '}
            <span className="import-route-asks">{route.asks === null ? 'No password.' : `Asks for ${route.asks}.`}</span>
          </li>
        ))}
      </ol>
      <p className="hint">
        <strong>Brings in:</strong> {brings}
      </p>
      {leaves !== undefined && (
        <p className="hint">
          <strong>Leaves behind:</strong> {leaves}
        </p>
      )}
      {note !== undefined && <p className="hint">{note}</p>}
    </section>
  );
}

const SOURCE_MARKS: Readonly<Record<Exclude<ImportSourceApp, 'wrenmi'>, ReactNode>> = {
  dayone: (
    <>
      <path d="M8 2v3" />
      <path d="M16 2v3" />
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <path d="M3 9h18" />
      <path d="M8 13h.01" />
      <path d="M12 13h.01" />
      <path d="M16 13h.01" />
      <path d="M8 17h.01" />
      <path d="M12 17h.01" />
    </>
  ),
  markdown: (
    <>
      <path d="M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z" />
      <path d="M14 2v5a1 1 0 0 0 1 1h5" />
      <path d="M7.5 17.5v-5l2 2.5 2-2.5v5" />
      <path d="M15 12.5v5" />
      <path d="m13.25 15.75 1.75 1.75 1.75-1.75" />
    </>
  ),
  obsidian: (
    <>
      <path d="M10.5 3 8 9l4 13 4-13-2.5-6" />
      <path d="M17 3a2 2 0 0 1 1.6.8l3 4a2 2 0 0 1 .013 2.382l-7.99 10.986a2 2 0 0 1-3.247 0l-7.99-10.986A2 2 0 0 1 2.4 7.8l2.998-3.997A2 2 0 0 1 7 3z" />
      <path d="M2 9h20" />
    </>
  ),
  joplin: (
    <>
      <path d="M2 6h4" />
      <path d="M2 10h4" />
      <path d="M2 14h4" />
      <path d="M2 18h4" />
      <rect width="16" height="20" x="4" y="2" rx="2" />
      <path d="M16 2v20" />
    </>
  ),
};

function ImportSourcePicker({
  chosen,
  onChoose,
}: {
  chosen: ImportSourceApp;
  onChoose: (app: ImportSourceApp) => void;
}) {
  return (
    <article className="card">
      <h4>Import from</h4>
      <p className="hint">Choose the app the export came from. {T.App} checks the file against it.</p>
      <div className="import-sources" role="radiogroup" aria-label="Import from">
        {IMPORT_SOURCE_ORDER.map((app) => (
          <label key={app} className="choice">
            <input
              type="radio"
              name="import-source"
              value={app}
              checked={chosen === app}
              disabled={!IMPORT_SOURCES[app].available}
              onChange={() => onChoose(app)}
            />
            <span className="source-mark" aria-hidden="true">
              {app === 'wrenmi' ? (
                <span className="source-icon app-mark" />
              ) : (
                <svg
                  className="source-icon"
                  viewBox="0 0 24 24"
                  width="30"
                  height="30"
                  focusable="false"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  {SOURCE_MARKS[app]}
                </svg>
              )}
            </span>
            <span>
              <span className="choice-label">{SOURCES[app].name}</span>
              <span className="hint">{SOURCES[app].line}</span>
            </span>
          </label>
        ))}
      </div>
    </article>
  );
}

function chosenName(speaking: string, first: string, more: readonly string[]): string {
  const base = (path: string): string => path.split(/[\\/]/).pop() ?? '';
  if (more.length === 0) return base(first);
  const others = more.length;
  return `${base(speaking)} and ${String(others)} more ${others === 1 ? 'file' : 'files'}`;
}

const KIND_LABELS: Readonly<Record<ImportIdentifyResponse['kind'], string>> = {
  archive: `${T.App} transfer file · encrypted`,
  json: `${T.App} JSON export`,
  dayone: 'Day One export',
  obsidian: 'Obsidian vault',
  joplin: 'Joplin export or profile',
  'joplin-encrypted': 'Joplin sync folder · encrypted',
  markdown: 'Markdown notes',
  'locked-zip': `${T.App} export · ZIP protected with a passphrase`,
  'too-large': 'Larger than any export',
  unknown: `Not a file ${T.App} recognises`,
};

function blockedBy(kind: ImportIdentifyResponse | null, app: ImportSourceApp): string | null {
  if (kind === null) return null;
  if (kind.kind === 'too-large') {
    return `This file is larger than any export, so ${T.App} will not read it. Check that you chose the export itself.`;
  }
  if (kind.kind === 'markdown' && app === 'wrenmi') {
    return 'This is a Markdown export. Choose Markdown under Import from.';
  }
  if (kind.kind === 'markdown' && app === 'joplin') {
    return 'This looks like Joplin’s Markdown export. Choose Markdown under Import from, or use a JEX file to keep tags, dates, locations and links.';
  }
  if (kind.app !== null && kind.app !== app) {
    return `This is ${SOURCES[kind.app].an} export. Choose ${SOURCES[kind.app].name} under Import from, and it will be checked again.`;
  }
  if ((kind.kind === 'markdown' && app !== 'markdown' && app !== 'obsidian') || kind.kind === 'unknown') {
    return `This is not a file ${T.App} recognises as ${SOURCES[app].an} export.`;
  }
  if (!kind.accepted) return `${SOURCES[app].name} exports do not come as this kind of file.`;
  return null;
}

type Stage =
  | { at: 'none' }
  | { at: 'identifying' }
  | { at: 'identified' }
  | { at: 'opening' }
  | { at: 'refused'; refusal: Refusal }
  | { at: 'reviewing'; preview: ImportPreviewResponse };

function importShowing(kind: ImportIdentifyResponse | null, stage: Stage, app: ImportSourceApp): Showing {
  if (stage.at === 'identifying' || stage.at === 'opening') return 'checking';
  if (stage.at === 'refused') return 'blocked';
  if (kind === null) return 'unknown';
  return blockedBy(kind, app) === null ? 'ok' : 'blocked';
}

function statusLine(kind: ImportIdentifyResponse | null, stage: Stage, showing: Showing, password: string): string {
  if (stage.at === 'identifying') return 'Checking this file';
  if (stage.at === 'opening') return 'Opening this file';
  if (stage.at === 'refused' && stage.refusal.wrongSecret) {
    if (password === '') return 'This file needs a password';
    if (kind?.kind === 'joplin-encrypted') return 'Wrong password';
    return kind?.kind === 'locked-zip' ? 'Wrong passphrase' : 'Wrong password, or this file is damaged';
  }
  if (showing === 'blocked') return 'Cannot import this file';
  if (showing === 'unknown') return 'Not checked';
  if (stage.at === 'identified' && kind?.needsPassword === true) {
    return kind.kind === 'joplin-encrypted' ? 'Needs your Joplin password' : 'Needs its password';
  }
  return 'Ready to import';
}

function secretAsk(kind: ImportIdentifyResponse | null, app: ImportSourceApp = 'wrenmi'): string {
  if (kind?.kind === 'locked-zip' && app === 'obsidian') return 'Type the passphrase the ZIP was protected with, then press Enter.';
  if (kind?.kind === 'locked-zip') {
    return `Type the passphrase ${T.App} generated when the export was made, not this ${T.journal}’s password, then press Enter.`;
  }
  if (kind?.kind === 'archive') {
    return `Type the password that protected the ${T.journal} when this transfer file was created, then press Enter.`;
  }
  if (kind?.kind === 'joplin-encrypted') {
    return 'Type the password you chose for encryption in Joplin, then press Enter.';
  }
  return 'If this file has a password or passphrase, type it below. Then press Enter.';
}

function detailLine(kind: ImportIdentifyResponse | null, stage: Stage, app: ImportSourceApp): string {
  if (stage.at === 'identifying') return `Making sure this is an export ${T.App} can import.`;
  if (stage.at === 'opening') return 'Reading the export to show what it would add. Nothing is added yet.';
  if (stage.at === 'refused') return stage.refusal.wrongSecret ? secretAsk(kind, app) : stage.refusal.said;
  if (kind === null) return `This file could not be checked in advance. ${secretAsk(null)}`;
  const blocked = blockedBy(kind, app);
  if (blocked !== null) return blocked;
  switch (kind.kind) {
    case 'markdown':
    case 'unknown':
    case 'too-large':
      return '';
    case 'archive':
    case 'locked-zip':
    case 'joplin-encrypted':
      return secretAsk(kind, app);
    case 'json':
    case 'dayone':
    case 'obsidian':
    case 'joplin':
      return 'No password needed.';
  }
}

function markFor(kind: ImportIdentifyResponse | null, source: string, size: number, folder: boolean) {
  if (folder) return <FolderMark size={size} />;
  if (kind?.kind === 'locked-zip') return <ZipMark size={size} locked />;
  return /\.zip$/i.test(source) ? <ZipMark size={size} /> : <FileMark size={size} />;
}

export function Import({
  transport,
  initialApp,
  onImported,
}: {
  transport: Transport;
  initialApp?: ImportSourceApp | undefined;
  onImported: () => void;
}) {
  const [app, setApp] = useState<ImportSourceApp>(
    initialApp !== undefined && IMPORT_SOURCES[initialApp].available ? initialApp : 'wrenmi',
  );
  const [source, setSource] = useState('');
  const [more, setMore] = useState<readonly string[]>([]);
  const [kind, setKind] = useState<ImportIdentifyResponse | null>(null);
  const [kindOf, setKindOf] = useState('');
  const [password, setPassword] = useState('');
  const [isFolder, setIsFolder] = useState(false);
  const [stage, setStage] = useState<Stage>({ at: 'none' });
  const [done, setDone] = useState<ImportResponse | null>(null);
  const [undoneCount, setUndoneCount] = useState(0);
  const [failure, setFailure] = useState<{ reason: string | null; count: number } | null>(null);
  const failed = (reason: string | null): void => {
    setDone(null);
    setFailure((was) => ({ reason, count: (was?.count ?? 0) + 1 }));
  };
  const choice = useRef(0);

  const reset = (): void => {
    choice.current += 1;
    setSource('');
    setMore([]);
    setKind(null);
    setKindOf('');
    setPassword('');
    setIsFolder(false);
    setStage({ at: 'none' });
  };

  const open = async (chosen: readonly string[], secret: string, mine: number, from = app): Promise<void> => {
    setStage({ at: 'opening' });
    try {
      const preview = await call<ImportPreviewResponse>(transport, 'POST', '/vault/import/preview', {
        app: from,
        source: chosen[0],
        ...(chosen.length > 1 ? { more: chosen.slice(1) } : {}),
        ...(secret === '' ? {} : { password: secret }),
      });
      if (choice.current === mine) setStage({ at: 'reviewing', preview });
    } catch (error) {
      if (choice.current === mine) setStage({ at: 'refused', refusal: refusalOf(error, from) });
    }
  };

  const choose = async (chosen: readonly string[], from = app): Promise<void> => {
    if (chosen.length === 0) return;
    choice.current += 1;
    const mine = choice.current;
    setSource(chosen[0]!);
    setMore(chosen.slice(1));
    setKind(null);
    setKindOf(chosen[0]!);
    setPassword('');
    setDone(null);
    setFailure(null);
    setStage({ at: 'identifying' });
    const identify = async (path: string): Promise<ImportIdentifyResponse | null> => {
      try {
        return await call<ImportIdentifyResponse>(transport, 'POST', '/vault/import/identify', { app: from, source: path });
      } catch {
        return null;
      }
    };
    const found: { path: string; identity: ImportIdentifyResponse | null }[] = [];
    for (const path of chosen) found.push({ path, identity: await identify(path) });
    if (choice.current !== mine) return;
    const speaking =
      found.find((f) => f.identity !== null && (blockedBy(f.identity, from) !== null || (chosen.length > 1 && f.identity.needsPassword))) ??
      found[0]!;
    setKind(speaking.identity);
    setKindOf(speaking.path);
    setStage({ at: 'identified' });
    const ready = found.every((f) => f.identity !== null && blockedBy(f.identity, from) === null && !f.identity.needsPassword);
    if (ready) await open(chosen, '', mine, from);
  };

  const chooseApp = (next: ImportSourceApp): void => {
    setApp(next);
    if (source !== '' && stage.at !== 'opening') void choose([source, ...more], next);
  };

  const passwordAmongSeveral = more.length > 0 && kind?.needsPassword === true;
  const showing = passwordAmongSeveral && stage.at === 'identified' ? 'blocked' : importShowing(kind, stage, app);
  const refusedByKind = blockedBy(kind, app) !== null || passwordAmongSeveral;
  const several = SOURCES[app].several;
  const asksSecret =
    source !== '' && stage.at !== 'identifying' && !refusedByKind && (kind === null || kind.needsPassword);
  const wrongSecret = stage.at === 'refused' && stage.refusal.wrongSecret;

  return (
    <>
      <ImportSourcePicker chosen={app} onChoose={chooseApp} />
      <article className="card">
        <h4>Import into this {T.journal}</h4>
        <p className="hint">
          Imported entries go into a new notebook. Nothing already here moves, and importing the
          same file again skips what is already here.
        </p>
        <WhereToFind app={app} />
        <div className="save-location">
          <div className="chooser">
            <button
              type="button"
              className="pick-place"
              disabled={stage.at === 'opening'}
              onClick={() => {
                if (several) {
                  void chooseImports()?.then((chosen) => {
                    if (chosen === null || chosen === undefined) return;
                    setIsFolder(false);
                    void choose(chosen);
                  });
                  return;
                }
                void chooseArchive()?.then((chosen) => {
                  if (chosen === null || chosen === undefined) return;
                  setIsFolder(false);
                  void choose([chosen]);
                });
              }}
            >
              <span className="pick-mark" aria-hidden="true">
                <FileMark />
              </span>
              {several
                ? source === ''
                  ? 'Select files to import…'
                  : 'Select different files…'
                : source === ''
                  ? 'Select file to import…'
                  : 'Select a different file…'}
            </button>
            {SOURCES[app].folder === true && (
              <button
                type="button"
                className="pick-place"
                disabled={stage.at === 'opening'}
                onClick={() => {
                  void chooseImportFolder(app === 'joplin' ? 'joplin' : undefined)?.then((chosen) => {
                    if (chosen === null || chosen === undefined) return;
                    setIsFolder(true);
                    void choose([chosen]);
                  });
                }}
              >
                <span className="pick-mark" aria-hidden="true">
                  <FileMark />
                </span>
                {source === '' ? 'Select folder to import…' : 'Select a different folder…'}
              </button>
            )}
            <ChosenPath path={source} empty={several ? 'No files selected' : 'No file selected'} />
          </div>

          {source !== '' && (
            <CheckCard
              showing={showing}
              mark={(size) => markFor(kind, kindOf, size, isFolder)}
              name={chosenName(kindOf, source, more)}
              sizeLine={
                kind === null || kind.kind === 'unknown'
                  ? undefined
                  : kind.kind === 'locked-zip' && app === 'obsidian'
                    ? 'ZIP protected with a passphrase'
                    : KIND_LABELS[kind.kind]
              }
              status={statusLine(kind, stage, showing, password)}
              detail={
                passwordAmongSeveral && stage.at === 'identified'
                  ? 'This file needs a password, so it is imported on its own. Select it by itself.'
                  : detailLine(kind, stage, app)
              }
            >
              {asksSecret && (
                <form
                  className="destination-field"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (stage.at === 'opening') return;
                    if (kind?.needsPassword === true && password === '') return;
                    void open([source, ...more], password, choice.current);
                  }}
                >
                  <label>
                    {kind?.kind === 'locked-zip'
                      ? 'Passphrase for this ZIP'
                      : kind?.kind === 'joplin-encrypted'
                        ? 'Joplin encryption password'
                        : 'Password for this file'}
                    <PasswordInput
                      value={password}
                      autoComplete="off"
                      spellCheck={false}
                      disabled={stage.at === 'opening'}
                      aria-invalid={wrongSecret}
                      onChange={(event) => setPassword(event.target.value)}
                    />
                  </label>
                  {kind?.kind === 'joplin-encrypted' && (
                    <p className="hint">
                      Your Joplin password is used only for this import and is not kept.
                    </p>
                  )}
                </form>
              )}
            </CheckCard>
          )}
        </div>

        <p className="hint">Nothing is added to this {T.journal} until you review and confirm the import.</p>
        {app === 'wrenmi' && (
          <p className="hint">
            <strong>Backups cannot be imported here.</strong> Open them from {T.App}&rsquo;s start
            screen.
          </p>
        )}
      </article>

      {stage.at === 'reviewing' && (
        <ImportReview
          transport={transport}
          name={chosenName(source, source, more)}
          preview={stage.preview}
          onDone={(report) => {
            reset();
            setFailure(null);
            setDone(report);
            onImported();
          }}
          onCancel={() => {
            void call(transport, 'POST', '/vault/import/review/close', {
              reviewId: stage.preview.reviewId,
            }).catch(() => undefined);
            reset();
          }}
          onGone={() => {
            reset();
            failed('The review closed before the import ran. Choose the file again.');
          }}
          onFailed={failed}
        />
      )}
      {failure !== null && (
        <Toast
          key={failure.count}
          tone="bad"
          mark={<FailMark />}
          title="Import failed"
          lifeMs={30_000}
          onClose={() => setFailure(null)}
        >
          <span>
            0 entries were imported{failure.reason === null ? '' : ` - ${failure.reason}`}
          </span>
        </Toast>
      )}

      {done !== null && <ImportDone report={done} onClose={() => setDone(null)} />}

      {app === 'dayone' && <WaitingFor transport={transport} changed={[done, undoneCount]} />}

      <ImportRuns
        transport={transport}
        changed={done}
        onUndone={() => {
          setUndoneCount((n) => n + 1);
          onImported();
        }}
      />

      {app === 'wrenmi' && (
        <Disclosure summary={`How to combine two ${T.journals}`}>
          <p className="hint">
            In the {T.journal} you want to move, create a transfer file from{' '}
            <strong>Settings › Export</strong>. Then open the {T.journal} you want to keep and
            import that file here, from <strong>{T.App}</strong>.
          </p>
          <p className="hint">
            Imported entries keep their original dates and are added to a new notebook, with their notebooks,
            tags and images.
          </p>
        </Disclosure>
      )}
    </>
  );
}

function WaitingFor({ transport, changed }: { transport: Transport; changed: unknown }) {
  const [journals, setJournals] = useState<readonly WaitingJournal[] | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [choosing, setChoosing] = useState<string | null>(null);
  const [notebooks, setNotebooks] = useState<readonly { docId: string; label: string }[]>([]);
  const [chosen, setChosen] = useState('');
  const [connected, setConnected] = useState(0);
  const [said, setSaid] = useState<string | null>(null);
  useEffect(() => {
    call<ImportWaitingResponse>(transport, 'GET', '/vault/import/waiting')
      .then((got) => setJournals(got.journals))
      .catch(() => setJournals([]));
  }, [transport, changed, connected]);

  const choose = (journal: string): void => {
    setChoosing(journal);
    setChosen('');
    setSaid(null);
    call<ListNotebooksResponse>(transport, 'GET', '/notebooks')
      .then((got) => {
        const children = new Map<string | null, typeof got.notebooks>();
        for (const notebook of got.notebooks) {
          const list = children.get(notebook.parentId) ?? [];
          list.push(notebook);
          children.set(notebook.parentId, list);
        }
        const out: { docId: string; label: string }[] = [];
        const walk = (parent: string | null, depth: number): void => {
          for (const notebook of [...(children.get(parent) ?? [])].sort((a, b) => a.title.localeCompare(b.title))) {
            out.push({ docId: notebook.docId, label: `${'\u00a0\u00a0'.repeat(depth)}${notebook.title}` });
            if (depth < 32) walk(notebook.docId, depth + 1);
          }
        };
        walk(null, 0);
        setNotebooks(out);
      })
      .catch(() => setNotebooks([]));
  };

  const connect = (journal: string): void => {
    if (chosen === '') return;
    call<ConnectWaitingResponse>(transport, 'POST', '/vault/import/waiting/connect', { journal, notebookId: chosen })
      .then((got) => {
        setChoosing(null);
        setSaid(`${count(got.linksConnected)} ${got.linksConnected === 1 ? 'link' : 'links'} connected.`);
        setConnected((n) => n + 1);
      })
      .catch(() => setSaid(`That notebook could not be connected. Try again.`));
  };

  if (journals === null || (journals.length === 0 && said === null)) return null;
  return (
    <article className="card">
      <h4>Waiting for</h4>
      {journals.length > 0 && (
        <p className="hint">
          Some Day One links point to these {T.journals}, which are not imported yet.
          Export each from Day One and select them above to connect the links. If you have imported one already, choose
          the notebook it became: Day One&rsquo;s export does not say which {T.journal} is which.
        </p>
      )}
      {said !== null && (
        <p className="hint" role="status">
          {said}
        </p>
      )}
      <ul className="import-runs" aria-label="Waiting for">
        {journals.map((journal) => (
          <li key={journal.journal ?? 'unknown'}>
            <span>
              <span className="choice-label">
                {journal.journal === null ? `A Day One ${T.journal}` : `Day One ${T.journal} ${journal.journal}`}
              </span>
              <span className="hint">
                {count(journal.links)} {journal.links === 1 ? 'link' : 'links'} from {journal.from.join(', ')}
              </span>
              {journal.address !== null && <span className="waiting-address">{journal.address}</span>}
            </span>
            {journal.journal !== null && choosing === journal.journal ? (
              <span className="import-run-confirm" role="group" aria-label={`Choose the notebook`}>
                <select
                  aria-label={`The notebook this ${T.journal} became`}
                  value={chosen}
                  onChange={(event) => setChosen(event.target.value)}
                >
                  <option value="">Choose a notebook…</option>
                  {notebooks.map((notebook) => (
                    <option key={notebook.docId} value={notebook.docId}>
                      {notebook.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={chosen === ''}
                  onClick={() => {
                    if (journal.journal !== null) connect(journal.journal);
                  }}
                >
                  Connect
                </button>
                <button type="button" className="secondary" onClick={() => setChoosing(null)}>
                  Cancel
                </button>
              </span>
            ) : (
              <span className="import-run-actions">
                {journal.journal !== null && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      if (journal.journal !== null) choose(journal.journal);
                    }}
                  >
                    Already imported…
                  </button>
                )}
                {journal.address !== null && (
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      if (journal.address !== null && copyText(journal.address)) setCopied(journal.address);
                    }}
                  >
                    {copied === journal.address ? 'Copied' : 'Copy address'}
                  </button>
                )}
              </span>
            )}
          </li>
        ))}
      </ul>
    </article>
  );
}

const SOURCE_NAMES: Readonly<Record<ImportRunSummary['source'], string>> = {
  wrenmi: `${T.App} export`,
  dayone: 'Day One export',
  obsidian: 'Obsidian vault',
  joplin: 'Joplin',
  markdown: 'Markdown',
};

function ImportRuns({ transport, changed, onUndone }: { transport: Transport; changed: unknown; onUndone: () => void }) {
  const [runs, setRuns] = useState<readonly ImportRunSummary[] | null>(null);
  const [undone, setUndone] = useState<{ report: UndoImportResponse; count: number } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [asking, setAsking] = useState<string | null>(null);

  const load = useCallback(async () => {
    const got = await call<ImportRunList>(transport, 'GET', '/vault/import/runs');
    setRuns(got.runs);
  }, [transport]);

  useEffect(() => {
    load().catch(() => setRuns([]));
  }, [load, changed]);

  const [counting, setCounting] = useState<Work | null>(null);

  const undo = (run: ImportRunSummary): void => {
    setBusy(run.runId);
    setAsking(null);
    const total = run.created + run.replaced;
    const show = (done: number) => {
      if (total >= COUNTED_FROM) setCounting(deletingWork('undo', 'Undoing the import', { done, total }));
    };
    show(0);
    const sum = { deleted: 0, restored: 0, untouched: 0, done: true };
    void inBatches(async () => {
      const got = await call<UndoImportResponse>(transport, 'POST', `/vault/import/runs/${run.runId}/undo`, { limit: BATCH });
      sum.deleted += got.deleted;
      sum.restored += got.restored;
      sum.untouched += got.untouched;
      return { count: got.deleted + got.restored + got.untouched, done: got.done };
    }, show)
      .then(() => {
        setUndone((was) => ({ report: sum, count: (was?.count ?? 0) + 1 }));
        onUndone();
        return load();
      })
      .catch(() => load())
      .finally(() => {
        setCounting(null);
        setBusy(null);
      });
  };

  const clear = (): void => {
    setBusy('clear');
    void call(transport, 'DELETE', '/vault/import/runs')
      .then(() => load())
      .catch(() => load())
      .finally(() => setBusy(null));
  };

  if (runs === null || runs.length === 0) return null;
  const gone = (run: ImportRunSummary): number => run.created + run.replaced - run.left;
  return (
    <article className="card">
      {counting !== null && <WorkModal work={counting} />}
      <h4>Recent imports</h4>
      <p className="hint">Imports made since this {T.journal} was unlocked. The list is cleared when it locks.</p>
      <p className="hint">
        Undoing an import deletes the entries it added for good and puts back any it replaced.
      </p>
      <ul className="import-runs" aria-label="Recent imports">
        {runs.map((run) => (
          <li key={run.runId}>
            <span>
              <span className="choice-label">{SOURCE_NAMES[run.source]}</span>
              <span className="hint">
                {dateTime(run.finishedAt)} · {count(run.created)} added
                {run.replaced > 0 && `, ${count(run.replaced)} replaced`}
                {run.notebookTitle !== null && ` · in “${run.notebookTitle}”`}
                {run.undoneAt === null && gone(run) > 0 && run.left > 0 && ` · ${count(gone(run))} deleted since`}
              </span>
            </span>
            {run.undoneAt === null && run.created + run.replaced > 0 && run.left === 0 ? (
              <span className="hint">Nothing left to undo: everything it added has been deleted since.</span>
            ) : run.undoneAt === null && asking === run.runId ? (
              <span className="import-run-confirm" role="group" aria-label="Confirm undo">
                <span className="hint">
                  {run.created + run.replaced === 0
                    ? 'Delete the notebooks it made for good?'
                    : gone(run) > 0
                      ? `Undo the ${count(run.left)} ${run.left === 1 ? 'entry' : 'entries'} still here, with the notebooks it made? What it added is deleted for good.`
                      : `Delete ${count(run.created)} ${run.created === 1 ? 'entry' : 'entries'} for good${
                        run.replaced > 0 ? ` and put back ${count(run.replaced)}` : ''
                      }, with the notebooks it made?`}
                </span>
                <button type="button" className="danger" disabled={busy !== null} onClick={() => undo(run)}>
                  Delete and undo
                </button>
                <button type="button" className="secondary" onClick={() => setAsking(null)}>
                  Cancel
                </button>
              </span>
            ) : run.undoneAt === null ? (
              <button
                type="button"
                className="secondary"
                disabled={busy !== null}
                onClick={() => setAsking(run.runId)}
              >
                Undo this import
              </button>
            ) : (
              <span className="hint">Undone {dateTime(run.undoneAt)}</span>
            )}
          </li>
        ))}
      </ul>
      <button type="button" className="secondary" disabled={busy !== null} onClick={clear}>
        Clear recent imports info
      </button>
      {undone !== null && (
        <Toast
          key={undone.count}
          tone="good"
          mark={<DoneMark />}
          title={undone.report.deleted + undone.report.restored === 0 ? 'Nothing left to undo' : 'Import undone'}
          lifeMs={30_000}
          onClose={() => setUndone(null)}
        >
          {undone.report.deleted + undone.report.restored === 0 ? (
            <span>Everything it added had been deleted already.</span>
          ) : (
            <span>
              {count(undone.report.deleted)} deleted for good
              {undone.report.restored > 0 && `, ${count(undone.report.restored)} put back as they were`}.
            </span>
          )}
          {undone.report.untouched > 0 && undone.report.deleted + undone.report.restored > 0 && (
            <span className="toast-small">
              {count(undone.report.untouched)} had been deleted since, and were left as they are.
            </span>
          )}
        </Toast>
      )}
    </article>
  );
}

const some = (n: number, what: string): string[] => (n > 0 ? [`${String(n)} ${what}`] : []);

function ImportDone({ report, onClose }: { report: ImportResponse; onClose: () => void }) {
  const counts = [
    `${String(report.entriesWritten)} added`,
    `${String(report.entriesSkipped)} already here`,
    ...some(report.entriesReplaced, 'replaced with the imported version'),
    ...some(report.entriesCopied, report.entriesCopied === 1 ? 'kept as a copy' : 'kept as copies'),
    ...some(report.attachmentsWritten, report.attachmentsWritten === 1 ? 'image copied' : 'images copied'),
    ...some(report.linksConnected ?? 0, report.linksConnected === 1 ? 'link connected' : 'links connected'),
  ].join(', ');
  return (
    <Toast tone="good" mark={<DoneMark />} title="Import complete" lifeMs={30_000} onClose={onClose}>
      {report.notebookTitle !== null ? (
        <span>
          Entries are now in “<span className="toast-name">{report.notebookTitle}</span>”.
        </span>
      ) : (
        report.entriesReplaced + report.entriesCopied === 0 && <span>Nothing new was added.</span>
      )}
      <span className="toast-small">{counts}</span>
      {report.attachmentsWithoutRoom > 0 && (
        <span className="toast-small">
          {report.attachmentsWithoutRoom} images did not fit and are placeholders. Make room and import the
          same export again to fill them in.
        </span>
      )}
    </Toast>
  );
}
