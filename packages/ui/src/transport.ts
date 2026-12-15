import type { ApiError } from '@wrenmi/api-contract';

export interface TransportReply {
  readonly status: number;
  readonly body: unknown;
}

export interface Transport {
  request(method: string, path: string, body?: unknown): Promise<TransportReply>;
}

export class ApiCallError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    readonly detail: string = '',
  ) {
    super(code);
    this.name = 'ApiCallError';
  }
}

function codeOf(body: unknown): string {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const error = (body as ApiError).error;
    if (typeof error?.code === 'string') return error.code;
  }
  return 'INTERNAL';
}

function detailOf(body: unknown): string {
  if (typeof body === 'object' && body !== null && 'error' in body) {
    const error = (body as ApiError).error;
    if (typeof error?.message === 'string') return error.message;
  }
  return '';
}

export async function call<T>(
  transport: Transport,
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {
  const reply = await transport.request(method, path, body);
  if (reply.status < 200 || reply.status >= 300) {
    throw new ApiCallError(reply.status, codeOf(reply.body), detailOf(reply.body));
  }
  return reply.body as T;
}

export function bridgeTransport(): Transport {
  return {
    request: (method, path, body) => {
      const bridge = (globalThis as { wrenmi?: Transport }).wrenmi;
      if (bridge === undefined) {
        return Promise.reject(new Error('no transport: this build must run inside the desktop app'));
      }
      return bridge.request(method, path, body);
    },
  };
}

export function chooseContainer(): Promise<string | null> | undefined {
  const bridge = (globalThis as { wrenmi?: { chooseContainer?: () => Promise<string | null> } })
    .wrenmi;
  return bridge?.chooseContainer?.();
}

export function chooseNewContainer(): Promise<string | null> | undefined {
  const bridge = (
    globalThis as { wrenmi?: { chooseNewContainer?: () => Promise<string | null> } }
  ).wrenmi;
  return bridge?.chooseNewContainer?.();
}

type WindowSize = { readonly width: number; readonly height: number };
type JournalWindowBridge = {
  journalWindow?: (request: { kind: 'enter'; size: WindowSize | null } | { kind: 'read' }) => Promise<WindowSize | null>;
};

export function enterJournalWindow(size: WindowSize | null): void {
  void (globalThis as { wrenmi?: JournalWindowBridge }).wrenmi?.journalWindow?.({ kind: 'enter', size }).catch(() => undefined);
}

export function readJournalWindow(): Promise<WindowSize | null> | undefined {
  return (globalThis as { wrenmi?: JournalWindowBridge }).wrenmi?.journalWindow?.({ kind: 'read' });
}

export function canChooseContainer(): boolean {
  const bridge = (globalThis as { wrenmi?: { chooseContainer?: unknown } }).wrenmi;
  return typeof bridge?.chooseContainer === 'function';
}

export function canChooseNewContainer(): boolean {
  const bridge = (globalThis as { wrenmi?: { chooseNewContainer?: unknown } }).wrenmi;
  return typeof bridge?.chooseNewContainer === 'function';
}

export function copyStarting(): void {
  (globalThis as { wrenmi?: { copyStarting?: () => void } }).wrenmi?.copyStarting?.();
}

export function noteCopy(): void {
  const bridge = (globalThis as { wrenmi?: { noteCopy?: () => Promise<void> } }).wrenmi;
  void bridge?.noteCopy?.();
}

export interface OsRecentsState {
  readonly backend: 'xbel' | 'windows-recent' | 'none';
  readonly caveat?: string;
  readonly removed: number;
  readonly candidates: number;
}

interface RecentsBridge {
  osRecents?: (request: {
    op: 'describe' | 'clear';
    paths?: readonly string[];
  }) => Promise<OsRecentsState>;
}

export function osRecents(
  op: 'describe' | 'clear',
  paths: readonly string[] = [],
): Promise<OsRecentsState> | undefined {
  const bridge = (globalThis as { wrenmi?: RecentsBridge }).wrenmi;
  return bridge?.osRecents?.({ op, paths });
}

export function hasOsRecents(): boolean {
  const bridge = (globalThis as { wrenmi?: RecentsBridge }).wrenmi;
  return typeof bridge?.osRecents === 'function';
}

export interface HostFacts {
  readonly platform: 'linux' | 'darwin' | 'win32' | 'other';
  readonly captureProtection: 'enforced' | 'unavailable';
  readonly fileDialogRecorded: boolean;
  readonly sandboxOff: boolean;
  readonly version: string;
  readonly releasePage?: string;
}

interface HostBridge {
  host?: () => Promise<HostFacts>;
}

export function hostFacts(): Promise<HostFacts> | undefined {
  const bridge = (globalThis as { wrenmi?: HostBridge }).wrenmi;
  return bridge?.host?.();
}

export interface UpdateReply {
  readonly outcome: 'latest' | 'newer' | 'failed';
  readonly current: string;
  readonly latest?: string;
  readonly page?: string;
}

type UpdateBridge = { checkForUpdates?: () => Promise<UpdateReply> };

export function canCheckForUpdates(): boolean {
  return typeof (globalThis as { wrenmi?: UpdateBridge }).wrenmi?.checkForUpdates === 'function';
}

export function checkForUpdates(): Promise<UpdateReply> | undefined {
  return (globalThis as { wrenmi?: UpdateBridge }).wrenmi?.checkForUpdates?.();
}

export interface LastLock {
  readonly trigger: 'idle' | 'suspend' | 'screen-lock' | 'blur' | 'user' | null;
  readonly afterMs: number | null;
}

interface LastLockBridge {
  lastLock?: () => Promise<LastLock>;
}

type BackupBridge = {
  chooseBackupFile?: () => Promise<{ path: string; bytes: number } | null>;
  copyContainer?: (path: string, password: string, keyPin?: string) => Promise<'refused' | 'wrong-password' | 'key-pin' | 'saved' | 'failed'>;
};

export function chooseBackupFile(): Promise<{ path: string; bytes: number } | null> | undefined {
  return (globalThis as { wrenmi?: BackupBridge }).wrenmi?.chooseBackupFile?.();
}

export function canChooseBackupFile(): boolean {
  return typeof (globalThis as { wrenmi?: BackupBridge }).wrenmi?.chooseBackupFile === 'function';
}

export function copyContainer(
  path: string,
  password: string,
  keyPin?: string,
): Promise<'refused' | 'wrong-password' | 'key-pin' | 'saved' | 'failed'> | undefined {
  const bridge = (globalThis as { wrenmi?: BackupBridge }).wrenmi;
  return keyPin === undefined ? bridge?.copyContainer?.(path, password) : bridge?.copyContainer?.(path, password, keyPin);
}

export type SaveFormatDocReply = 'saved' | 'cancelled' | 'refused' | 'failed';

type FormatDocBridge = { saveFormatDocument?: (text: string) => Promise<SaveFormatDocReply> };

export function canSaveFormatDocument(): boolean {
  return typeof (globalThis as { wrenmi?: FormatDocBridge }).wrenmi?.saveFormatDocument === 'function';
}

export function saveFormatDocument(text: string): Promise<SaveFormatDocReply> | undefined {
  return (globalThis as { wrenmi?: FormatDocBridge }).wrenmi?.saveFormatDocument?.(text);
}

export function lastLock(): Promise<LastLock> | undefined {
  const bridge = (globalThis as { wrenmi?: LastLockBridge }).wrenmi;
  return bridge?.lastLock?.();
}

interface ResumeBridge {
  resume?: (request: { action: 'state' | 'forget' }) => Promise<{
    path: string | null;
    until?: ResumeUntil | null;
  }>;
}

export interface ResumeUntil {
  readonly at: number;
  readonly then: 'hard' | 'quit';
}

export interface Resume {
  readonly path: string;
  readonly until: ResumeUntil | null;
}

export async function resumeContainer(): Promise<Resume | null> {
  const bridge = (globalThis as { wrenmi?: ResumeBridge }).wrenmi;
  const reply = await bridge?.resume?.({ action: 'state' });
  if (typeof reply?.path !== 'string') return null;
  return { path: reply.path, until: reply.until ?? null };
}

export function forgetResumeContainer(): void {
  const bridge = (globalThis as { wrenmi?: ResumeBridge }).wrenmi;
  void bridge?.resume?.({ action: 'forget' });
}

export interface LeaveOutcome {
  readonly dataDirectory: 'removed-at-exit' | 'left-shared';
  readonly done: boolean;
  readonly inventory: MachineInventory;
}

export interface MachineInventory {
  readonly files: readonly {
    readonly name: string;
    readonly bytes: number;
    readonly modified: number;
  }[];
  readonly recentEntries: number;
  readonly dataDirectoryBytes: number | null;
}

interface LeaveBridge {
  leave?: (request: {
    action: 'plan' | 'remove';
    paths?: readonly string[];
  }) => Promise<LeaveOutcome>;
}

export function leavePlan(paths: readonly string[] = []): Promise<LeaveOutcome> | undefined {
  const bridge = (globalThis as { wrenmi?: LeaveBridge }).wrenmi;
  return bridge?.leave?.({ action: 'plan', paths });
}

export function leaveMachine(paths: readonly string[] = []): Promise<LeaveOutcome> | undefined {
  const bridge = (globalThis as { wrenmi?: LeaveBridge }).wrenmi;
  return bridge?.leave?.({ action: 'remove', paths });
}

export function chooseExportFile(): Promise<string | null> | undefined {
  const bridge = (
    globalThis as { wrenmi?: { chooseExportFile?: () => Promise<string | null> } }
  ).wrenmi;
  return bridge?.chooseExportFile?.();
}

export function canChooseExportPlace(packaging: 'zip' | 'folder'): boolean {
  const bridge = (globalThis as { wrenmi?: { chooseExportFile?: unknown; chooseExportFolder?: unknown } })
    .wrenmi;
  return typeof (packaging === 'zip' ? bridge?.chooseExportFile : bridge?.chooseExportFolder) === 'function';
}

export function chooseExportFolder(): Promise<string | null> | undefined {
  const bridge = (
    globalThis as { wrenmi?: { chooseExportFolder?: () => Promise<string | null> } }
  ).wrenmi;
  return bridge?.chooseExportFolder?.();
}

export function chooseArchive(): Promise<string | null> | undefined {
  const bridge = (globalThis as { wrenmi?: { chooseArchive?: () => Promise<string | null> } })
    .wrenmi;
  return bridge?.chooseArchive?.();
}

export function chooseImportFolder(startAt?: 'joplin'): Promise<string | null> | undefined {
  const bridge = (globalThis as { wrenmi?: { chooseImportFolder?: (startAt?: 'joplin') => Promise<string | null> } })
    .wrenmi;
  return bridge?.chooseImportFolder?.(startAt);
}

export function chooseImports(): Promise<string[] | null> | undefined {
  const bridge = (globalThis as { wrenmi?: { chooseImports?: () => Promise<string[] | null> } })
    .wrenmi;
  return bridge?.chooseImports?.();
}

export type DownloadedPicture =
  | { readonly url: string; readonly ok: true; readonly bytes: Uint8Array; readonly mediaType: string }
  | { readonly url: string; readonly ok: false; readonly reason: string };

interface WebPicturesBridge {
  webPictures?: (request: { urls: readonly string[] }) => Promise<readonly DownloadedPicture[]>;
}

export function webPicturesDownloader():
  | ((urls: readonly string[]) => Promise<readonly DownloadedPicture[]>)
  | undefined {
  const bridge = (globalThis as { wrenmi?: WebPicturesBridge }).wrenmi;
  const download = bridge?.webPictures;
  if (typeof download !== 'function') return undefined;
  return (urls) => download({ urls: [...urls] });
}

export type WebPageRefusal =
  | 'address'
  | 'unreachable'
  | 'timeout'
  | 'too-large'
  | 'not-a-page'
  | 'not-a-picture'
  | 'script'
  | 'login'
  | 'consent'
  | 'failed';

export type WebPageAnswer =
  | { readonly ok: true; readonly url: string; readonly title: string; readonly name: string; readonly pdf: Uint8Array }
  | { readonly ok: false; readonly reason: WebPageRefusal };

export function webPageAdder(): ((address: string) => Promise<WebPageAnswer>) | undefined {
  const bridge = (globalThis as { wrenmi?: { webPage?: (request: { address: string }) => Promise<WebPageAnswer> } }).wrenmi;
  const add = bridge?.webPage;
  if (typeof add !== 'function') return undefined;
  return (address) => add({ address });
}

export type DocumentChoice = 'pdf' | 'odt' | 'docx' | 'html';

export type ExportDocumentOutcome =
  | { readonly outcome: 'written'; readonly bytes: number; readonly files?: number }
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'failed'; readonly reason: string };

