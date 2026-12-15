import {
  deriveFromMasterKey,
  deriveTagKey,
  fromUtf8,
  openChunk,
  openRecord,
  tagHmac,
} from '@wrenmi/core';

import { ICONS_RECORD_ID } from './icons.js';
import { SPELLING_RECORD_ID } from './spelling.js';
import { KEY_NAMES_RECORD_ID } from './key-names.js';
import { META_KEYS } from './schema.js';
import type { SqlDriver } from './driver.js';

export type RecordProblemKind =
  | 'entry-title'
  | 'entry-body'
  | 'entry-version'
  | 'tag'
  | 'tag-fingerprint'
  | 'notebook-title'
  | 'notebook-position'
  | 'field-definition'
  | 'pin-list'
  | 'icon-list'
  | 'spelling-list'
  | 'key-names'
  | 'attachment-key'
  | 'attachment-type'
  | 'attachment-name'
  | 'attachment-chunk'
  | 'attachment-length'
  | 'table';

export interface RecordProblem {
  readonly kind: RecordProblemKind;
  readonly id: string;
  readonly entries?: readonly string[];
  readonly detail: string;
}

export interface RecordReport {
  readonly entries: number;
  readonly tags: number;
  readonly notebooks: number;
  readonly fields: number;
  readonly attachments: number;
  readonly chunks: number;
  readonly problems: readonly RecordProblem[];
}

export interface VerifyRecordsOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
}

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

function hasTable(db: SqlDriver, name: string): boolean {
  return db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", [name]).length > 0;
}

export function readVaultId(db: SqlDriver): Uint8Array | null {
  const value = db.query("SELECT value FROM meta WHERE key = 'vault_id'")[0]?.[0];
  return value instanceof Uint8Array && value.length === 16 ? value : null;
}

