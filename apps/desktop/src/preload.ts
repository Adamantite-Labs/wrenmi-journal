import { contextBridge, ipcRenderer } from 'electron';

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
  type SaveDiagnosticsReply,
  SAVE_FORMAT_DOC_CHANNEL,
  HOST_CHANNEL,
  LAST_LOCK_CHANNEL,
  LEAVE_CHANNEL,
  RECENTS_CHANNEL,
  RESUME_CHANNEL,
  PASTE_SOURCE_CHANNEL,
  EDIT_PASTE_CHANNEL,
  WINDOW_CONTROL_CHANNEL,
  type WindowControl,
  COLOUR_SCHEME_CHANNEL,
  JOURNAL_WINDOW_CHANNEL,
  type ColourScheme,
  type JournalWindowReply,
  type JournalWindowRequest,
  WEB_PICTURES_CHANNEL,
  UPDATE_CHECK_CHANNEL,
  WEB_PAGE_CHANNEL,
  EXPORT_DOCUMENT_CHANNEL,
  EXPORT_DOCUMENTS_CHANNEL,
  EXPORT_PROGRESS_CHANNEL,
  BACKUP_PROGRESS_CHANNEL,
  PDF_VIEW_CHANNEL,
  PDF_VIEW_CLOSED_CHANNEL,
  PDF_VIEW_LINK_CHANNEL,
  PDF_VIEW_STATE_CHANNEL,
  type PdfViewState,
  SAVE_ATTACHMENT_CHANNEL,
  SAVE_ATTACHMENTS_CHANNEL,
  type PdfViewReply,
  type PdfViewRequest,
  type SaveAttachmentReply,
  type SaveAttachmentRequest,
  type SaveAttachmentsRequest,
  type ApiReply,
  type ApiRequest,
  type ChooseBackupReply,
  type CopyContainerReply,
  type BackupProgress,
  type HostFacts,
  type LastLockReply,
  type LeaveReply,
  type LeaveRequest,
  type RecentsReply,
  type RecentsRequest,
  type ResumeReply,
  type ResumeRequest,
  type WebPicturesReply,
  type WebPageReply,
  type WebPageRequest,
  type WebPicturesRequest,
  type ExportDocumentReply,
  type ExportDocumentRequest,
  type ExportDocumentsReply,
  type ExportDocumentsRequest,
  type ExportProgress,
} from './ipc-contract.js';
import type { SaveFormatDocReply } from './format-doc.js';
import type { UpdateReply } from './update-check.js';

