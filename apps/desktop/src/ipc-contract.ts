export const API_CHANNEL = 'wrenmi:api';

export const CHOOSE_CONTAINER_CHANNEL = 'wrenmi:choose-container';

export const CHOOSE_NEW_CONTAINER_CHANNEL = 'wrenmi:choose-new-container';

export const CHOOSE_EXPORT_FILE_CHANNEL = 'wrenmi:choose-export-file';

export const CHOOSE_EXPORT_FOLDER_CHANNEL = 'wrenmi:choose-export-folder';

export const CHOOSE_BACKUP_FILE_CHANNEL = 'wrenmi:choose-backup-file';

export type ChooseBackupReply = { path: string; bytes: number } | null;

export const COPY_CONTAINER_CHANNEL = 'wrenmi:copy-container';

export type CopyContainerReply = 'refused' | 'wrong-password' | 'key-pin' | 'saved' | 'failed';

export const SAVE_FORMAT_DOC_CHANNEL = 'wrenmi:save-format-doc';

export const SAVE_DIAGNOSTICS_CHANNEL = 'wrenmi:save-diagnostics';
export type SaveDiagnosticsReply = 'saved' | 'cancelled' | 'refused' | 'failed';

export const CHOOSE_ARCHIVE_CHANNEL = 'wrenmi:choose-archive';

export const CHOOSE_IMPORTS_CHANNEL = 'wrenmi:choose-imports';

export const CHOOSE_IMPORT_FOLDER_CHANNEL = 'wrenmi:choose-import-folder';

export const COPIED_CHANNEL = 'wrenmi:copied';
export const COPYING_CHANNEL = 'wrenmi:copying';

export const RECENTS_CHANNEL = 'wrenmi:os-recents';

export interface RecentsRequest {
  readonly op: 'describe' | 'clear';
  readonly paths?: readonly string[];
}

export interface RecentsReply {
  readonly backend: 'xbel' | 'windows-recent' | 'none';
  readonly caveat?: string;
  readonly removed: number;
  readonly candidates: number;
}

export const WEB_PICTURES_CHANNEL = 'wrenmi:web-pictures';

export const WEB_PAGE_CHANNEL = 'wrenmi:web-page';

export const UPDATE_CHECK_CHANNEL = 'wrenmi:update-check';

export const PASTE_SOURCE_CHANNEL = 'wrenmi:paste-source';

export const EDIT_PASTE_CHANNEL = 'wrenmi:edit-paste';

export const WINDOW_CONTROL_CHANNEL = 'wrenmi:window-control';

export type WindowControl = 'minimize' | 'maximize' | 'close';

export const COLOUR_SCHEME_CHANNEL = 'wrenmi:colour-scheme';

export type ColourScheme = 'system' | 'light' | 'dark';

export const JOURNAL_WINDOW_CHANNEL = 'wrenmi:journal-window';

export type JournalWindowRequest =
  | { readonly kind: 'enter'; readonly size: { readonly width: number; readonly height: number } | null }
  | { readonly kind: 'read' };

export type JournalWindowReply = { readonly width: number; readonly height: number } | null;

export const EXPORT_DOCUMENT_CHANNEL = 'wrenmi:export-document';

export interface ExportDocumentRequest {
  readonly docId: string;
  readonly format: 'pdf' | 'odt' | 'docx' | 'html';
  readonly withAttachments?: boolean;
  readonly withNotes?: boolean;
}

export type ExportDocumentReply =
  | { readonly outcome: 'written'; readonly bytes: number; readonly files?: number }
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'failed'; readonly reason: string };

export const EXPORT_DOCUMENTS_CHANNEL = 'wrenmi:export-documents';

export const EXPORT_PROGRESS_CHANNEL = 'wrenmi:export-progress';

export const BACKUP_PROGRESS_CHANNEL = 'wrenmi:backup-progress';

export interface BackupProgress {
  readonly phase: 'copying' | 'checking';
  readonly percent: number;
}

export type ExportProgress =
  | { readonly phase: 'drawing'; readonly done: number; readonly total: number }
  | { readonly phase: 'writing' };