interface DocumentBridge {
  exportDocument?: (request: { docId: string; format: DocumentChoice; withAttachments?: boolean; withNotes?: boolean }) => Promise<ExportDocumentOutcome>;
}

export function documentExporter():
  | ((request: {
      readonly docId: string;
      readonly format: DocumentChoice;
      readonly withAttachments?: boolean;
      readonly withNotes?: boolean;
    }) => Promise<ExportDocumentOutcome>)
  | undefined {
  const bridge = (globalThis as { wrenmi?: DocumentBridge }).wrenmi;
  const exportDocument = bridge?.exportDocument;
  if (typeof exportDocument !== 'function') return undefined;
  return (request) =>
    exportDocument({
      docId: request.docId,
      format: request.format,
      ...(request.withAttachments === true ? { withAttachments: true } : {}),
      ...(request.withNotes === false ? { withNotes: false } : {}),
    });
}

export type ExportDocumentsOutcome =
  | { readonly outcome: 'written'; readonly files: number; readonly bytes: number; readonly locked: boolean }
  | { readonly outcome: 'refused' }
  | { readonly outcome: 'key-pin' }
  | { readonly outcome: 'failed'; readonly reason: string };

interface DocumentsBridge {
  exportDocuments?: (request: {
    password: string;
    destination: string;
    format: DocumentChoice;
    packaging: 'zip' | 'folder';
    zipPassphrase?: string;
    keyPin?: string;
  }) => Promise<ExportDocumentsOutcome>;
}

