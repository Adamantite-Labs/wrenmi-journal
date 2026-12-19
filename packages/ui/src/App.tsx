import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import * as Y from 'yjs';

import type {
  AttachmentAbout,
  TagUsageResponse,
  DissolveNotebookResponse,
  EmptyTrashResponse,
  PurgeNotebookResponse,
  AttachmentMetadataPolicy,
  EntryDetail,
  EntryVersionList,
  EntrySectionsResponse,
  EntryMarkdown,
  FieldDefinition,
  FieldValue,
  FieldRolesResponse,
  ListFieldsResponse,
  WritingView,
  EntryLayout,
  EntrySort,
  ImageOptimisation,
  ImportSourceApp,
  EntrySummary,
  ListNotebooksResponse,
  ListPinsResponse,
  Notebook,
  PinItem,
  NotebookContentsResponse,
  ListEntriesResponse,
  ShortcutAction,
  SettingsResponse,
  Shortcuts,
  TagColour,
  TagsResponse,
  VaultStatusResponse,
  UnlockResponse,
  VaultUsageResponse,
  WebPictures,
} from '@wrenmi/api-contract';
import {
  DEFAULT_IMAGE_OPTIMISATION,
  DEFAULT_WEB_PICTURES,
  DEFAULT_SHORTCUTS,
  DEFAULT_VIEW,
  MAX_NOTEBOOK_DEPTH,
  SIDEBAR_MAX_PX,
  SIDEBAR_MIN_PX,
} from '@wrenmi/api-contract';

import {
  ApiCallError,
  call,
  canChooseContainer,
  chooseContainer,
  forgetResumeContainer,
  lastLock,
  resumeContainer,
  type LastLock,
  type Resume,
  type ResumeUntil,
  type Transport,
  type DocumentChoice,
  type ExportDocumentOutcome,
  attachmentSaver,
  attachmentsSaver,
  type SaveAttachmentOutcome,
  enterJournalWindow,
  readJournalWindow,
} from './transport.js';
import { applyAccent, applyColourScheme, applyTheme, applyTint, applyTypeface } from './appearance.js';
import { applyDateFormats } from './dates.js';
import { ExportDocument, UnencryptedQuestion, outcomeWords } from './ExportDocument.js';
import { DueShelf, TodoStrip, withoutRoles } from './Todo.js';
import { CreateContainer } from './CreateContainer.js';
import { clockTime, duration, mb, written } from './format.js';
import type { ScreenNotice } from './notice.js';
import { EntryHistory } from './EntryHistory.js';
import { RecoveryWordsOffer } from './RecoveryWordsOffer.js';
import { ExportNotebook } from './ExportNotebook.js';
import { BinIcon } from './BinIcon.js';
import { MoveDialog, movingRows, placesOf } from './MoveDialog.js';
import { spelling } from './spell-plugin.js';
import { ImportedLinks, WaitingLinks } from './ImportedDetails.js';
import { EntryFields } from './EntryFields.js';
import { fieldValuesIn, setValueInDoc } from './fields.js';
import { MarkdownEditor } from './MarkdownEditor.js';
import { RichEditor } from './RichEditor.js';
import type { IngestAnswers, IngestQuestions, IngestReport, TooLarge } from './ingest.js';
import { SandboxNotice } from './SandboxNotice.js';
import { UpdateCheck } from './UpdateCheck.js';
import { useHostFacts } from './host-state.js';
import { openWebLink } from './LinkQuestion.js';
import { OFFICE_SCRUB_LIMIT, isOfficeDocument } from './attachment-offers.js';
import { PrivacyOverlay } from './PrivacyOverlay.js';
import { TrashTree, type Confirming, type Many } from './TrashTree.js';
import { DeleteForeverDialog, TrashPane } from './TrashPane.js';
import { indentOf } from './indent.js';
import { PIN_WORDS } from './pin-words.js';
import { EntryPin, Pinned, pinGroupsOf, pinPlaceOf, pinnedIdsOf, type PinColourSubject, type PinMove } from './Pinned.js';
import { NotebookIcon } from './marks.js';
import {
  copyLink,
  FILE_LINK_COPIED_EVENT,
  LinkContext,
  useRevealFlash,
  type LinkTarget,
  type LinkCandidate,
  type LinkWorld,
  type Resolved,
  type Reveal,
} from './entry-link.js';
import {
  NotebookTree,
  byPlace,
  SortEntries,
  drawnNotebooks,
  newEntryGoesIn,
  newNotebookGoesIn,
  trailOf,
  NotebookTrail,
  type Dragged,
  sayRows,
} from './NotebookTree.js';
import { focusRegionWhenReady, requestEditorFocus, requestTitleFocus, takeTitleFocus } from './keyboard.js';
import { removeThumbnail } from './entry-thumbnail.js';
import { MainAudioBar } from './AttachmentAudio.js';
import { setFileDetails, useAllDetailChanges } from './file-details.js';
import { PdfPreview } from './PdfPreview.js';
import { TextPreview } from './TextPreview.js';
import { PREVIEW_PDF_EVENT, SAVE_FILES_EVENT, filesBesideDocument, filesIn, requestSave, type PreviewRequest, type SaveFilesRequest } from './save-files.js';
import { removeMainAudio, type Clip } from './entry-audio.js';
import { AppFoot } from './shell.js';
import { FILTER_ID, SettingsPage, type SettingsSection } from './SettingsPage.js';
import { backupAgeDays, backupDue } from './Settings.js';
import { TagField, type TagMenuRequest } from './TagField.js';
import {
  foldTag,
  tagColoursFrom,
  type TagColours,
} from './tags.js';
import { UsageBar } from './Usage.js';
import { RoomBar } from './RoomBar.js';
import { ErrorBoundary } from './ErrorBoundary.js';
import { KeptCopiesNote } from './KeptCopies.js';
import { T } from './terms.js';
import { DoneMark, FailMark, Toast, WarnMark } from './Toast.js';
import { RecoveryWordsShown } from './RecoveryWordsShown.js';
import { allowedWhileReading, readingGuard, refusedAction } from './reading-guard.js';
import { WorkModal, type Work } from './WorkModal.js';
import { BATCH, COUNTED_FROM, deletingWork, inBatches } from './batches.js';
import { siteOf, type WebPicturesAnswer, type WebPicturesQuestion, type WebPicturesReport } from './web-paste.js';
import { PasswordInput } from './PasswordInput.js';
import { JournalKeysProvider } from './JournalKeys.js';
import { KeyDoor } from './KeyDoor.js';
import { Keys, ShortcutSheet } from './ShortcutSheet.js';
import { SearchModal } from './SearchModal.js';
import { FIND_FIELD_ID, requestFind, requestJump } from './find.js';
import { requestSection } from './sections.js';
import { AskedPreview, requestFilePreview } from './FilePreview.js';
import { fileKindOf } from './file-kinds.js';
import { ENTRY_ICON_EVENT, MarkIcon, setIconIn, type IconSubject } from './icons.js';
import { IconPicker } from './IconPicker.js';
import { sayKey, useShortcuts } from './shortcuts.js';
import { NoteTagsContext, dropNoteTags, noteTagCounts, placedNoteCount, syncNoteTags } from './notes.js';
import { WrenmiJournalPicture, WrenmiMark, WrenmiWordmark } from './WrenmiMark.js';
import { CreateJournalIcon, OpenJournalIcon } from './door-icons.js';

const PICTURE_NAME = /\.(?:jpe?g|png|gif|webp|avif|bmp|heic|heif|tiff?|dng)$/iu;
const isPictureName = (name: string): boolean => PICTURE_NAME.test(name);

export type { ScreenNotice } from './notice.js';

const toBytes = (b64: string): Uint8Array =>
  Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
const toBase64 = (bytes: Uint8Array): string =>
  btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(''));

const AUTOSAVE_MS = 800;

export function lockNotice(said: LastLock | undefined): ScreenNotice | undefined {
  if (said === undefined || said.trigger === null) return undefined;
  const locked = (detail?: string): ScreenNotice =>
    detail === undefined
      ? { text: `${T.Journal} locked`, transient: true }
      : { text: `${T.Journal} locked`, detail, transient: true };
  const after = said.afterMs === null ? null : duration(said.afterMs);
  switch (said.trigger) {
    case 'user':
      return locked();
    case 'idle':
      return locked(
        after === null ? 'Locked after a period of inactivity.' : `Locked after ${after} of inactivity.`,
      );
    case 'blur':
      return locked(
        after === null ? 'Locked while you were in another app.' : `Locked after ${after} in another app.`,
      );
    case 'suspend':
      return locked('Locked when the computer went to sleep.');
    case 'screen-lock':
      return locked('Locked when the screen locked.');
  }
}

function LockToast({ notice }: { notice: ScreenNotice }) {
  return (
    <Toast
      tone="accent"
      title={notice.text}
      lifeMs={10_000}
      mark={
        <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor"
             strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <rect x="5" y="10.5" width="14" height="10" rx="2" />
          <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
          <path d="M12 14.5v2" />
        </svg>
      }
    >
      {notice.detail !== undefined && <span>{notice.detail}</span>}
    </Toast>
  );
}

function OutcomeToast({ notice }: { notice: ScreenNotice }) {
  const failed = notice.failed === true;
  return (
    <Toast
      tone={failed ? 'bad' : 'good'}
      title={notice.text}
      lifeMs={failed ? null : 30_000}
      mark={failed ? <FailMark /> : <DoneMark />}
    >
      {notice.detail !== undefined && <span>{notice.detail}</span>}
    </Toast>
  );
}

