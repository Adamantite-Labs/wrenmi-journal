import type { HlcTimestamp } from '@wrenmi/core';

export const TABLES = Object.freeze({
  entries: 'entries',
  entryTags: 'entry_tags',
  tagColours: 'tag_colours',
  notebooks: 'notebooks',
  fields: 'fields',
  entryFields: 'entry_fields',
  meta: 'meta',
  entriesFts: 'entries_fts',
  entryVersions: 'entry_versions',
});

export const PLAINTEXT_INDEX_PREFIX = 'entries_fts';

export function isPlaintextIndexTable(name: string): boolean {
  return name === PLAINTEXT_INDEX_PREFIX || name.startsWith(`${PLAINTEXT_INDEX_PREFIX}_`);
}

export interface EntryRow {
  readonly docId: Uint8Array;
  readonly titleEnc: Uint8Array;
  readonly bodyStateEnc: Uint8Array;
  readonly hlc: HlcTimestamp;
  readonly keyEpoch: number;
  readonly deletedAt: number | null;
  readonly serverSeq: number | null;
  readonly dirty: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly notebookId: Uint8Array | null;
}

export interface NotebookRow {
  readonly docId: Uint8Array;
  readonly titleEnc: Uint8Array;
  readonly parentId: Uint8Array | null;
  readonly hlc: HlcTimestamp;
  readonly keyEpoch: number;
  readonly deletedAt: number | null;
  readonly serverSeq: number | null;
  readonly dirty: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export const MAX_NOTEBOOK_DEPTH = 10;

export interface EntryTagRow {
  readonly docId: Uint8Array;
  readonly tagEnc: Uint8Array;
  readonly tagHmac: Uint8Array;
}

export const META_KEYS = Object.freeze({
  vaultId: 'vault_id',
  readFloor: 'read_floor',
  writeFloor: 'write_floor',
  writeFloorBy: 'write_floor_by',
  icons: 'icons',
  spelling: 'spelling',
  keyNames: 'key_names',
  attachmentMetadataPolicy: 'attachment_metadata_policy',
  imageOptimisation: 'image_optimisation',
  webPictures: 'web_pictures',
  securityGuidance: 'security_guidance',
  autoLock: 'auto_lock',
  writing: 'writing',
  view: 'view',
  shortcuts: 'shortcuts',
  trash: 'trash',
  documentExport: 'document_export',
  backup: 'backup',
});