export type ExportProgress =
  | { readonly phase: 'drawing'; readonly done: number; readonly total: number }
  | { readonly phase: 'writing' };

export interface BackupProgress {
  readonly phase: 'copying' | 'checking';
  readonly percent: number;
}

export function onBackupProgress(listener: (progress: BackupProgress) => void): () => void {
  const bridge = (globalThis as { wrenmi?: { onBackupProgress?: (l: (p: BackupProgress) => void) => () => void } }).wrenmi;
  return typeof bridge?.onBackupProgress === 'function' ? bridge.onBackupProgress(listener) : () => {};
}

export function onExportProgress(listener: (progress: ExportProgress) => void): () => void {
  const bridge = (globalThis as { wrenmi?: { onExportProgress?: (l: (p: ExportProgress) => void) => () => void } }).wrenmi;
  return typeof bridge?.onExportProgress === 'function' ? bridge.onExportProgress(listener) : () => {};
}

export function documentsExporter(): DocumentsBridge['exportDocuments'] {
  const bridge = (globalThis as { wrenmi?: DocumentsBridge }).wrenmi;
  const run = bridge?.exportDocuments;
  return typeof run === 'function' ? (request) => run(request) : undefined;
}

interface PasteSourceBridge {
  pasteSource?: () => Promise<string | null>;
  paste?: () => Promise<void>;
}

