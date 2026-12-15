import type { FieldRole, FieldType, TagColour } from '@wrenmi/db';

export interface ImportEntry {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly bodyState: Uint8Array;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
  readonly attachments: readonly string[];
  readonly notebookId: string | null;
}

export interface ImportNotebook {
  readonly id: string;
  readonly title: string;
  readonly parentId: string | null;
  readonly icon?: string;
}

export interface ImportAttachment {
  readonly id: string;
  readonly mediaType: string;
  readonly byteLength: number;
  readonly path: string;
  readonly name?: string;
  readonly details?: unknown;
}

export interface ImportField {
  readonly id: string;
  readonly name: string;
  readonly type: FieldType;
  readonly options: readonly string[];
  readonly scope: { readonly kind: 'all' } | { readonly kind: 'notebooks'; readonly notebookIds: readonly string[] };
  readonly pins?: true;
  readonly role?: FieldRole;
  readonly showName?: true;
  readonly icon?: string;
}

export type ImportPinItem =
  | { readonly kind: 'pin'; readonly id: string; readonly colour?: TagColour }
  | { readonly kind: 'group'; readonly name: string; readonly colour?: TagColour; readonly icon?: string; readonly ids: readonly string[] };

export interface ImportJournal {
  readonly exportedAt: number | null;
  readonly notebooks: readonly ImportNotebook[];
  readonly fields?: readonly ImportField[];
  readonly pins?: readonly ImportPinItem[];
  readonly entries: readonly ImportEntry[];
  readonly attachments: readonly ImportAttachment[];
}
