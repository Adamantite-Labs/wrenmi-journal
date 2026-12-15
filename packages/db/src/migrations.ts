/** Never edit a released migration. */
import type { SqlDriver } from './driver.js';
import { META_KEYS } from './schema.js';
import { transact } from './transaction.js';

export type OlderBuilds = 'unaffected' | 'read-only' | 'refused';

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly olderBuilds: OlderBuilds;
  readonly up: string;
  readonly addColumns?: readonly { readonly table: string; readonly column: string; readonly type: string }[];
}

export const MIGRATIONS: readonly Migration[] = Object.freeze([
  Object.freeze({
    version: 1,
    name: 'entries and tags, with sync identity',
    olderBuilds: 'refused',
    up: `
      CREATE TABLE entries (
        doc_id          BLOB    NOT NULL PRIMARY KEY,

        title_enc       BLOB    NOT NULL,
        body_state_enc  BLOB    NOT NULL,

        hlc_ts_ms       INTEGER NOT NULL,
        hlc_counter     INTEGER NOT NULL,
        hlc_device_id   BLOB    NOT NULL,
        key_epoch       INTEGER NOT NULL DEFAULT 0,
        deleted_at      INTEGER,
        server_seq      INTEGER,
        dirty           INTEGER NOT NULL DEFAULT 1,

        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );

      CREATE INDEX entries_live_by_updated
        ON entries (updated_at DESC) WHERE deleted_at IS NULL;

      CREATE INDEX entries_dirty ON entries (updated_at) WHERE dirty = 1;

      CREATE TABLE entry_tags (
        doc_id   BLOB NOT NULL,
        tag_enc  BLOB NOT NULL,
        tag_hmac BLOB NOT NULL,
        PRIMARY KEY (doc_id, tag_hmac)
      );

      CREATE INDEX entry_tags_by_hmac ON entry_tags (tag_hmac);

      CREATE TABLE meta (
        key   TEXT NOT NULL PRIMARY KEY,
        value BLOB NOT NULL
      );
    `,
  }),
  Object.freeze({
    version: 2,
    name: 'full-text search index',
    olderBuilds: 'read-only',
    up: `
      CREATE VIRTUAL TABLE entries_fts USING fts5(
        doc_id UNINDEXED,
        title,
        body,
        tokenize = 'unicode61 remove_diacritics 2'
      );
    `,
  }),
  Object.freeze({
    version: 3,
    name: 'attachments',
    olderBuilds: 'read-only',
    up: `
      CREATE TABLE blobs (
        blob_id        BLOB    NOT NULL PRIMARY KEY,
        wrapped_key    BLOB    NOT NULL,
        media_type_enc BLOB    NOT NULL,
        byte_length    INTEGER NOT NULL,
        chunk_count    INTEGER NOT NULL,
        created_at     INTEGER NOT NULL
      );

      CREATE TABLE blob_chunks (
        blob_id BLOB    NOT NULL,
        idx     INTEGER NOT NULL,
        data    BLOB    NOT NULL,
        PRIMARY KEY (blob_id, idx)
      ) WITHOUT ROWID;

      CREATE TABLE entry_blobs (
        doc_id  BLOB NOT NULL,
        blob_id BLOB NOT NULL,
        PRIMARY KEY (doc_id, blob_id)
      );
      CREATE INDEX entry_blobs_by_blob ON entry_blobs (blob_id);
    `,
  }),
  Object.freeze({
    version: 4,
    name: 'permanent delete leaves a tombstone behind',
    olderBuilds: 'read-only',
    up: `
      ALTER TABLE entries ADD COLUMN purged_at INTEGER;
    `,
  }),
  Object.freeze({
    version: 5,
    name: 'vaults this one keeps alive',
    olderBuilds: 'read-only',
    up: `
      CREATE TABLE feeding (
        slot          INTEGER NOT NULL PRIMARY KEY,

        secret_enc    BLOB    NOT NULL,

        key_epoch     INTEGER NOT NULL DEFAULT 0,

        created_at    INTEGER NOT NULL,

        written_to    INTEGER NOT NULL
      );
    `,
  }),
  Object.freeze({
    version: 6,
    name: 'drop the feeding table',
    olderBuilds: 'refused',
    up: `
      DROP TABLE IF EXISTS feeding;
    `,
  }),
  Object.freeze({
    version: 7,
    name: 'record what was done to each attachment on arrival',
    olderBuilds: 'unaffected',
    up: `
      ALTER TABLE blobs ADD COLUMN stored_as_enc BLOB;
    `,
  }),
  Object.freeze({
    version: 8,
    name: 'notebooks, and the entry that belongs to one',
    olderBuilds: 'read-only',
    up: `
      CREATE TABLE notebooks (
        doc_id          BLOB    NOT NULL PRIMARY KEY,

        title_enc       BLOB    NOT NULL,

        parent_id       BLOB,

        hlc_ts_ms       INTEGER NOT NULL,
        hlc_counter     INTEGER NOT NULL,
        hlc_device_id   BLOB    NOT NULL,
        key_epoch       INTEGER NOT NULL DEFAULT 0,
        deleted_at      INTEGER,
        server_seq      INTEGER,
        dirty           INTEGER NOT NULL DEFAULT 1,

        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );


      ALTER TABLE entries ADD COLUMN notebook_id BLOB;
    `,
  }),
  Object.freeze({
    version: 9,
    name: 'what a notebook delete took with it',
    olderBuilds: 'read-only',
    up: `
      ALTER TABLE entries ADD COLUMN trashed_with BLOB;
      ALTER TABLE notebooks ADD COLUMN trashed_with BLOB;

      ALTER TABLE notebooks ADD COLUMN purged_at INTEGER;
    `,
  }),
  Object.freeze({
    version: 10,
    name: 'the notebook orphans land in',
    olderBuilds: 'read-only',
    up: `
      ALTER TABLE notebooks ADD COLUMN role TEXT;
    `,
  }),
  Object.freeze({
    version: 11,
    name: 'a tag can have a colour',
    olderBuilds: 'unaffected',
    up: `
      CREATE TABLE tag_colours (
        tag_hmac BLOB PRIMARY KEY,
        colour   TEXT NOT NULL
      ) WITHOUT ROWID;
    `,
  }),
  Object.freeze({
    version: 12,
    name: 'earlier versions of an entry',
    olderBuilds: 'read-only',
    up: `
      CREATE TABLE entry_versions (
        version_id     BLOB PRIMARY KEY,
        doc_id         BLOB NOT NULL,
        taken_at       INTEGER NOT NULL,
        reason         TEXT NOT NULL,
        key_epoch      INTEGER NOT NULL,
        title_enc      BLOB NOT NULL,
        body_state_enc BLOB NOT NULL,
        byte_length    INTEGER NOT NULL
      ) WITHOUT ROWID;
      CREATE INDEX entry_versions_by_doc ON entry_versions (doc_id, taken_at);
    `,
  }),
  Object.freeze({
    version: 13,
    name: 'what each import did, so it can be undone',
    olderBuilds: 'read-only',
    up: `
      CREATE TABLE import_runs (
        run_id      BLOB PRIMARY KEY,
        finished_at INTEGER NOT NULL,
        source      TEXT NOT NULL,
        notebook_id BLOB,
        undone_at   INTEGER
      ) WITHOUT ROWID;
      CREATE TABLE import_run_entries (
        run_id           BLOB NOT NULL,
        doc_id           BLOB NOT NULL,
        action           TEXT NOT NULL,
        version_id       BLOB,
        prior_created_at INTEGER,
        prior_updated_at INTEGER,
        PRIMARY KEY (run_id, doc_id)
      ) WITHOUT ROWID;
      CREATE INDEX import_run_entries_by_doc ON import_run_entries (doc_id);
    `,
  }),
  Object.freeze({
    version: 14,
    name: 'recent imports are kept for the session, not in the journal',
    olderBuilds: 'read-only',
    up: `
      DROP INDEX import_run_entries_by_doc;
      DROP TABLE import_run_entries;
      DROP TABLE import_runs;
    `,
  }),
  Object.freeze({
    version: 15,
    name: 'custom fields a person defines',
    olderBuilds: 'read-only',
    up: `
      CREATE TABLE fields (
        field_id        BLOB    NOT NULL PRIMARY KEY,
        definition_enc  BLOB    NOT NULL,
        position        INTEGER NOT NULL,

        hlc_ts_ms       INTEGER NOT NULL,
        hlc_counter     INTEGER NOT NULL,
        hlc_device_id   BLOB    NOT NULL,
        key_epoch       INTEGER NOT NULL DEFAULT 0,
        deleted_at      INTEGER,
        purged_at       INTEGER,
        server_seq      INTEGER,
        dirty           INTEGER NOT NULL DEFAULT 1,

        created_at      INTEGER NOT NULL,
        updated_at      INTEGER NOT NULL
      );
    `,
  }),
  Object.freeze({
    version: 16,
    name: 'searching by a custom field',
    olderBuilds: 'read-only',
    up: `
      CREATE TABLE IF NOT EXISTS entry_fields (
        doc_id     BLOB NOT NULL,
        field_id   BLOB NOT NULL,
        value_hmac BLOB NOT NULL,
        PRIMARY KEY (doc_id, field_id, value_hmac)
      ) WITHOUT ROWID;
    `,
  }),
  Object.freeze({
    version: 17,
    name: 'pins',
    olderBuilds: 'read-only',
    up: `
      --: one row, holding the ordered list of their doc ids as one
      CREATE TABLE IF NOT EXISTS pins (
        list_id        BLOB    NOT NULL PRIMARY KEY,
        list_enc       BLOB    NOT NULL,

        hlc_ts_ms      INTEGER NOT NULL,
        hlc_counter    INTEGER NOT NULL,
        hlc_device_id  BLOB    NOT NULL,
        key_epoch      INTEGER NOT NULL DEFAULT 0,
        server_seq     INTEGER,
        dirty          INTEGER NOT NULL DEFAULT 1,

        created_at     INTEGER NOT NULL,
        updated_at     INTEGER NOT NULL
      );
    `,
  }),
  Object.freeze({
    version: 18,
    name: 'what is left in an attachment to remove, and its name',
    olderBuilds: 'unaffected',
    up: `
      SELECT 1;
    `,
    addColumns: Object.freeze([
      Object.freeze({ table: 'blobs', column: 'metadata_enc', type: 'BLOB' }),
      Object.freeze({ table: 'blobs', column: 'name_enc', type: 'BLOB' }),
    ]),
  }),
  Object.freeze({
    version: 19,
    name: 'what is said about a file, and where it came from',
    olderBuilds: 'unaffected',
    up: `
      SELECT 1;
    `,
    addColumns: Object.freeze([Object.freeze({ table: 'blobs', column: 'details_enc', type: 'BLOB' })]),
  }),
  Object.freeze({
    version: 20,
    name: 'where a notebook sits among its siblings (2026-11-11)',
    olderBuilds: 'read-only',
    up: `
      SELECT 1;
    `,
    addColumns: Object.freeze([Object.freeze({ table: 'notebooks', column: 'position_enc', type: 'BLOB' })]),
  }),
  Object.freeze({
    version: 21,
    name: 'the oldest builds that may read and write this journal',
    olderBuilds: 'unaffected',
    up: `
      SELECT 1;
    `,
  }),
  Object.freeze({
    version: 22,
    name: 'what was deleted for good leaves no row and no word in the search index',
    olderBuilds: 'read-only',
    up: `
      DELETE FROM entries WHERE purged_at IS NOT NULL;
      DELETE FROM notebooks WHERE purged_at IS NOT NULL;
      DELETE FROM fields WHERE purged_at IS NOT NULL;
      INSERT INTO entries_fts(entries_fts, rank) VALUES('secure-delete', 1);
    `,
  }),
]);