export function pasteHere(): boolean {
  const bridge = (globalThis as { wrenmi?: PasteSourceBridge }).wrenmi;
  if (typeof bridge?.paste !== 'function') return false;
  void bridge.paste();
  return true;
}

export function pasteSource(): Promise<string | null> {
  const bridge = (globalThis as { wrenmi?: PasteSourceBridge }).wrenmi;
  return bridge?.pasteSource?.() ?? Promise.resolve(null);
}

export type SaveAttachmentOutcome =
  | { readonly outcome: 'written'; readonly files: number; readonly bytes: number }
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'failed'; readonly reason: string };

export interface FileToSave {
  readonly blobId: string;
  readonly name: string;
}

export interface PdfViewBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface PdfViewColours {
  readonly back?: string;
  readonly ink?: string;
  readonly accent?: string;
  readonly onAccent?: string;
}

export interface PdfViewState {
  readonly page: number;
  readonly pages: number;
  readonly kept: number;
}

export type PdfViewRequest =
  | { readonly action: 'open'; readonly blobId: string; readonly bounds: PdfViewBounds; readonly colours?: PdfViewColours }
  | { readonly action: 'bounds'; readonly bounds: PdfViewBounds }
  | { readonly action: 'visible'; readonly visible: boolean }
  | { readonly action: 'zoom'; readonly factor: number }
  | { readonly action: 'choose'; readonly on: boolean }
  | { readonly action: 'keep' }
  | { readonly action: 'page'; readonly to: number }
  | { readonly action: 'all'; readonly kept: boolean }
  | { readonly action: 'close' };

