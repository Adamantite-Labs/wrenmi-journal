import {
  accessSync,
  constants as fsConstants,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  lstatSync,
  statSync,
  writeFileSync,
  type Dirent,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { stat, writeFile } from 'node:fs/promises';
// eslint-disable-next-line no-restricted-imports
import { homedir, tmpdir } from 'node:os';
import { basename, join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  type IpcMainInvokeEvent,
  Menu,
  nativeTheme,
  powerMonitor,
  protocol,
  screen,
  session,
  shell,
  utilityProcess,
} from 'electron';

import {
  AUTO_LOCK_BLUR_MAX_MS,
  AUTO_LOCK_BLUR_MIN_MS,
  AUTO_LOCK_IDLE_MAX_MS,
  AUTO_LOCK_IDLE_MIN_MS,
  SOFT_EXPIRY_MAX_MS,
  SOFT_EXPIRY_MIN_MS,
  writeZip,
} from '@wrenmi/api';
import { randomBytes } from 'node:crypto';
import { clearClipboardThroughX11, markClipboardConcealed } from '@wrenmi/container/clipboard';
import { removeAtExit } from '@wrenmi/container/exit-removal';
import { assertCoreDumpsDisabled } from '@wrenmi/container/core-dumps';
import { acquireContainerLock } from '@wrenmi/container/lock';

import { bundleHandler } from './app-protocol.js';
import {
  AutoLockDecider,
  DEFAULT_LOCK_MODE,
  DEFAULT_POLICY,
  DEFAULT_QUIT_POLICY,
  DEFAULT_SOFT_EXPIRY,
  announcedDeadline,
  effectiveBlurGrace,
  keepsFileChosen,
  quitDeadline,
  softLockDeadline,
  type LockMode,
  type LockTrigger,
  type QuitPolicy,
  type SoftExpiryPolicy,
} from './auto-lock.js';
import { concealedFormat } from './clipboard-guard.js';
import { GuardedClipboard } from './guarded-clipboard.js';
import { onWayland, waylandClipboard } from './wayland-clipboard.js';
import { JournalsThisRun, recentEntries, recentsBackend, recentsCaveat } from './os-recents.js';
import { IpcBridge, isLockRequest, isPollRequest } from './ipc-bridge.js';
import {
  API_CHANNEL,
  CHOOSE_BACKUP_FILE_CHANNEL,
  CHOOSE_CONTAINER_CHANNEL,
  CHOOSE_EXPORT_FILE_CHANNEL,
  CHOOSE_ARCHIVE_CHANNEL,
  CHOOSE_IMPORTS_CHANNEL,
  CHOOSE_IMPORT_FOLDER_CHANNEL,
  CHOOSE_EXPORT_FOLDER_CHANNEL,
  CHOOSE_NEW_CONTAINER_CHANNEL,
  COPIED_CHANNEL,
  COPYING_CHANNEL,
  COPY_CONTAINER_CHANNEL,
  SAVE_DIAGNOSTICS_CHANNEL,
  SAVE_FORMAT_DOC_CHANNEL,
  HOST_CHANNEL,
  LAST_LOCK_CHANNEL,
  LEAVE_CHANNEL,
  RECENTS_CHANNEL,
  RESUME_CHANNEL,
  PASTE_SOURCE_CHANNEL,
  EDIT_PASTE_CHANNEL,
  WINDOW_CONTROL_CHANNEL,
  COLOUR_SCHEME_CHANNEL,
  JOURNAL_WINDOW_CHANNEL,
  type JournalWindowReply,
  WEB_PICTURES_CHANNEL,
  UPDATE_CHECK_CHANNEL,
  WEB_PAGE_CHANNEL,
  EXPORT_DOCUMENT_CHANNEL,
  PDF_VIEW_CHANNEL,
  PDF_VIEW_CLOSED_CHANNEL,
  PDF_VIEW_LINK_CHANNEL,
  PDF_VIEW_STATE_CHANNEL,
  SAVE_ATTACHMENT_CHANNEL,
  SAVE_ATTACHMENTS_CHANNEL,
  type PdfViewBounds,
  type PdfViewReply,
  type PdfViewRequest,
  type SaveAttachmentReply,
  type SaveAttachmentRequest,
  type SaveAttachmentsRequest,
  EXPORT_DOCUMENTS_CHANNEL,
  EXPORT_PROGRESS_CHANNEL,
  BACKUP_PROGRESS_CHANNEL,
  type ExportDocumentReply,
  type ExportDocumentRequest,
  type ExportDocumentsReply,
  type ExportDocumentsRequest,
  type ExportProgress,
  type ChooseBackupReply,
  type CopyContainerReply,
  type HostFacts,
  type LastLockReply,
  type LeaveReply,
  type LeaveRequest,
  type MachineInventory,
  type RecentsReply,
  type RecentsRequest,
  type ResumeReply,
  type ResumeRequest,
  type SaveDiagnosticsReply,
  type WebPicturesReply,
  type WebPageReply,
  type WebPageRequest,
  type WebPicturesRequest,
} from './ipc-contract.js';
import {
  PICTURES_PER_REQUEST,
  acceptableAddress,
  copiedFrom,
  downloadPictures,
  plainUserAgent,
} from './web-pictures.js';
import { RELEASE_REPOSITORY, checkForUpdate, isUpdateAddress, releasePage, type UpdateReply } from './update-check.js';
import { pageAsPdf, pdfNameOf } from './web-pages.js';
import { isFormatDocument, type SaveFormatDocReply } from './format-doc.js';
import {
  DOCUMENT_FILTERS,
  attachmentPaths,
  relativePdfLinks,
  entryHref,
  relativeEntryLinks,
  blankPdfInfo,
  documentTimeOf,
  bundledFontFaces,
  documentBytes,
  documentFileName,
  documentPlan,
  writeDocumentFolder,
  inputOf,
  printPage,
  writeDocumentFile,
} from './document-export.js';
import { PRINT_ASSET_BASE, PRINT_ORIGIN, printToPdf } from './print-pdf.js';
import { copyAndCheck } from './backup-copy.js';
import {
  PDF_VIEW_SCHEME,
  choosePdfPages,
  allPdfPages,
  closePdfView,
  configurePdfViewer,
  goToPdfPage,
  keptPdfPages,
  openPdfView,
  placePdfView,
  showPdfView,
  zoomPdfView,
} from './pdf-viewer.js';
import { renderMathML } from './math.js';
import { attachmentFileName, attachmentsFolderName, uniqueNames } from './attachment-save.js';
import { attachedFilesOf, attachmentExtension, isPdf } from '@wrenmi/core';
import type { EntryDocumentSource } from '@wrenmi/api-contract';
import { inventoryOwnFiles, planLeaving } from './leaving.js';
import { TEMPORARY_PREFIX, deviceIdFile, storageKind } from './portable.js';
import {
  REMOVE_AFTER_EXIT_SCRIPT,
  claimRunDirectory,
  sweepDeadRuns,
  type HeldLock,
  type RunDirectoryIo,
} from './run-directory.js';
import { watchScreenLock } from './screen-lock.js';
import { WINDOW_BOUNDS_FILE, fitWindowBounds, readWindowBounds, writeWindowBounds } from './window-bounds.js';
import { dialogFolder } from './dialog-folder.js';
import { outOfSight, windowsInBackground } from './test-windows.js';
import {
  captureProtection,
  hostFacts,
  sandboxOff,
  isInternalNavigation,
  isPrintAccelerator,
  isOpenableExternally,
  permissionDecision,
  securityHeaders,
  webPreferences,
  WINDOW_TITLE,
} from './hardening.js';

const here = dirname(fileURLToPath(import.meta.url));

const DIAGNOSE = process.env['WRENMI_E2E_DIAGNOSE'] === '1';
function diagnose(line: string): void {
  if (DIAGNOSE) process.stderr.write(`[diagnose] ${new Date().toISOString()} ${line}\n`);
}

function releaseRepository(): string | null {
  return app.isPackaged ? RELEASE_REPOSITORY : (process.env['WRENMI_TEST_RELEASES'] ?? RELEASE_REPOSITORY);
}

function wrenmiVersion(): string {
  if (app.isPackaged) return app.getVersion();
  try {
    const { version } = JSON.parse(readFileSync(join(here, '..', 'package.json'), 'utf8')) as { version?: unknown };
    return typeof version === 'string' ? version : app.getVersion();
  } catch {
    return app.getVersion();
  }
}

const APP_SCHEME = 'app';
const APP_HOST = 'wrenmi';
const APP_ORIGIN = `${APP_SCHEME}://${APP_HOST}`;

// Must run before app.whenReady().
// Must be set before Chromium starts.
app.commandLine.appendSwitch('disable-http-cache');
app.commandLine.appendSwitch('disable-gpu-shader-disk-cache');
app.commandLine.appendSwitch('disable-gpu-program-cache');
app.commandLine.appendSwitch('disable-crash-reporter');
app.commandLine.appendSwitch('disable-features', 'Autofill,AutofillServerCommunication');
app.commandLine.appendSwitch('disable-print-preview');
// Chromium otherwise asks the network for a proxy as it starts. bareSession turns it back on for what a
// person asks for. Not measured on macOS.
const PROXY_ONLY_WHEN_ASKED = process.platform !== 'darwin';
if (PROXY_ONLY_WHEN_ASKED) app.commandLine.appendSwitch('no-proxy-server');

// Chromium's own spell checker downloads a dictionary from Google for every session, even when it is switched off:
// only a session with no languages asks for none. The journal has its own checker. The address is a second guard;
// Chromium refuses that port.
app.on('session-created', (created) => {
  created.setSpellCheckerLanguages([]);
  created.setSpellCheckerDictionaryDownloadURL('http://127.0.0.1:9/');
});

// Must run before any child process starts: limits are inherited.
try {
  assertCoreDumpsDisabled();
} catch (error) {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[wrenmi] ${message}`);
  const stale = (error as { code?: unknown }).code === 'ADDON_OUT_OF_DATE';
  dialog.showErrorBox(stale ? `${WINDOW_TITLE} needs its native add-on rebuilt` : `${WINDOW_TITLE} cannot start safely`, message);
  app.exit(1);
}

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: false, corsEnabled: false },
  },
  {
    scheme: PDF_VIEW_SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: false, stream: false },
  },
]);

const autoLock = new AutoLockDecider();
const systemClipboard = onWayland(process.platform, process.env)
  ? waylandClipboard(clipboard, clearClipboardThroughX11)
  : clipboard;
const guardedClipboard = new GuardedClipboard(systemClipboard, (text) => {
  if (concealedFormat(process.platform) !== undefined) markClipboardConcealed(text);
});
let lastLock: LastLockReply = { trigger: null, afterMs: null };
let lockMode: LockMode = DEFAULT_LOCK_MODE;
// Memory only. Never write this to disk.
let openContainer: string | null = null;
let softExpiry: SoftExpiryPolicy = DEFAULT_SOFT_EXPIRY;
let quitPolicy: QuitPolicy = DEFAULT_QUIT_POLICY;
let softTimer: NodeJS.Timeout | undefined;
let forgetAt: number | null = null;
let quitTimer: NodeJS.Timeout | undefined;
let quitAt: number | null = null;
let lockTimer: NodeJS.Timeout | undefined;
let stopScreenLock: (() => void) | undefined;
let clipboardLeftClean = false;

const storage = storageKind(process.argv);

const temporaryUserData =
  storage === 'temporary' ? mkdtempSync(join(tmpdir(), TEMPORARY_PREFIX)) : undefined;

if (temporaryUserData !== undefined) app.setPath('userData', temporaryUserData);

const runDirectoryIo: RunDirectoryIo = {
  createLockFile: (path) => writeFileSync(path, '', { mode: 0o600, flag: 'wx' }),
  tryLock: (path) => acquireContainerLock(path),
  exists: existsSync,
  list: (dir) => readdirSync(dir),
  facts: (path) => {
    try {
      const entry = lstatSync(path);
      return {
        isDirectory: entry.isDirectory(),
        isSymbolicLink: entry.isSymbolicLink(),
        uid: process.platform === 'win32' ? undefined : entry.uid,
        modifiedMs: entry.mtimeMs,
      };
    } catch {
      return null;
    }
  },
  remove: (path) => rmSync(path, { recursive: true, force: true }),
  uid: process.getuid?.(),
  now: () => Date.now(),
};

let runLock: HeldLock | undefined =
  temporaryUserData === undefined ? undefined : claimRunDirectory(temporaryUserData, runDirectoryIo);

if (temporaryUserData !== undefined) sweepDeadRuns(tmpdir(), temporaryUserData, runDirectoryIo);

if (temporaryUserData !== undefined && process.platform === 'win32') {
  for (const delay of [3_000, 15_000]) {
    setTimeout(() => sweepDeadRuns(tmpdir(), temporaryUserData, runDirectoryIo), delay).unref();
  }
}

const handedOff = new Set<string>();

/** Chromium writes into the directory again after the last JavaScript has run, so removing it here is not enough. */
function removeForGood(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch { /* ignored */ }
  if (handedOff.has(dir)) return;
  handedOff.add(dir);
  try {
    if (removeAtExit(dir) !== 'unsupported') return;
    spawn(process.execPath, ['-e', REMOVE_AFTER_EXIT_SCRIPT, dir, String(process.pid)], {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    }).unref();
  } catch { /* ignored */ }
}

function removeRunDirectory(): void {
  if (temporaryUserData === undefined) return;
  try {
    runLock?.release();
  } catch { /* ignored */ }
  runLock = undefined;
  removeForGood(temporaryUserData);
}

app.on('will-quit', removeRunDirectory);

app.on('will-quit', () => {
  if (removeDataDirAtExit !== undefined) removeForGood(removeDataDirAtExit);
});

async function applyOsRecents(
  backend: ReturnType<typeof recentsBackend>,
  paths: readonly string[],
  remove: boolean,
): Promise<number> {
  return Promise.resolve(recentsNow(backend, paths, remove));
}

function recentsNow(
  backend: ReturnType<typeof recentsBackend>,
  paths: readonly string[],
  remove: boolean,
): number {
  return recentEntries(
    backend,
    paths,
    {
      xbelFile: join(process.env['XDG_DATA_HOME'] ?? join(homedir(), '.local', 'share'), 'recently-used.xbel'),
      windowsRecentDir: join(
        process.env['APPDATA'] ?? join(homedir(), 'AppData', 'Roaming'),
        'Microsoft',
        'Windows',
        'Recent',
      ),
    },
    {
      readFile: (file) => readFileSync(file, 'utf8'),
      writeFile: (file, data) => writeFileSync(file, data, 'utf8'),
      readdir: (dir) => readdirSync(dir),
      unlink: (file) => unlinkSync(file),
    },
    { basename, join },
    remove,
  );
}

const journalsThisRun = new JournalsThisRun();

function tidyRecents(): void {
  try {
    recentsNow(recentsBackend(process.platform), journalsThisRun.paths, true);
  } catch { /* ignored */ }
}

function directoryBytes(dir: string): number {
  let total = 0;
  let entries: Dirent[];
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      total += directoryBytes(full);
      continue;
    }
    try {
      total += statSync(full).size;
    } catch { /* ignored */ }
  }
  return total;
}

async function buildInventory(paths: readonly string[]): Promise<MachineInventory> {
  const userData = app.getPath('userData');
  const files = inventoryOwnFiles(userData, (path) => {
    try {
      const stat = statSync(path);
      return { bytes: stat.size, modified: stat.mtimeMs };
    } catch {
      return null;
    }
  });

  const recentEntries =
    paths.length === 0 ? 0 : await applyOsRecents(recentsBackend(process.platform), paths, false);

  return {
    files,
    recentEntries,
    dataDirectoryBytes: app.isPackaged ? directoryBytes(userData) : null,
  };
}

let removeDataDirAtExit: string | undefined;

async function performLeaving(paths: readonly string[]): Promise<void> {
  if (paths.length > 0) {
    try {
      await applyOsRecents(recentsBackend(process.platform), paths, true);
    } catch { /* ignored */ }
  }

  const plan = planLeaving(app.getPath('userData'), app.isPackaged);
  for (const file of plan.files) {
    try {
      rmSync(file, { force: true });
    } catch { /* ignored */ }
  }
  if (plan.directoryAtExit !== null) removeDataDirAtExit = plan.directoryAtExit;
}

function windowBoundsPath(): string {
  return join(app.getPath('userData'), WINDOW_BOUNDS_FILE);
}

let backend: ReturnType<typeof utilityProcess.fork> | undefined;
let bridge: IpcBridge | undefined;
let window: BrowserWindow | undefined;

let doorBounds: Electron.Rectangle | undefined;

function restoreDoorWindow(): void {
  const held = doorBounds;
  doorBounds = undefined;
  if (held === undefined || window === undefined || window.isDestroyed()) return;
  if (window.isMaximized()) window.unmaximize();
  window.setBounds(held);
}
let closeAnyway = false;

function holdForWork(proceed: () => void): boolean {
  if (closeAnyway || bridge?.busy !== true) return false;
  const parent = window !== undefined && !window.isDestroyed() ? window : undefined;
  const options = {
    type: 'warning' as const,
    title: `${WINDOW_TITLE} is still working`,
    message: `${WINDOW_TITLE} is still working`,
    detail:
      'It is in the middle of changing something that has to finish in one go, such as a password ' +
      'or the encryption keys. Closing now would stop it part-way. Wait for it to finish, then close.',
    buttons: [`Keep ${WINDOW_TITLE} open`, 'Close anyway'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
  void (parent === undefined ? dialog.showMessageBox(options) : dialog.showMessageBox(parent, options)).then(
    ({ response }) => {
      if (response !== 1) return;
      closeAnyway = true;
      proceed();
    },
  );
  return true;
}

async function startBackend(): Promise<string> {
  const deviceId = deviceIdFile(storage, app.getPath('userData'));
  const args = deviceId === undefined ? [] : [deviceId];
  const child = utilityProcess.fork(join(here, 'backend.js'), args, {
    stdio: 'ignore',
    serviceName: 'wrenmi-backend',
    env: { ...process.env, WRENMI_VERSION: wrenmiVersion() },
  });
  backend = child;

  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('backend did not start')), 30_000);
    child.once('message', (message: unknown) => {
      clearTimeout(timer);
      const address = (message as { socketPath?: unknown }).socketPath;
      if (typeof address !== 'string') {
        reject(new Error('backend reported no socket address'));
        return;
      }
      resolve(address);
    });
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('backend exited before reporting an address'));
    });
  });
}

// Must never start with "persist:".
const PARTITION = 'wrenmi-ephemeral';

function appSession() {
  return session.fromPartition(PARTITION);
}

function hardenSession(): void {
  const target = appSession();

  target.webRequest.onHeadersReceived((details, callback) => {
    callback({ responseHeaders: { ...details.responseHeaders, ...securityHeaders() } });
  });

  target.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(permissionDecision());
  });
  target.setPermissionCheckHandler(() => permissionDecision());

  target.setDevicePermissionHandler(() => false);
}

let picturesSession: Promise<Electron.Session> | undefined;

function webPicturesSession(): Promise<Electron.Session> {
  picturesSession ??= bareSession('wrenmi-web-pictures', acceptableAddress);
  return picturesSession;
}

let updateSession: Promise<Electron.Session> | undefined;

function updatesSession(): Promise<Electron.Session> {
  updateSession ??= bareSession('wrenmi-updates', isUpdateAddress);
  return updateSession;
}

async function bareSession(partition: string, allowed: (url: string) => boolean): Promise<Electron.Session> {
  const created = session.fromPartition(partition, { cache: false });
  created.setUserAgent(plainUserAgent(created.getUserAgent()));
  created.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  created.setPermissionCheckHandler(() => false);
  created.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: !allowed(details.url) });
  });
  created.webRequest.onBeforeSendHeaders((details, callback) => {
    const headers = { ...details.requestHeaders };
    for (const name of Object.keys(headers)) {
      if (/^(cookie|referer|origin)$/i.test(name)) delete headers[name];
    }
    callback({ requestHeaders: headers });
  });
  if (PROXY_ONLY_WHEN_ASKED) await created.setProxy({ mode: 'system' }).catch(() => undefined);
  return created;
}

function createWindow(): BrowserWindow {
  const saved = readWindowBounds(windowBoundsPath());
  const display = saved === undefined ? screen.getPrimaryDisplay() : screen.getDisplayMatching(saved);
  const inBackground = windowsInBackground({ packaged: app.isPackaged, platform: process.platform, env: process.env });
  const created = new BrowserWindow({
    ...fitWindowBounds(saved, display.workArea),
    show: false,
    ...(inBackground ? { enableLargerThanScreen: true } : {}),
    title: WINDOW_TITLE,
    icon: join(here, '..', '..', '..', 'packages', 'ui', 'dist-web', 'wrenmi-icon.png'),
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const } : { frame: false }),
    webPreferences: webPreferences(join(here, 'preload.cjs'), PARTITION),
  });

  created.setContentProtection(true);

  created.on('page-title-updated', (event) => {
    event.preventDefault();
  });

  created.webContents.on('will-navigate', (event, url) => {
    if (!isInternalNavigation(url, APP_ORIGIN)) event.preventDefault();
  });

  created.webContents.on('before-input-event', (event, input) => {
    if (isPrintAccelerator(input)) event.preventDefault();
  });

  created.webContents.setWindowOpenHandler(({ url }) => {
    if (isOpenableExternally(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  created.webContents.on('render-process-gone', (_event, details) => {
    diagnose(`renderer gone: ${details.reason}, exit ${details.exitCode}`);
    closePdfView();
    bridge?.clearSession();
  });
  created.webContents.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) diagnose(`navigation: ${details.url}`);
    if (details.isMainFrame && !details.isSameDocument) closePdfView();
  });
  created.on('session-end', removeRunDirectory);
  created.on('closed', () => {
    closePdfView();
    bridge?.clearSession();
    window = undefined;
  });

  created.on('close', (event) => {
    if (holdForWork(() => created.close())) {
      event.preventDefault();
      return;
    }
    if (doorBounds !== undefined) writeWindowBounds(windowBoundsPath(), doorBounds);
    else if (!created.isMinimized()) writeWindowBounds(windowBoundsPath(), created.getNormalBounds());
  });

  if (process.platform !== 'darwin') {
    created.webContents.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || !input.control || input.alt || input.meta) return;
      const contents = created.webContents;
      if (input.key === '=' || input.key === '+') contents.setZoomLevel(Math.min(contents.getZoomLevel() + 0.5, 5));
      else if (input.key === '-') contents.setZoomLevel(Math.max(contents.getZoomLevel() - 0.5, -3));
      else if (input.key === '0') contents.setZoomLevel(0);
      else return;
      event.preventDefault();
    });
  }

  created.once('ready-to-show', () => {
    if (inBackground) {
      const { x, y } = outOfSight(screen.getAllDisplays(), created.getBounds());
      created.setPosition(x, y);
      created.showInactive();
      return;
    }
    created.show();
  });
  return created;
}

function isFromAppWindow(event: IpcMainInvokeEvent): boolean {
  if (window === undefined || window.isDestroyed()) return false;
  return event.sender.id === window.webContents.id;
}

const NOT_THE_WINDOW = {
  status: 404,
  body: { error: { code: 'NOT_FOUND', message: 'no such endpoint' } },
} as const;

function applyAutoLockFrom(body: unknown): void {
  if (typeof body !== 'object' || body === null || !('autoLock' in body)) return;
  const given = (body as { autoLock?: unknown }).autoLock;
  if (typeof given !== 'object' || given === null) return;
  const { idleMs, blurGraceMs, mode } = given as {
    idleMs?: unknown;
    blurGraceMs?: unknown;
    mode?: unknown;
  };
  lockMode = mode === 'soft' || mode === 'hard' ? mode : DEFAULT_LOCK_MODE;
  const { softExpiry: then, softExpiryMs } = given as {
    softExpiry?: unknown;
    softExpiryMs?: unknown;
  };
  const bounded = (value: unknown, min: number, max: number, fallback: number): number =>
    typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max
      ? value
      : fallback;
  softExpiry = {
    then: then === 'stay' || then === 'hard' ? then : DEFAULT_SOFT_EXPIRY.then,
    afterMs: bounded(
      softExpiryMs,
      SOFT_EXPIRY_MIN_MS,
      SOFT_EXPIRY_MAX_MS,
      DEFAULT_SOFT_EXPIRY.afterMs,
    ),
  };
  const { quitWhenLocked, quitAfterMs } = given as {
    quitWhenLocked?: unknown;
    quitAfterMs?: unknown;
  };
  quitPolicy = {
    enabled: quitWhenLocked === true,
    afterMs: bounded(
      quitAfterMs,
      SOFT_EXPIRY_MIN_MS,
      SOFT_EXPIRY_MAX_MS,
      DEFAULT_QUIT_POLICY.afterMs,
    ),
  };
  autoLock.setPolicy({
    idleMs: bounded(idleMs, AUTO_LOCK_IDLE_MIN_MS, AUTO_LOCK_IDLE_MAX_MS, DEFAULT_POLICY.idleMs),
    blurGraceMs: bounded(
      blurGraceMs,
      AUTO_LOCK_BLUR_MIN_MS,
      AUTO_LOCK_BLUR_MAX_MS,
      DEFAULT_POLICY.blurGraceMs,
    ),
  });
}

async function adoptVaultAutoLock(): Promise<void> {
  try {
    const reply = await bridge?.forward({ method: 'GET', path: '/settings' }, 'main');
    if (reply?.status === 200) applyAutoLockFrom(reply.body);
  } catch { /* ignored */ }
}

function cancelSoftExpiry(): void {
  if (softTimer !== undefined) clearTimeout(softTimer);
  softTimer = undefined;
  forgetAt = null;
}

function cancelLockedClocks(): void {
  cancelSoftExpiry();
  if (quitTimer !== undefined) clearTimeout(quitTimer);
  quitTimer = undefined;
  quitAt = null;
}

function giveWaySoftLock(said: LastLockReply): void {
  softTimer = undefined;
  forgetAt = null;
  if (autoLock.isArmed) return;
  diagnose('soft lock gave way: file forgotten, reloading');
  openContainer = null;
  lastLock = said;
  if (window !== undefined && !window.isDestroyed()) window.webContents.reload();
}

let backupStop: AbortController | null = null;

async function lockEverything(
  trigger: LockTrigger | 'user',
): Promise<void> {
  diagnose(`lock: ${trigger}`);
  lastLock = {
    trigger,
    afterMs:
      trigger === 'idle'
        ? autoLock.policy.idleMs
        : trigger === 'blur'
          ? effectiveBlurGrace(autoLock.policy)
          : null,
  };
  autoLock.disarm();
  backupStop?.abort();
  closePdfView();
  tidyRecents();

  openContainer = keepsFileChosen(lockMode, trigger)
    ? openContainer
    : null;
  lockMode = DEFAULT_LOCK_MODE;
  cancelLockedClocks();
  const deadline = softLockDeadline(openContainer !== null, softExpiry);
  softExpiry = DEFAULT_SOFT_EXPIRY;
  if (deadline !== null) {
    const said = lastLock;
    forgetAt = Date.now() + deadline.afterMs;
    softTimer = setTimeout(() => giveWaySoftLock(said), deadline.afterMs);
  }
  const quitting = quitDeadline(quitPolicy);
  quitPolicy = DEFAULT_QUIT_POLICY;
  if (quitting !== null) {
    quitAt = Date.now() + quitting.afterMs;
    quitTimer = setTimeout(() => {
      quitTimer = undefined;
      quitAt = null;
      if (!autoLock.isArmed) app.quit();
    }, quitting.afterMs);
  }
  autoLock.setPolicy(DEFAULT_POLICY);

  try {
    await bridge?.forward({ method: 'POST', path: '/vault/lock' }, 'main');
  } catch { /* ignored */ }
  diagnose('lock step: backend done');
  bridge?.clearSession();
  nativeTheme.themeSource = 'system';
  restoreDoorWindow();

  await guardedClipboard.clearOurs();
  diagnose('lock step: clipboard done');

  const target = appSession();
  await Promise.allSettled([
    target.clearStorageData(),
    target.clearCache(),
    target.clearCodeCaches({}),
    target.clearAuthCache(),
    target.clearHostResolverCache(),
  ]);
  diagnose('lock step: caches done');

  if (window !== undefined && !window.isDestroyed()) window.webContents.reload();
}

async function main(): Promise<void> {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  await app.whenReady();
  hardenSession();

  const bundleRoot = join(here, '..', '..', '..', 'packages', 'ui', 'dist-web');
  if (!existsSync(join(bundleRoot, 'index.html'))) {
    console.error(`No renderer bundle at ${bundleRoot}. Build it first: npm run desktop:build.`);
    app.exit(1);
    return;
  }
  appSession().protocol.handle(APP_SCHEME, bundleHandler(bundleRoot, (path, why) => diagnose(`app:// 404 for ${path}: ${why}`)));
  configurePdfViewer(
    join(here, 'pdf-viewer'),
    () => {
      if (window !== undefined && !window.isDestroyed()) window.webContents.send(PDF_VIEW_CLOSED_CHANNEL);
    },
    (address) => {
      if (window !== undefined && !window.isDestroyed()) window.webContents.send(PDF_VIEW_LINK_CHANNEL, address);
    },
    (text) => {
      autoLock.noteActivity(Date.now());
      void guardedClipboard.copy(text);
    },
    (state) => {
      if (window !== undefined && !window.isDestroyed()) window.webContents.send(PDF_VIEW_STATE_CHANNEL, state);
    },
  );

  const socketPath = await startBackend();
  bridge = new IpcBridge({ socketPath });

  ipcMain.handle(API_CHANNEL, async (event, message: unknown) => {
    if (!isFromAppWindow(event)) return NOT_THE_WINDOW;
    const request = message as { method?: unknown; path?: unknown; body?: unknown };
    if (typeof request.method !== 'string' || typeof request.path !== 'string') {
      return { status: 400, body: { error: { code: 'INVALID_REQUEST', message: 'malformed' } } };
    }
    if (isLockRequest(request.path)) {
      await lockEverything('user');
      return { status: 204, body: null };
    }

    if (!isPollRequest(request.method, request.path)) autoLock.noteActivity(Date.now());

    const reply = await bridge!.forward(
      {
        method: request.method,
        path: request.path,
        ...(request.body === undefined ? {} : { body: request.body }),
      },
      event.sender.id,
    );

    if (request.path.endsWith('/vault/unlock') && reply.status === 200) {
      autoLock.arm(Date.now());
      const body = request.body as { path?: unknown } | undefined;
      openContainer = typeof body?.path === 'string' && body.path !== '' ? body.path : null;
      journalsThisRun.note(openContainer);
      cancelLockedClocks();
      void adoptVaultAutoLock();
    }
    if (request.path.endsWith('/settings') && reply.status === 200) applyAutoLockFrom(reply.body);
    return reply;
  });

  const opensIn = (name?: string): { defaultPath?: string } => {
    const folder = dialogFolder({
      platform: process.platform,
      packaged: app.isPackaged,
      execPath: process.execPath,
      home: homedir(),
      writable: (dir) => {
        try {
          accessSync(dir, fsConstants.W_OK);
          return true;
        } catch {
          return false;
        }
      },
    });
    if (folder === undefined) return name === undefined ? {} : { defaultPath: name };
    return { defaultPath: name === undefined ? folder : join(folder, name) };
  };
  const apartFromContainers = (name: string): string =>
    join(process.platform === 'darwin' ? homedir() : app.getPath('documents'), name);

  ipcMain.handle(CHOOSE_CONTAINER_CHANNEL, async (event) => {
    if (!isFromAppWindow(event)) return null;
    autoLock.noteActivity(Date.now());
    const chosen = await dialog.showOpenDialog({
      title: 'Open a container',
      ...opensIn(),
      properties: ['openFile', 'dontAddToRecent'],
      buttonLabel: 'Open',
    });
    const picked = chosen.canceled ? null : (chosen.filePaths[0] ?? null);
    journalsThisRun.note(picked);
    return picked;
  });

  ipcMain.handle(CHOOSE_NEW_CONTAINER_CHANNEL, async (event) => {
    if (!isFromAppWindow(event)) return null;
    autoLock.noteActivity(Date.now());
    const chosen = await dialog.showSaveDialog({
      title: 'Where should the container go?',
      buttonLabel: 'Create here',
      ...opensIn('backup'),
      properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
    });
    return chosen.canceled ? null : (chosen.filePath ?? null);
  });

  ipcMain.handle(CHOOSE_EXPORT_FILE_CHANNEL, async (event) => {
    if (!isFromAppWindow(event)) return null;
    autoLock.noteActivity(Date.now());
    const chosen = await dialog.showSaveDialog({
      title: 'Where should the export go?',
      buttonLabel: 'Export here',
      ...opensIn('export'),
      properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
    });
    return chosen.canceled ? null : (chosen.filePath ?? null);
  });

  ipcMain.handle(CHOOSE_ARCHIVE_CHANNEL, async (event) => {
    if (!isFromAppWindow(event)) return null;
    autoLock.noteActivity(Date.now());
    const chosen = await dialog.showOpenDialog({
      title: 'Choose an export to import',
      ...opensIn(),
      properties: ['openFile', 'dontAddToRecent'],
      buttonLabel: 'Open',
    });
    return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
  });

  ipcMain.handle(CHOOSE_IMPORTS_CHANNEL, async (event) => {
    if (!isFromAppWindow(event)) return null;
    autoLock.noteActivity(Date.now());
    const chosen = await dialog.showOpenDialog({
      title: 'Choose the exports to import',
      ...opensIn(),
      properties: ['openFile', 'multiSelections', 'dontAddToRecent'],
      buttonLabel: 'Open',
    });
    return chosen.canceled || chosen.filePaths.length === 0 ? null : chosen.filePaths;
  });

  ipcMain.handle(CHOOSE_IMPORT_FOLDER_CHANNEL, async (event, startAt: unknown) => {
    if (!isFromAppWindow(event)) return null;
    autoLock.noteActivity(Date.now());
    const joplin = join(homedir(), '.config', 'joplin-desktop');
    const chosen = await dialog.showOpenDialog({
      title: startAt === 'joplin' ? 'Choose Joplin’s folder' : 'Choose the folder to import',
      ...(startAt === 'joplin' && existsSync(joplin) ? { defaultPath: joplin } : opensIn()),
      properties: ['openDirectory', 'showHiddenFiles', 'dontAddToRecent'],
      buttonLabel: 'Open',
    });
    return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
  });

  let chosenBackup: string | null = null;

  ipcMain.handle(CHOOSE_BACKUP_FILE_CHANNEL, async (event): Promise<ChooseBackupReply> => {
    chosenBackup = null;
    if (!isFromAppWindow(event)) return null;
    const source = openContainer;
    if (!autoLock.isArmed || source === null) return null;
    autoLock.noteActivity(Date.now());
    const chosen = await dialog.showSaveDialog({
      title: 'Where should the container copy go?',
      buttonLabel: 'Download here',
      ...opensIn('backup'),
      properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
    });
    const destination = chosen.canceled ? undefined : chosen.filePath;
    if (destination === undefined || destination === '') return null;
    let bytes: number;
    try {
      bytes = (await stat(source)).size;
    } catch {
      return null;
    }
    chosenBackup = destination;
    return { path: destination, bytes };
  });

  ipcMain.handle(
    COPY_CONTAINER_CHANNEL,
    async (event, path: unknown, password: unknown, keyPin: unknown): Promise<CopyContainerReply> => {
    if (!isFromAppWindow(event)) return 'refused';
    const destination = chosenBackup;
    if (destination === null || path !== destination) return 'refused';
    const source = openContainer;
    if (!autoLock.isArmed || source === null) return 'refused';
    autoLock.noteActivity(Date.now());
    if (resolve(destination) === resolve(source)) return 'refused';

    if (typeof password !== 'string' || password === '') return 'wrong-password';
    const pin = typeof keyPin === 'string' && keyPin !== '' ? { keyPin } : {};
    const proved = await bridge!.forward(
      { method: 'POST', path: '/vault/verify-password', body: { password, ...pin } },
      event.sender.id,
    );
    if (proved.status !== 204 && keyRefusalOf(proved.body) === 'KEY_PIN_REQUIRED') return 'key-pin';
    if (proved.status !== 204) return proved.status === 401 ? 'wrong-password' : 'refused';
    chosenBackup = null;
    if (!autoLock.isArmed) return 'refused';

    const held = await bridge!.forward({ method: 'POST', path: '/vault/backup/hold' }, event.sender.id);
    if (held.status !== 204) return 'refused';
    const stop = new AbortController();
    backupStop = stop;
    let fingerprint: string | null = null;
    try {
      let said = '';
      let saidAt = 0;
      fingerprint = await copyAndCheck(source, destination, stop.signal, (phase, done, total) => {
        const percent = total === 0 ? 100 : Math.floor((done / total) * 100);
        const now = Date.now();
        const key = `${phase}:${String(percent)}`;
        if (key === said || (now - saidAt < 150 && percent < 100)) return;
        said = key;
        saidAt = now;
        if (!event.sender.isDestroyed()) event.sender.send(BACKUP_PROGRESS_CHANNEL, { phase, percent });
      });
    } finally {
      if (backupStop === stop) backupStop = null;
      if (!stop.signal.aborted) {
        const whole = fingerprint === null ? { copied: false } : { copied: true, fingerprint };
        await bridge!.forward({ method: 'POST', path: '/vault/backup/release', body: whole }, event.sender.id);
      }
    }
    return fingerprint === null ? 'failed' : 'saved';
    },
  );

  ipcMain.handle(
    SAVE_FORMAT_DOC_CHANNEL,
    async (event, text: unknown): Promise<SaveFormatDocReply> => {
      if (!isFromAppWindow(event) || !isFormatDocument(text)) return 'refused';
      autoLock.noteActivity(Date.now());
      const chosen = await dialog.showSaveDialog({
        title: 'Where should the format documentation go?',
        buttonLabel: 'Download here',
        defaultPath: apartFromContainers('wrenmi-container-format.txt'),
        filters: [{ name: 'Text', extensions: ['txt'] }],
        properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
      });
      const destination = chosen.canceled ? undefined : chosen.filePath;
      if (destination === undefined || destination === '') return 'cancelled';
      try {
        await writeFile(destination, text, 'utf8');
        return 'saved';
      } catch {
        return 'failed';
      }
    },
  );

  ipcMain.handle(SAVE_DIAGNOSTICS_CHANNEL, async (event): Promise<SaveDiagnosticsReply> => {
    if (!isFromAppWindow(event)) return 'refused';
    autoLock.noteActivity(Date.now());
    const reply = await bridge?.forward({ method: 'GET', path: '/diagnostics' }, 'main');
    const text = (reply?.body as { text?: unknown } | undefined)?.text;
    if (reply?.status !== 200 || typeof text !== 'string') return 'failed';
    const chosen = await dialog.showSaveDialog({
      title: 'Where should the problem details go?',
      buttonLabel: 'Save here',
      defaultPath: apartFromContainers('wrenmi-problem-details.txt'),
      filters: [{ name: 'Text', extensions: ['txt'] }],
      properties: ['dontAddToRecent', 'showOverwriteConfirmation'],
    });
    const destination = chosen.canceled ? undefined : chosen.filePath;
    if (destination === undefined || destination === '') return 'cancelled';
    try {
      await writeFile(destination, text, { encoding: 'utf8', mode: 0o600 });
      return 'saved';
    } catch {
      return 'failed';
    }
  });

  ipcMain.handle(CHOOSE_EXPORT_FOLDER_CHANNEL, async (event) => {
    if (!isFromAppWindow(event)) return null;
    autoLock.noteActivity(Date.now());
    const chosen = await dialog.showOpenDialog({
      title: 'Which folder should the readable copy go in?',
      buttonLabel: 'Export here',
      ...opensIn(),
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    });
    return chosen.canceled ? null : (chosen.filePaths[0] ?? null);
  });

  ipcMain.handle(COPIED_CHANNEL, (event) => {
    if (!isFromAppWindow(event)) return;
    autoLock.noteActivity(Date.now());
    void guardedClipboard.noteCopy();
  });

  ipcMain.on(COPYING_CHANNEL, (event) => {
    if (isFromAppWindow(event)) void guardedClipboard.copyStarting();
  });

  function runsWithoutSandbox(rendererPid: number): boolean {
    let rendererStatus: string | undefined;
    if (process.platform === 'linux') {
      try {
        rendererStatus = readFileSync(`/proc/${String(rendererPid)}/status`, 'utf8');
      } catch { /* ignored */ }
    }
    return sandboxOff({
      platform: process.platform,
      noSandboxSwitch: app.commandLine.hasSwitch('no-sandbox') || process.env['ELECTRON_DISABLE_SANDBOX'] !== undefined,
      rendererStatus,
    });
  }

  ipcMain.handle(HOST_CHANNEL, (event): HostFacts => {
    if (!isFromAppWindow(event)) {
      return {
        platform: 'other',
        captureProtection: 'unavailable',
        fileDialogRecorded: true,
        sandboxOff: true,
        version: '',
      };
    }
    autoLock.noteActivity(Date.now());
    const page = releasePage(releaseRepository());
    return {
      ...hostFacts(process.platform, captureProtection(process.platform), runsWithoutSandbox(event.sender.getOSProcessId())),
      version: wrenmiVersion(),
      ...(page === undefined ? {} : { releasePage: page }),
    };
  });

  ipcMain.handle(LEAVE_CHANNEL, async (event, request: LeaveRequest): Promise<LeaveReply> => {
    const paths = Array.isArray(request.paths)
      ? request.paths.filter((p): p is string => typeof p === 'string')
      : [];
    const inventory = await buildInventory(paths);
    const answer = (done: boolean): LeaveReply => ({
      inventory,
      dataDirectory: app.isPackaged ? 'removed-at-exit' : 'left-shared',
      done,
    });
    if (!isFromAppWindow(event)) return answer(false);
    autoLock.noteActivity(Date.now());
    if (request.action !== 'remove') return answer(false);

    await performLeaving(paths);
    const reply = answer(true);
    setImmediate(() => {
      app.quit();
    });
    return reply;
  });

  ipcMain.handle(LAST_LOCK_CHANNEL, (event): LastLockReply => {
    if (!isFromAppWindow(event)) return { trigger: null, afterMs: null };
    const answer = lastLock;
    lastLock = { trigger: null, afterMs: null };
    return answer;
  });

  ipcMain.handle(RESUME_CHANNEL, (event, message: unknown): ResumeReply => {
    if (!isFromAppWindow(event)) return { path: null, until: null };
    const request = message as ResumeRequest | undefined;
    if (request?.action === 'forget') {
      openContainer = null;
      cancelSoftExpiry();
    }
    const path = autoLock.isArmed ? null : openContainer;
    return { path, until: announcedDeadline(path !== null, forgetAt, quitAt) };
  });

  ipcMain.handle(RECENTS_CHANNEL, async (event, message: unknown): Promise<RecentsReply> => {
    const backend = recentsBackend(process.platform);
    const caveat = recentsCaveat(process.platform);
    const nothing: RecentsReply = {
      backend,
      ...(caveat === undefined ? {} : { caveat }),
      removed: 0,
      candidates: 0,
    };
    if (!isFromAppWindow(event)) return nothing;
    autoLock.noteActivity(Date.now());

    const request = message as Partial<RecentsRequest>;
    const asked = Array.isArray(request.paths)
      ? request.paths.filter((p): p is string => typeof p === 'string')
      : [];
    const paths = [...new Set(asked)];
    const described: RecentsReply = { ...nothing, candidates: paths.length };
    if (request.op !== 'clear' || backend === 'none' || paths.length === 0) return described;

    return { ...described, removed: await applyOsRecents(backend, paths, true) };
  });

  ipcMain.handle(WEB_PICTURES_CHANNEL, async (event, message: unknown): Promise<WebPicturesReply> => {
    if (!isFromAppWindow(event)) return [];
    autoLock.noteActivity(Date.now());
    const request = message as Partial<WebPicturesRequest>;
    const urls = Array.isArray(request.urls)
      ? request.urls.filter((u): u is string => typeof u === 'string' && u.length <= 2048)
      : [];
    if (urls.length === 0 || urls.length > PICTURES_PER_REQUEST) return [];
    const target = await webPicturesSession();
    try {
      return await downloadPictures(urls, (url, init) => target.fetch(url, init));
    } finally {
      await target.clearStorageData();
    }
  });

  let addingPage = false;
  ipcMain.handle(WEB_PAGE_CHANNEL, async (event, message: unknown): Promise<WebPageReply> => {
    if (!isFromAppWindow(event)) return { ok: false, reason: 'address' };
    const request = message as Partial<WebPageRequest>;
    const address = typeof request.address === 'string' && request.address.length <= 2048 ? request.address.trim() : '';
    if (address === '' || addingPage) return { ok: false, reason: 'address' };
    autoLock.noteActivity(Date.now());
    addingPage = true;
    const target = await webPicturesSession();
    try {
      const made = await pageAsPdf(address, {
        fetch: (url, init) => target.fetch(url, init),
        draw: (html, footer) => printToPdf(html, bundleRoot, { footer }),
      });
      if (!made.ok) return made;
      const pdf = blankPdfInfo(made.page.pdf, made.page.title);
      return { ok: true, url: made.page.url, title: made.page.title, name: pdfNameOf(made.page.title), pdf };
    } catch {
      return { ok: false, reason: 'failed' };
    } finally {
      addingPage = false;
      await target.clearStorageData();
    }
  });

  let checkingForUpdate = false;
  ipcMain.handle(UPDATE_CHECK_CHANNEL, async (event): Promise<UpdateReply> => {
    const current = wrenmiVersion();
    if (!isFromAppWindow(event) || checkingForUpdate) return { outcome: 'failed', current };
    checkingForUpdate = true;
    const target = await updatesSession();
    try {
      return await checkForUpdate(releaseRepository(), current, (url, init) => target.fetch(url, init));
    } finally {
      checkingForUpdate = false;
      await target.clearStorageData();
    }
  });

  const drawDocument = async (format: 'pdf' | 'odt' | 'docx' | 'html', input: ReturnType<typeof inputOf>): Promise<Uint8Array> => {
    if (format !== 'pdf') return documentBytes(format, input, renderMathML);
    const faces = await bundledFontFaces(bundleRoot, PRINT_ASSET_BASE);
    return blankPdfInfo(await printToPdf(printPage(input, renderMathML, faces), bundleRoot), input.title, input.dates);
  };

  ipcMain.handle(EXPORT_DOCUMENTS_CHANNEL, async (event, message: unknown): Promise<ExportDocumentsReply> => {
    if (!isFromAppWindow(event)) return { outcome: 'failed', reason: 'not this window' };
    autoLock.noteActivity(Date.now());
    const request = message as Partial<ExportDocumentsRequest>;
    const { format, packaging, destination, password, zipPassphrase } = request;
    if (
      (format !== 'pdf' && format !== 'odt' && format !== 'docx' && format !== 'html') ||
      (packaging !== 'zip' && packaging !== 'folder') ||
      typeof destination !== 'string' ||
      destination === '' ||
      typeof password !== 'string' ||
      (zipPassphrase !== undefined && typeof zipPassphrase !== 'string')
    ) {
      return { outcome: 'failed', reason: 'The export could not be started.' };
    }
    if (zipPassphrase !== undefined && zipPassphrase === password) {
      return { outcome: 'failed', reason: 'The ZIP cannot be locked with the journal’s password.' };
    }
    const proved = await bridge!.forward(
      {
        method: 'POST',
        path: '/api/v1/vault/verify-password',
        body: { password, ...(typeof request.keyPin === 'string' && request.keyPin !== '' ? { keyPin: request.keyPin } : {}) },
      },
      event.sender.id,
    );
    if (proved.status !== 204 && keyRefusalOf(proved.body) === 'KEY_PIN_REQUIRED') return { outcome: 'key-pin' };
    if (proved.status === 401) return { outcome: 'refused' };
    if (proved.status !== 204) return { outcome: 'failed', reason: 'The export could not be started.' };

    try {
      const listed = await bridge!.forward({ method: 'GET', path: '/api/v1/entries' }, event.sender.id);
      const tree = await bridge!.forward({ method: 'GET', path: '/api/v1/notebooks' }, event.sender.id);
      if (listed.status !== 200 || tree.status !== 200) throw new Error('the journal could not be read');
      const entries = (listed.body as { entries: { docId: string; title: string; notebookId: string | null }[] }).entries;
      const notebooks = (tree.body as { notebooks: { docId: string; title: string; parentId: string | null }[] }).notebooks;
      const files: { path: string; bytes: Uint8Array; entryTime: number }[] = [];
      const plan = documentPlan(entries, notebooks, format);
      const tell = (progress: ExportProgress): void => {
        if (!event.sender.isDestroyed()) event.sender.send(EXPORT_PROGRESS_CHANNEL, progress);
      };
      tell({ phase: 'drawing', done: 0, total: plan.length });
      const placed = new Map(plan.map((one) => [one.docId, one.path]));
      for (const [at, { docId, path }] of plan.entries()) {
        const read = await bridge!.forward({ method: 'GET', path: `/api/v1/entries/${docId}/document` }, event.sender.id);
        if (read.status !== 200) throw new Error('an entry could not be read');
        const source = read.body as EntryDocumentSource;
        const entryLinks = new Map<string, string>();
        for (const { docId: linked } of source.linkTitles) {
          const to = placed.get(linked);
          if (to !== undefined) entryLinks.set(linked, entryHref(path, to, format, PRINT_ORIGIN));
        }
        let document = await drawDocument(format, { ...inputOf(source), entryLinks });
        if (format === 'pdf' && entryLinks.size > 0) document = relativeEntryLinks(document, path, PRINT_ORIGIN);
        files.push({ path, bytes: document, entryTime: documentTimeOf(source) });
        autoLock.noteActivity(Date.now());
        tell({ phase: 'drawing', done: at + 1, total: plan.length });
      }
      tell({ phase: 'writing' });
      const bytes = files.reduce((n, file) => n + file.bytes.length, 0);
      if (packaging === 'folder') {
        await writeDocumentFolder(destination, files);
        return { outcome: 'written', files: files.length, bytes, locked: false };
      }
      const zip = writeZip(
        files,
        zipPassphrase === undefined ? undefined : { passphrase: zipPassphrase, randomBytes: (n: number) => new Uint8Array(randomBytes(n)) },
      );
      await writeDocumentFile(destination, zip);
      return { outcome: 'written', files: files.length, bytes: zip.length, locked: zipPassphrase !== undefined };
    } catch (error) {
      console.error(`[wrenmi] documents export failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return { outcome: 'failed', reason: 'The export could not be written. Nothing was saved.' };
    }
  });

  ipcMain.handle(EXPORT_DOCUMENT_CHANNEL, async (event, message: unknown): Promise<ExportDocumentReply> => {
    if (!isFromAppWindow(event)) return { outcome: 'failed', reason: 'not this window' };
    autoLock.noteActivity(Date.now());
    const request = message as Partial<ExportDocumentRequest>;
    const format = request.format;
    if (typeof request.docId !== 'string' || !/^[0-9a-f]{32}$/.test(request.docId)) {
      return { outcome: 'failed', reason: 'That entry could not be read.' };
    }
    if (format !== 'pdf' && format !== 'odt' && format !== 'docx' && format !== 'html') {
      return { outcome: 'failed', reason: 'That format is not one this can write.' };
    }
    const read = await bridge!.forward({ method: 'GET', path: `/api/v1/entries/${request.docId}/document` }, event.sender.id);
    if (read.status !== 200) return { outcome: 'failed', reason: 'That entry could not be read.' };
    const input = inputOf(read.body as EntryDocumentSource, request.withNotes !== false);
    const zipped = request.withAttachments === true;

    const chosen = await dialog.showSaveDialog({
      title: zipped ? 'Where should the document and its attachments go?' : 'Where should the document go?',
      buttonLabel: 'Save',
      ...opensIn(zipped ? documentFileName(input.title, format).replace(/\.[a-z]+$/, '.zip') : documentFileName(input.title, format)),
      filters: [zipped ? { name: 'ZIP archive', extensions: ['zip'] } : DOCUMENT_FILTERS[format]],
      properties: ['dontAddToRecent', 'showOverwriteConfirmation', 'createDirectory'],
    });
    if (chosen.canceled || chosen.filePath === undefined || chosen.filePath === '') return { outcome: 'cancelled' };
    autoLock.noteActivity(Date.now());

    try {
      if (zipped) {
        const files: { blobId: string; name: string | null; extension: string; bytes: Uint8Array }[] = [];
        for (const file of attachedFilesOf(input.doc)) {
          const held = await attachmentBytes(file.blobId, event.sender.id);
          if (held !== null) {
            files.push({ ...file, name: input.fileNames?.get(file.blobId) ?? file.name, extension: attachmentExtension(held.mediaType), bytes: held.bytes });
          }
        }
        const paths = attachmentPaths(files);
        const linked = { ...input, attached: paths };
        let document = await drawDocument(format, linked);
        if (format === 'pdf') document = relativePdfLinks(document, PRINT_ORIGIN);
        const zip = writeZip([
          { path: documentFileName(input.title, format), bytes: document, entryTime: documentTimeOf(read.body as EntryDocumentSource) },
          ...files.map((file) => ({ path: paths.get(file.blobId) as string, bytes: file.bytes })),
        ]);
        await writeDocumentFile(chosen.filePath, zip);
        return { outcome: 'written', bytes: zip.length, files: files.length };
      }
      const bytes = await drawDocument(format, input);
      await writeDocumentFile(chosen.filePath, bytes, documentTimeOf(read.body as EntryDocumentSource));
      return { outcome: 'written', bytes: bytes.length };
    } catch (error) {
      console.error(`[wrenmi] document export failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return { outcome: 'failed', reason: 'The document could not be written. Nothing was saved.' };
    }
  });

  const attachmentBytes = async (
    blobId: unknown,
    sender: number,
  ): Promise<{ readonly bytes: Uint8Array; readonly mediaType: string } | null> => {
    if (typeof blobId !== 'string' || !/^[0-9a-f]{32}$/.test(blobId)) return null;
    const read = await bridge!.forward({ method: 'GET', path: `/api/v1/attachments/${blobId}` }, sender);
    if (read.status !== 200) return null;
    const body = read.body as { data?: unknown; mediaType?: unknown };
    if (typeof body.data !== 'string' || typeof body.mediaType !== 'string') return null;
    return { bytes: new Uint8Array(Buffer.from(body.data, 'base64')), mediaType: body.mediaType };
  };

  ipcMain.handle(SAVE_ATTACHMENT_CHANNEL, async (event, message: unknown): Promise<SaveAttachmentReply> => {
    if (!isFromAppWindow(event)) return { outcome: 'failed', reason: 'not this window' };
    autoLock.noteActivity(Date.now());
    const request = message as Partial<SaveAttachmentRequest>;
    if (typeof request.name !== 'string') return { outcome: 'failed', reason: 'That file could not be read.' };
    const held = await attachmentBytes(request.blobId, event.sender.id);
    if (held === null) return { outcome: 'failed', reason: 'That file could not be read.' };
    const chosen = await dialog.showSaveDialog({
      title: 'Where should it be downloaded to?',
      buttonLabel: 'Save',
      ...opensIn(attachmentFileName(request.name, held.mediaType)),
      properties: ['dontAddToRecent', 'showOverwriteConfirmation', 'createDirectory'],
    });
    if (chosen.canceled || chosen.filePath === undefined || chosen.filePath === '') return { outcome: 'cancelled' };
    autoLock.noteActivity(Date.now());
    try {
      await writeDocumentFile(chosen.filePath, held.bytes);
      return { outcome: 'written', files: 1, bytes: held.bytes.length };
    } catch (error) {
      console.error(`[wrenmi] save a copy failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return { outcome: 'failed', reason: 'The copy could not be written. Nothing was saved.' };
    }
  });

  ipcMain.handle(SAVE_ATTACHMENTS_CHANNEL, async (event, message: unknown): Promise<SaveAttachmentReply> => {
    if (!isFromAppWindow(event)) return { outcome: 'failed', reason: 'not this window' };
    autoLock.noteActivity(Date.now());
    const request = message as Partial<SaveAttachmentsRequest>;
    const files = Array.isArray(request.files) ? request.files : [];
    if (typeof request.title !== 'string' || files.length === 0 || files.length > 10_000) {
      return { outcome: 'failed', reason: 'There was nothing to save.' };
    }
    const chosen = await dialog.showOpenDialog({
      title: 'Where should the attachments be downloaded to?',
      buttonLabel: 'Download here',
      ...opensIn(),
      properties: ['openDirectory', 'createDirectory', 'dontAddToRecent'],
    });
    const into = chosen.filePaths[0];
    if (chosen.canceled || into === undefined) return { outcome: 'cancelled' };
    autoLock.noteActivity(Date.now());
    try {
      const held: { name: string; bytes: Uint8Array }[] = [];
      for (const file of files) {
        if (typeof file?.name !== 'string') throw new Error('a file had no name');
        const read = await attachmentBytes(file.blobId, event.sender.id);
        if (read === null) continue;
        held.push({ name: attachmentFileName(file.name, read.mediaType), bytes: read.bytes });
        autoLock.noteActivity(Date.now());
      }
      if (held.length === 0) return { outcome: 'failed', reason: 'None of these files could be read.' };
      const names = uniqueNames(held.map((f) => f.name));
      const folder = attachmentsFolderName(request.title, (name) => existsSync(join(into, name)));
      await writeDocumentFolder(
        join(into, folder),
        held.map((file, i) => ({ path: names[i]!, bytes: file.bytes })),
      );
      return { outcome: 'written', files: held.length, bytes: held.reduce((n, f) => n + f.bytes.length, 0) };
    } catch (error) {
      console.error(`[wrenmi] save attachments failed: ${error instanceof Error ? error.name : 'unknown'}`);
      return { outcome: 'failed', reason: 'The files could not be written. Nothing was saved.' };
    }
  });

  const boundsOf = (value: unknown): PdfViewBounds | null => {
    if (typeof value !== 'object' || value === null) return null;
    const { x, y, width, height } = value as Record<string, unknown>;
    const fine = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0 && n <= 100_000;
    return fine(x) && fine(y) && fine(width) && fine(height) ? { x, y, width, height } : null;
  };

  ipcMain.handle(PDF_VIEW_CHANNEL, async (event, message: unknown): Promise<PdfViewReply> => {
    if (!isFromAppWindow(event) || window === undefined) return { outcome: 'failed' };
    const request = message as Partial<PdfViewRequest> & { action?: unknown };
    switch (request.action) {
      case 'open': {
        autoLock.noteActivity(Date.now());
        const bounds = boundsOf((request as { bounds?: unknown }).bounds);
        if (bounds === null) return { outcome: 'failed' };
        const held = await attachmentBytes((request as { blobId?: unknown }).blobId, event.sender.id);
        if (held === null) return { outcome: 'failed' };
        if (!isPdf(held.bytes)) return { outcome: 'not-a-pdf' };
        openPdfView(window, held.bytes, bounds, (request as { colours?: unknown }).colours);
        return { outcome: 'shown' };
      }
      case 'bounds': {
        const bounds = boundsOf((request as { bounds?: unknown }).bounds);
        if (bounds !== null) placePdfView(bounds);
        return { outcome: 'done' };
      }
      case 'visible':
        showPdfView((request as { visible?: unknown }).visible === true);
        return { outcome: 'done' };
      case 'zoom': {
        const factor = (request as { factor?: unknown }).factor;
        if (typeof factor === 'number') zoomPdfView(factor);
        return { outcome: 'done' };
      }
      case 'choose': {
        const pages = await choosePdfPages((request as { on?: unknown }).on === true);
        return pages === null ? { outcome: 'failed' } : { outcome: 'choosing', pages };
      }
      case 'keep': {
        const kept = await keptPdfPages(isPdf);
        if (kept === null) return { outcome: 'failed' };
        if (kept === 'unchanged') return { outcome: 'unchanged' };
        return { outcome: 'kept', ...kept };
      }
      case 'page': {
        const to = (request as { to?: unknown }).to;
        if (typeof to === 'number') await goToPdfPage(to);
        return { outcome: 'done' };
      }
      case 'all':
        await allPdfPages((request as { kept?: unknown }).kept === true);
        return { outcome: 'done' };
      case 'close':
        closePdfView();
        return { outcome: 'done' };
      default:
        return { outcome: 'failed' };
    }
  });

  ipcMain.handle(PASTE_SOURCE_CHANNEL, async (event): Promise<string | null> => {
    if (!isFromAppWindow(event)) return null;
    try {
      const items = await clipboard.read();
      return await copiedFrom(async (format) => {
        const type = `electron application/osclipboard;format="${format}"`;
        const item = items.find((one) => one.types.includes(type));
        const held = await item?.getType(type);
        return held instanceof Blob ? new Uint8Array(await held.arrayBuffer()) : new Uint8Array();
      });
    } catch {
      return null;
    }
  });

  ipcMain.handle(EDIT_PASTE_CHANNEL, (event): void => {
    if (!isFromAppWindow(event)) return;
    event.sender.paste();
  });

  ipcMain.handle(WINDOW_CONTROL_CHANNEL, (event, action: unknown): void => {
    if (!isFromAppWindow(event) || window === undefined) return;
    if (action === 'minimize') window.minimize();
    else if (action === 'maximize') {
      if (window.isMaximized()) window.unmaximize();
      else window.maximize();
    } else if (action === 'close') window.close();
  });

  ipcMain.handle(JOURNAL_WINDOW_CHANNEL, (event, message: unknown): JournalWindowReply => {
    if (!isFromAppWindow(event) || window === undefined || window.isDestroyed()) return null;
    const request = message as { kind?: unknown; size?: { width?: unknown; height?: unknown } | null };
    if (request?.kind === 'read') {
      const { width, height } = window.getNormalBounds();
      return { width, height };
    }
    if (request?.kind !== 'enter') return null;
    doorBounds ??= window.getNormalBounds();
    const size = request.size;
    const side = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 400 && n <= 16384;
    if (size === null || size === undefined || !side(size.width) || !side(size.height) || window.isMaximized()) return null;
    const now = window.getNormalBounds();
    const fitted = fitWindowBounds({ ...now, width: size.width, height: size.height }, screen.getDisplayMatching(now).workArea);
    window.setBounds({ x: fitted.x ?? now.x, y: fitted.y ?? now.y, width: fitted.width, height: fitted.height });
    return null;
  });

  ipcMain.handle(COLOUR_SCHEME_CHANNEL, (event, scheme: unknown): void => {
    if (!isFromAppWindow(event)) return;
    if (scheme === 'system' || scheme === 'light' || scheme === 'dark') nativeTheme.themeSource = scheme;
  });

  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }])
      : null,
  );

  window = createWindow();

  powerMonitor.on('suspend', () => {
    diagnose('power: suspend');
    autoLock.noteSuspend();
  });
  powerMonitor.on('shutdown', () => app.quit());
  powerMonitor.on('lock-screen', () => {
    diagnose('power: screen locked');
    autoLock.noteScreenLock();
  });
  if (process.platform === 'linux') stopScreenLock = watchScreenLock(() => autoLock.noteScreenLock());
  window.on('blur', () => autoLock.noteBlur(Date.now()));
  window.on('focus', () => autoLock.noteFocus(Date.now()));

  lockTimer = setInterval(() => {
    const now = Date.now();
    let idleSeconds: number | null;
    try {
      idleSeconds = powerMonitor.getSystemIdleTime();
    } catch {
      idleSeconds = null;
    }
    autoLock.noteSystemIdle(now, idleSeconds);

    const trigger = autoLock.shouldLock(now);
    if (trigger !== null) void lockEverything(trigger);
  }, 5_000);
  lockTimer.unref();

  await window.loadURL(`${APP_ORIGIN}/index.html`);
}

app.on('window-all-closed', () => {
  backend?.kill();
  app.quit();
});

app.on('before-quit', (event) => {
  if (holdForWork(() => app.quit())) {
    event.preventDefault();
    return;
  }
  if (lockTimer !== undefined) clearInterval(lockTimer);
  stopScreenLock?.();
  cancelLockedClocks();
  autoLock.disarm();
  bridge?.clearSession();
  backend?.kill();
  tidyRecents();
  if (clipboardLeftClean || !guardedClipboard.holdsCopy) return;
  event.preventDefault();
  void guardedClipboard.clearOurs().finally(() => {
    clipboardLeftClean = true;
    app.quit();
  });
});

void main();

function keyRefusalOf(body: unknown): string | undefined {
  const error = (body as { error?: { code?: unknown } } | null)?.error;
  return typeof error?.code === 'string' ? error.code : undefined;
}