export const SCHEMA_VERSION: number =
  MIGRATIONS.length === 0 ? 0 : MIGRATIONS[MIGRATIONS.length - 1]!.version;

export interface MigrationResult {
  readonly from: number;
  readonly to: number;
  readonly applied: readonly string[];
}

export function floorsOf(migrations: readonly Migration[], upTo: number): { read: number; write: number } {
  let read = 0;
  let write = 0;
  for (const m of migrations) {
    if (m.version > upTo) break;
    if (m.olderBuilds === 'refused') read = m.version;
    if (m.olderBuilds !== 'unaffected') write = m.version;
  }
  return { read, write };
}

export class NewerJournalError extends Error {
  constructor(
    readonly schemaVersion: number,
    readonly readable: boolean,
    readonly writableFrom?: string,
  ) {
    super(`this journal needs a newer build (schema ${String(schemaVersion)})`);
    this.name = 'NewerJournalError';
  }
}

function storedFloor(db: SqlDriver, key: string): number | null {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [key])[0]?.[0];
  if (value instanceof Uint8Array) {
    const n = Number(new TextDecoder().decode(value));
    return Number.isSafeInteger(n) && n >= 0 ? n : null;
  }
  return null;
}

function raiseFloors(db: SqlDriver, floors: { read: number; write: number }, appVersion?: string): void {
  const writeBefore = storedFloor(db, META_KEYS.writeFloor);
  const writeBy = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.writeFloorBy]).length > 0;
  for (const [key, value] of [
    [META_KEYS.readFloor, floors.read],
    [META_KEYS.writeFloor, floors.write],
  ] as const) {
    const stored = storedFloor(db, key);
    if (stored !== null && stored >= value) continue;
    db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [key, new TextEncoder().encode(String(value))]);
  }
  const raised = writeBefore === null || writeBefore < floors.write;
  if (appVersion !== undefined && appVersion !== '' && (raised || !writeBy)) {
    db.run('INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)', [META_KEYS.writeFloorBy, new TextEncoder().encode(appVersion)]);
  }
}

