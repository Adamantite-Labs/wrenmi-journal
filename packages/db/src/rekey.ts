import {
  deriveFromMasterKey,
  deriveTagKey,
  deriveFieldKey,
  openRecord,
  sealRecord,
  tagHmac,
  utf8,
  fromUtf8,
  type RandomBytesFn,
} from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import { transact } from './transaction.js';
import { fieldLookupRows } from './entries.js';
import { ICONS_RECORD_ID, parseIcons } from './icons.js';
import { SPELLING_RECORD_ID, parseSpelling } from './spelling.js';
import { KEY_NAMES_RECORD_ID, parseKeyNames } from './key-names.js';
import { META_KEYS } from './schema.js';

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export interface RekeyOptions {
  readonly db: SqlDriver;
  readonly vaultId: Uint8Array;
  readonly oldMasterKey: Uint8Array;
  readonly newMasterKey: Uint8Array;
  readonly keyEpoch: number;
  readonly randomBytes: RandomBytesFn;
}

export interface RekeyReport {
  readonly entries: number;
  readonly tags: number;
  readonly notebooks: number;
  readonly fields: number;
  readonly versions: number;
  readonly blobs: number;
}

export function reencryptUnderNewMasterKey(options: RekeyOptions): RekeyReport {
  const { db, vaultId, keyEpoch, randomBytes } = options;

  const oldRecord = deriveFromMasterKey(options.oldMasterKey, 'record');
  const newRecord = deriveFromMasterKey(options.newMasterKey, 'record');
  const oldTag = deriveTagKey(oldRecord);
  const newTag = deriveTagKey(newRecord);
  const oldBlob = deriveFromMasterKey(options.oldMasterKey, 'blob');
  const newBlob = deriveFromMasterKey(options.newMasterKey, 'blob');

  const move = (
    key: Uint8Array,
    into: Uint8Array,
    docId: Uint8Array,
    envelope: Uint8Array,
  ): Uint8Array =>
    sealRecord(into, { vaultId, docId, keyEpoch }, openRecord(key, { vaultId, docId }, envelope), randomBytes);

  let entries = 0;
  let tags = 0;
  let notebooks = 0;
  let fields = 0;
  let versions = 0;
  let blobs = 0;

  transact(db, () => {
    for (const row of db.query('SELECT doc_id, title_enc, body_state_enc FROM entries')) {
      const docId = row[0] as Uint8Array;
      db.run('UPDATE entries SET title_enc = ?, body_state_enc = ?, key_epoch = ? WHERE doc_id = ?', [
        move(oldRecord, newRecord, docId, row[1] as Uint8Array),
        move(oldRecord, newRecord, docId, row[2] as Uint8Array),
        keyEpoch,
        docId,
      ]);
      entries += 1;
    }

    const tagRows = db.query('SELECT doc_id, tag_enc FROM entry_tags');
    db.run('DELETE FROM entry_tags', []);
    const movedMac = new Map<string, Uint8Array>();
    for (const row of tagRows) {
      const docId = row[0] as Uint8Array;
      const tag = fromUtf8(openRecord(oldRecord, { vaultId, docId }, row[1] as Uint8Array));
      movedMac.set(hex(tagHmac(oldTag, tag)), tagHmac(newTag, tag));
      db.run('INSERT INTO entry_tags (doc_id, tag_enc, tag_hmac) VALUES (?, ?, ?)', [
        docId,
        sealRecord(newRecord, { vaultId, docId, keyEpoch }, utf8(tag), randomBytes),
        tagHmac(newTag, tag),
      ]);
      tags += 1;
    }

    const colourRows = db.query('SELECT tag_hmac, colour FROM tag_colours');
    db.run('DELETE FROM tag_colours', []);
    for (const row of colourRows) {
      const moved = movedMac.get(hex(row[0] as Uint8Array));
      if (moved === undefined) continue;
      db.run('INSERT OR IGNORE INTO tag_colours (tag_hmac, colour) VALUES (?, ?)', [moved, row[1] as string]);
    }

    if (hasTable(db, 'notebooks')) {
      for (const row of db.query('SELECT doc_id, title_enc FROM notebooks')) {
        const docId = row[0] as Uint8Array;
        db.run('UPDATE notebooks SET title_enc = ?, key_epoch = ? WHERE doc_id = ?', [
          move(oldRecord, newRecord, docId, row[1] as Uint8Array),
          keyEpoch,
          docId,
        ]);
        notebooks += 1;
      }
      if (hasColumn(db, 'notebooks', 'position_enc')) {
        for (const row of db.query('SELECT doc_id, position_enc FROM notebooks WHERE position_enc IS NOT NULL')) {
          const docId = row[0] as Uint8Array;
          db.run('UPDATE notebooks SET position_enc = ? WHERE doc_id = ?', [move(oldRecord, newRecord, docId, row[1] as Uint8Array), docId]);
        }
      }
    }

    if (hasTable(db, 'fields')) {
      for (const row of db.query('SELECT field_id, definition_enc FROM fields')) {
        const fieldId = row[0] as Uint8Array;
        db.run('UPDATE fields SET definition_enc = ?, key_epoch = ? WHERE field_id = ?', [
          move(oldRecord, newRecord, fieldId, row[1] as Uint8Array),
          keyEpoch,
          fieldId,
        ]);
        fields += 1;
      }
    }

    for (const row of db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.icons])) {
      const icons = parseIcons(fromUtf8(openRecord(oldRecord, { vaultId, docId: ICONS_RECORD_ID }, row[0] as Uint8Array)));
      const tagIcons: Record<string, string> = {};
      for (const [mac, icon] of Object.entries(icons.tags)) {
        const moved = movedMac.get(mac);
        if (moved !== undefined) tagIcons[hex(moved)] = icon;
      }
      const sealed = sealRecord(
        newRecord,
        { vaultId, docId: ICONS_RECORD_ID, keyEpoch },
        utf8(JSON.stringify({ notebooks: icons.notebooks, tags: tagIcons })),
        randomBytes,
      );
      db.run('UPDATE meta SET value = ? WHERE key = ?', [sealed, META_KEYS.icons]);
    }

    for (const row of db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.spelling])) {
      const words = parseSpelling(fromUtf8(openRecord(oldRecord, { vaultId, docId: SPELLING_RECORD_ID }, row[0] as Uint8Array)));
      const sealed = sealRecord(newRecord, { vaultId, docId: SPELLING_RECORD_ID, keyEpoch }, utf8(JSON.stringify({ words })), randomBytes);
      db.run('UPDATE meta SET value = ? WHERE key = ?', [sealed, META_KEYS.spelling]);
    }

    for (const row of db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.keyNames])) {
      const names = parseKeyNames(fromUtf8(openRecord(oldRecord, { vaultId, docId: KEY_NAMES_RECORD_ID }, row[0] as Uint8Array)));
      const sealed = sealRecord(newRecord, { vaultId, docId: KEY_NAMES_RECORD_ID, keyEpoch }, utf8(JSON.stringify({ names })), randomBytes);
      db.run('UPDATE meta SET value = ? WHERE key = ?', [sealed, META_KEYS.keyNames]);
    }

    if (hasTable(db, 'pins')) {
      for (const row of db.query('SELECT list_id, list_enc FROM pins')) {
        const listId = row[0] as Uint8Array;
        db.run('UPDATE pins SET list_enc = ?, key_epoch = ? WHERE list_id = ?', [
          move(oldRecord, newRecord, listId, row[1] as Uint8Array),
          keyEpoch,
          listId,
        ]);
      }
    }

    if (hasTable(db, 'entry_fields')) {
      const newField = deriveFieldKey(newRecord);
      db.run('DELETE FROM entry_fields', []);
      for (const row of db.query('SELECT doc_id, body_state_enc FROM entries WHERE deleted_at IS NULL AND purged_at IS NULL')) {
        const docId = row[0] as Uint8Array;
        const body = openRecord(newRecord, { vaultId, docId }, row[1] as Uint8Array);
        for (const [fieldId, mac] of fieldLookupRows(newField, body)) {
          db.run('INSERT OR IGNORE INTO entry_fields (doc_id, field_id, value_hmac) VALUES (?, ?, ?)', [docId, fieldId, mac]);
        }
      }
      newField.fill(0);
    }

    if (hasTable(db, 'entry_versions')) {
      for (const row of db.query('SELECT version_id, doc_id, title_enc, body_state_enc FROM entry_versions')) {
        const docId = row[1] as Uint8Array;
        db.run('UPDATE entry_versions SET title_enc = ?, body_state_enc = ?, key_epoch = ? WHERE version_id = ?', [
          move(oldRecord, newRecord, docId, row[2] as Uint8Array),
          move(oldRecord, newRecord, docId, row[3] as Uint8Array),
          keyEpoch,
          row[0] as Uint8Array,
        ]);
        versions += 1;
      }
    }

    const optional = ['stored_as_enc', 'metadata_enc', 'name_enc', 'details_enc'].filter((column) =>
      hasColumn(db, 'blobs', column),
    );
    const extra = optional.map((column) => `, ${column}`).join('');
    for (const row of db.query(`SELECT blob_id, wrapped_key, media_type_enc${extra} FROM blobs`)) {
      const blobIdBytes = row[0] as Uint8Array;
      db.run(
        `UPDATE blobs SET wrapped_key = ?, media_type_enc = ?${optional.map((column) => `, ${column} = ?`).join('')} WHERE blob_id = ?`,
        [
          move(oldBlob, newBlob, blobIdBytes, row[1] as Uint8Array),
          move(oldBlob, newBlob, blobIdBytes, row[2] as Uint8Array),
          ...optional.map((_, i) => {
            const sealed = row[3 + i];
            return sealed instanceof Uint8Array ? move(oldBlob, newBlob, blobIdBytes, sealed) : null;
          }),
          blobIdBytes,
        ],
      );
      blobs += 1;
    }

    db.exec(`PRAGMA application_id = ${String(keyEpoch)}`);
  });

  oldRecord.fill(0);
  newRecord.fill(0);
  oldTag.fill(0);
  newTag.fill(0);
  oldBlob.fill(0);
  newBlob.fill(0);

  return { entries, tags, notebooks, fields, versions, blobs };
}

function hasTable(db: SqlDriver, name: string): boolean {
  return db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?", [name]).length > 0;
}

function hasColumn(db: SqlDriver, table: string, column: string): boolean {
  return db.query(`PRAGMA table_info(${table})`).some((row) => row[1] === column);
}