export function verifyRecords(options: VerifyRecordsOptions): RecordReport {
  const { db, masterKey, vaultId } = options;
  const recordKey = deriveFromMasterKey(masterKey, 'record');
  const tagKey = deriveTagKey(recordKey);
  const blobKey = deriveFromMasterKey(masterKey, 'blob');
  const problems: RecordProblem[] = [];
  let entries = 0;
  let tags = 0;
  let notebooks = 0;
  let fields = 0;
  let attachments = 0;
  let chunks = 0;

  const walk = (table: string, body: () => void): void => {
    try {
      body();
    } catch (error) {
      problems.push({ kind: 'table', id: table, detail: `could not be read: ${message(error)}` });
    }
  };

  const opens = (
    kind: RecordProblemKind,
    key: Uint8Array,
    docId: Uint8Array,
    envelope: unknown,
    extra: Partial<RecordProblem> = {},
  ): Uint8Array | null => {
    try {
      if (!(envelope instanceof Uint8Array)) throw new Error('not a sealed value');
      return openRecord(key, { vaultId, docId }, envelope);
    } catch (error) {
      problems.push({ kind, id: hex(docId), detail: message(error), ...extra });
      return null;
    }
  };

  try {
    walk('entries', () => {
      for (const row of db.query('SELECT doc_id, title_enc, body_state_enc FROM entries')) {
        const docId = row[0] as Uint8Array;
        entries += 1;
        opens('entry-title', recordKey, docId, row[1])?.fill(0);
        opens('entry-body', recordKey, docId, row[2])?.fill(0);
      }
    });

    if (hasTable(db, 'entry_versions')) {
      walk('entry_versions', () => {
        for (const row of db.query('SELECT doc_id, title_enc, body_state_enc FROM entry_versions')) {
          const docId = row[0] as Uint8Array;
          opens('entry-version', recordKey, docId, row[1])?.fill(0);
          opens('entry-version', recordKey, docId, row[2])?.fill(0);
        }
      });
    }

    walk('entry_tags', () => {
      for (const row of db.query('SELECT doc_id, tag_enc, tag_hmac FROM entry_tags')) {
        const docId = row[0] as Uint8Array;
        tags += 1;
        const opened = opens('tag', recordKey, docId, row[1]);
        if (opened === null) continue;
        const name = fromUtf8(opened);
        opened.fill(0);
        const expected = tagHmac(tagKey, name);
        const stored = row[2];
        if (!(stored instanceof Uint8Array) || hex(stored) !== hex(expected)) {
          problems.push({
            kind: 'tag-fingerprint',
            id: hex(docId),
            detail: "the tag's fingerprint does not match its name",
          });
        }
      }
    });

    if (hasTable(db, 'notebooks')) {
      walk('notebooks', () => {
        for (const row of db.query('SELECT doc_id, title_enc FROM notebooks')) {
          notebooks += 1;
          opens('notebook-title', recordKey, row[0] as Uint8Array, row[1])?.fill(0);
        }
        if (db.query('PRAGMA table_info(notebooks)').some((column) => column[1] === 'position_enc')) {
          for (const row of db.query('SELECT doc_id, position_enc FROM notebooks WHERE position_enc IS NOT NULL')) {
            opens('notebook-position', recordKey, row[0] as Uint8Array, row[1])?.fill(0);
          }
        }
      });
    }

    if (hasTable(db, 'fields')) {
      walk('fields', () => {
        for (const row of db.query('SELECT field_id, definition_enc FROM fields')) {
          fields += 1;
          opens('field-definition', recordKey, row[0] as Uint8Array, row[1])?.fill(0);
        }
      });
    }

    if (hasTable(db, 'pins')) {
      walk('pins', () => {
        for (const row of db.query('SELECT list_id, list_enc FROM pins')) {
          opens('pin-list', recordKey, row[0] as Uint8Array, row[1])?.fill(0);
        }
      });
    }

    walk('meta', () => {
      for (const row of db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.icons])) {
        opens('icon-list', recordKey, ICONS_RECORD_ID, row[0])?.fill(0);
      }
      for (const row of db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.spelling])) {
        opens('spelling-list', recordKey, SPELLING_RECORD_ID, row[0])?.fill(0);
      }
      for (const row of db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.keyNames])) {
        opens('key-names', recordKey, KEY_NAMES_RECORD_ID, row[0])?.fill(0);
      }
    });

    if (hasTable(db, 'blobs')) {
      const columns = db.query('PRAGMA table_info(blobs)').map((column) => column[1]);
      const hasStoredAs = columns.includes('stored_as_enc');
      const hasDetails = columns.includes('metadata_enc') && columns.includes('name_enc');
      const hasSaid = columns.includes('details_enc');
      walk('blobs', () => {
        const rows = db.query(
          `SELECT blob_id, wrapped_key, media_type_enc, ${hasStoredAs ? 'stored_as_enc' : 'NULL'},
                  byte_length, chunk_count,
                  ${hasDetails ? 'metadata_enc, name_enc' : 'NULL, NULL'},
                  ${hasSaid ? 'details_enc' : 'NULL'}
             FROM blobs`,
        );
        for (const row of rows) {
          const id = row[0] as Uint8Array;
          attachments += 1;
          const shownIn = (): { entries: string[] } => {
            try {
              return {
                entries: db
                  .query('SELECT doc_id FROM entry_blobs WHERE blob_id = ?', [id])
                  .map((link) => hex(link[0] as Uint8Array)),
              };
            } catch {
              return { entries: [] };
            }
          };

          const fileKey = opens('attachment-key', blobKey, id, row[1], shownIn());
          opens('attachment-type', blobKey, id, row[2], shownIn())?.fill(0);
          if (row[3] !== null) opens('attachment-name', blobKey, id, row[3], shownIn())?.fill(0);
          if (row[6] !== null) opens('attachment-name', blobKey, id, row[6], shownIn())?.fill(0);
          if (row[7] !== null) opens('attachment-name', blobKey, id, row[7], shownIn())?.fill(0);
          if (row[8] !== null) opens('attachment-name', blobKey, id, row[8], shownIn())?.fill(0);
          if (fileKey === null) continue;

          const byteLength = Number(row[4]);
          const count = Number(row[5]);
          let total = 0;
          let damaged = false;
          for (let index = 0; index < count; index++) {
            chunks += 1;
            try {
              const chunk = db.query('SELECT data FROM blob_chunks WHERE blob_id = ? AND idx = ?', [
                id,
                index,
              ])[0]?.[0];
              if (!(chunk instanceof Uint8Array)) throw new Error('missing');
              const plain = openChunk(fileKey, id, index, count, chunk);
              total += plain.length;
              plain.fill(0);
            } catch (error) {
              damaged = true;
              problems.push({
                kind: 'attachment-chunk',
                id: hex(id),
                detail: `chunk ${String(index)} of ${String(count)}: ${message(error)}`,
                ...shownIn(),
              });
            }
          }
          fileKey.fill(0);
          let extra = 0;
          try {
            extra = Number(
              db.query('SELECT count(*) FROM blob_chunks WHERE blob_id = ? AND idx >= ?', [id, count])[0]?.[0] ?? 0,
            );
          } catch { /* ignored */ }
          if (!damaged && (total !== byteLength || extra !== 0)) {
            problems.push({
              kind: 'attachment-length',
              id: hex(id),
              detail: `holds ${String(total)} bytes in ${String(count + extra)} chunks; recorded as ${String(byteLength)} in ${String(count)}`,
              ...shownIn(),
            });
          }
        }
      });
    }
  } finally {
    recordKey.fill(0);
    tagKey.fill(0);
    blobKey.fill(0);
  }

  return { entries, tags, notebooks, fields, attachments, chunks, problems };
}