function writableFromOf(db: SqlDriver): string | undefined {
  const value = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.writeFloorBy])[0]?.[0];
  if (!(value instanceof Uint8Array)) return undefined;
  const text = new TextDecoder().decode(value);
  return /^[0-9A-Za-z.+-]{1,32}$/.test(text) ? text : undefined;
}

export function schemaVersionOf(db: SqlDriver): number {
  const value = db.query('PRAGMA user_version')[0]?.[0];
  return typeof value === 'number' ? value : 0;
}

export function migrate(db: SqlDriver, appVersion?: string): MigrationResult {
  const from = schemaVersionOf(db);
  const applied: string[] = [];

  if (from > SCHEMA_VERSION) {
    const read = storedFloor(db, META_KEYS.readFloor);
    const write = storedFloor(db, META_KEYS.writeFloor);
    if (read === null || write === null || SCHEMA_VERSION < read) throw new NewerJournalError(from, false);
    if (SCHEMA_VERSION < write) throw new NewerJournalError(from, true, writableFromOf(db));
    return { from, to: from, applied };
  }

  for (const migration of MIGRATIONS) {
    if (migration.version <= from) continue;
    try {
      transact(db, () => {
        db.exec(migration.up);
        for (const { table, column, type } of migration.addColumns ?? []) {
          const has = db.query(`PRAGMA table_info(${table})`).some((row) => row[1] === column);
          if (!has) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
        }
        db.exec(`PRAGMA user_version = ${String(migration.version)}`);
      });
    } catch (error) {
      throw new Error(`migration ${String(migration.version)} (${migration.name}) failed`, {
        cause: error,
      });
    }
    applied.push(migration.name);
  }

  const to = schemaVersionOf(db);
  transact(db, () => raiseFloors(db, floorsOf(MIGRATIONS, to), appVersion));
  return { from, to, applied };
}