export type PdfViewOutcome =
  | { readonly outcome: 'shown' }
  | { readonly outcome: 'not-a-pdf' }
  | { readonly outcome: 'failed' }
  | { readonly outcome: 'done' }
  | { readonly outcome: 'choosing'; readonly pages: number }
  | { readonly outcome: 'kept'; readonly pdf: Uint8Array; readonly kept: number; readonly of: number }
  | { readonly outcome: 'unchanged' };

interface AttachmentsBridge {
  saveAttachment?: (request: FileToSave) => Promise<SaveAttachmentOutcome>;
  saveAttachments?: (request: { title: string; files: readonly FileToSave[] }) => Promise<SaveAttachmentOutcome>;
  pdfView?: (request: PdfViewRequest) => Promise<PdfViewOutcome>;
  onPdfViewClosed?: (listener: () => void) => () => void;
  onPdfViewLink?: (listener: (address: string) => void) => () => void;
  onPdfViewState?: (listener: (state: PdfViewState) => void) => () => void;
}

const attachmentsBridge = (): AttachmentsBridge | undefined => (globalThis as { wrenmi?: AttachmentsBridge }).wrenmi;

export function attachmentSaver(): ((file: FileToSave) => Promise<SaveAttachmentOutcome>) | undefined {
  const run = attachmentsBridge()?.saveAttachment;
  return typeof run === 'function' ? (file) => run({ blobId: file.blobId, name: file.name }) : undefined;
}

export function attachmentsSaver():
  | ((title: string, files: readonly FileToSave[]) => Promise<SaveAttachmentOutcome>)
  | undefined {
  const run = attachmentsBridge()?.saveAttachments;
  return typeof run === 'function'
    ? (title, files) => run({ title, files: files.map((f) => ({ blobId: f.blobId, name: f.name })) })
    : undefined;
}

export function pdfViewer():
  | {
      readonly request: (request: PdfViewRequest) => Promise<PdfViewOutcome>;
      readonly onClosed: (listener: () => void) => () => void;
      readonly onLink: (listener: (address: string) => void) => () => void;
      readonly onState: (listener: (state: PdfViewState) => void) => () => void;
    }
  | undefined {
  const bridge = attachmentsBridge();
  const request = bridge?.pdfView;
  const onClosed = bridge?.onPdfViewClosed;
  const onLink = bridge?.onPdfViewLink;
  const onState = bridge?.onPdfViewState;
  if (typeof request !== 'function' || typeof onClosed !== 'function') return undefined;
  return {
    request: (r) => request(r),
    onClosed: (listener) => onClosed(listener),
    onLink: (listener) => (typeof onLink === 'function' ? onLink(listener) : () => undefined),
    onState: (listener) => (typeof onState === 'function' ? onState(listener) : () => undefined),
  };
}

export type SaveDiagnosticsReply = 'saved' | 'cancelled' | 'refused' | 'failed';
type DiagnosticsBridge = { saveDiagnostics?: () => Promise<SaveDiagnosticsReply> };

export function canSaveDiagnostics(): boolean {
  return typeof (globalThis as { wrenmi?: DiagnosticsBridge }).wrenmi?.saveDiagnostics === 'function';
}

export function saveDiagnostics(): Promise<SaveDiagnosticsReply> | undefined {
  return (globalThis as { wrenmi?: DiagnosticsBridge }).wrenmi?.saveDiagnostics?.();
}