const bridge = {
  request: (method: string, path: string, body?: unknown): Promise<ApiReply> =>
    ipcRenderer.invoke(API_CHANNEL, { method, path, body } satisfies ApiRequest) as Promise<ApiReply>,
  get: (path: string): Promise<ApiReply> =>
    ipcRenderer.invoke(API_CHANNEL, { method: 'GET', path } satisfies ApiRequest) as Promise<ApiReply>,
  post: (path: string, body?: unknown): Promise<ApiReply> =>
    ipcRenderer.invoke(API_CHANNEL, { method: 'POST', path, body } satisfies ApiRequest) as Promise<ApiReply>,
  patch: (path: string, body?: unknown): Promise<ApiReply> =>
    ipcRenderer.invoke(API_CHANNEL, { method: 'PATCH', path, body } satisfies ApiRequest) as Promise<ApiReply>,
  delete: (path: string): Promise<ApiReply> =>
    ipcRenderer.invoke(API_CHANNEL, { method: 'DELETE', path } satisfies ApiRequest) as Promise<ApiReply>,

  chooseContainer: (): Promise<string | null> =>
    ipcRenderer.invoke(CHOOSE_CONTAINER_CHANNEL) as Promise<string | null>,

  chooseNewContainer: (): Promise<string | null> =>
    ipcRenderer.invoke(CHOOSE_NEW_CONTAINER_CHANNEL) as Promise<string | null>,

  chooseExportFile: (): Promise<string | null> =>
    ipcRenderer.invoke(CHOOSE_EXPORT_FILE_CHANNEL) as Promise<string | null>,

  chooseExportFolder: (): Promise<string | null> =>
    ipcRenderer.invoke(CHOOSE_EXPORT_FOLDER_CHANNEL) as Promise<string | null>,

  chooseArchive: (): Promise<string | null> =>
    ipcRenderer.invoke(CHOOSE_ARCHIVE_CHANNEL) as Promise<string | null>,

  chooseImports: (): Promise<string[] | null> =>
    ipcRenderer.invoke(CHOOSE_IMPORTS_CHANNEL) as Promise<string[] | null>,

  chooseImportFolder: (startAt?: 'joplin'): Promise<string | null> =>
    ipcRenderer.invoke(CHOOSE_IMPORT_FOLDER_CHANNEL, startAt === 'joplin' ? 'joplin' : undefined) as Promise<string | null>,

  copyStarting: (): void => ipcRenderer.send(COPYING_CHANNEL),

  noteCopy: (): Promise<void> => ipcRenderer.invoke(COPIED_CHANNEL) as Promise<void>,

  osRecents: (request: RecentsRequest): Promise<RecentsReply> =>
    ipcRenderer.invoke(RECENTS_CHANNEL, request) as Promise<RecentsReply>,

  host: (): Promise<HostFacts> => ipcRenderer.invoke(HOST_CHANNEL) as Promise<HostFacts>,

  lastLock: (): Promise<LastLockReply> =>
    ipcRenderer.invoke(LAST_LOCK_CHANNEL) as Promise<LastLockReply>,

  chooseBackupFile: (): Promise<ChooseBackupReply> =>
    ipcRenderer.invoke(CHOOSE_BACKUP_FILE_CHANNEL) as Promise<ChooseBackupReply>,

  copyContainer: (path: string, password: string, keyPin?: string): Promise<CopyContainerReply> =>
    ipcRenderer.invoke(COPY_CONTAINER_CHANNEL, path, password, keyPin) as Promise<CopyContainerReply>,

  saveFormatDocument: (text: string): Promise<SaveFormatDocReply> =>
    ipcRenderer.invoke(SAVE_FORMAT_DOC_CHANNEL, text) as Promise<SaveFormatDocReply>,

  saveDiagnostics: (): Promise<SaveDiagnosticsReply> =>
    ipcRenderer.invoke(SAVE_DIAGNOSTICS_CHANNEL) as Promise<SaveDiagnosticsReply>,

  resume: (request: ResumeRequest): Promise<ResumeReply> =>
    ipcRenderer.invoke(RESUME_CHANNEL, request) as Promise<ResumeReply>,

  leave: (request: LeaveRequest): Promise<LeaveReply> =>
    ipcRenderer.invoke(LEAVE_CHANNEL, request) as Promise<LeaveReply>,

  webPictures: (request: WebPicturesRequest): Promise<WebPicturesReply> =>
    ipcRenderer.invoke(WEB_PICTURES_CHANNEL, request) as Promise<WebPicturesReply>,

  webPage: (request: WebPageRequest): Promise<WebPageReply> =>
    ipcRenderer.invoke(WEB_PAGE_CHANNEL, request) as Promise<WebPageReply>,

  checkForUpdates: (): Promise<UpdateReply> => ipcRenderer.invoke(UPDATE_CHECK_CHANNEL) as Promise<UpdateReply>,

  pasteSource: (): Promise<string | null> =>
    ipcRenderer.invoke(PASTE_SOURCE_CHANNEL) as Promise<string | null>,

  exportDocuments: (request: ExportDocumentsRequest): Promise<ExportDocumentsReply> =>
    ipcRenderer.invoke(EXPORT_DOCUMENTS_CHANNEL, request) as Promise<ExportDocumentsReply>,

  onBackupProgress: (listener: (progress: BackupProgress) => void): (() => void) => {
    const handler = (_event: unknown, progress: unknown): void => {
      if (typeof progress === 'object' && progress !== null) listener(progress as BackupProgress);
    };
    ipcRenderer.on(BACKUP_PROGRESS_CHANNEL, handler);
    return () => ipcRenderer.removeListener(BACKUP_PROGRESS_CHANNEL, handler);
  },

  onExportProgress: (listener: (progress: ExportProgress) => void): (() => void) => {
    const handler = (_event: unknown, progress: unknown): void => {
      if (typeof progress === 'object' && progress !== null) listener(progress as ExportProgress);
    };
    ipcRenderer.on(EXPORT_PROGRESS_CHANNEL, handler);
    return () => ipcRenderer.removeListener(EXPORT_PROGRESS_CHANNEL, handler);
  },

  exportDocument: (request: ExportDocumentRequest): Promise<ExportDocumentReply> =>
    ipcRenderer.invoke(EXPORT_DOCUMENT_CHANNEL, request) as Promise<ExportDocumentReply>,

  saveAttachment: (request: SaveAttachmentRequest): Promise<SaveAttachmentReply> =>
    ipcRenderer.invoke(SAVE_ATTACHMENT_CHANNEL, request) as Promise<SaveAttachmentReply>,

  saveAttachments: (request: SaveAttachmentsRequest): Promise<SaveAttachmentReply> =>
    ipcRenderer.invoke(SAVE_ATTACHMENTS_CHANNEL, request) as Promise<SaveAttachmentReply>,

  pdfView: (request: PdfViewRequest): Promise<PdfViewReply> =>
    ipcRenderer.invoke(PDF_VIEW_CHANNEL, request) as Promise<PdfViewReply>,

  onPdfViewClosed: (listener: () => void): (() => void) => {
    const handler = (): void => listener();
    ipcRenderer.on(PDF_VIEW_CLOSED_CHANNEL, handler);
    return () => ipcRenderer.removeListener(PDF_VIEW_CLOSED_CHANNEL, handler);
  },

  onPdfViewLink: (listener: (address: string) => void): (() => void) => {
    const handler = (_event: unknown, address: unknown): void => {
      if (typeof address === 'string') listener(address);
    };
    ipcRenderer.on(PDF_VIEW_LINK_CHANNEL, handler);
    return () => ipcRenderer.removeListener(PDF_VIEW_LINK_CHANNEL, handler);
  },

  onPdfViewState: (listener: (state: PdfViewState) => void): (() => void) => {
    const handler = (_event: unknown, state: unknown): void => {
      if (typeof state === 'object' && state !== null) listener(state as PdfViewState);
    };
    ipcRenderer.on(PDF_VIEW_STATE_CHANNEL, handler);
    return () => ipcRenderer.removeListener(PDF_VIEW_STATE_CHANNEL, handler);
  },

  paste: (): Promise<void> => ipcRenderer.invoke(EDIT_PASTE_CHANNEL) as Promise<void>,

  windowControl: (action: WindowControl): Promise<void> =>
    ipcRenderer.invoke(WINDOW_CONTROL_CHANNEL, action) as Promise<void>,
  platform: process.platform,

  colourScheme: (scheme: ColourScheme): Promise<void> =>
    ipcRenderer.invoke(COLOUR_SCHEME_CHANNEL, scheme) as Promise<void>,

  journalWindow: (request: JournalWindowRequest): Promise<JournalWindowReply> =>
    ipcRenderer.invoke(JOURNAL_WINDOW_CHANNEL, request) as Promise<JournalWindowReply>,
};

export type WrenmiBridge = typeof bridge;

contextBridge.exposeInMainWorld('wrenmi', bridge);