export interface ExportDocumentsRequest {
  readonly password: string;
  readonly destination: string;
  readonly format: 'pdf' | 'odt' | 'docx' | 'html';
  readonly packaging: 'zip' | 'folder';
  readonly zipPassphrase?: string;
  readonly keyPin?: string;
}

export type ExportDocumentsReply =
  | { readonly outcome: 'written'; readonly files: number; readonly bytes: number; readonly locked: boolean }
  | { readonly outcome: 'refused' }
  | { readonly outcome: 'key-pin' }
  | { readonly outcome: 'failed'; readonly reason: string };

export interface WebPicturesRequest {
  readonly urls: readonly string[];
}

export type WebPicturesReply = ReadonlyArray<
  | { readonly url: string; readonly ok: true; readonly bytes: Uint8Array; readonly mediaType: string }
  | {
      readonly url: string;
      readonly ok: false;
      readonly reason: 'address' | 'unreachable' | 'timeout' | 'too-large' | 'not-a-picture';
    }
>;

export interface WebPageRequest {
  readonly address: string;
}

export type WebPageReply =
  | {
      readonly ok: true;
      readonly url: string;
      readonly title: string;
      readonly name: string;
      readonly pdf: Uint8Array;
    }
  | {
      readonly ok: false;
      readonly reason:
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
    };

export interface ApiRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

export interface ApiReply {
  readonly status: number;
  readonly body: unknown;
}

export const HOST_CHANNEL = 'wrenmi:host';

export interface HostFacts {
  readonly platform: 'linux' | 'darwin' | 'win32' | 'other';
  readonly captureProtection: 'enforced' | 'unavailable';
  readonly fileDialogRecorded: boolean;
  readonly sandboxOff: boolean;
  readonly version: string;
  readonly releasePage?: string;
}

export const LAST_LOCK_CHANNEL = 'wrenmi:last-lock';

export interface LastLockReply {
  readonly trigger: 'idle' | 'suspend' | 'screen-lock' | 'blur' | 'user' | null;
  readonly afterMs: number | null;
}

export const RESUME_CHANNEL = 'wrenmi:resume';

export interface ResumeRequest {
  readonly action: 'state' | 'forget';
}

export interface ResumeReply {
  readonly path: string | null;
  readonly until: { readonly at: number; readonly then: 'hard' | 'quit' } | null;
}

export const LEAVE_CHANNEL = 'wrenmi:leave-machine';

export interface LeaveRequest {
  readonly action: 'plan' | 'remove';
  readonly paths?: readonly string[];
}

export interface LeaveReply {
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

export const SAVE_ATTACHMENT_CHANNEL = 'wrenmi:save-attachment';

export interface SaveAttachmentRequest {
  readonly blobId: string;
  readonly name: string;
}

export const SAVE_ATTACHMENTS_CHANNEL = 'wrenmi:save-attachments';

export interface SaveAttachmentsRequest {
  readonly title: string;
  readonly files: readonly SaveAttachmentRequest[];
}

export type SaveAttachmentReply =
  | { readonly outcome: 'written'; readonly files: number; readonly bytes: number }
  | { readonly outcome: 'cancelled' }
  | { readonly outcome: 'failed'; readonly reason: string };

export const PDF_VIEW_CHANNEL = 'wrenmi:pdf-view';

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

export type PdfViewReply =
  | { readonly outcome: 'shown' }
  | { readonly outcome: 'not-a-pdf' }
  | { readonly outcome: 'failed' }
  | { readonly outcome: 'done' }
  | { readonly outcome: 'choosing'; readonly pages: number }
  | { readonly outcome: 'kept'; readonly pdf: Uint8Array; readonly kept: number; readonly of: number }
  | { readonly outcome: 'unchanged' };

export const PDF_VIEW_CLOSED_CHANNEL = 'wrenmi:pdf-view-closed';

export const PDF_VIEW_LINK_CHANNEL = 'wrenmi:pdf-view-link';

export const PDF_VIEW_STATE_CHANNEL = 'wrenmi:pdf-view-state';

export interface PdfViewState {
  readonly page: number;
  readonly pages: number;
  readonly kept: number;
}