function Unlock({
  transport,
  onUnlocked,
  onCreate,
  onForget,
  notice,
  preselected,
  resumed = false,
  resumeUntil = null,
}: {
  transport: Transport;
  onUnlocked: (path: string, readOnly: boolean, versions: Versions) => void;
  onCreate: () => void;
  onForget?: (() => void) | undefined;
  notice?: ScreenNotice | undefined;
  preselected?: string | undefined;
  resumed?: boolean;
  resumeUntil?: ResumeUntil | null;
}) {
  const [path, setPath] = useState(preselected ?? '');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [triedWithoutPin, setTriedWithoutPin] = useState(false);
  const [newer, setNewer] = useState(false);
  const [useKey, setUseKey] = useState(false);
  const [keyDoor, setKeyDoor] = useState(false);
  const [withWords, setWithWords] = useState(false);
  const [words, setWords] = useState('');
  const [recovered, setRecovered] = useState<{ readOnly: boolean; versions: Versions } | null>(null);
  const [newPassword, setNewPassword] = useState('');
  const [newAgain, setNewAgain] = useState('');
  const [setting, setSetting] = useState(false);
  const [settingFailed, setSettingFailed] = useState<boolean | 'in-use'>(false);
  const [renew, setRenew] = useState<{ password: string; opened: { readOnly: boolean; versions: Versions } } | null>(null);
  const [renewing, setRenewing] = useState(false);
  const [renewFailed, setRenewFailed] = useState(false);
  const [renewedWords, setRenewedWords] = useState<string[] | null>(null);
  const handOver = (): void => {
    if (renew === null) return;
    const { opened } = renew;
    setRenew(null);
    setRenewedWords(null);
    setRenewFailed(false);
    onUnlocked(path, opened.readOnly, opened.versions);
  };
  const makeNewWords = async (): Promise<void> => {
    if (renew === null) return;
    setRenewing(true);
    setRenewFailed(false);
    try {
      const drawn = await call<{ words: string }>(transport, 'POST', '/vault/recovery/draft');
      setRenewedWords(drawn.words.split(' '));
    } catch {
      setRenewFailed(true);
    } finally {
      setRenewing(false);
    }
  };
  const keepNewWords = async (): Promise<void> => {
    if (renew === null) return;
    setRenewedWords(null);
    setRenewing(true);
    try {
      await call(transport, 'POST', '/vault/recovery', { password: renew.password, fromDraft: true });
      handOver();
    } catch {
      setRenewFailed(true);
    } finally {
      setRenewing(false);
    }
  };
  const leaveNewWords = (): void => {
    setRenewedWords(null);
    void call(transport, 'POST', '/vault/recovery/draft/discard').catch(() => undefined);
  };
  const chooseNewPassword = async () => {
    if (recovered === null || newPassword === '' || newPassword !== newAgain) return;
    setSetting(true);
    setSettingFailed(false);
    try {
      await call(transport, 'POST', '/vault/recovery/password', { newPassword });
      const chosen = newPassword;
      setNewPassword('');
      setNewAgain('');
      const opened = recovered;
      setRecovered(null);
      if (opened.readOnly) onUnlocked(path, opened.readOnly, opened.versions);
      else setRenew({ password: chosen, opened });
    } catch (error) {
      setSettingFailed(error instanceof ApiCallError && error.code === 'PASSWORD_IN_USE' ? 'in-use' : true);
    } finally {
      setSetting(false);
    }
  };
  const opened = (got: UnlockResponse): void => {
    setWords('');
    if (got.recovered === true) {
      setPassword('');
      setRecovered({ readOnly: got.readOnly === true, versions: versionsOf(got) });
      return;
    }
    setPassword('');
    onUnlocked(path, got.readOnly === true, versionsOf(got));
  };
  const failedHere = failed && !newer;
  const recoveryOffer = (
    <button
      type="button"
      className="link recovery-offer"
      disabled={busy}
      onClick={() => {
        setWithWords((on) => !on);
        setFailed(false);
      }}
    >
      {withWords ? 'Use your password instead' : 'Forgot your password? Use your recovery words'}
    </button>
  );
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setFailed(false);
    if (useKey && !withWords) {
      setKeyDoor(true);
      return;
    }
    setBusy(true);
    try {
      const opened = await call<UnlockResponse>(
        transport,
        'POST',
        '/vault/unlock',
        withWords
          ? { path, recoveryWords: words.trim().split(/\s+/).join(' ') }
          : { path, password },
      );
      setWords('');
      if (opened.recovered === true) {
        setPassword('');
        setRecovered({ readOnly: opened.readOnly === true, versions: versionsOf(opened) });
        return;
      }
      setPassword('');
      onUnlocked(path, opened.readOnly === true, versionsOf(opened));
    } catch (error) {
      const newerOne = error instanceof ApiCallError && error.code === 'NEWER_JOURNAL';
      setNewer(newerOne);
      setTriedWithoutPin(false);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  const picking = canChooseContainer();
  const chosen = path === '' ? null : (path.split(/[\\/]/).pop() ?? '');
  const asking = !picking || chosen !== null;
  const passwordField = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (asking && !busy) passwordField.current?.focus();
  }, [asking, busy]);

  return (
    <main className="door">
      <div className="door-middle">
        <div className="door-hero">
          <span className="door-mark" aria-hidden="true">
            <WrenmiMark height={150} />
          </span>
          <h1 className="door-name">
            <WrenmiWordmark label={T.Name} />
          </h1>
          <p className="door-tagline">Secure Digital {T.Journal}</p>
        </div>

        <SandboxNotice />

        <form className="unlock" onSubmit={(e) => void submit(e)}>
          <h2 className={asking ? 'panel-title' : 'sr-only'}>Open your {T.journal}</h2>

        {picking && chosen === null && (
          <div className="tiles">
            <button
              type="button"
              className="tile tile-open"
              disabled={busy}
              onClick={() => {
                void chooseContainer()?.then((picked) => {
                  if (picked !== null && picked !== undefined) setPath(picked);
                });
              }}
            >
              <span className="tile-mark" aria-hidden="true">
                <OpenJournalIcon />
              </span>
              <span className="tile-label">Open an existing {T.JournalVault}</span>
              <span className="tile-sub">Pick the one you already have</span>
            </button>

            <button type="button" className="tile tile-open" disabled={busy} onClick={onCreate}>
              <span className="tile-mark" aria-hidden="true">
                <CreateJournalIcon />
              </span>
              <span className="tile-label">Start a new {T.journal}</span>
              <span className="tile-sub">Make a new {T.JournalVault}</span>
            </button>
          </div>
        )}

        {picking && chosen !== null && (
          <>
            <button
              type="button"
              className="panel-back"
              disabled={busy}
              onClick={() => {
                setPath('');
                onForget?.();
              }}
            >
              <svg
                viewBox="0 0 24 24"
                width="14"
                height="14"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <path d="M14.5 5.5 8 12l6.5 6.5" />
              </svg>
              Choose a different file
            </button>

            {picking ? (
              <button
                type="button"
                className="picked picked-again"
                title="Choose a different file"
                disabled={busy}
                onClick={() => {
                  void chooseContainer()?.then((picked) => {
                    if (picked === null || picked === undefined || picked === path) return;
                    onForget?.();
                    setPath(picked);
                  });
                }}
              >
              <span className="tile-mark" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M6 3.5h7l5 5V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5Z" />
                  <path d="M13 3.5V9h5" />
                </svg>
              </span>
              <span className="picked-name">{chosen}</span>
              </button>
            ) : (
              <div className="picked">
              <span className="tile-mark" aria-hidden="true">
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M6 3.5h7l5 5V20a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5Z" />
                  <path d="M13 3.5V9h5" />
                </svg>
              </span>
              <span className="picked-name">{chosen}</span>
              </div>
            )}
            <KeptCopiesNote transport={transport} path={path} />
            {resumed && path === preselected && resumeUntil?.then === 'quit' && (
              <p className="hint">
                {T.App} will close at {clockTime(resumeUntil.at)} if it stays locked.
              </p>
            )}
          </>
        )}

        {!picking && (
          <>
            <label className="field">
              <span className="field-row">
                <span className="field-label">{T.Container}</span>
              </span>
              <input
                value={path}
                onChange={(e) => setPath(e.target.value)}
                placeholder={`path to your ${T.container}`}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </label>
            <KeptCopiesNote transport={transport} path={path} />
            <button type="button" className="secondary" disabled={busy} onClick={onCreate}>
              Create a new {T.container}…
            </button>
          </>
        )}

        {asking && recovered === null && renew === null && (
          <>
            {withWords ? (
              <label className="field">
                <span className="field-row">
                  <span className="field-label">Recovery words</span>
                </span>
                <textarea
                  value={words}
                  onChange={(e) => setWords(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                  rows={4}
                  disabled={busy}
                />
              </label>
            ) : (
            <label className="field">
              <span className="field-row">
                <span className="field-label">Password</span>
              </span>
              <PasswordInput
                ref={passwordField}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="off"
                spellCheck={false}
                disabled={busy}
              />
            </label>
            )}

            {!withWords && (
              <label className="check use-key">
                <input type="checkbox" checked={useKey} disabled={busy} onChange={(e) => setUseKey(e.target.checked)} />
                Use a security key
              </label>
            )}
            <button
              type="submit"
              className="emphasis wide"
              disabled={
                busy || path === '' || (withWords ? words.trim() === '' : password === '')
              }
            >
              {busy ? 'Opening…' : 'Open'}
            </button>
            {(withWords || !failedHere) && recoveryOffer}
          </>
        )}

        {busy && (
          <div className="wait" role="status">
            <div className="wait-band" aria-hidden="true">
              <span />
            </div>
            <p>Unlocking…</p>
          </div>
        )}

        {recovered !== null && (
          <div className="recovered">
            <h3>Choose a new password</h3>
            <p className="hint">
              {`Your recovery words opened this ${T.journal}. Choose a new password for it: the old one will stop working. Its security keys are removed; add them again in Settings. Your recovery words keep working.`}
            </p>
            <div>
              <label className="field">
                <span className="field-row">
                  <span className="field-label">New password</span>
                </span>
                <PasswordInput value={newPassword} onChange={(e) => setNewPassword(e.target.value)} autoComplete="new-password" disabled={setting} />
              </label>
              <label className="field">
                <span className="field-row">
                  <span className="field-label">Confirm new password</span>
                </span>
                <PasswordInput value={newAgain} onChange={(e) => setNewAgain(e.target.value)} autoComplete="new-password" disabled={setting} />
              </label>
              {newAgain !== '' && newAgain !== newPassword && <p className="failed">Those two do not match.</p>}
              {settingFailed !== false && (
                <p className="failed" role="alert">
                  {settingFailed === 'in-use'
                    ? `That password already opens another ${T.journal}. Choose a different one.`
                    : 'That did not work. Try again.'}
                </p>
              )}
              <button
                type="button"
                className="emphasis wide"
                disabled={setting || newPassword === '' || newPassword !== newAgain}
                onClick={() => void chooseNewPassword()}
              >
                {setting ? 'Setting…' : 'Set new password'}
              </button>
            </div>
          </div>
        )}

        {renew !== null && renewedWords === null && (
          <div className="recovered">
            <h3>New recovery words?</h3>
            <p className="hint">
              {`Your new password is set. The recovery words you used were typed on this computer: make new ones to replace them, or keep the ones you have, which go on opening this ${T.journal}.`}
            </p>
            {renewFailed && (
              <p className="failed" role="alert">
                New words were not made. Try again, or keep the ones you have.
              </p>
            )}
            <div className="row">
              <button type="button" className="secondary" disabled={renewing} onClick={handOver}>
                Keep the ones I have
              </button>
              <button type="button" className="emphasis" disabled={renewing} onClick={() => void makeNewWords()}>
                {renewing ? 'Making…' : 'Make new recovery words'}
              </button>
            </div>
          </div>
        )}
        {renewedWords !== null && (
          <RecoveryWordsShown words={renewedWords} onDone={() => void keepNewWords()} onCancel={leaveNewWords} />
        )}

        {failed && (
          <div className="door-failed">
            <p className="failed" role="alert">
              {newer
                ? `This ${T.journal} was changed by a newer version of ${T.App}. Update ${T.App} to open it.`
                : triedWithoutPin
                  ? 'Did not open. If your key opens it with its PIN, enter the PIN and try again.'
                  : 'Did not open.'}
            </p>
            {failedHere && !withWords && recoveryOffer}
          </div>
        )}

        </form>

        {keyDoor && (
          <KeyDoor
            transport={transport}
            path={path}
            password={password}
            onOpened={(got) => {
              setKeyDoor(false);
              opened(got);
            }}
            onDidNotOpen={(code, withoutPin) => {
              setKeyDoor(false);
              setNewer(code === 'NEWER_JOURNAL');
              setTriedWithoutPin(withoutPin);
              setFailed(true);
            }}
            onCancel={() => setKeyDoor(false)}
          />
        )}
      </div>

      <AppFoot>
        <UpdateCheck />
      </AppFoot>
      {notice?.transient === true && <LockToast notice={notice} />}
      {notice !== undefined && notice.transient !== true && <OutcomeToast notice={notice} />}
    </main>
  );
}

const entriesIn = (count: number): string =>
  count === 1 ? `1 ${T.journal} entry` : `${String(count)} ${T.journal} entries`;

export { foldTag } from './tags.js';

export interface TagChange {
  readonly from: string;
  readonly to: string | null;
  readonly nonce: number;
}

export function applyTagChange(
  tags: readonly string[],
  change: Omit<TagChange, 'nonce'>,
): readonly string[] {
  const from = foldTag(change.from);
  if (!tags.some((tag) => foldTag(tag) === from)) return tags;
  const next: string[] = [];
  for (const tag of tags) {
    const name = foldTag(tag) === from ? change.to : tag;
    if (name === null || next.some((kept) => foldTag(kept) === foldTag(name))) continue;
    next.push(name);
  }
  return next;
}

const countOf = (n: number, one: string, many: string) => `${String(n)} ${n === 1 ? one : many}`;

export function deleteLabel(notebooks: number, entries: number): string {
  if (entries === 0) return notebooks === 1 ? 'Delete notebook' : 'Delete notebooks';
  if (notebooks === 0) return entries === 1 ? 'Delete entry' : 'Delete entries';
  return 'Delete all';
}

export function sayEmptyTrash(entries: number, notebooks: number): string {
  const parts = [
    ...(entries > 0 ? [countOf(entries, 'entry', 'entries')] : []),
    ...(notebooks > 0 ? [countOf(notebooks, 'notebook', 'notebooks')] : []),
  ];
  return `Delete ${parts.join(' and ')} for good?`;
}

export function sayEmptied({ entries, notebooks }: Pick<EmptyTrashResponse, 'entries' | 'notebooks'>): string {
  if (entries === 0 && notebooks === 0) return 'The trash was already empty.';
  const parts = [
    ...(entries > 0 ? [countOf(entries, 'entry', 'entries')] : []),
    ...(notebooks > 0 ? [countOf(notebooks, 'notebook', 'notebooks')] : []),
  ];
  return `Deleted ${parts.join(' and ')} for good.`;
}

export function sayDissolve(contents: NotebookContentsResponse, parent: string | null): string {
  const books = contents.descendants.filter((d) => d.depth === 1).length;
  const own = contents.directEntries;
  if (books === 0 && own === 0) return 'It is empty.';
  if (parent !== null) {
    const parts = [
      ...(books > 0 ? [countOf(books, 'notebook', 'notebooks')] : []),
      ...(own > 0 ? [countOf(own, 'entry', 'entries')] : []),
    ];
    return `${parts.join(' and ')} ${books + own === 1 ? 'moves' : 'move'} into “${parent}”.`;
  }
  const said: string[] = [];
  if (books > 0) said.push(`${countOf(books, 'notebook', 'notebooks')} ${books === 1 ? 'moves' : 'move'} to the top level.`);
  if (own > 0) {
    said.push(
      `${countOf(own, 'entry', 'entries')} that ${own === 1 ? 'sits' : 'sit'} directly in it ${own === 1 ? 'goes' : 'go'} to “Uncategorised”.`,
    );
  }
  return said.join(' ');
}

export function sweptBy(
  docId: string,
  trashed: readonly Pick<Notebook, 'docId' | 'parentId'>[],
  entries: readonly Pick<EntrySummary, 'notebookId'>[],
): number {
  const inside = new Set([docId]);
  for (let grew = true, steps = 0; grew && steps < 16; steps += 1) {
    grew = false;
    for (const book of trashed) {
      if (book.parentId !== null && inside.has(book.parentId) && !inside.has(book.docId)) {
        inside.add(book.docId);
        grew = true;
      }
    }
  }
  return entries.filter((entry) => entry.notebookId != null && inside.has(entry.notebookId)).length;
}

export function sayTagUsage({ live, trashed }: TagUsageResponse): string {
  if (live === 0) {
    return `It is on ${entriesIn(trashed)} in the trash.`;
  }
  if (trashed === 0) return `It is on ${entriesIn(live)}.`;
  const also = trashed === 1 ? '1 more' : `${String(trashed)} more`;
  return `It is on ${entriesIn(live)}, and ${also} in the trash.`;
}

function ViewToggle({ view, onChange }: { view: WritingView; onChange: (view: WritingView) => void }) {
  const option = (value: WritingView, mark: string, name: string, hint = name) => (
    <button
      type="button"
      aria-pressed={view === value}
      aria-label={name}
      title={hint}
      className={view === value ? 'on' : ''}
      onClick={() => onChange(value)}
    >
      {mark}
    </button>
  );
  return (
    <div className="view-toggle" role="group" aria-label="View">
      {option('normal', 'Aa', 'Formatted')}
      {option('markdown', 'M↓', 'As written', 'As written (Markdown)')}
    </div>
  );
}

const PENCIL = (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 20h4L19 9a2.8 2.8 0 0 0-4-4L4 16z" />
    <path d="m13.5 6.5 4 4" />
  </svg>
);

const BOOK = (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round">
    <path d="M3 6.5c3-1.5 6-1.5 9 .5 3-2 6-2 9-.5V19c-3-1.5-6-1.5-9 .5-3-2-6-2-9-.5z" />
    <path d="M12 7v12.5" />
  </svg>
);

function ModeSwitch({ on, onChange, keyName }: { on: boolean; onChange: (on: boolean) => void; keyName: string }) {
  const hint = keyName === '' ? '' : ` (${keyName})`;
  const option = (reading: boolean, word: string, mark: ReactNode, what: string) => (
    <button
      type="button"
      aria-pressed={on === reading}
      aria-label={word}
      title={`${what}${hint}`}
      className={on === reading ? 'on' : ''}
      onClick={() => {
        if (on !== reading) onChange(reading);
      }}
    >
      {mark}
      <span className="mode-word">{word}</span>
    </button>
  );
  return (
    <div className="mode-switch" role="group" aria-label="Editing">
      {option(false, 'Edit', PENCIL, 'Edit entries')}
      {option(true, 'Reading', BOOK, 'Read without changing anything')}
    </div>
  );
}

function ReadingBanner({ onEdit }: { onEdit: () => void }) {
  return (
    <div className="reading-banner" role="status">
      <span className="reading-banner-mark">{BOOK}</span>
      <div className="reading-banner-words">
        <p className="reading-banner-title">Reading mode is on</p>
        <p className="reading-banner-line">Entries can be read but not changed until you switch back to editing.</p>
      </div>
      <button type="button" className="secondary" onClick={onEdit}>
        Enable editing
      </button>
    </div>
  );
}

type Versions = { thisVersion?: string; needsVersion?: string };

const versionsOf = (said: { thisVersion?: string | undefined; needsVersion?: string | undefined }): Versions => ({
  ...(said.thisVersion === undefined ? {} : { thisVersion: said.thisVersion }),
  ...(said.needsVersion === undefined ? {} : { needsVersion: said.needsVersion }),
});

const OUTDATED = (
  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10.3 3.9 2.4 17.6A2 2 0 0 0 4.1 20.6h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" />
    <path d="M12 9.5v4.5M12 17.2v.1" />
  </svg>
);

function UpdateButton() {
  const page = useHostFacts()?.releasePage;
  if (page === undefined) return null;
  return (
    <button type="button" className="secondary" onClick={() => openWebLink(page)}>
      Update {T.App}
    </button>
  );
}

function ReadOnlyBanner({ versions }: { versions: Versions }) {
  const { thisVersion, needsVersion } = versions;
  const which =
    needsVersion === undefined
      ? `Update ${T.App} to the latest version to change it.${thisVersion === undefined ? '' : ` This is version ${thisVersion}.`}`
      : `This is version ${thisVersion ?? 'an older one'}; changing it needs version ${needsVersion} or newer.`;
  return (
    <div className="reading-banner read-only-banner" role="alert">
      <span className="reading-banner-mark">{OUTDATED}</span>
      <div className="reading-banner-words">
        <p className="reading-banner-title">Read-only: this version of {T.App} is out of date</p>
        <p className="reading-banner-line">
          A newer version changed this {T.journal}. You can read, search, download and export, but nothing can be changed.{' '}
          {which}
        </p>
      </div>
      <UpdateButton />
    </div>
  );
}

function ReadOnlyIntro({ versions, onClose }: { versions: Versions; onClose: () => void }) {
  const { thisVersion, needsVersion } = versions;
  return (
    <div className="scrim">
      <div className="ingest-prompt card read-only-intro" role="dialog" aria-modal="true" aria-labelledby="read-only-intro-title">
        <h2 id="read-only-intro-title" className="confirm-title">
          This version of {T.App} is out of date
        </h2>
        <p>
          A newer version of {T.App} has changed this {T.journal}. This version cannot safely write to it, so it opens it for
          reading only. Nothing in it has been changed or lost.
        </p>
        <p className="read-only-intro-head">You can still</p>
        <ul>
          <li>Read and search every entry</li>
          <li>Open and download files</li>
          <li>Export entries, notebooks or the whole {T.journal}</li>
        </ul>
        <p className="read-only-intro-head">Until you update, you cannot</p>
        <ul>
          <li>Add, change, move or delete entries, notebooks or files</li>
          <li>Import, or change settings or the password</li>
        </ul>
        <p>
          {thisVersion === undefined ? `This is an older version of ${T.App}.` : `This is version ${thisVersion}.`}{' '}
          {needsVersion === undefined
            ? 'Update to the latest version to use it fully again.'
            : `Update to version ${needsVersion} or newer to use it fully again.`}
        </p>
        <div className="row modal-actions">
          <UpdateButton />
          <button type="button" autoFocus data-escape onClick={onClose}>
            Continue reading
          </button>
        </div>
      </div>
    </div>
  );
}

function EntryPlace({
  notebooks,
  notebookId,
  onAskMove,
}: {
  notebooks: readonly Notebook[];
  notebookId: string | null;
  onAskMove: () => void;
}) {
  const trail = trailOf(notebooks, notebookId);
  if (trail.length === 0) return null;
  return (
    <div className="entry-place">
      <nav className="entry-trail" aria-label="Notebook">
        <NotebookTrail trail={trail} />
      </nav>
      <button type="button" className="entry-move" aria-haspopup="dialog" onClick={onAskMove}>
        Move to another notebook
      </button>
    </div>
  );
}
function localMoment(atMs: number): string {
  const at = new Date(atMs);
  const pad = (value: number, width = 2): string => String(value).padStart(width, '0');
  return (
    `${pad(at.getFullYear(), 4)}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}` +
    `T${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`
  );
}

function DateLink({ at, hint, open, onClick }: { at: number; hint: string; open: boolean; onClick: () => void }) {
  const hintId = useId();
  return (
    <span className="date-link">
      <button type="button" className="date-button" aria-describedby={hintId} aria-expanded={open} onClick={onClick}>
        {written(at)}
      </button>
      <span className="date-hint" id={hintId} role="tooltip">
        {hint}
      </span>
    </span>
  );
}

function EntryDates({
  createdAt,
  updatedAt,
  onSet,
}: {
  createdAt: number;
  updatedAt: number;
  onSet: (dates: { createdAt: number; updatedAt: number }) => Promise<void>;
}) {
  const [editing, setEditing] = useState<'made' | 'edited' | null>(null);
  const [made, setMade] = useState('');
  const [edited, setEdited] = useState('');
  const [failed, setFailed] = useState(false);

  const madeMs = new Date(made).getTime();
  const editedMs = new Date(edited).getTime();
  const unreadable = Number.isNaN(madeMs) || Number.isNaN(editedMs);
  const reversed = !unreadable && editedMs < madeMs;

  const open = (which: 'made' | 'edited'): void => {
    setMade(localMoment(createdAt));
    setEdited(localMoment(updatedAt));
    setFailed(false);
    setEditing(which);
  };
  const toggle = (which: 'made' | 'edited'): void => (editing === null ? open(which) : setEditing(null));

  return (
    <div className="entry-dates">
      <p className="dates">
        <span>
          {'Created '}
          <DateLink at={createdAt} hint="Edit created date" open={editing !== null} onClick={() => toggle('made')} />
        </span>
        <span>
          {'Last edited '}
          <DateLink at={updatedAt} hint="Edit last edited date" open={editing !== null} onClick={() => toggle('edited')} />
        </span>
      </p>

      {editing && (
        <div className="date-edit">
          <label>
            <span>Created at</span>
            <input
              type="datetime-local"
              step="1"
              autoFocus={editing === 'made'}
              value={made}
              onChange={(e) => setMade(e.currentTarget.value)}
            />
          </label>
          <label>
            <span>Last edited at</span>
            <input
              type="datetime-local"
              step="1"
              autoFocus={editing === 'edited'}
              value={edited}
              onChange={(e) => setEdited(e.currentTarget.value)}
            />
          </label>

          {reversed && (
            <p className="hint caveat">
              An entry cannot have been last edited before it was created.
            </p>
          )}
          {failed && <p className="failed">That did not save. The dates are unchanged.</p>}

          <p className="hint">
            <em>Last edited</em> changes to now the next time you write in this entry.
          </p>

          <div className="row modal-actions">
            <button type="button" className="secondary" onClick={() => setEditing(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="emphasis"
              disabled={unreadable || reversed}
              onClick={() => {
                setFailed(false);
                void onSet({ createdAt: madeMs, updatedAt: editedMs }).then(
                  () => setEditing(null),
                  () => setFailed(true),
                );
              }}
            >
              Set dates
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Editor({
  transport,
  docId,
  knownTags,
  tagColours,
  onChanged,
  onClose,
  metadataPolicy,
  imageOptimisation,
  maxAttachmentBytes,
  onAsk,
  onTooLarge,
  onIngest,
  webPictures,
  onAskWebPictures,
  onRememberWebPictures,
  onWebPictures,
  askBeforeOpeningLinks,
  onStopAskingLinks,
  notebooks,
  allEntries,
  onNewNotebook,
  onAskMove,
  onCopyLink,
  onExported,
  onSaved,
  fieldSetter,
  tagChange,
  autosave,
  writingView,
  autoplayMainAudio,
  keepVersions,
  notices,
  onManageFields,
  reading = false,
  readingKey = '',
  flushRef,
  onReading,
  banner,
  pinPlace,
  pinGroups,
  onPin,
  onUnpin,
  icon,
  onChooseIcon,
  onTagMenu,
}: {
  onTagMenu?: ((menu: TagMenuRequest) => void) | undefined;
  icon: string | null;
  onChooseIcon: (subject: IconSubject, at: { readonly x: number; readonly y: number }) => void;
  transport: Transport;
  docId: string;
  knownTags: readonly string[];
  tagColours: TagColours;
  onChanged: (saved?: EntryDetail) => void;
  onClose: () => void;
  metadataPolicy: AttachmentMetadataPolicy;
  imageOptimisation: ImageOptimisation;
  maxAttachmentBytes: number;
  onAsk: (file: File, asking: IngestQuestions) => Promise<IngestAnswers | null>;
  onTooLarge: (file: File, info: TooLarge) => Promise<'optimise' | 'cancel'>;
  onIngest: (report: IngestReport) => void;
  webPictures: WebPictures;
  onAskWebPictures: (question: WebPicturesQuestion) => Promise<WebPicturesAnswer>;
  onRememberWebPictures: (download: 'always' | 'never') => void;
  onWebPictures: (report: WebPicturesReport) => void;
  askBeforeOpeningLinks: boolean;
  onStopAskingLinks: () => void;
  notebooks: readonly Notebook[];
  allEntries: readonly EntrySummary[];
  onNewNotebook: (title: string) => Promise<string | null>;
  onAskMove: (then: (into: string | null) => void) => void;
  onCopyLink: () => void;
  onExported: (format: DocumentChoice, outcome: ExportDocumentOutcome) => void;
  onSaved: (outcome: SaveAttachmentOutcome) => void;
  fieldSetter: { current: ((fieldId: string, value: FieldValue | null) => void) | null };
  pinPlace: ReturnType<typeof pinPlaceOf>;
  pinGroups: readonly Extract<PinItem, { type: 'group' }>[];
  onPin: (groupId: string | null) => void;
  onUnpin: () => void;
  tagChange: TagChange | null;
  autosave: boolean;
  writingView: WritingView;
  autoplayMainAudio: boolean;
  keepVersions: boolean;
  notices?: ReactNode;
  onManageFields?: () => void;
  reading?: boolean;
  readingKey?: string;
  flushRef?: React.MutableRefObject<(() => Promise<void>) | null>;
  onReading?: (on: boolean) => void;
  banner?: ReactNode;
}) {
  const titleField = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (titleField.current !== null && takeTitleFocus(docId)) {
      titleField.current.focus();
      titleField.current.select();
    }
  });
  const [entry, setEntry] = useState<EntryDetail | null>(null);
  const [fieldDefs, setFieldDefs] = useState<readonly FieldDefinition[]>([]);
  const [fieldValues, setFieldValues] = useState<Readonly<Record<string, FieldValue>>>({});
  const pendingFields = useRef<Record<string, FieldValue | null>>({});
  const [movedTo, setMovedTo] = useState<string | null>(null);
  const [title, setTitle] = useState('');
  const [tags, setTags] = useState<readonly string[]>([]);
  const [tagsChanged, setTagsChanged] = useState(0);
  const [fileTagsBy, setFileTagsBy] = useState<ReadonlyMap<string, { readonly name: string; readonly tags: readonly string[] }>>(new Map());
  useAllDetailChanges((blobId, details) =>
    setFileTagsBy((was) => {
      const file = was.get(blobId);
      if (file !== undefined) return new Map(was).set(blobId, { ...file, tags: details.tags });
      const shown = docRef.current === null ? undefined : filesIn(docRef.current).find((f) => f.blobId === blobId);
      return shown === undefined ? was : new Map(was).set(blobId, { name: shown.name, tags: details.tags });
    }),
  );
  const inheritedTags = useMemo(() => {
    const byTag = new Map<string, string[]>();
    for (const file of fileTagsBy.values()) for (const tag of file.tags) byTag.set(tag, [...(byTag.get(tag) ?? []), file.name]);
    return [...byTag.entries()].map(([tag, files]) => ({ tag, files }));
  }, [fileTagsBy]);
  const [dirty, setDirty] = useState(false);
  const [saveState, setSaveState] = useState<'clean' | 'saving' | 'failed'>('clean');
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const [createdAt, setCreatedAt] = useState<number | null>(null);

  const dirtyRef = useRef(false);
  const markDirty = useCallback(() => {
    dirtyRef.current = true;
    setDirty(true);
    setSaveState((state) => (state === 'failed' ? 'clean' : state));
  }, []);

  const tagsRef = useRef(tags);
  tagsRef.current = tags;
  const saveStateRef = useRef(saveState);
  saveStateRef.current = saveState;
  useEffect(() => {
    if (tagChange === null) return;
    const next = applyTagChange(tagsRef.current, tagChange);
    if (next === tagsRef.current) return;
    setTags(next);
    if (dirtyRef.current || saveStateRef.current === 'saving') markDirty();
  }, [tagChange, markDirty]);

  const docRef = useRef<Y.Doc | null>(null);
  useEffect(() => {
    const onIcon = (event: Event) => {
      const { docId: target, icon: chosen } = (event as CustomEvent<{ docId: string; icon: string | null }>).detail;
      if (target === docId && docRef.current !== null) setIconIn(docRef.current, chosen);
    };
    window.addEventListener(ENTRY_ICON_EVENT, onIcon);
    return () => window.removeEventListener(ENTRY_ICON_EVENT, onIcon);
  }, [docId]);
  const [linksHere, setLinksHere] = useState<ReadonlySet<string> | null>(null);
  const [thumbnail, setThumbnail] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewRequest | null>(null);
  const [saveAsking, setSaveAsking] = useState<SaveFilesRequest | null>(null);
  const [fileCount, setFileCount] = useState(0);
  const saveFiles = useCallback(
    async (request: SaveFilesRequest) => {
      const all = request.entryTitle !== undefined ? attachmentsSaver() : undefined;
      const one = attachmentSaver();
      try {
        if (request.entryTitle !== undefined) {
          if (all !== undefined) onSaved(await all(request.entryTitle, request.files));
        } else {
          const file = request.files[0];
          if (one !== undefined && file !== undefined) onSaved(await one(file));
        }
      } catch {
        onSaved({ outcome: 'failed', reason: 'Nothing was saved.' });
      }
    },
    [onSaved],
  );
  useEffect(() => {
    const save = (event: Event): void => {
      const request = (event as CustomEvent<SaveFilesRequest>).detail;
      void (async () => {
        let ask = true;
        try {
          ask = (await call<SettingsResponse>(transport, 'GET', '/settings')).documentExport.ask;
        } catch { /* ignored */ }
        if (ask) setSaveAsking(request);
        else void saveFiles(request);
      })();
    };
    const show = (event: Event): void => setPreview((event as CustomEvent<PreviewRequest>).detail);
    window.addEventListener(SAVE_FILES_EVENT, save);
    window.addEventListener(PREVIEW_PDF_EVENT, show);
    return () => {
      window.removeEventListener(SAVE_FILES_EVENT, save);
      window.removeEventListener(PREVIEW_PDF_EVENT, show);
    };
  }, [transport, saveFiles]);

  const [mainAudio, setMainAudio] = useState<Clip | null>(null);
  const autoplay = useRef<'pending' | 'done'>(autoplayMainAudio && writingView === 'normal' ? 'pending' : 'done');
  const firstReport = useRef(true);
  const onMainAudio = useCallback((next: Clip | null) => {
    if (firstReport.current) {
      firstReport.current = false;
      if (next === null) autoplay.current = 'done';
    }
    setMainAudio((previous) =>
      previous?.blobId === next?.blobId && previous?.name === next?.name && previous?.loop === next?.loop
        ? previous
        : next,
    );
  }, []);
  const autoplayed = useCallback(() => {
    autoplay.current = 'done';
  }, []);
  const sessionStarted = useRef(false);
  const [showHistory, setShowHistory] = useState(false);
  const [hasVersions, setHasVersions] = useState<boolean | null>(null);
  const [versionsAsked, setVersionsAsked] = useState(0);
  const noHistory = hasVersions === false && !dirty;
  useEffect(() => {
    if (!keepVersions) return;
    let live = true;
    call<EntryVersionList>(transport, 'GET', `/entries/${docId}/versions`).then(
      (got) => live && setHasVersions(got.versions.length > 0),
      () => live && setHasVersions(null),
    );
    return () => {
      live = false;
    };
  }, [transport, docId, keepVersions, versionsAsked]);
  const [revision, setRevision] = useState(0);
  const [view, setView] = useState<WritingView>(writingView);
  const [fromNotes, setFromNotes] = useState<ReadonlyMap<string, number>>(new Map());
  const tagsReadRef = useRef(false);
  const onNotes = useCallback(
    (doc: Y.Doc): void => {
      setFromNotes(noteTagCounts(doc));
      if (!tagsReadRef.current) return;
      const next = syncNoteTags(doc, tagsRef.current);
      if (next === null) return;
      tagsRef.current = next;
      setTags(next);
      markDirty();
      setTagsChanged((n) => n + 1);
    },
    [markDirty],
  );
  const noteTagsContext = useMemo(() => ({ known: knownTags, colours: tagColours }), [knownTags, tagColours]);
  const [markdownText, setMarkdownText] = useState<string | null>(null);
  const markdownRef = useRef<string | null>(null);
  const markdownSession = useRef(false);
  const [viewFailed, setViewFailed] = useState(false);

  const loadMarkdown = useCallback(async () => {
    const got = await call<EntryMarkdown>(transport, 'GET', `/entries/${docId}/markdown`);
    markdownRef.current = got.markdown;
    markdownSession.current = false;
    setMarkdownText(got.markdown);
  }, [transport, docId]);

  useEffect(() => {
    let live = true;
    sessionStarted.current = false;
    setEntry(null);
    void call<EntryDetail>(transport, 'GET', `/entries/${docId}`).then(async (got) => {
      if (!live) return;
      if (view === 'markdown') await loadMarkdown().catch(() => setView('normal'));
      if (!live) return;
      setEntry(got);
      setFieldValues(fieldValuesIn(toBytes(got.bodyState)));
      pendingFields.current = {};
      setTitle(got.title);
      setTags(got.tags);
      tagsRef.current = got.tags;
      tagsReadRef.current = true;
      const byFile = new Map<string, { name: string; tags: string[] }>();
      for (const { tag, files } of got.fileTags ?? []) {
        for (const file of files) {
          const was = byFile.get(file.blobId) ?? { name: file.name ?? 'a file', tags: [] };
          byFile.set(file.blobId, { ...was, tags: [...was.tags, tag] });
        }
      }
      setFileTagsBy(byFile);
      setSavedAt(got.updatedAt);
      setCreatedAt(got.createdAt);
      dirtyRef.current = false;
      setDirty(false);
      setSaveState('clean');
    }).catch((error: unknown) => {
      if (error instanceof ApiCallError && error.code === 'VAULT_LOCKED') return;
      throw error;
    });
    return () => {
      live = false;
    };
  }, [transport, docId]);

  useEffect(() => {
    let live = true;
    void call<ListFieldsResponse>(transport, 'GET', '/fields')
      .then((got) => {
        if (live) setFieldDefs(got.fields);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [transport, docId]);

  const changeField = useCallback(
    (fieldId: string, value: FieldValue | null) => {
      setFieldValues((current) => {
        const next = { ...current };
        if (value === null) delete next[fieldId];
        else next[fieldId] = value;
        return next;
      });
      pendingFields.current = { ...pendingFields.current, [fieldId]: value };
      if (docRef.current !== null) setValueInDoc(docRef.current, fieldId, value);
      markDirty();
    },
    [markDirty],
  );

  useEffect(() => {
    fieldSetter.current = changeField;
    return () => {
      if (fieldSetter.current === changeField) fieldSetter.current = null;
    };
  }, [fieldSetter, changeField]);

  const todoField = fieldDefs.find((f) => f.role === 'todo')?.fieldId;
  const isTodo = todoField !== undefined && fieldValues[todoField] === true;
  const [focusDue, setFocusDue] = useState(false);
  useEffect(() => setFocusDue(false), [docId]);

  const ensureTodoFields = useCallback(async () => {
    const made = await call<FieldRolesResponse>(transport, 'POST', '/fields/roles');
    const got = await call<ListFieldsResponse>(transport, 'GET', '/fields');
    setFieldDefs(got.fields);
    return made;
  }, [transport]);

  const addDueDate = useCallback(() => {
    void ensureTodoFields()
      .then((made) => {
        changeField(made.todo, true);
        setFocusDue(true);
      })
      .catch(() => undefined);
  }, [ensureTodoFields, changeField]);

  const save = useCallback(async () => {
    if (!dirtyRef.current) return;
    dirtyRef.current = false;
    setDirty(false);
    setSaveState('saving');
    const doc = docRef.current;
    const startsSession = !sessionStarted.current;
    sessionStarted.current = true;

    const markdown = view === 'markdown' ? markdownRef.current : null;
    const startsMarkdown = markdown !== null && !markdownSession.current;
    if (markdown !== null) markdownSession.current = true;
    const fields = pendingFields.current;
    pendingFields.current = {};
    const sendsFields = Object.keys(fields).length > 0;

    let saved: EntryDetail;
    try {
      saved =
        markdown !== null
          ? await call<EntryDetail>(transport, 'PUT', `/entries/${docId}/markdown`, {
              markdown,
              title,
              tags,
              ...(sendsFields ? { fields } : {}),
              ...(startsMarkdown ? { startsSession: true } : {}),
            })
          : await call<EntryDetail>(transport, 'PATCH', `/entries/${docId}`, {
              title,
              tags,
              ...(doc === null ? {} : { bodyState: toBase64(Y.encodeStateAsUpdate(doc)) }),
              ...(sendsFields ? { fields } : {}),
              ...(startsSession ? { startsSession: true } : {}),
            });
    } catch (error) {
      pendingFields.current = { ...fields, ...pendingFields.current };
      if (startsSession) sessionStarted.current = false;
      if (startsMarkdown) markdownSession.current = false;
      if (error instanceof ApiCallError && error.status === 404) {
        setSaveState('clean');
        return;
      }
      dirtyRef.current = true;
      setDirty(true);
      setSaveState('failed');
      return;
    }
    setSavedAt(saved.updatedAt);
    setSaveState('clean');
    onChanged(saved);
    if (startsSession || startsMarkdown) {
      setHasVersions(true);
      setVersionsAsked((n) => n + 1);
    }
  }, [transport, docId, title, tags, onChanged, view]);

  useEffect(() => {
    if (flushRef === undefined) return;
    flushRef.current = save;
    return () => {
      if (flushRef.current === save) flushRef.current = null;
    };
  }, [flushRef, save]);

  useEffect(() => {
    if (tagsChanged > 0) void save();
  }, [tagsChanged]);

  const switchView = useCallback(
    async (next: WritingView) => {
      if (next === view) return;
      setViewFailed(false);
      await save();
      if (dirtyRef.current) {
        setViewFailed(true);
        return;
      }
      try {
        if (next === 'markdown') {
          await loadMarkdown();
        } else {
          const got = await call<EntryDetail>(transport, 'GET', `/entries/${docId}`);
          setEntry(got);
          setFieldValues(fieldValuesIn(toBytes(got.bodyState)));
          setRevision((n) => n + 1);
          markdownRef.current = null;
          setMarkdownText(null);
        }
      } catch {
        setViewFailed(true);
        return;
      }
      setView(next);
    },
    [view, save, loadMarkdown, transport, docId],
  );

  const setDates = useCallback(
    async (dates: { createdAt: number; updatedAt: number }) => {
      await save();
      const dated = await call<EntryDetail>(
        transport,
        'PUT',
        `/entries/${docId}/dates`,
        dates,
      );
      setCreatedAt(dated.createdAt);
      setSavedAt(dated.updatedAt);
      onChanged(dated);
    },
    [save, transport, docId, onChanged],
  );

  useEffect(() => {
    if (!autosave || !dirty || saveState === 'failed') return;
    const id = setTimeout(() => void save(), AUTOSAVE_MS);
    return () => clearTimeout(id);
  }, [autosave, dirty, saveState, save]);

  const saveRef = useRef(save);
  saveRef.current = save;
  useEffect(() => () => void saveRef.current(), []);

  if (entry === null) {
    return (
      <section className="editor loading" aria-busy="true">
        <div className="skeleton skeleton-title" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line" />
        <div className="skeleton skeleton-line short" />
        <span className="sr-only">Opening…</span>
      </section>
    );
  }

  return (
    <ImportedLinks bodyState={entry.bodyState}>
    <section className="editor" data-region="entry">
      <header className="editor-head">
        <div className="editor-head-row">
          <fieldset className="reading-lock" disabled={reading}>
          <EntryPlace
            notebooks={notebooks}
            notebookId={movedTo ?? entry.notebookId}
            onAskMove={() =>
              onAskMove((into) => {
                if (into !== null) setMovedTo(into);
              })
            }
          />
          <EntryPin place={pinPlace} groups={pinGroups} onPin={onPin} onUnpin={onUnpin} />
          {!isTodo && (
            <button type="button" className="add-due head-due" onClick={addDueDate}>
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
                <path d="M3.5 10h17M8 3v4M16 3v4" />
              </svg>
              Due date
            </button>
          )}
          </fieldset>
          <ViewToggle view={view} onChange={(next) => void switchView(next)} />
          {onReading !== undefined && <ModeSwitch on={reading} onChange={onReading} keyName={readingKey} />}
          {thumbnail !== null && view === 'normal' && !reading && (
            <button
              type="button"
              className="entry-unthumb"
              onClick={() => {
                if (docRef.current !== null) removeThumbnail(docRef.current);
              }}
            >
              Remove thumbnail image
            </button>
          )}
        </div>
        <div className="entry-title-row">
        <button
          type="button"
          className="entry-icon-button"
          disabled={reading}
          aria-label={icon === null ? 'Add icon' : 'Change icon'}
          title={icon === null ? 'Add icon' : 'Change icon'}
          onClick={(event) => {
            const box = event.currentTarget.getBoundingClientRect();
            onChooseIcon({ kind: 'entry', docId, name: title, current: icon }, { x: box.left, y: box.bottom + 4 });
          }}
        >
          <MarkIcon
            icon={icon}
            size={24}
            fallback={
              <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <circle cx="12" cy="12" r="8.5" />
                <path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01" />
              </svg>
            }
          />
        </button>
        <input
          ref={titleField}
          className="title"
          value={title}
          aria-label="Title"
          readOnly={reading}
          onChange={(e) => {
            setTitle(e.target.value);
            markDirty();
          }}
          placeholder="Title"
          spellCheck={false}
        />
        {mainAudio !== null && view === 'normal' && (
          <div className="main-audio-row">
            <MainAudioBar
              transport={transport}
              blobId={mainAudio.blobId}
              name={mainAudio.name}
              loop={mainAudio.loop}
              autoplay={autoplay.current === 'pending'}
              onAutoplayed={autoplayed}
              {...(reading
                ? {}
                : {
                    onRemove: () => {
                      if (docRef.current !== null) removeMainAudio(docRef.current);
                    },
                  })}
            />
          </div>
        )}
        </div>
        {banner ?? (reading && onReading !== undefined && <ReadingBanner onEdit={() => onReading(false)} />)}
        <fieldset className="reading-lock" disabled={reading}>
          <EntryFields
            fields={fieldDefs.filter((f) => f.role == null)}
            values={withoutRoles(fieldValues, fieldDefs)}
            notebookId={movedTo ?? entry.notebookId}
            notebooks={notebooks}
            onChange={changeField}
            {...(onManageFields === undefined ? {} : { onManage: onManageFields })}
          />
          <TodoStrip fields={fieldDefs} values={fieldValues} onChange={changeField} focusDue={focusDue} />
        </fieldset>
        <WaitingLinks bodyState={entry.bodyState} present={view === 'markdown' ? null : linksHere} />
        {viewFailed && (
          <p className="view-failed" role="alert">
            The view could not be changed. Your writing is still here.
          </p>
        )}
      </header>

      {view === 'markdown' ? (
        markdownText === null ? (
          <div className="editor-body" aria-busy="true" />
        ) : (
          <MarkdownEditor
            key={revision}
            docId={docId}
            readOnly={reading}
            text={markdownText}
            onChange={(text) => {
              markdownRef.current = text;
              markDirty();
            }}
          />
        )
      ) : (
      <NoteTagsContext.Provider value={noteTagsContext}>
      <RichEditor
        key={revision}
        transport={transport}
        docId={docId}
        readOnly={reading}
        state={toBytes(entry.bodyState)}
        onDirty={markDirty}
        docRef={docRef}
        metadataPolicy={metadataPolicy}
        imageOptimisation={imageOptimisation}
        maxAttachmentBytes={maxAttachmentBytes}
        onAsk={onAsk}
        onTooLarge={onTooLarge}
        onIngest={onIngest}
        webPictures={webPictures}
        onAskWebPictures={onAskWebPictures}
        onRememberWebPictures={onRememberWebPictures}
        onWebPictures={onWebPictures}
        askBeforeOpeningLinks={askBeforeOpeningLinks}
        onStopAskingLinks={onStopAskingLinks}
        onThumbnail={setThumbnail}
        onMainAudio={onMainAudio}
        onFiles={setFileCount}
        onLinks={setLinksHere}
        onNotes={onNotes}
      />
      </NoteTagsContext.Provider>
      )}

      <footer className="editor-foot">
        {notices}
        <fieldset className="reading-lock foot-tags" disabled={reading}>
          <TagField
            tags={tags}
            known={knownTags}
            colours={tagColours}
            onChange={(next) => {
              const removed = tags.filter((tag) => !next.includes(tag));
              tagsRef.current = next;
              setTags(next);
              markDirty();
              setTagsChanged((n) => n + 1);
              if (docRef.current !== null) dropNoteTags(docRef.current, removed);
            }}
            fromNotes={fromNotes}
            inherited={inheritedTags}
            onTagMenu={reading ? (menu) => onTagMenu?.({ ...menu, remove: null, adopt: null }) : onTagMenu}
            onRemoveInherited={(tag) => {
              for (const [blobId, file] of fileTagsBy) {
                if (file.tags.includes(tag)) void setFileDetails(transport, blobId, { tags: file.tags.filter((t) => t !== tag) }).catch(() => undefined);
              }
            }}
          />
        </fieldset>
        <div className="foot-said">
          {createdAt !== null && savedAt !== null && (
            <fieldset className="reading-lock" disabled={reading}>
              <EntryDates createdAt={createdAt} updatedAt={savedAt} onSet={setDates} />
            </fieldset>
          )}

          {saveState === 'failed' ? (
            <p className="save-state failed" role="alert">
              Not saved. Your writing is still on screen. Press Save to try again, or keep writing
              and it will try again by itself.
            </p>
          ) : (
            <p className="save-state" role="status">
              {saveState === 'saving'
                ? 'Saving…'
                : dirty
                  ? autosave
                    ? 'Unsaved changes'
                    : 'Unsaved changes: autosave is off'
                  : ''}
            </p>
          )}
        </div>
        <div className="row">
          <button type="button" className="secondary" onClick={onCopyLink}>
            Copy link
          </button>
          {keepVersions && (
            <span title={noHistory ? 'No earlier versions yet' : undefined}>
              <button
                type="button"
                className="secondary"
                disabled={noHistory}
                onClick={() => {
                  void save().then(() => setShowHistory(true));
                }}
              >
                History
              </button>
            </span>
          )}
          <ExportDocument docId={docId} transport={transport} beforeExport={save} onOutcome={onExported} countFiles={() => (docRef.current === null ? 0 : filesBesideDocument(docRef.current).length)} countNotes={() => (docRef.current === null ? 0 : placedNoteCount(docRef.current))} />
          {fileCount > 0 && attachmentsSaver() !== undefined && view === 'normal' && (
            <button
              type="button"
              className="secondary"
              onClick={() => {
                const doc = docRef.current;
                if (doc === null) return;
                requestSave({ files: filesIn(doc), entryTitle: title.trim() === '' ? 'Untitled' : title });
              }}
            >
              Download attachments…
            </button>
          )}
          <span className="row-end">
            <button type="button" onClick={() => void save()} disabled={!dirty}>
              Save
            </button>
            <button type="button" className="emphasis" onClick={onClose}>
              Close
            </button>
          </span>
        </div>
      </footer>
      {showHistory && (
        <EntryHistory
          transport={transport}
          docId={docId}
          reading={reading}
          onClose={() => {
            setShowHistory(false);
            setVersionsAsked((n) => n + 1);
          }}
          onRestored={(restored) => {
            setShowHistory(false);
            setVersionsAsked((n) => n + 1);
            setEntry(restored);
            setFieldValues(fieldValuesIn(toBytes(restored.bodyState)));
            setTitle(restored.title);
            setTags(restored.tags);
            setSavedAt(restored.updatedAt);
            dirtyRef.current = false;
            setDirty(false);
            setSaveState('clean');
            sessionStarted.current = true;
            if (view === 'markdown') {
              setMarkdownText(null);
              void loadMarkdown()
                .then(() => {
                  markdownSession.current = true;
                })
                .catch(() => setView('normal'))
                .finally(() => setRevision((n) => n + 1));
            } else {
              setRevision((n) => n + 1);
            }
            onChanged(restored);
          }}
        />
      )}
      {preview !== null &&
        (preview.text !== undefined ? (
          <TextPreview
            file={{ blobId: preview.blobId, name: preview.name, mediaType: preview.text.mediaType }}
            transport={transport}
            onClose={() => setPreview(null)}
            obscured={saveAsking !== null}
            makeEntry={{
              notebooks,
              entries: allEntries,
              here: movedTo ?? entry?.notebookId ?? null,
              onNewNotebook,
            }}
          />
        ) : (
          <PdfPreview file={preview} transport={transport} onClose={() => setPreview(null)} obscured={saveAsking !== null} locked={reading} />
        ))}
      {saveAsking !== null && (
        <div className="scrim question-scrim">
          <UnencryptedQuestion
            title="Download without encryption?"
            sentence={
              saveAsking.entryTitle !== undefined
                ? `${String(saveAsking.files.length)} ${saveAsking.files.length === 1 ? 'file' : 'files'} will be downloaded, not encrypted, into a new folder. Anyone who has them can open them.`
                : `“${saveAsking.files[0]?.name ?? 'This file'}” will be downloaded as a copy that is not encrypted. Anyone who has the copy can open it.`
            }
            confirm="Download"
            onAnswer={(go, dontShowAgain) => {
              const request = saveAsking;
              setSaveAsking(null);
              if (dontShowAgain) {
                void call(transport, 'PATCH', '/settings', { documentExport: { ask: false } }).catch(() => undefined);
              }
              if (go) void saveFiles(request);
            }}
          />
        </div>
      )}
    </section>
    </ImportedLinks>
  );
}

function DraftEntry({
  title,
  onTitle,
  onNotebook,
  onClose,
  refusal,
}: {
  title: string;
  onTitle: (next: string) => void;
  onNotebook: (name: string) => void;
  onClose: () => void;
  refusal: string | null;
}) {
  const [name, setName] = useState('');
  const ready = name.trim() !== '';

  return (
    <section className="editor drafting" data-region="entry">
      <header className="editor-head">
        <div className="nowhere" role="alert">
          <p>
            <strong>Create a notebook to save this entry.</strong> Every entry is kept in a notebook,
            and this {T.journal} has none that can hold one.
          </p>
          <div className="row">
            <label className="sr-only" htmlFor="draft-notebook">
              Name for the new notebook
            </label>
            <input
              id="draft-notebook"
              autoFocus
              value={name}
              placeholder="Notebook name"
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && ready) onNotebook(name.trim());
              }}
            />
            <button
              type="button"
              className="emphasis"
              disabled={!ready}
              onClick={() => onNotebook(name.trim())}
            >
              Create notebook
            </button>
          </div>
          {refusal !== null && <p className="failed">{refusal}</p>}
          <p className="hint">
            The entry is saved once there is a notebook for it, and your title comes with it.
          </p>
        </div>

        <input
          className="title"
          value={title}
          aria-label="Title"
          onChange={(e) => onTitle(e.target.value)}
          placeholder="Title"
          spellCheck={false}
        />
      </header>

      <div className="writing-waits">
        <p>You can write here once this entry has a notebook.</p>
      </div>

      <footer className="editor-foot">
        <div className="foot-said">
          <p className="save-state failed" role="status">
            Not saved. Create a notebook first.
          </p>
        </div>
        <div className="row">
          <button type="button" disabled>
            Save
          </button>
          <button type="button" className="emphasis" onClick={onClose}>
            Close
          </button>
        </div>
      </footer>
    </section>
  );
}

function Journal({
  transport: backend,
  containerPath,
  readOnly = false,
  versions = {},
  onLocked,
}: {
  transport: Transport;
  containerPath?: string | undefined;
  readOnly?: boolean;
  versions?: Versions;
  onLocked: (notice?: ScreenNotice) => void;
}) {
  const readingRef = useRef(false);
  const [readingRefused, setReadingRefused] = useState(0);
  const [refusedWhat, setRefusedWhat] = useState<string | null>(null);
  const warnReading = useCallback((what?: string) => {
    setRefusedWhat(what ?? null);
    setReadingRefused((n) => n + 1);
  }, []);
  const transport = useMemo(
    () => readingGuard(backend, () => readingRef.current, (method, path) => warnReading(refusedAction(method, path)), readOnly),
    [backend, warnReading, readOnly],
  );
  const blockedByReading = useCallback(
    (what?: string): boolean => {
      if (!readingRef.current) return false;
      warnReading(what);
      return true;
    },
    [warnReading],
  );
  useEffect(() => focusRegionWhenReady('sidebar'), []);
  const [entries, setEntries] = useState<EntrySummary[]>([]);
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const [listed, setListed] = useState(false);
  const [listedTrash, setListedTrash] = useState(false);
  const [open, setOpen] = useState<string | null>(null);

  const onScreen = useRef(true);
  useEffect(() => {
    onScreen.current = true;
    return () => {
      onScreen.current = false;
    };
  }, []);

  const [metadataPolicy, setMetadataPolicy] = useState<AttachmentMetadataPolicy>('remove');
  const [imageOptimisation, setImageOptimisation] =
    useState<ImageOptimisation>(DEFAULT_IMAGE_OPTIMISATION);
  const [webPictures, setWebPictures] = useState<WebPictures>(DEFAULT_WEB_PICTURES);
  const [coverOnBlur, setCoverOnBlur] = useState(true);
  const [askBeforeOpeningLinks, setAskBeforeOpeningLinks] = useState(true);
  const [autosave, setAutosave] = useState(true);
  const [writingView, setWritingView] = useState<WritingView>('normal');
  const [reading, setReading] = useState(readOnly);
  readingRef.current = reading || readOnly;
  const readingOpen = reading;
  const flushEntry = useRef<(() => Promise<void>) | null>(null);
  const setReadingMode = async (on: boolean): Promise<void> => {
    if (readOnly) return;
    if (on) await flushEntry.current?.();
    setReading(on);
    setReadingStarted((n) => (on ? n + 1 : 0));
    if (!on) setReadingRefused(0);
  };
  const [readingStarted, setReadingStarted] = useState(0);
  const [readingEnded, setReadingEnded] = useState(false);
  const [autoplayMainAudio, setAutoplayMainAudio] = useState(false);
  const [keepVersions, setKeepVersions] = useState(true);
  useEffect(() => () => spelling.reset(), []);
  const [entrySort, setEntrySort] = useState<EntrySort>('created-desc');
  const [sidebarWidth, setSidebarWidth] = useState(DEFAULT_VIEW.sidebarWidth);
  const [entryLayout, setEntryLayout] = useState<EntryLayout>(DEFAULT_VIEW.entryLayout);
  const [shortcuts, setShortcuts] = useState<Shortcuts>(DEFAULT_SHORTCUTS);
  const [shortcutSheet, setShortcutSheet] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [draftTitle, setDraftTitle] = useState<string | null>(null);
  const [notebooks, setNotebooks] = useState<readonly Notebook[]>([]);
  const [notebooksKnown, setNotebooksKnown] = useState(false);
  const [trashedNotebooks, setTrashedNotebooks] = useState<readonly Notebook[]>([]);
  const [exportingNotebook, setExportingNotebook] = useState<{ readonly docId: string; readonly title: string } | null>(null);
  const [dissolving, setDissolving] = useState<{
    readonly notebook: Notebook;
    readonly contents: NotebookContentsResponse;
  } | null>(null);
  const [deleting, setDeleting] = useState<{
    readonly books: readonly {
      readonly notebook: Notebook;
      readonly contents: NotebookContentsResponse;
    }[];
    readonly entries: readonly string[];
  } | null>(null);
  const [selectedNotebook, setSelectedNotebook] = useState<string | null>(null);
  const [namingIn, setNamingIn] = useState<{ readonly parentId: string | null } | null>(null);
  const [newNotebookName, setNewNotebookName] = useState('');
  const [shelfMenu, setShelfMenu] = useState<{ readonly x: number; readonly y: number } | null>(
    null,
  );
  const shelfMenuRef = useRef<HTMLDivElement | null>(null);
  const [rowMenu, setRowMenu] = useState<{ readonly docId: string; readonly x: number; readonly y: number } | null>(null);
  const rowMenuRef = useRef<HTMLDivElement | null>(null);
  const [treeRefusal, setTreeRefusal] = useState<string | null>(null);
  const [askingMove, setAskingMove] = useState<{
    readonly rows: readonly Dragged[];
    readonly then?: (into: string | null) => void;
  } | null>(null);
  const [moved, setMoved] = useState<{
    readonly key: number;
    readonly title: string;
    readonly back: ReadonlyMap<string | null, readonly Dragged[]>;
  } | null>(null);

  useEffect(() => {
    if (shelfMenu === null) return;
    const away = (event: PointerEvent) => {
      if (shelfMenuRef.current?.contains(event.target as Node) === true) return;
      setShelfMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setShelfMenu(null);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [shelfMenu]);
  useEffect(() => {
    if (rowMenu === null) return;
    const away = (event: PointerEvent) => {
      if (rowMenuRef.current?.contains(event.target as Node) === true) return;
      setRowMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setRowMenu(null);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [rowMenu]);
  const [askingWeb, setAskingWeb] = useState<{
    readonly question: WebPicturesQuestion;
    readonly answer: (answer: WebPicturesAnswer) => void;
  } | null>(null);
  const [asking, setAsking] = useState<{
    readonly file: File;
    readonly questions: IngestQuestions;
    readonly answer: (answers: IngestAnswers | null) => void;
  } | null>(null);
  const [ingested, setIngested] = useState<{
    readonly n: number;
    readonly failed: boolean;
    readonly title: string;
    readonly detail?: string;
    readonly room?: true;
  } | null>(null);
  const [maxAttachmentBytes, setMaxAttachmentBytes] = useState(0);
  const [tooLarge, setTooLarge] = useState<{
    readonly file: File;
    readonly info: TooLarge;
    readonly answer: (choice: 'optimise' | 'cancel') => void;
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const [searchWords, setSearchWords] = useState('');
  const [searchTags, setSearchTags] = useState<readonly string[]>([]);
  const [inTrash, setInTrash] = useState(false);
  const [resizeAsked, setResizeAsked] = useState(0);
  const takeResize = useCallback(() => setResizeAsked(0), []);
  const [freeUpAsked, setFreeUpAsked] = useState(0);
  const takeFreeUp = useCallback(() => setFreeUpAsked(0), []);
  const [showLibrary, setShowLibrary] = useState(true);

  const nameTopLevelNotebook = () => {
    if (blockedByReading('Adding a notebook')) return;
    setShelfMenu(null);
    setShowLibrary(true);
    setNamingIn({ parentId: null });
    setNewNotebookName('');
  };
  const [trashReading, setTrashReading] = useState<string | null>(null);
  useEffect(() => {
    if (trashReading !== null && inTrash && listed && listedTrash && !entries.some((entry) => entry.docId === trashReading)) setTrashReading(null);
  }, [trashReading, inTrash, listed, listedTrash, entries]);
  const [confirming, setConfirming] = useState<Confirming>(null);
  const [emptying, setEmptying] = useState(false);
  const [emptied, setEmptied] = useState<Pick<EmptyTrashResponse, 'entries' | 'notebooks'> | null>(null);
  const [counting, setCounting] = useState<Work | null>(null);
  const [tags, setTags] = useState<string[]>([]);
  const [tagColours, setTagColours] = useState<TagColours>(() => new Map());
  const [pinItems, setPinItems] = useState<readonly PinItem[]>([]);
  const pinnedIds = useMemo(() => pinnedIdsOf(pinItems), [pinItems]);
  const pinGroups = useMemo(() => pinGroupsOf(pinItems), [pinItems]);
  const [revision, setRevision] = useState(0);
  const [inSettings, setInSettings] = useState(false);
  const settingsWas = useRef(inSettings);
  useEffect(() => {
    if (settingsWas.current === inSettings) return;
    settingsWas.current = inSettings;
    if (!inSettings) return focusRegionWhenReady('sidebar');
    let tries = 0;
    const timer = setInterval(() => {
      tries += 1;
      const active = document.activeElement;
      const start = document.querySelector<HTMLElement>('.settings-filter');
      if ((active !== null && active !== document.body && active.isConnected) || tries > 40) clearInterval(timer);
      else if (start !== null) {
        clearInterval(timer);
        start.focus();
      }
    }, 50);
    return () => clearInterval(timer);
  }, [inSettings]);
  const [backupOld, setBackupOld] = useState<{ days: number | null } | null>(null);
  const [offerWords, setOfferWords] = useState(false);
  const [openingChecked, setOpeningChecked] = useState(false);
  const backupChecked = useRef(false);
  useEffect(() => {
    if (!inSettings || !reading || readOnly) return;
    setReading(false);
    setReadingRefused(0);
    setReadingStarted(0);
    setReadingEnded(true);
  }, [inSettings, reading]);
  const [importAsked, setImportAsked] = useState<{ readonly app: ImportSourceApp; readonly nonce: number } | null>(null);
  const [section, setSection] = useState<SettingsSection>('appearance');
  const [partAsked, setPartAsked] = useState<{ readonly id: string; readonly n: number } | undefined>(undefined);

  useEffect(() => {
    let live = true;
    void call<VaultUsageResponse>(transport, 'GET', '/vault/usage').then(
      (got) => {
        if (live) setMaxAttachmentBytes(got.maxAttachmentBytes);
      },
      () => { /* ignored */ },
    );
    return () => {
      live = false;
    };
  }, [transport, revision]);

  useEffect(() => {
    if (inSettings) return;
    let live = true;
    void call<SettingsResponse>(transport, 'GET', '/settings').then(
      (got) => {
        if (!live) return;
        if (!backupChecked.current) {
          backupChecked.current = true;
          if (backupDue(got.backup)) setBackupOld({ days: backupAgeDays(got.backup.lastAt) });
          if (got.recoveryWordsDue && !readOnly) setOfferWords(true);
          setOpeningChecked(true);
        }
        setMetadataPolicy(got.attachmentMetadataPolicy);
        setImageOptimisation(got.imageOptimisation);
        setWebPictures(got.webPictures);
        setCoverOnBlur(got.guidance.coverOnBlur);
        setAskBeforeOpeningLinks(got.guidance.askBeforeOpeningLinks);
        setAutosave(got.writing.autosave);
        setWritingView(got.writing.view);
        setAutoplayMainAudio(got.writing.autoplayMainAudio);
        setKeepVersions(got.writing.keepVersions);
        void spelling.configure(transport, got.writing.spellcheck, got.writing.spellingLanguage);
        setEntrySort(got.view.entrySort);
        setSidebarWidth(got.view.sidebarWidth);
        if (!windowEntered.current) {
          windowEntered.current = true;
          keptWindow.current = got.view.window;
          enterJournalWindow(got.view.window);
        }
        setEntryLayout(got.view.entryLayout);
        applyTheme(got.view.theme);
        applyColourScheme(got.view.colourScheme);
        applyTint(got.view.tint);
        applyAccent(got.view.accent);
        applyTypeface(got.view.typeface);
        applyDateFormats(got.view.dateFormat, got.view.timeFormat);
        setShortcuts(got.shortcuts);
      },
      () => {
        if (live) setOpeningChecked(true);
      },
    );
    return () => {
      live = false;
    };
  }, [transport, inSettings, readOnly]);

  const withinBounds = (px: number): number =>
    Math.min(SIDEBAR_MAX_PX, Math.max(SIDEBAR_MIN_PX, px));

  const windowEntered = useRef(false);
  const keptWindow = useRef<{ readonly width: number; readonly height: number } | null>(null);
  useEffect(() => {
    let settle: ReturnType<typeof setTimeout> | undefined;
    const onResize = (): void => {
      if (!windowEntered.current) return;
      clearTimeout(settle);
      settle = setTimeout(() => {
        void readJournalWindow()?.then((size) => {
          if (size === null) return;
          const kept = keptWindow.current;
          if (kept !== null && kept.width === size.width && kept.height === size.height) return;
          keptWindow.current = size;
          void call<SettingsResponse>(transport, 'PATCH', '/settings', { view: { window: size } }).catch(() => undefined);
        }).catch(() => undefined);
      }, 600);
    };
    window.addEventListener('resize', onResize);
    return () => {
      clearTimeout(settle);
      window.removeEventListener('resize', onResize);
    };
  }, [transport]);

  const recordWidth = useCallback(
    (px: number) => {
      void call<SettingsResponse>(transport, 'PATCH', '/settings', {
        view: { sidebarWidth: px },
      }).catch(() => undefined);
    },
    [transport],
  );

  const changeSort = useCallback(
    (next: EntrySort) => {
      setEntrySort(next);
      void call<SettingsResponse>(transport, 'PATCH', '/settings', {
        view: { entrySort: next },
      }).catch(() => undefined);
    },
    [transport],
  );

  const offerSmaller = useCallback(
    (file: File, info: TooLarge): Promise<'optimise' | 'cancel'> =>
      new Promise((resolve) => {
        setTooLarge({
          file,
          info,
          answer: (choice) => {
            setTooLarge(null);
            resolve(choice);
          },
        });
      }),
    [],
  );

  const askIngest = useCallback(
    (file: File, questions: IngestQuestions): Promise<IngestAnswers | null> =>
      new Promise((resolve) => {
        setAsking({
          file,
          questions,
          answer: (answers) => {
            setAsking(null);
            resolve(answers);
          },
        });
      }),
    [],
  );

  const reportIngest = useCallback((report: IngestReport) => {
    setRevision((n) => n + 1);

    const n = Date.now();
    if (report.tooLarge !== undefined) {
      setIngested({
        n,
        failed: true,
        title: `${report.name} not added`,
        detail: `It is about ${mb(report.tooLarge.shortfallBytes)} more than this ${T.journal} can take in one write.`,
        room: true,
      });
      return;
    }

    if (report.policy === 'remove' && !report.scrubbed && isPictureName(report.name)) {
      setIngested({ n, failed: false, title: `${report.name} added`, detail: 'Its location and camera details are still in it.' });
      return;
    }

    if (report.policy === 'remove' && report.scrubbed && isOfficeDocument({ mediaType: '', name: report.name })) {
      setIngested({ n, failed: false, title: `${report.name} added`, detail: `Its details were removed. ${OFFICE_SCRUB_LIMIT}.` });
      return;
    }

    setIngested({ n, failed: false, title: `${report.name} added` });
  }, []);

  const openFieldSetter = useRef<((fieldId: string, value: FieldValue | null) => void) | null>(null);

  const reportExported = useCallback((format: DocumentChoice, outcome: ExportDocumentOutcome) => {
    const said = outcomeWords(format, outcome);
    if (said !== null) setIngested({ n: Date.now(), ...said });
  }, []);

  const reportSaved = useCallback((outcome: SaveAttachmentOutcome) => {
    if (outcome.outcome === 'cancelled') return;
    if (outcome.outcome === 'failed') {
      setIngested({ n: Date.now(), failed: true, title: 'Could not download', detail: outcome.reason });
      return;
    }
    setIngested({
      n: Date.now(),
      failed: false,
      title: outcome.files === 1 ? 'Downloaded' : `${String(outcome.files)} files downloaded`,
    });
  }, []);

  const askWebPictures = useCallback(
    (question: WebPicturesQuestion): Promise<WebPicturesAnswer> =>
      new Promise((resolve) => {
        setAskingWeb({
          question,
          answer: (answer) => {
            setAskingWeb(null);
            resolve(answer);
          },
        });
      }),
    [],
  );

  const stopAskingLinks = useCallback(() => {
    setAskBeforeOpeningLinks(false);
    void call<SettingsResponse>(transport, 'PATCH', '/settings', { guidance: { askBeforeOpeningLinks: false } }).then(
      (saved) => setAskBeforeOpeningLinks(saved.guidance.askBeforeOpeningLinks),
      () => undefined,
    );
  }, [transport]);

  const rememberWebPictures = useCallback(
    (download: 'always' | 'never') => {
      setWebPictures((previous) => ({ ...previous, download }));
      void call<SettingsResponse>(transport, 'PATCH', '/settings', { webPictures: { download } }).then(
        (saved) => setWebPictures(saved.webPictures),
        () => undefined,
      );
    },
    [transport],
  );

  const reportWebPictures = useCallback((report: WebPicturesReport) => {
    if (report.added > 0) setRevision((n) => n + 1);
    const n = Date.now();
    const pictures = (count: number): string => `${String(count)} picture${count === 1 ? '' : 's'}`;
    const total = report.added + report.noRoom + report.failed;
    if (report.noRoom > 0) {
      setIngested({
        n,
        failed: true,
        title: `${String(report.added)} of ${pictures(total)} added: not enough room`,
        detail:
          `${pictures(report.noRoom)} would need about ${mb(report.noRoomBytes)} more than this ` +
          `${T.journal} has. They keep their web address, so you can download them after making room.`,
        room: true,
      });
      return;
    }
    if (report.failed > 0) {
      setIngested({
        n,
        failed: true,
        title: `${pictures(report.failed)} could not be downloaded`,
        detail:
          (report.added > 0 ? `${pictures(report.added)} added (${mb(report.addedBytes)}). ` : '') +
          'The rest keep their web address; press Download on one to try again.',
      });
      return;
    }
    if (report.added > 0) {
      setIngested({ n, failed: false, title: `${pictures(report.added)} added`, detail: `${mb(report.addedBytes)} in all.` });
      return;
    }
    if (report.notDownloaded > 0) {
      setIngested({
        n,
        failed: false,
        title: `${pictures(report.notDownloaded)} not downloaded`,
        detail: report.cannotDownload
          ? `This version of ${T.App} cannot download pictures. Each keeps its web address.`
          : 'Each keeps its web address. Press Download on one when you want it.',
      });
    }
  }, []);

  const refreshPins = useCallback(() => {
    void call<ListPinsResponse>(transport, 'GET', '/pins')
      .then((all) => {
        if (onScreen.current) setPinItems(all.items);
      })
      .catch(() => undefined);
  }, [transport]);

  const refreshTags = useCallback(() => {
    void call<TagsResponse>(transport, 'GET', '/entries/tags')
      .then((all) => {
        if (!onScreen.current) return;
        setTags(all.tags);
        setTagColours(tagColoursFrom(all.colours));
      })
      .catch(() => undefined);
  }, [transport]);

  const latestRefresh = useRef(0);

  const refreshView = useCallback(async () => {
    const ticket = ++latestRefresh.current;
    const current = () => onScreen.current && ticket === latestRefresh.current;
    refreshTags();
    refreshPins();

    void call<ListNotebooksResponse>(transport, 'GET', '/notebooks')
      .then((all) => {
        if (!current()) return;
        setNotebooks(all.notebooks);
        setNotebooksKnown(true);
      })
      .catch(() => undefined);

    if (inTrash) {
      void call<ListNotebooksResponse>(transport, 'GET', '/notebooks?deleted=true')
        .then((all) => {
          if (current()) setTrashedNotebooks(all.notebooks);
        })
        .catch(() => undefined);
    }

    const params = new URLSearchParams();
    if (inTrash) params.set('deleted', 'true');
    const suffix = params.toString();
    const page = await call<ListEntriesResponse>(
      transport,
      'GET',
      suffix === '' ? '/entries' : `/entries?${suffix}`,
    );
    if (!current()) return;
    setEntries(page.entries);
    setListedTrash(inTrash);
    setListed(true);
    setRevision((n) => n + 1);
  }, [transport, inTrash, refreshTags, refreshPins]);

  useEffect(() => {
    refreshView().catch(() => undefined);
  }, [refreshView]);

  const currentRefresh = useRef(refreshView);
  useEffect(() => {
    currentRefresh.current = refreshView;
  }, [refreshView]);
  const refresh = useCallback(() => currentRefresh.current().catch(() => undefined), []);
  useAllDetailChanges(() => {
    void refresh();
  });

  const sayRefusal = (error: unknown): string => {
    const reason = error instanceof ApiCallError ? error.detail : '';
    if (reason.includes('too-deep')) {
      return `Notebooks go ${String(MAX_NOTEBOOK_DEPTH)} levels deep, and that would make one more.`;
    }
    if (reason.includes('cycle')) {
      return 'A notebook cannot be put inside itself, or inside one of its own notebooks.';
    }
    if (reason.includes('would-orphan-entries')) {
      return 'Every entry lives in a notebook, so move what is in this one somewhere else first.';
    }
    if (reason.includes('system-notebook')) {
      return 'That notebook can’t be renamed or deleted, but you can edit what is in it.';
    }
    if (reason.includes('no-such-parent') || reason.includes('no-such-notebook')) {
      return 'That notebook is no longer there. The list has been refreshed.';
    }
    return 'That move did not go through.';
  };

  const createIn = async (notebookId: string, title = 'Untitled') => {
    if (blockedByReading('Adding an entry')) return;
    setTreeRefusal(null);
    let made: { docId: string };
    try {
      made = await call<{ docId: string }>(transport, 'POST', '/entries', {
        title: title.trim() === '' ? 'Untitled' : title,
        body: '',
        tags: [],
        notebookId,
      });
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
      await refresh();
      return;
    }
    await refresh();
    setInSettings(false);
    requestTitleFocus(made.docId);
    setOpen(made.docId);
  };

  const placeable =
    !inTrash
      ? drawnNotebooks(notebooks, entries)
      : notebooks;

  const create = async () => {
    if (blockedByReading('Adding an entry')) return;
    const into = newEntryGoesIn(
      selectedNotebook,
      entries.find((e) => e.docId === open),
      notebooks,
    );
    if (into === null) {
      setInSettings(false);
      setOpen(null);
      setDraftTitle('');
      return;
    }
    await createIn(into);
  };

  useEffect(() => {
    if (draftTitle === null || !notebooksKnown) return;
    const into = newEntryGoesIn(selectedNotebook, undefined, notebooks);
    if (into === null) return;
    const title = draftTitle;
    setDraftTitle(null);
    void createIn(into, title);
  }, [draftTitle, notebooks, notebooksKnown, selectedNotebook]);

  const askDeleteNotebook = (docId: string) => askTrash([{ kind: 'notebook', docId }]);

  const newTopNotebook = async (title: string): Promise<string | null> => {
    try {
      const made = await call<{ docId: string }>(transport, 'POST', '/notebooks', { title, parentId: null });
      await refresh();
      return made.docId;
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
      return null;
    }
  };

  const askTrash = async (rows: readonly Dragged[]) => {
    if (blockedByReading('Moving to the trash')) return;
    setTreeRefusal(null);
    const entryIds = rows.filter((row) => row.kind === 'entry').map((row) => row.docId);
    const books: { notebook: Notebook; contents: NotebookContentsResponse }[] = [];
    for (const row of rows) {
      if (row.kind !== 'notebook') continue;
      const notebook = notebooks.find((n) => n.docId === row.docId);
      if (notebook === undefined) continue;
      try {
        books.push({
          notebook,
          contents: await call<NotebookContentsResponse>(
            transport,
            'GET',
            `/notebooks/${row.docId}/contents`,
          ),
        });
      } catch (error) {
        setTreeRefusal(sayRefusal(error));
        await refresh();
        return;
      }
    }

    const sweptByNotebook = new Set(
      books.flatMap((one) => [
        one.notebook.docId,
        ...one.contents.descendants.map((child) => child.docId),
      ]),
    );
    const onTheirOwn = entryIds.filter((docId) => {
      const entry = entries.find((one) => one.docId === docId);
      return entry?.notebookId == null || !sweptByNotebook.has(entry.notebookId);
    });

    const takesNothingElse = books.every(
      (one) => one.contents.totalEntries === 0 && one.contents.descendants.length === 0,
    );
    if (takesNothingElse) {
      await doTrash(onTheirOwn, books.map((one) => one.notebook.docId));
      return;
    }
    setDeleting({ books, entries: onTheirOwn });
  };

  const doTrash = async (
    entryIds: readonly string[],
    notebookIds: readonly string[],
    sweeps: ReadonlyMap<string, number> = new Map(),
  ) => {
    setDeleting(null);
    setTreeRefusal(null);
    const total = entryIds.length + [...sweeps.values()].reduce((sum, n) => sum + n, 0);
    let done = 0;
    const count = (by: number) => {
      done += by;
      if (total >= COUNTED_FROM && (done % 25 === 0 || done === total || by > 1)) {
        setCounting(deletingWork('trash', 'Moving to the trash', { done, total }));
      }
    };
    if (total >= COUNTED_FROM) setCounting(deletingWork('trash', 'Moving to the trash', { done: 0, total }));
    let refused: string | null = null;
    for (const docId of entryIds) {
      try {
        await call(transport, 'DELETE', `/entries/${docId}`);
      } catch (error) {
        refused ??= sayRefusal(error);
      }
      count(1);
    }
    for (const docId of notebookIds) {
      try {
        await call(transport, 'DELETE', `/notebooks/${docId}`);
      } catch (error) {
        refused ??= sayRefusal(error);
      }
      count(sweeps.get(docId) ?? 0);
    }
    setCounting(null);
    if (refused !== null) setTreeRefusal(refused);
    if (notebookIds.some((docId) => docId === selectedNotebook)) setSelectedNotebook(null);
    setOpen(null);
    await refresh();
  };

  const askDissolve = async (docId: string) => {
    if (blockedByReading('Removing a notebook')) return;
    setTreeRefusal(null);
    const notebook = notebooks.find((n) => n.docId === docId);
    if (notebook === undefined) return;
    try {
      const contents = await call<NotebookContentsResponse>(transport, 'GET', `/notebooks/${docId}/contents`);
      setDissolving({ notebook, contents });
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
      await refresh();
    }
  };

  const dissolve = async (docId: string) => {
    setDissolving(null);
    setTreeRefusal(null);
    try {
      await call<DissolveNotebookResponse>(transport, 'POST', `/notebooks/${docId}/dissolve`);
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
    }
    if (selectedNotebook === docId) setSelectedNotebook(null);
    await refresh();
  };

  const restoreNotebook = async (docId: string) => {
    if (blockedByReading('Restoring a notebook')) return;
    const large = sweptBy(docId, trashedNotebooks, entries) >= COUNTED_FROM;
    const title = trashedNotebooks.find((n) => n.docId === docId)?.title ?? '';
    if (large) {
      setCounting({
        title: 'Restoring from the trash',
        lead: `Bringing back “${title}” and everything that was deleted with it.`,
        steps: ['Restoring from the trash'],
        step: 0,
        ifInterrupted:
          'If it is interrupted, nothing is restored and everything stays in the trash.',
      });
    }
    try {
      await call(transport, 'POST', `/notebooks/${docId}/restore`);
    } finally {
      if (large) setCounting(null);
    }
    await refresh();
  };

  const destroyNotebook = async (docId: string) => {
    if (blockedByReading('Deleting a notebook')) return;
    setConfirming(null);
    const total = sweptBy(docId, trashedNotebooks, entries);
    const title = 'Deleting forever';
    const show = (done: number) => {
      if (total >= COUNTED_FROM) setCounting(deletingWork('destroy', title, { done, total }));
    };
    show(0);
    try {
      await inBatches(async () => {
        const got = await call<PurgeNotebookResponse>(transport, 'POST', `/notebooks/${docId}/purge`, { limit: BATCH });
        return { count: got.entries, done: got.done };
      }, show);
    } finally {
      setCounting(null);
    }
    await refresh();
  };

  const restoreMany = async (many: Many) => {
    if (blockedByReading('Restoring from the trash')) return;
    for (const docId of many.notebooks) await call(transport, 'POST', `/notebooks/${docId}/restore`).catch(() => undefined);
    for (const docId of many.entries) await call(transport, 'POST', `/entries/${docId}/restore`).catch(() => undefined);
    await refresh();
  };

  const destroyMany = async (many: Many) => {
    if (blockedByReading('Deleting for good')) return;
    setConfirming(null);
    const total = many.entries.length + many.notebooks.reduce((sum, docId) => sum + sweptBy(docId, trashedNotebooks, entries), 0);
    let done = 0;
    const show = (now: number) => {
      if (total >= COUNTED_FROM) setCounting(deletingWork('destroy', 'Deleting forever', { done: now, total }));
    };
    show(0);
    try {
      for (const docId of many.notebooks) {
        const before = done;
        await inBatches(async () => {
          const got = await call<PurgeNotebookResponse>(transport, 'POST', `/notebooks/${docId}/purge`, { limit: BATCH });
          return { count: got.entries, done: got.done };
        }, (n) => {
          done = before + n;
          show(done);
        }).catch(() => undefined);
      }
      for (const docId of many.entries) {
        await call(transport, 'DELETE', `/entries/${docId}?permanent=true`).catch(() => undefined);
        done += 1;
        show(done);
      }
    } finally {
      setCounting(null);
    }
    if (open !== null && many.entries.includes(open)) setOpen(null);
    await refresh();
  };

  const emptyTrash = async () => {
    if (blockedByReading('Emptying the trash')) return;
    setEmptying(false);
    setConfirming(null);
    const total = entries.length;
    const title = 'Emptying the trash';
    const show = (done: number) => {
      if (total >= COUNTED_FROM) setCounting(deletingWork('destroy', title, { done, total }));
    };
    show(0);
    let notebooksGone = 0;
    try {
      const entriesGone = await inBatches(async () => {
        const got = await call<EmptyTrashResponse>(transport, 'POST', '/trash/empty', { limit: BATCH });
        notebooksGone += got.notebooks;
        return { count: got.entries, done: got.done };
      }, show);
      setEmptied({ entries: entriesGone, notebooks: notebooksGone });
    } finally {
      setCounting(null);
    }
    await refresh();
  };

  const renameNotebook = async (docId: string, title: string) => {
    if (blockedByReading('Renaming a notebook')) return;
    setTreeRefusal(null);
    try {
      await call(transport, 'PATCH', `/notebooks/${docId}`, { title });
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
    }
    await refresh();
  };

  const placeBeside = async (moving: readonly string[], beside: string, where: 'before' | 'after') => {
    if (blockedByReading('Moving a notebook')) return;
    setTreeRefusal(null);
    const target = notebooks.find((book) => book.docId === beside);
    if (target === undefined) return;
    const parentId = target.parentId;
    const siblings = notebooks
      .filter((book) => book.parentId === parentId && !moving.includes(book.docId))
      .sort(byPlace)
      .map((book) => book.docId);
    const at = siblings.indexOf(beside) + (where === 'after' ? 1 : 0);
    const order = [...siblings.slice(0, at), ...moving, ...siblings.slice(at)];
    try {
      for (const docId of moving) await call(transport, 'POST', `/notebooks/${docId}/place`, { parentId, order });
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
    }
    await refresh();
  };

  const placeDragged = async (dragged: readonly Dragged[], into: string | null) => {
    if (blockedByReading('Moving')) return;
    setTreeRefusal(null);
    let refused: string | null = null;
    for (const row of dragged) {
      try {
        if (row.kind === 'entry') {
          if (into === null) continue;
          await call(transport, 'PUT', `/entries/${row.docId}/notebook`, { notebookId: into });
        } else {
          if (row.docId === into) continue;
          await call(transport, 'PATCH', `/notebooks/${row.docId}`, { parentId: into });
        }
      } catch (error) {
        refused ??= sayRefusal(error);
      }
    }
    if (refused !== null) setTreeRefusal(refused);
    await refresh();
    return refused;
  };

  const moveAsked = async (into: string | null) => {
    const asked = askingMove;
    setAskingMove(null);
    if (asked === null) return;
    const rows = movingRows(asked.rows, notebooks, entries);
    const back = placesOf(rows, notebooks, entries);
    const name = into === null ? 'the top level' : (notebooks.find((n) => n.docId === into)?.title ?? 'the new notebook');
    const one =
      rows.length === 1
        ? rows[0]!.kind === 'notebook'
          ? notebooks.find((n) => n.docId === rows[0]!.docId)?.title
          : entries.find((e) => e.docId === rows[0]!.docId)?.title
        : undefined;
    const refused = await placeDragged(rows, into);
    asked.then?.(into);
    if (refused === null) {
      setMoved({
        key: Date.now(),
        title: `Moved ${one === undefined ? sayRows(rows) : `“${one === '' ? 'Untitled' : one}”`} to ${name}`,
        back,
      });
    }
  };

  const undoMove = async () => {
    const last = moved;
    setMoved(null);
    if (last === null) return;
    for (const [place, rows] of last.back) await placeDragged(rows, place);
  };

  const makeNotebook = async () => {
    if (blockedByReading('Adding a notebook')) return;
    const title = newNotebookName.trim();
    if (title === '' || namingIn === null) {
      setNamingIn(null);
      setNewNotebookName('');
      return;
    }
    setTreeRefusal(null);
    try {
      await call(transport, 'POST', '/notebooks', { title, parentId: namingIn.parentId });
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
    }
    setNamingIn(null);
    setNewNotebookName('');
    await refresh();
  };

  const makeNotebookNamed = async (title: string) => {
    if (blockedByReading('Adding a notebook')) return;
    setTreeRefusal(null);
    try {
      await call(transport, 'POST', '/notebooks', { title, parentId: null });
    } catch (error) {
      setTreeRefusal(sayRefusal(error));
      return;
    }
    await refresh();
  };

  const trash = async (docId: string) => {
    if (blockedByReading('Moving an entry to the trash')) return;
    await call(transport, 'DELETE', `/entries/${docId}`);
    if (open === docId) setOpen(null);
    await refresh();
  };

  const restore = async (docId: string) => {
    if (blockedByReading('Restoring an entry')) return;
    await call(transport, 'POST', `/entries/${docId}/restore`);
    await refresh();
  };

  const destroy = async (docId: string) => {
    if (blockedByReading('Deleting an entry for good')) return;
    setConfirming(null);
    await call(transport, 'DELETE', `/entries/${docId}?permanent=true`);
    if (open === docId) setOpen(null);
    await refresh();
  };

  const show = (trash: boolean) => {
    setInTrash(trash);
    setTrashReading(null);
    setInSettings(false);
    setOpen(null);
    setConfirming(null);
    setEmptying(false);
    setEmptied(null);
  };

  const lock = async () => {
    await call(transport, 'POST', '/vault/lock');
    onLocked();
  };

  const newNotebookDepth =
    trailOf(
      notebooks,
      newNotebookGoesIn(selectedNotebook, entries.find((e) => e.docId === open), notebooks),
    ).length + 1;

  const handleChanged = useCallback(
    (saved?: EntryDetail) => {
      if (saved === undefined) {
        void refresh();
        return;
      }
      const before = entriesRef.current.find(
        (row) => row.docId === saved.docId,
      );
      if (
        before === undefined ||
        before.tags.length !== saved.tags.length ||
        before.tags.some((tag, i) => tag !== saved.tags[i])
      ) {
        refreshTags();
      }
      setPinItems((was) => {
        const retitle = <T extends { docId: string; title: string }>(pin: T): T =>
          pin.docId === saved.docId && pin.title !== saved.title ? { ...pin, title: saved.title } : pin;
        if (!pinnedIdsOf(was).has(saved.docId)) return was;
        return was.map((item) => (item.type === 'pin' ? retitle(item) : { ...item, pins: item.pins.map(retitle) }));
      });
      setRevision((n) => n + 1);
      setEntries((was) =>
        was.map((row) =>
          row.docId === saved.docId
            ? {
                ...row,
                title: saved.title,
                excerpt: saved.excerpt,
                thumbnail: saved.thumbnail,
                tags: saved.tags,
                createdAt: saved.createdAt,
                updatedAt: saved.updatedAt,
                notebookId: saved.notebookId,
                ...(saved.todo === undefined ? {} : { todo: saved.todo }),
              }
            : row,
        ),
      );
    },
    [refresh, refreshTags],
  );
  const handleClose = useCallback(() => setOpen(null), []);

  const [brief, setBrief] = useState<string | null>(null);
  useEffect(() => {
    if (brief === null) return;
    const id = setTimeout(() => setBrief(null), 4_000);
    return () => clearTimeout(id);
  }, [brief]);
  const [reveal, setReveal] = useState<(Reveal & { readonly within: string | null }) | null>(
    null,
  );
  useRevealFlash(reveal);

  useEffect(() => {
    const said = (event: Event): void =>
      setBrief(
        (event as CustomEvent<boolean>).detail
          ? `Link to the file copied. Paste it into any entry in this ${T.journal}.`
          : 'The link could not be copied.',
      );
    window.addEventListener(FILE_LINK_COPIED_EVENT, said);
    return () => window.removeEventListener(FILE_LINK_COPIED_EVENT, said);
  }, []);

  const copyLinkTo = useCallback((target: LinkTarget) => {
    const noun = target.kind;
    setBrief(
      copyLink(target)
        ? `Link to the ${noun} copied. Paste it into any entry in this ${T.journal}.`
        : 'The link could not be copied.',
    );
  }, []);

  const wholeJournal = !inTrash && listed;
  const resolveLink = useCallback(
    async (target: LinkTarget): Promise<Resolved> => {
      const pathIn = (books: readonly Notebook[], notebookId: string | null) =>
        trailOf(books, notebookId).map((notebook) => notebook.title);
      const withTrashed = async () => [
        ...notebooks,
        ...(await call<ListNotebooksResponse>(transport, 'GET', '/notebooks?deleted=true'))
          .notebooks,
      ];

      if (target.kind === 'file') {
        try {
          const about = await call<AttachmentAbout>(transport, 'GET', `/attachments/${target.docId}/about`);
          const holder = target.entry === undefined ? undefined : entries.find((entry) => entry.docId === target.entry);
          return {
            state: 'live',
            title: about.name ?? fileKindOf(about.mediaType).label,
            notebookId: null,
            path: holder === undefined ? [] : [...pathIn(notebooks, holder.notebookId), holder.title],
            mediaType: about.mediaType,
          };
        } catch (error) {
          if (error instanceof ApiCallError && error.status === 404) return { state: 'missing' };
          throw error;
        }
      }
      if (target.kind === 'notebook') {
        if (!notebooksKnown) return { state: 'pending' };
        const live = notebooks.find((notebook) => notebook.docId === target.docId);
        if (live !== undefined) {
          return {
            state: 'live',
            title: live.title,
            notebookId: live.parentId,
            path: pathIn(notebooks, live.parentId),
          };
        }
        const books = await withTrashed();
        const trashed = books.find((notebook) => notebook.docId === target.docId);
        return trashed === undefined
          ? { state: 'missing' }
          : { state: 'trashed', title: trashed.title, path: pathIn(books, trashed.parentId) };
      }
      if (wholeJournal) {
        const live = entries.find((entry) => entry.docId === target.docId);
        if (live !== undefined) {
          return {
            state: 'live',
            title: live.title,
            notebookId: live.notebookId,
            path: pathIn(notebooks, live.notebookId),
          };
        }
      }
      try {
        const found = await call<EntryDetail>(transport, 'GET', `/entries/${target.docId}`);
        return found.deletedAt === null
          ? {
              state: 'live',
              title: found.title,
              notebookId: found.notebookId,
              path: pathIn(notebooks, found.notebookId),
            }
          : {
              state: 'trashed',
              title: found.title,
              path: pathIn(await withTrashed(), found.notebookId),
            };
      } catch (error) {
        if (error instanceof ApiCallError && error.status === 404) return { state: 'missing' };
        throw error;
      }
    },
    [transport, notebooks, notebooksKnown, entries, wholeJournal],
  );

  const followLink = useCallback(
    (target: LinkTarget) => {
      if (target.kind === 'file') {
        const entry = target.entry;
        void (entry === undefined ? Promise.resolve(null) : resolveLink({ kind: 'entry', docId: entry }).catch(() => null)).then(
          (holder) => {
            if (!onScreen.current) return;
            if (entry === undefined || holder?.state !== 'live') {
              requestFilePreview(target.docId);
              return;
            }
            setInSettings(false);
            setConfirming(null);
            setInTrash(false);
            setShowLibrary(true);
            requestSection(entry, `file:${target.docId}`);
            setOpen(entry);
            setReveal({ docId: entry, within: holder.notebookId, nonce: Date.now() });
          },
        );
        return;
      }
      void resolveLink(target).then(
        (resolved) => {
          if (!onScreen.current) return;
          if (resolved.state !== 'live' && resolved.state !== 'trashed') {
            if (resolved.state === 'missing') {
              setBrief(
                `That ${target.kind} is not in this ${T.journal}. It was deleted, or the link came from another one.`,
              );
            }
            return;
          }
          setInSettings(false);
          setConfirming(null);
          if (resolved.state === 'trashed') {
            if (!inTrash) setOpen(null);
            setTrashReading(target.kind === 'entry' ? target.docId : null);
            setInTrash(true);
            setReveal({ docId: target.docId, within: null, nonce: Date.now() });
            return;
          }
          setInTrash(false);
          setShowLibrary(true);
          if (target.kind === 'entry') {
            if (target.anchor !== undefined) requestSection(target.docId, target.anchor);
            setOpen(target.docId);
            setReveal({ docId: target.docId, within: resolved.notebookId, nonce: Date.now() });
          } else {
            const notebook = notebooks.find((one) => one.docId === target.docId);
            if (notebook?.role === null) setSelectedNotebook(target.docId);
            setReveal({ docId: target.docId, within: target.docId, nonce: Date.now() });
          }
        },
        () => {
          if (onScreen.current) setBrief('That link could not be followed just now.');
        },
      );
    },
    [resolveLink, inTrash, notebooks],
  );

  const pinsChange = useCallback(
    async (method: string, path: string, body?: unknown): Promise<string | null> => {
      if (!allowedWhileReading(method, path, body) && blockedByReading('Changing bookmarks')) return null;
      try {
        const now = await call<ListPinsResponse>(transport, method, path, body);
        if (onScreen.current) setPinItems(now.items);
        return null;
      } catch (error) {
        const reason = error instanceof ApiCallError ? error.detail : '';
        return reason.includes('name-taken')
          ? 'There is a group of that name already.'
          : reason.includes('too-many-groups')
            ? 'That is as many groups as there can be.'
            : reason.includes('too-many')
              ? `That is as many as can be ${PIN_WORDS.pinned}. Remove one first.`
              : 'That could not be done just now.';
      }
    },
    [transport, blockedByReading],
  );
  const pinIt = useCallback(
    (docId: string, groupId: string | null) =>
      void pinsChange('PUT', `/pins/${docId}`, { groupId }).then((said) => {
        if (said !== null && onScreen.current) setBrief(said);
      }),
    [pinsChange],
  );
  const unpinIt = useCallback(
    (docId: string) =>
      void pinsChange('DELETE', `/pins/${docId}`).then((said) => {
        if (said !== null && onScreen.current) setBrief(`That could not be ${PIN_WORDS.unpinned} just now.`);
      }),
    [pinsChange],
  );
  const movePin = useCallback(
    (move: PinMove) =>
      void pinsChange('POST', '/pins/move', move).then((said) => {
        if (said !== null && onScreen.current) setBrief(said);
      }),
    [pinsChange],
  );
  const colourPin = useCallback(
    (subject: PinColourSubject, colour: TagColour | null) =>
      void pinsChange('POST', '/pins/colour', { subject, colour }).then((said) => {
        if (said !== null && onScreen.current) setBrief('The colour could not be changed. Nothing was changed.');
      }),
    [pinsChange],
  );

  const [iconPicking, setIconPicking] = useState<{ readonly subject: IconSubject; readonly at: { x: number; y: number } } | null>(null);
  const chooseIcon = useCallback(
    (subject: IconSubject, at: { readonly x: number; readonly y: number }) => {
      if (blockedByReading('Choosing an icon')) return;
      setIconPicking({ subject, at: { x: at.x, y: at.y } });
    },
    [blockedByReading],
  );
  const setIcon = useCallback(
    async (subject: IconSubject, icon: string | null): Promise<void> => {
      try {
        if (subject.kind === 'entry') {
          window.dispatchEvent(new CustomEvent(ENTRY_ICON_EVENT, { detail: { docId: subject.docId, icon } }));
          await call(transport, 'PUT', `/entries/${subject.docId}/icon`, { icon });
          await refresh();
        } else if (subject.kind === 'notebook') {
          await call(transport, 'PUT', `/notebooks/${subject.docId}/icon`, { icon });
          await refresh();
        } else if (subject.kind === 'tag') {
          await call(transport, 'POST', '/entries/tags/icon', { tag: subject.tag, icon });
          refreshTags();
        } else if (subject.kind === 'group') {
          if ((await pinsChange('POST', '/pins/icon', { groupId: subject.groupId, icon })) !== null) throw new Error('refused');
        }
      } catch {
        if (onScreen.current) setBrief('The icon could not be changed. Nothing was changed.');
      }
    },
    [transport, refresh, refreshTags, pinsChange],
  );
  const pinIconOf = useCallback(
    (pin: { readonly kind: string; readonly docId: string }): string | null =>
      (pin.kind === 'entry'
        ? entries.find((entry) => entry.docId === pin.docId)?.icon
        : notebooks.find((notebook) => notebook.docId === pin.docId)?.icon) ?? null,
    [entries, notebooks],
  );

  const importFrom = useCallback((app: ImportSourceApp) => {
    setImportAsked({ app, nonce: Date.now() });
    setSection('import');
    setInSettings(true);
  }, []);

  const manageFields = useCallback(() => {
    setSection('fields');
    setInSettings(true);
  }, []);

  const bodyOf = useCallback(
    async (docId: string): Promise<Uint8Array | null> => {
      try {
        const found = await call<EntryDetail>(transport, 'GET', `/entries/${docId}`);
        return found.deletedAt === null ? toBytes(found.bodyState) : null;
      } catch {
        return null;
      }
    },
    [transport],
  );
  const sectionsOf = useCallback(
    async (docId: string, stamp: boolean) =>
      (await call<EntrySectionsResponse>(transport, stamp ? 'POST' : 'GET', `/entries/${docId}/sections`)).sections,
    [transport],
  );
  const sectionOf = useCallback(
    async (docId: string, anchor: string): Promise<string | null> => {
      try {
        return (await sectionsOf(docId, false)).find((section) => section.anchor === anchor)?.text ?? null;
      } catch {
        return null;
      }
    },
    [sectionsOf],
  );
  const linkCandidates = useCallback(async (): Promise<readonly LinkCandidate[]> => {
    const all = wholeJournal ? entries : (await call<ListEntriesResponse>(transport, 'GET', '/entries')).entries;
    const pathOf = (notebookId: string | null) => trailOf(notebooks, notebookId).map((notebook) => notebook.title);
    const idsOf = (notebookId: string | null) => trailOf(notebooks, notebookId).map((notebook) => notebook.docId);
    return [
      ...all.map((entry) => ({
        kind: 'entry' as const,
        docId: entry.docId,
        title: entry.title,
        path: pathOf(entry.notebookId),
        trail: idsOf(entry.notebookId),
      })),
      ...notebooks.map((notebook) => ({
        kind: 'notebook' as const,
        docId: notebook.docId,
        title: notebook.title,
        path: pathOf(notebook.parentId),
        trail: idsOf(notebook.docId),
      })),
    ];
  }, [wholeJournal, entries, transport, notebooks]);
  const createLinked = useCallback(
    async (title: string, into?: string): Promise<LinkTarget | null> => {
      if (open === null || blockedByReading('Making a linked entry')) return null;
      try {
        const here =
          into ?? entries.find((entry) => entry.docId === open)?.notebookId ?? (await call<EntryDetail>(transport, 'GET', `/entries/${open}`)).notebookId;
        if (here === null) return null;
        const made = await call<{ docId: string }>(transport, 'POST', '/entries', { title, body: '', tags: [], notebookId: here });
        await refresh();
        return { kind: 'entry', docId: made.docId };
      } catch {
        setBrief(`“${title}” could not be made just now.`);
        return null;
      }
    },
    [open, entries, transport, refresh, blockedByReading],
  );
  const linkWorld = useMemo<LinkWorld>(
    () => ({
      resolve: resolveLink,
      follow: followLink,
      importFrom,
      current: open,
      bodyOf,
      transport,
      candidates: linkCandidates,
      create: createLinked,
      sectionOf,
      sections: sectionsOf,
    }),
    [resolveLink, followLink, importFrom, open, bodyOf, transport, linkCandidates, createLinked, sectionOf, sectionsOf],
  );

  const [tagMenu, setTagMenu] = useState<{
    readonly tag: string;
    readonly x: number;
    readonly y: number;
    readonly fromEntry?: TagMenuRequest;
  } | null>(null);
  const tagMenuRef = useRef<HTMLDivElement | null>(null);
  const [tagChange] = useState<TagChange | null>(null);
  const [tagsQuery, setTagsQuery] = useState('');

  useEffect(() => {
    if (tagMenu === null) return;
    const away = (event: PointerEvent) => {
      if (tagMenuRef.current?.contains(event.target as Node) === true) return;
      setTagMenu(null);
    };
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setTagMenu(null);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', key);
    };
  }, [tagMenu]);

  useLayoutEffect(() => {
    const box = tagMenuRef.current;
    if (tagMenu === null || box === null) return;
    const rect = box.getBoundingClientRect();
    const margin = 8;
    const y = rect.bottom > window.innerHeight - margin ? Math.max(margin, tagMenu.y - rect.height) : tagMenu.y;
    const x = rect.right > window.innerWidth - margin ? Math.max(margin, window.innerWidth - margin - rect.width) : tagMenu.x;
    if (x !== tagMenu.x || y !== tagMenu.y) setTagMenu({ ...tagMenu, x, y });
  }, [tagMenu]);

  const openTagsSettings = (tag = ''): void => {
    setTagMenu(null);
    setTagsQuery(tag);
    setInSettings(true);
    setSection('tags');
    setOpen(null);
  };

  const rowMenuShown = rowMenu !== null && (
    <div
      ref={rowMenuRef}
      className="tree-menu"
      role="menu"
      aria-label="Entry"
      style={{ left: `${String(rowMenu.x)}px`, top: `${String(rowMenu.y)}px` }}
    >
      <button
        type="button"
        role="menuitem"
        className="danger"
        autoFocus
        onClick={() => {
          setRowMenu(null);
          void trash(rowMenu.docId);
        }}
      >
        Move to trash
      </button>
    </div>
  );

  const editing = !inSettings && !(draftTitle !== null && !inTrash) && open !== null;
  const notices = (ingested !== null || brief !== null) && (
    <div className="notices">
      {ingested !== null && (
        <Toast
          key={ingested.n}
          compact
          tone={ingested.failed ? 'bad' : 'good'}
          title={ingested.title}
          lifeMs={10_000}
          mark={ingested.failed ? <FailMark /> : <DoneMark />}
          onClose={() => setIngested(null)}
        >
          {ingested.detail !== undefined && <span>{ingested.detail}</span>}
          {ingested.room === true && (
            <span className="toast-actions">
              <button type="button" className="link" onClick={() => freeUp()}>
                Free up space…
              </button>
              <button type="button" className="link" onClick={() => makeRoom()}>
                Make the {T.container} bigger…
              </button>
            </span>
          )}
        </Toast>
      )}
      {brief !== null && (
        <div className="ingest-notice" role="status">
          <p>{brief}</p>
          <button className="secondary" aria-label="Dismiss" onClick={() => setBrief(null)}>
            ×
          </button>
        </div>
      )}
    </div>
  );

  const makeRoom = (): void => {
    setInSettings(true);
    setSection('storage');
    setOpen(null);
    setIngested(null);
    setResizeAsked((n) => n + 1);
  };
  const freeUp = (): void => {
    openStorage();
    setFreeUpAsked((n) => n + 1);
  };
  const openStorage = (): void => {
    setInSettings(true);
    setSection('storage');
    setOpen(null);
    setIngested(null);
  };

  const step = (by: 1 | -1) => {
    const rows = [...document.querySelectorAll<HTMLElement>('.sidebar [data-entry]')];
    if (rows.length === 0) return;
    const at = rows.findIndex((row) => row.dataset['entry'] === open);
    const next =
      at === -1
        ? rows[by === 1 ? 0 : rows.length - 1]
        : rows[Math.min(Math.max(at + by, 0), rows.length - 1)];
    if (next === undefined || next.dataset['entry'] === open) return;
    next.click();
    next.scrollIntoView?.({ block: 'nearest' });
  };

  const shortcutActions: Record<ShortcutAction, () => void> = {
    lock: () => void lock(),
    quit: () => window.close(),
    search: () => {
      const filter = inSettings ? document.getElementById(FILTER_ID) : null;
      if (filter !== null) {
        filter.focus();
        return;
      }
      if (searching) {
        document.getElementById('search-words')?.focus();
        return;
      }
      const at = document.activeElement;
      if (at instanceof HTMLInputElement && at.id === FIND_FIELD_ID) {
        setSearchWords(at.value);
        setSearching(true);
        return;
      }
      const inEntry = at instanceof HTMLElement && at.closest('[data-region="entry"]') !== null;
      if (open !== null && !inSettings && inEntry && document.querySelector('.editor .ProseMirror') !== null) {
        requestFind(open);
        return;
      }
      setSearchWords('');
      setSearching(true);
    },
    previousEntry: () => step(-1),
    nextEntry: () => step(1),
    settings: () => {
      setInSettings(true);
      setOpen(null);
    },
    newEntry: () => void create(),
    newNotebook: () => {
      if (newNotebookDepth > MAX_NOTEBOOK_DEPTH || blockedByReading('Adding a notebook')) return;
      if (inTrash) setInTrash(false);
      setNamingIn({
        parentId: newNotebookGoesIn(selectedNotebook, entries.find((e) => e.docId === open), notebooks),
      });
      setNewNotebookName('');
    },
    reading: () => {
      if (open === null || inSettings) return;
      void setReadingMode(!readingOpen);
    },
    shortcuts: () => setShortcutSheet((open) => !open),
  };
  useShortcuts(
    shortcuts,
    searching
      ? { lock: shortcutActions.lock, quit: shortcutActions.quit, search: shortcutActions.search }
      : shortcutActions,
  );

  return (
    <LinkContext.Provider value={linkWorld}>
    {readingRefused > 0 && (
      <Toast
        key={readingRefused}
        tone={readOnly ? 'bad' : 'warn'}
        mark={<WarnMark />}
        title={readOnly ? `This ${T.journal} is read-only` : 'Reading mode is on'}
        lifeMs={6_000}
        onClose={() => setReadingRefused(0)}
      >
        {readOnly ? (
          <span>{refusedWhat ?? 'That change'} needs a newer version of {T.App}, which changed this {T.journal}. Update {T.App} to do this.</span>
        ) : (
          <>
            <span>Switch to editing to change this.</span>
            <span className="toast-actions">
              <button type="button" className="link" onClick={() => void setReadingMode(false)}>
                Enable editing
              </button>
            </span>
          </>
        )}
      </Toast>
    )}
    {readingStarted > 0 && readingRefused === 0 && (
      <Toast
        key={`reading-${String(readingStarted)}`}
        tone="good"
        mark={<DoneMark />}
        title="Reading mode turned on"
        lifeMs={5_000}
        onClose={() => setReadingStarted(0)}
      >
        <span>
          You can read and copy, and nothing in the {T.journal} can be changed. Press Edit
          {shortcuts.reading === '' ? '' : ` or ${sayKey(shortcuts.reading)}`} to write again.
        </span>
      </Toast>
    )}
    {openingChecked && <span hidden data-opening-checked="" />}
    {offerWords && (
      <RecoveryWordsOffer
        onLater={() => {
          setOfferWords(false);
          void call(transport, 'PATCH', '/settings', { guidance: { recoveryWordsOffered: true } }).catch(() => undefined);
          focusRegionWhenReady('sidebar');
        }}
        onMake={() => {
          setOfferWords(false);
          void call(transport, 'PATCH', '/settings', { guidance: { recoveryWordsOffered: true } }).catch(() => undefined);
          setSection('keys');
          setInSettings(true);
          setPartAsked((was) => ({ id: 'set-recovery-words', n: (was?.n ?? 0) + 1 }));
        }}
      />
    )}
    {backupOld !== null && (
      <Toast tone="accent" mark={<WarnMark />} title="Time to back up" lifeMs={null} onClose={() => setBackupOld(null)}>
        <span>
          {backupOld.days === null
            ? `This ${T.container} has not been backed up yet.`
            : `The last backup was ${String(backupOld.days)} days ago.`}
        </span>
        <span className="toast-actions">
          <button
            type="button"
            className="link"
            onClick={() => {
              setBackupOld(null);
              setSection('backup');
              setInSettings(true);
            }}
          >
            Back up…
          </button>
        </span>
      </Toast>
    )}
    {moved !== null && (
      <Toast key={`moved-${String(moved.key)}`} tone="good" mark={<DoneMark />} title={moved.title} lifeMs={8_000} onClose={() => setMoved(null)}>
        <span className="toast-actions">
          <button type="button" className="link" onClick={() => void undoMove()}>
            Undo
          </button>
        </span>
      </Toast>
    )}
    {readingEnded && (
      <Toast tone="good" mark={<DoneMark />} title="Reading mode is off" lifeMs={5_000} onClose={() => setReadingEnded(false)}>
        <span>Settings turns it off. Switch it on again from an entry.</span>
      </Toast>
    )}
    <main
      className="journal"
      style={{ '--sidebar-w': `${String(sidebarWidth)}px` } as React.CSSProperties}
    >
      <RoomBar
        transport={transport}
        revision={revision}
        onFreeUp={() => freeUp()}
        onMakeBigger={() => makeRoom()}
        onOpenStorage={() => openStorage()}
      />
      <aside
        className="sidebar"
        data-region="sidebar"
        hidden={inSettings}
      >
        <button
          type="button"
          className="search-field search-opener"
          onClick={() => setSearching(true)}
          aria-keyshortcuts={shortcuts.search === '' ? undefined : sayKey(shortcuts.search)}
        >
          <span className="search-mark" aria-hidden="true">
            <svg
              viewBox="0 0 24 24"
              width="16"
              height="16"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
            >
              <circle cx="11" cy="11" r="6.5" />
              <path d="m16 16 4 4" />
            </svg>
          </span>
          <span className="search-opener-label">Search</span>
          {shortcuts.search !== '' && (
            <span aria-hidden="true">
              <Keys binding={shortcuts.search} />
            </span>
          )}
        </button>

        {!inTrash && (
          <DueShelf
            transport={transport}
            entries={listed ? entries : null}
            openDocId={open}
            onOpen={(docId, notebookId) => {
              setInSettings(false);
                setConfirming(null);
              setInTrash(false);
              setShowLibrary(true);
              setOpen(docId);
              setReveal({ docId, within: notebookId, nonce: Date.now() });
            }}
            onTickOpen={(fieldId, value) => {
              if (readingOpen) {
                warnReading('Ticking a to-do');
                throw new Error('reading');
              }
              const set = openFieldSetter.current;
              if (set === null) return false;
              set(fieldId, value);
              return true;
            }}
            onTicked={(docId) =>
              setEntries((was) => was.map((row) => (row.docId === docId && row.todo != null ? { ...row, todo: { ...row.todo, done: true } } : row)))
            }
          />
        )}

        {!inTrash && (
          <Pinned
            items={pinItems}
            open={inSettings ? null : open}
            selected={selectedNotebook}
            onGo={(pin) => followLink({ kind: pin.kind, docId: pin.docId })}
            onUnpin={unpinIt}
            onMove={movePin}
            onCreateGroup={(name) => pinsChange('POST', '/pins/groups', { name })}
            onRenameGroup={(groupId, name) => pinsChange('PATCH', `/pins/groups/${groupId}`, { name })}
            onFoldGroup={(groupId, opened) => void pinsChange('PATCH', `/pins/groups/${groupId}`, { open: opened })}
            onDeleteGroup={(groupId) => void pinsChange('DELETE', `/pins/groups/${groupId}`)}
            onColour={colourPin}
            iconOf={pinIconOf}
            onChooseIcon={chooseIcon}
          />
        )}

        <div className="shelf" data-shelf="notebooks">
          {!inTrash && (
          <h2
            className="shelf-head"
            onContextMenu={(event) => {
              event.preventDefault();
              setShelfMenu({ x: event.clientX, y: event.clientY });
            }}
          >
            <button
              type="button"
              className={!inSettings ? 'shelf-name on' : 'shelf-name'}
              aria-current={!inSettings ? 'page' : undefined}
              aria-expanded={showLibrary}
              onClick={() => {
                if (inSettings) show(false);
                else setShowLibrary((was) => !was);
              }}
            >
              <span className="shelf-label">Notebooks</span>
            </button>
            <SortEntries sort={entrySort} onSort={changeSort} />
            <button
              type="button"
              className="shelf-add"
              aria-label="Add a notebook at the top level"
              title="New notebook"
              onClick={nameTopLevelNotebook}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none"
                   stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M12 5.5v13M5.5 12h13" />
              </svg>
            </button>
          </h2>
          )}
          {rowMenuShown}
          {shelfMenu !== null && (
            <div
              ref={shelfMenuRef}
              className="tree-menu"
              role="menu"
              aria-label="Notebooks"
              style={{ left: `${String(shelfMenu.x)}px`, top: `${String(shelfMenu.y)}px` }}
            >
              <button type="button" role="menuitem" autoFocus onClick={nameTopLevelNotebook}>
                Add new notebook
              </button>
            </div>
          )}

          {!inTrash && showLibrary && (
            <>
              {namingIn !== null && (
                <div className="tree-naming">
                  <label className="sr-only" htmlFor="new-notebook">
                    Name for the new notebook
                  </label>
                  <input
                    id="new-notebook"
                    autoFocus
                    value={newNotebookName}
                    placeholder="Notebook name"
                    onChange={(e) => setNewNotebookName(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void makeNotebook();
                      if (e.key === 'Escape') {
                        setNamingIn(null);
                        setNewNotebookName('');
                      }
                    }}
                    onBlur={() => void makeNotebook()}
                  />
                </div>
              )}
              <NotebookTree
                notebooks={notebooks}
                entries={entries}
                sort={entrySort}
                open={inSettings ? null : open}
                selected={selectedNotebook}
                onSelectNotebook={setSelectedNotebook}
                onOpenEntry={(docId) => {
                  setInSettings(false);
                  setOpen(docId);
                }}
                onDrop={(dragged, into) => void placeDragged(dragged, into)}
                onPlace={(moving, beside, where) => void placeBeside(moving, beside, where)}
                onRename={(docId, title) => void renameNotebook(docId, title)}
                onAddNotebookIn={(parentId) => {
                  if (blockedByReading('Adding a notebook')) return;
                  setNamingIn({ parentId });
                  setNewNotebookName('');
                }}
                onAddEntryIn={(notebookId) => void createIn(notebookId)}
                onDelete={(docId) => void askDeleteNotebook(docId)}
                onDissolve={(docId) => void askDissolve(docId)}
                onTrashEntry={(docId) => void trash(docId)}
                onTrashMany={(rows) => void askTrash(rows)}
                onAskMove={(rows) => setAskingMove({ rows })}
                listed={listed}
                onCopyLink={copyLinkTo}
                reveal={reveal}
                transport={transport}
                layout={entryLayout}
                pinned={pinnedIds}
                pinGroups={pinGroups}
                onPin={pinIt}
                onUnpin={unpinIt}
                onChooseIcon={chooseIcon}
                onExportNotebook={setExportingNotebook}
              />
              {treeRefusal !== null && (
                <p className="tree-refusal" role="status">
                  {treeRefusal}
                </p>
              )}
            </>
          )}
        </div>

        {inTrash && !inSettings && (
        <div className="shelf" data-shelf="trash">
          <h2 className="shelf-head">
            <span className="shelf-name">
              <span className="shelf-label">Trash</span>
            </span>
          </h2>

          <TrashTree
            liveNotebooks={notebooks}
            trashedNotebooks={trashedNotebooks}
            entries={entries}
            onRestoreEntry={(docId) => void restore(docId)}
            onRestoreNotebook={(docId) => void restoreNotebook(docId)}
            onRestoreMany={(many) => void restoreMany(many)}
            onAskConfirm={(what) => {
              if (blockedByReading('Emptying the trash')) return;
              setEmptying(false);
              setConfirming(what);
            }}
            listed={listed}
            reading={inSettings ? null : trashReading}
            onRead={(docId) => {
              setInSettings(false);
              setConfirming(null);
              setTrashReading(docId);
            }}
          />

          {listed && (
            <div className="trash-empty">
              {emptying ? (
                <div className="confirm" role="group" aria-label="Empty trash">
                  <span>{sayEmptyTrash(entries.length, trashedNotebooks.length)} This cannot be undone.</span>
                  <div className="row">
                    <button type="button" className="secondary" onClick={() => setEmptying(false)}>
                      Cancel
                    </button>
                    <button type="button" className="danger" autoFocus onClick={() => void emptyTrash()}>
                      <BinIcon />
                      Delete forever
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <button
                    type="button"
                    className="danger"
                    disabled={entries.length === 0 && trashedNotebooks.length === 0}
                    onClick={() => {
                      setConfirming(null);
                      setEmptied(null);
                      setEmptying(true);
                    }}
                  >
                    Empty trash
                  </button>
                  {emptied !== null && (
                    <p className="hint" role="status">
                      {sayEmptied(emptied)}
                    </p>
                  )}
                </>
              )}
            </div>
          )}
        </div>
        )}

        {!inTrash && (
          <div className="make-row">
            <button
              type="button"
              className="new-entry"
              aria-label={`Add New ${T.Journal} Entry`}
              onClick={() => void create()}
            >
              <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none"
                   stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                <path d="M12 5.5v13M5.5 12h13" />
              </svg>
              Entry
            </button>
            {newNotebookDepth <= MAX_NOTEBOOK_DEPTH && (
              <button
                type="button"
                className="new-entry new-notebook"
                aria-label="Add New Notebook"
                onClick={() => {
                  if (blockedByReading('Adding a notebook')) return;
                  setNamingIn({
                    parentId: newNotebookGoesIn(selectedNotebook, entries.find((e) => e.docId === open), notebooks),
                  });
                  setNewNotebookName('');
                }}
              >
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none"
                     stroke="currentColor" strokeWidth="2" strokeLinecap="round">
                  <path d="M12 5.5v13M5.5 12h13" />
                </svg>
                Notebook
              </button>
            )}
          </div>
        )}

        <div className="sidebar-foot">
          <UsageBar
            transport={transport}
            revision={revision}
            onMakeBigger={() => makeRoom()}
            onOpenStorage={() => {
              setInSettings(true);
              setSection('storage');
              setOpen(null);
            }}
          />
          <div className="row">
            {inTrash && !inSettings ? (
              <button type="button" className="way-out" onClick={() => show(false)}>
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <rect x="4" y="3.5" width="16" height="17" rx="2" />
                  <path d="M9 3.5v6l2.5-1.8L14 9.5v-6" />
                </svg>
                {T.Journal}
              </button>
            ) : (
              <button type="button" className="way-out" onClick={() => show(true)}>
                <svg
                  viewBox="0 0 24 24"
                  width="16"
                  height="16"
                  aria-hidden="true"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                >
                  <path d="M4 6.5h16" />
                  <path d="M9.5 6.5V4.8a1 1 0 0 1 1-1h3a1 1 0 0 1 1 1v1.7" />
                  <path d="M6.5 6.5 7.3 19a1 1 0 0 0 1 1h7.4a1 1 0 0 0 1-1l.8-12.5" />
                  <path d="M10.5 10v6M13.5 10v6" />
                </svg>
                Trash
              </button>
            )}
            <button type="button" className="way-out" onClick={() => void lock()}>
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
                <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
              </svg>
              Lock
            </button>
            <button
              type="button"
              className={inSettings ? 'way-out emphasis on' : 'way-out emphasis'}
              aria-current={inSettings ? 'page' : undefined}
              onClick={() => {
                setInSettings(true);
                setOpen(null);
              }}
            >
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                aria-hidden="true"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <circle cx="12" cy="12" r="3.2" />
                <path d="M19.4 14.5a1.6 1.6 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.6 1.6 0 0 0-2.7 1.1v.3a2 2 0 1 1-4 0v-.2a1.6 1.6 0 0 0-2.8-1.1l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.6 1.6 0 0 0-1.1-2.7h-.3a2 2 0 1 1 0-4h.2a1.6 1.6 0 0 0 1.1-2.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.6 1.6 0 0 0 1.8.3h.1a1.6 1.6 0 0 0 1-1.5v-.3a2 2 0 1 1 4 0v.2a1.6 1.6 0 0 0 2.7 1.1l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.6 1.6 0 0 0 1.1 2.7h.3a2 2 0 1 1 0 4h-.2a1.6 1.6 0 0 0-1.5 1Z" />
              </svg>
              Settings
            </button>
          </div>
        </div>
      </aside>

      <div
        className="rail-grip"
        hidden={inSettings}
        role="separator"
        aria-orientation="vertical"
        aria-label="Sidebar width"
        aria-valuenow={sidebarWidth}
        aria-valuemin={SIDEBAR_MIN_PX}
        aria-valuemax={SIDEBAR_MAX_PX}
        tabIndex={0}
        onPointerDown={(e) => {
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          setDragging(true);
        }}
        onPointerMove={(e) => {
          if (!dragging) return;
          const left = e.currentTarget.parentElement?.getBoundingClientRect().left ?? 0;
          setSidebarWidth(withinBounds(Math.round(e.clientX - left)));
        }}
        onPointerUp={(e) => {
          if (!dragging) return;
          e.currentTarget.releasePointerCapture(e.pointerId);
          setDragging(false);
          recordWidth(sidebarWidth);
        }}
        onKeyDown={(e) => {
          const step = e.key === 'Home' || e.key === 'End' ? 0 : e.shiftKey ? 64 : 16;
          const next =
            e.key === 'ArrowLeft'
              ? sidebarWidth - step
              : e.key === 'ArrowRight'
                ? sidebarWidth + step
                : e.key === 'Home'
                  ? SIDEBAR_MIN_PX
                  : e.key === 'End'
                    ? SIDEBAR_MAX_PX
                    : null;
          if (next === null) return;
          e.preventDefault();
          const held = withinBounds(next);
          setSidebarWidth(held);
          recordWidth(held);
        }}
      />

      {inTrash && !inSettings ? (
        <TrashPane
          transport={transport}
          reading={trashReading}
          empty={listed && listedTrash && entries.length === 0 && trashedNotebooks.length === 0}
          onBack={() => show(false)}
          onRestore={(docId) => void restore(docId)}
          onAskDestroy={(docId) => {
            if (!blockedByReading('Deleting an entry for good')) setConfirming({ kind: 'entry', docId });
          }}
        />
      ) : inSettings ? (
        <SettingsPage
          transport={transport}
          containerPath={containerPath}
          section={section}
          onSection={setSection}
          onOpenTrash={() => show(true)}
          resizeAsked={resizeAsked}
          partAsked={partAsked}
          onResizeTaken={takeResize}
          {...(readOnly ? { banner: <ReadOnlyBanner versions={versions} /> } : {})}
          freeUpAsked={freeUpAsked}
          onFreeUpTaken={takeFreeUp}
          importAsked={importAsked}
          onOpenEntry={(docId) => followLink({ kind: 'entry', docId })}
          tagsQuery={tagsQuery}
          onClose={() => (inTrash ? show(false) : setInSettings(false))}
          onLock={() => void lock()}
          onLocked={onLocked}
          onChanged={() => void refresh()}
          onSettings={(saved) => {
            setCoverOnBlur(saved.guidance.coverOnBlur);
            setAskBeforeOpeningLinks(saved.guidance.askBeforeOpeningLinks);
            setEntryLayout(saved.view.entryLayout);
            applyTheme(saved.view.theme);
            applyColourScheme(saved.view.colourScheme);
            applyTint(saved.view.tint);
            applyAccent(saved.view.accent);
            applyTypeface(saved.view.typeface);
            applyDateFormats(saved.view.dateFormat, saved.view.timeFormat);
            setShortcuts(saved.shortcuts);
          }}
        />
      ) : draftTitle !== null && !inTrash ? (
        <DraftEntry
          title={draftTitle}
          onTitle={setDraftTitle}
          onNotebook={(name) => void makeNotebookNamed(name)}
          onClose={() => setDraftTitle(null)}
          refusal={treeRefusal}
        />
      ) : open === null ? (
        <section className="editor empty" data-region="entry">
          <div className="nothing-open">
            <h2>Nothing open</h2>
            <p>
              {inTrash
                ? 'Choose an entry to see what is in it, restore it, or delete it for good.'
                : 'Choose an entry from the list, or start a new one.'}
            </p>
            <WrenmiJournalPicture />
            {!inTrash && (
              <button type="button" className="emphasis nothing-open-start" onClick={() => void create()}>
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M21.174 6.812a1 1 0 0 0-3.986-3.987L3.842 16.174a2 2 0 0 0-.5.83l-1.321 4.352a.5.5 0 0 0 .623.622l4.353-1.32a2 2 0 0 0 .83-.497z" />
                  <path d="m15 5 4 4" />
                </svg>
                Start an entry
              </button>
            )}
          </div>
        </section>
      ) : (
        <ErrorBoundary resetKey={open}>
          <Editor
            key={open}
            transport={transport}
            docId={open}
            knownTags={tags}
            tagColours={tagColours}
            onTagMenu={(menu) => setTagMenu({ tag: menu.tag, x: menu.x, y: menu.y, fromEntry: menu })}
            onChanged={handleChanged}
            onClose={handleClose}
            metadataPolicy={metadataPolicy}
            imageOptimisation={imageOptimisation}
            maxAttachmentBytes={maxAttachmentBytes}
            onAsk={askIngest}
            onTooLarge={offerSmaller}
            onIngest={reportIngest}
            webPictures={webPictures}
            onAskWebPictures={askWebPictures}
            onRememberWebPictures={rememberWebPictures}
            onWebPictures={reportWebPictures}
            askBeforeOpeningLinks={askBeforeOpeningLinks}
            onStopAskingLinks={stopAskingLinks}
            notebooks={placeable}
            allEntries={entries}
            onNewNotebook={newTopNotebook}
            onAskMove={(then) => setAskingMove({ rows: [{ kind: 'entry', docId: open }], then })}
            onCopyLink={() => copyLinkTo({ kind: 'entry', docId: open })}
            onExported={reportExported}
            onSaved={reportSaved}
            fieldSetter={openFieldSetter}
            pinPlace={pinPlaceOf(pinItems, open)}
            pinGroups={pinGroups}
            onPin={(groupId) => pinIt(open, groupId)}
            onUnpin={() => unpinIt(open)}
            icon={entries.find((entry) => entry.docId === open)?.icon ?? null}
            onChooseIcon={chooseIcon}
            tagChange={tagChange}
            autosave={autosave}
            writingView={writingView}
            reading={readingOpen}
            readingKey={sayKey(shortcuts.reading)}
            flushRef={flushEntry}
            {...(readOnly ? { banner: <ReadOnlyBanner versions={versions} /> } : { onReading: (on: boolean) => void setReadingMode(on) })}
            autoplayMainAudio={autoplayMainAudio}
            keepVersions={keepVersions}
            notices={notices}
            onManageFields={manageFields}
          />
        </ErrorBoundary>
      )}

      {counting !== null && <WorkModal work={counting} />}

      {exportingNotebook !== null && (
        <ExportNotebook notebook={exportingNotebook} transport={transport} onClose={() => setExportingNotebook(null)} />
      )}
      {dissolving !== null && (
        <div className="scrim">
          <div
            className="ingest-prompt card"
            role="dialog"
            aria-modal="true"
            aria-label={`Unpack ${dissolving.notebook.title}`}
          >
            <h2 className="confirm-title">Unpack “{dissolving.notebook.title}”?</h2>
            <p>Everything in it moves up one level, and the notebook itself goes away. Nothing is deleted.</p>
            <p>
              {sayDissolve(
                dissolving.contents,
                dissolving.notebook.parentId === null
                  ? null
                  : (notebooks.find((n) => n.docId === dissolving.notebook.parentId)?.title ?? ''),
              )}
            </p>
            <div className="row">
              <button type="button" autoFocus onClick={() => void dissolve(dissolving.notebook.docId)}>
                Unpack
              </button>
              <button type="button" className="emphasis" data-escape onClick={() => setDissolving(null)}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {deleting !== null && (
        <div className="scrim">
          <div
            className="ingest-prompt card"
            role="dialog"
            aria-modal="true"
            aria-label={
              deleting.books.length === 1 && deleting.entries.length === 0
                ? `Delete ${deleting.books[0]!.notebook.title}`
                : 'Move these to the trash'
            }
          >
            <h2 className="confirm-title">
              {deleting.books.length === 1 && deleting.entries.length === 0
                ? `Delete “${deleting.books[0]!.notebook.title}”?`
                : 'Move these to the trash?'}
            </h2>
            {deleting.books.length === 1 && deleting.entries.length === 0 ? (
              <p>
                {entriesIn(deleting.books[0]!.contents.totalEntries)} and{' '}
                {deleting.books[0]!.contents.descendants.length === 1
                  ? '1 notebook'
                  : `${String(deleting.books[0]!.contents.descendants.length)} notebooks`}{' '}
                inside it go to the trash, and come back together if you restore it.
              </p>
            ) : (
              <p>
                {entriesIn(
                  deleting.entries.length +
                    deleting.books.reduce((sum, one) => sum + one.contents.totalEntries, 0),
                )}{' '}
                and{' '}
                {(() => {
                  const all =
                    deleting.books.length +
                    deleting.books.reduce((sum, one) => sum + one.contents.descendants.length, 0);
                  return all === 1 ? '1 notebook' : `${String(all)} notebooks`;
                })()}{' '}
                go to the trash altogether, and come back together if you restore them.
              </p>
            )}
            <ul className="delete-contents">
              {deleting.books
                .flatMap((one) => [
                  { docId: one.notebook.docId, title: one.notebook.title, depth: 0,
                    entries: one.contents.directEntries },
                  ...one.contents.descendants,
                ])
                .map((row) => (
                <li key={row.docId} style={{ '--depth': indentOf(row.depth) } as React.CSSProperties}>
                  <NotebookIcon />
                  <span className="delete-child">{row.title}</span>
                  <span className="delete-count">({entriesIn(row.entries)})</span>
                </li>
                ))}
            </ul>
            {deleting.entries.length > 0 && (
              <p className="hint">
                And {entriesIn(deleting.entries.length)} you selected, each on its own.
              </p>
            )}
            <div className="row modal-actions">
              <button type="button" className="secondary" data-escape onClick={() => setDeleting(null)}>
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                onClick={() =>
                  void doTrash(
                    deleting.entries,
                    deleting.books.map((one) => one.notebook.docId),
                    new Map(deleting.books.map((one) => [one.notebook.docId, one.contents.totalEntries])),
                  )
                }
              >
                <BinIcon />
                {deleteLabel(deleting.books.length, deleting.entries.length)}
              </button>
            </div>
          </div>
        </div>
      )}
      {askingMove !== null && (
        <MoveDialog
          rows={askingMove.rows}
          notebooks={notebooks}
          entries={entries}
          onMove={(into) => void moveAsked(into)}
          onClose={() => setAskingMove(null)}
          onNewNotebook={newTopNotebook}
        />
      )}
      {asking !== null && (
        <div className="scrim">
          <IngestPrompt file={asking.file} questions={asking.questions} onAnswer={asking.answer} />
        </div>
      )}
      {askingWeb !== null && (
        <div className="scrim">
          <WebPicturesPrompt question={askingWeb.question} onAnswer={askingWeb.answer} />
        </div>
      )}
      {tooLarge !== null && (
        <div className="scrim">
        <div className="ingest-prompt card" role="dialog" aria-label="Image too large">
          <p className="filename">{tooLarge.file.name}</p>
          <p>
            This image is {mb(tooLarge.info.bytes)}. This {T.journal} can take {mb(tooLarge.info.maxBytes)}{' '}
            in one go, so it is about {mb(tooLarge.info.shortfallBytes)} too big.
          </p>
          <p className="hint">
            This image is bigger than the most {T.aJournal} can add at once. Deleting entries will not
            make room for it.
          </p>
          {tooLarge.info.canOptimise ? (
            <>
              <p>Storing a smaller version will very likely fit.</p>
              <div className="row modal-actions">
                <button className="secondary" data-escape onClick={() => tooLarge.answer('cancel')}>
                  Don&apos;t add this image
                </button>
                <button onClick={() => tooLarge.answer('optimise')}>Store a smaller version</button>
              </div>
            </>
          ) : (
            <>
              <p>
                This image cannot be made any smaller here. A larger {T.container} will hold it.
              </p>
              <div className="row">
                <button onClick={() => tooLarge.answer('cancel')}>Close</button>
              </div>
            </>
          )}
        </div>
        </div>
      )}
      {!editing && notices}

      {tagMenu !== null && (
        <div
          ref={tagMenuRef}
          className="tree-menu"
          role="menu"
          aria-label={tagMenu.tag}
          style={{ left: `${String(tagMenu.x)}px`, top: `${String(tagMenu.y)}px` }}
        >
          {tagMenu.fromEntry !== undefined && tagMenu.fromEntry.remove !== null && (
            <button
              type="button"
              role="menuitem"
              autoFocus
              onClick={() => {
                const remove = tagMenu.fromEntry?.remove;
                setTagMenu(null);
                remove?.();
              }}
            >
              {tagMenu.fromEntry.files.length === 0 ? 'Remove from this entry' : `Remove from ${tagMenu.fromEntry.files.join(', ')}`}
            </button>
          )}
          {tagMenu.fromEntry?.adopt != null && (
            <button
              type="button"
              role="menuitem"
              onClick={() => {
                const adopt = tagMenu.fromEntry?.adopt;
                setTagMenu(null);
                adopt?.();
              }}
            >
              Also tag this entry
            </button>
          )}
          {tagMenu.fromEntry !== undefined && (
            <button
              type="button"
              role="menuitem"
              autoFocus={tagMenu.fromEntry.remove === null}
              onClick={() => {
                const { tag } = tagMenu;
                setTagMenu(null);
                setSearchWords('');
                setSearchTags([tag]);
                setSearching(true);
              }}
            >
              Show entries with this tag
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            autoFocus={tagMenu.fromEntry === undefined}
            onClick={() => openTagsSettings(tagMenu.tag)}
          >
            {tagMenu.fromEntry === undefined ? 'Manage this tag…' : 'Manage tags…'}
          </button>
        </div>
      )}

      {iconPicking !== null && (
        <IconPicker
          at={iconPicking.at}
          forName={iconPicking.subject.name === '' ? 'Untitled' : iconPicking.subject.name}
          current={iconPicking.subject.current}
          onChoose={(icon) => {
            const { subject } = iconPicking;
            setIconPicking(null);
            void setIcon(subject, icon);
          }}
          onClose={() => setIconPicking(null)}
        />
      )}

      {inTrash && confirming !== null && (
        <DeleteForeverDialog
          key={confirming.kind === 'many' ? 'many' : confirming.docId}
          transport={transport}
          what={
            confirming.kind === 'many'
              ? confirming.many
              : confirming.kind === 'entry'
                ? { entries: [confirming.docId], notebooks: [] }
                : { entries: [], notebooks: [confirming.docId] }
          }
          label={
            confirming.kind === 'many'
              ? null
              : ((confirming.kind === 'entry'
                  ? entries.find((entry) => entry.docId === confirming.docId)?.title
                  : trashedNotebooks.find((book) => book.docId === confirming.docId)?.title) ?? '')
          }
          onCancel={() => setConfirming(null)}
          onConfirm={() => {
            if (confirming.kind === 'many') void destroyMany(confirming.many);
            else if (confirming.kind === 'entry') void destroy(confirming.docId);
            else void destroyNotebook(confirming.docId);
          }}
        />
      )}

      {searching && (
        <SearchModal
          transport={transport}
          notebooks={notebooks}
          tags={tags}
          colours={tagColours}
          initialWords={searchWords}
          initialTags={searchTags}
          onClose={() => {
            setSearching(false);
            setSearchTags([]);
          }}
          onOpenEntry={(docId, words) => {
            if (docId === open) setTimeout(() => document.querySelector<HTMLElement>('.editor .ProseMirror')?.focus(), 0);
            else requestEditorFocus(docId);
            requestJump(docId, words);
            followLink({ kind: 'entry', docId });
          }}
          onShowNotebook={(docId) => followLink({ kind: 'notebook', docId })}
        />
      )}

      {shortcutSheet && (
        <ShortcutSheet
          bindings={shortcuts}
          onClose={() => setShortcutSheet(false)}
          onChange={() => {
            setShortcutSheet(false);
            setInSettings(true);
            setSection('appearance');
            setPartAsked((was) => ({ id: 'set-shortcuts', n: (was?.n ?? 0) + 1 }));
            setOpen(null);
          }}
        />
      )}

      <AskedPreview transport={transport} onSay={setBrief} />
      <PrivacyOverlay covered={coverOnBlur} />
    </main>
    </LinkContext.Provider>
  );
}

function outcomeOf(
  questions: IngestQuestions,
  metadata: 'keep' | 'remove',
  optimise: boolean,
): string {
  const keeping = !questions.metadata || metadata === 'keep';
  const shrinking = questions.optimise ? optimise : false;

  if (questions.metadata && keeping && questions.optimise && shrinking) {
    return (
      'Metadata kept, at its original size. Reducing the size rewrites the file, ' +
      'and its metadata does not survive that.'
    );
  }
  if (keeping) {
    return questions.optimise && shrinking
      ? 'Metadata kept, and reduced in size.'
      : 'Metadata kept, at its original size.';
  }
  return questions.optimise && shrinking
    ? 'Metadata removed, and reduced in size.'
    : 'Metadata removed, at its original size.';
}

function IngestPrompt({
  file,
  questions,
  onAnswer,
}: {
  file: File;
  questions: IngestQuestions;
  onAnswer: (answers: IngestAnswers | null) => void;
}) {
  const [metadata, setMetadata] = useState<'keep' | 'remove'>('keep');
  const [optimise, setOptimise] = useState(true);
  const audio = questions.kind === 'audio';

  return (
    <div className="ingest-prompt card" role="dialog" aria-label={audio ? 'Adding audio' : 'Adding an image'}>
      <p className="filename">{file.name}</p>

      {questions.metadata && (
        <fieldset>
          <legend>Metadata</legend>
          <label className="choice">
            <input
              type="radio"
              name="ingest-metadata"
              checked={metadata === 'keep'}
              onChange={() => setMetadata('keep')}
            />
            <span>
              <span className="choice-label">Keep metadata</span>
              <span className="hint">
                {audio
                  ? 'Its title and artist, and for a recording when and where it was made and on which device.'
                  : 'When and where it was made, and which device made it.'}
              </span>
            </span>
          </label>
          <label className="choice">
            <input
              type="radio"
              name="ingest-metadata"
              checked={metadata === 'remove'}
              onChange={() => setMetadata('remove')}
            />
            <span>
              <span className="choice-label">Remove metadata</span>
              <span className="hint">{audio ? 'Only the sound itself is stored.' : 'Only the image itself is stored.'}</span>
            </span>
          </label>
        </fieldset>
      )}

      {questions.optimise && (
        <fieldset>
          <legend>Size</legend>
          <label className="choice">
            <input
              type="radio"
              name="ingest-optimise"
              checked={optimise}
              onChange={() => setOptimise(true)}
            />
            <span>
              <span className="choice-label">Optimise image</span>
              <span className="hint">Reduces its dimensions and file size.</span>
            </span>
          </label>
          <label className="choice">
            <input
              type="radio"
              name="ingest-optimise"
              checked={!optimise}
              onChange={() => setOptimise(false)}
            />
            <span>
              <span className="choice-label">Keep original quality</span>
              <span className="hint">Keeps it at its original size and quality.</span>
            </span>
          </label>
        </fieldset>
      )}

      <p className="hint outcome">{outcomeOf(questions, metadata, optimise)}</p>

      <div className="row modal-actions">
        <button className="secondary" data-escape onClick={() => onAnswer(null)}>
          {audio ? <>Don&apos;t add this audio</> : <>Don&apos;t add this image</>}
        </button>
        <button
          onClick={() =>
            onAnswer({
              ...(questions.metadata ? { metadata } : {}),
              ...(questions.optimise ? { optimise } : {}),
            })
          }
        >
          {audio ? 'Add audio' : 'Add image'}
        </button>
      </div>
    </div>
  );
}

function WebPicturesPrompt({
  question,
  onAnswer,
}: {
  question: WebPicturesQuestion;
  onAnswer: (answer: WebPicturesAnswer) => void;
}) {
  const [remember, setRemember] = useState(false);
  const shown = question.sites.slice(0, 3);
  const others = question.sites.length - shown.length;
  const pictures = `${String(question.count)} picture${question.count === 1 ? '' : 's'}`;
  return (
    <div className="ingest-prompt card" role="dialog" aria-label="Download pictures">
      <h2>Download {pictures}?</h2>
      {question.page !== null && (
        <p className="web-picture-from">
          Copied from <strong>{siteOf(question.page)}</strong>
          <span className="hint"> {question.page}</span>
        </p>
      )}
      <p>
        Downloading contacts {shown.join(', ')}
        {others > 0 && ` and ${String(others)} other site${others === 1 ? '' : 's'}`}, which{' '}
        {question.sites.length === 1 ? 'sees' : 'see'} your internet address and the time.
      </p>
      {question.headroomBytes !== null && (
        <p className="hint">
          This {T.journal} has {mb(question.headroomBytes)} free. Downloaded pictures are made smaller.
        </p>
      )}
      <p className="hint">Pictures that are not downloaded keep their web address, so you can download them later.</p>
      <label className="choice">
        <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.currentTarget.checked)} />
        <span>
          <span className="choice-label">Don&apos;t ask again</span>
          <span className="hint">Use this answer every time. You can change it in Settings, Attachments.</span>
        </span>
      </label>
      <div className="row modal-actions">
        <button className="secondary" data-escape onClick={() => onAnswer({ download: false, remember })}>
          Don&apos;t download
        </button>
        <button autoFocus onClick={() => onAnswer({ download: true, remember })}>
          Download
        </button>
      </div>
    </div>
  );
}

function LockedShortcuts() {
  const [sheet, setSheet] = useState(false);
  useShortcuts(DEFAULT_SHORTCUTS, {
    quit: () => window.close(),
    shortcuts: () => setSheet((open) => !open),
  });
  return sheet ? <ShortcutSheet bindings={DEFAULT_SHORTCUTS} onClose={() => setSheet(false)} /> : null;
}

export function App({ transport }: { transport: Transport }) {
  const [unlocked, setUnlocked] = useState<boolean | null>(null);
  const [readOnly, setReadOnly] = useState(false);
  const [versions, setVersions] = useState<Versions>({});
  const [introducing, setIntroducing] = useState(false);
  const [creating, setCreating] = useState(false);
  const [justMade, setJustMade] = useState<string | undefined>(undefined);
  const [resume, setResume] = useState<Resume | null | undefined>(undefined);
  const [notice, setNotice] = useState<ScreenNotice | undefined>(undefined);
  const [containerPath, setContainerPath] = useState<string | undefined>(undefined);

  const check = useCallback(async () => {
    try {
      const status = await call<VaultStatusResponse>(transport, 'GET', '/vault/status');
      if (status.status !== 'unlocked') {
        const said = await lastLock();
        const notice = lockNotice(said);
        if (notice !== undefined) setNotice(notice);
        setResume(await resumeContainer());
      }
      setReadOnly(status.readOnly === true);
      setVersions(versionsOf(status));
      setUnlocked(status.status === 'unlocked');
    } catch (error) {
      setResume(await resumeContainer());
      setUnlocked(error instanceof ApiCallError ? false : null);
    }
  }, [transport]);

  useEffect(() => {
    void check();
  }, [check]);

  if (unlocked === null || (!unlocked && !creating && resume === undefined))
    return (
      <main className="booting" role="status">
        Starting…
      </main>
    );
  if (unlocked) {
    return (
      <JournalKeysProvider transport={transport}>
      <Journal
        transport={transport}
        containerPath={containerPath}
        readOnly={readOnly}
        versions={versions}
        onLocked={(said) => {
          setNotice(said);
          setIntroducing(false);
          setUnlocked(false);
          setContainerPath(undefined);
          setResume(undefined);
          void (async () => {
            setResume(await resumeContainer());
          })();
        }}
      />
      {introducing && readOnly && <ReadOnlyIntro versions={versions} onClose={() => setIntroducing(false)} />}
      </JournalKeysProvider>
    );
  }
  if (creating) {
    return (
      <>
      <LockedShortcuts />
      <CreateContainer
        transport={transport}
        onCancel={() => setCreating(false)}
        onCreated={(result) => {
          setJustMade(result.path);
          setCreating(false);
        }}
      />
      </>
    );
  }
  return (
    <>
    <LockedShortcuts />
    <Unlock
      transport={transport}
      key={justMade ?? resume?.path ?? ''}
      preselected={justMade ?? resume?.path ?? undefined}
      resumed={justMade === undefined && typeof resume?.path === 'string'}
      resumeUntil={justMade === undefined ? (resume?.until ?? null) : null}
      onUnlocked={(opened, onlyReading, said) => {
        setNotice(undefined);
        setContainerPath(opened);
        setReadOnly(onlyReading);
        setVersions(said);
        setIntroducing(onlyReading);
        setUnlocked(true);
      }}
      onCreate={() => {
        setNotice(undefined);
        setCreating(true);
      }}
      onForget={() => {
        setResume(null);
        forgetResumeContainer();
      }}
      notice={notice}
    />
    </>
  );
}

