import {
  documentFrom,
  encodeState,
  deriveFromMasterKey,
  importDocId,
  HEADER_BYTES,
  previewOf,
  type EntryPreview,
  normalizeBodyState,
  withoutDeletedText,
  deriveTagKey,
  deriveFieldKey,
  fieldHmac,
  fieldLookupTerms,
  fromUtf8,
  newDocId,
  openRecord,
  sealRecord,
  tagHmac,
  textOf,
  fieldTextOf,
  fieldValuesOf,
  withFieldValues,
  utf8,
  withBodyOf,
  type HlcTimestamp,
  type HybridLogicalClock,
  type RandomBytesFn,
  anyChange,
  entryChanges,
  markdown,
} from '@wrenmi/core';

import { TAG_COLOURS, type TagColour } from './colours.js';
import type { SqlDriver } from './driver.js';
import { unpinPurged } from './pins.js';
import { moveTagIcon, sweepIcons } from './icons.js';
import { readWriting } from './settings.js';
import { transact } from './transaction.js';

export const VERSION_REASONS = Object.freeze(['session', 'restore', 'import', 'markdown'] as const);
export type VersionReason = (typeof VERSION_REASONS)[number];

export const KEEP_VERSIONS = 20;

export const KEEP_VERSIONS_FOR_MS = 30 * 24 * 60 * 60 * 1000;

export interface VersionSummary {
  readonly versionId: Uint8Array;
  readonly takenAt: number;
  readonly reason: VersionReason;
  readonly byteLength: number;
}

export interface Version extends VersionSummary {
  readonly title: string;
  readonly bodyState: Uint8Array;
}

const isVersionReason = (value: unknown): value is VersionReason =>
  typeof value === 'string' && (VERSION_REASONS as readonly string[]).includes(value);

export { TAG_COLOURS, type TagColour };

const isTagColour = (value: unknown): value is TagColour =>
  typeof value === 'string' && (TAG_COLOURS as readonly string[]).includes(value);

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export interface Entry {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly bodyState: Uint8Array;
  readonly tags: readonly string[];
  readonly keyEpoch: number;
  readonly deletedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly notebookId: Uint8Array | null;
}

export interface SearchHit extends EntrySummary {
  readonly snippet: string;
  readonly score: number;
  readonly inNote?: true;
}

export interface EntrySummary {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly notebookId: Uint8Array | null;
}

export interface CreateEntry {
  readonly title: string;
  readonly bodyState: Uint8Array;
  readonly tags?: readonly string[];
  readonly notebookId?: Uint8Array | null;
}

export interface ImportEntryInput {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly bodyState: Uint8Array;
  readonly tags?: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
  readonly notebookId?: Uint8Array | null;
}

export interface SetEntryDates {
  readonly createdAt?: number;
  readonly updatedAt?: number;
}

export interface UpdateEntry {
  readonly title?: string;
  readonly bodyState?: Uint8Array;
  readonly tags?: readonly string[];
}

export interface EntryRepositoryOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly clock: HybridLogicalClock;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
}

const COLUMNS = `doc_id, title_enc, body_state_enc, hlc_ts_ms, hlc_counter, hlc_device_id,
                 key_epoch, deleted_at, server_seq, dirty, created_at, updated_at,
                 notebook_id`;

export interface TrashScope {
  readonly entries?: readonly Uint8Array[];
  readonly notebooks?: readonly Uint8Array[];
}

function trashScope(of: TrashScope): [string, Uint8Array[]] {
  const entries = of.entries ?? [];
  const notebooks = of.notebooks ?? [];
  if (entries.length === 0 && notebooks.length === 0) return ['', []];
  const marks = (n: number) => Array.from({ length: n }, () => '?').join(', ');
  const parts = [
    ...(entries.length > 0 ? [`doc_id IN (${marks(entries.length)})`] : []),
    ...(notebooks.length > 0 ? [`trashed_with IN (${marks(notebooks.length)})`] : []),
  ];
  return [` AND (${parts.join(' OR ')})`, [...entries, ...notebooks]];
}

export class EntryRepository {
  readonly #db: SqlDriver;
  readonly #recordKey: Uint8Array;
  readonly #tagKey: Uint8Array;
  readonly #fieldKey: Uint8Array;
  readonly #vaultId: Uint8Array;
  readonly #clock: HybridLogicalClock;
  readonly #randomBytes: RandomBytesFn;
  readonly #nowMs: () => number;

  constructor(options: EntryRepositoryOptions) {
    this.#db = options.db;
    this.#recordKey = deriveFromMasterKey(options.masterKey, 'record');
    this.#tagKey = deriveTagKey(this.#recordKey);
    this.#fieldKey = deriveFieldKey(this.#recordKey);
    this.#vaultId = options.vaultId;
    this.#clock = options.clock;
    this.#randomBytes = options.randomBytes;
    this.#nowMs = options.nowMs;
  }

  #seal(docId: Uint8Array, keyEpoch: number, plaintext: Uint8Array): Uint8Array {
    return sealRecord(
      this.#recordKey,
      { vaultId: this.#vaultId, docId, keyEpoch },
      plaintext,
      this.#randomBytes,
    );
  }

  #open(docId: Uint8Array, envelope: Uint8Array): Uint8Array {
    return openRecord(this.#recordKey, { vaultId: this.#vaultId, docId }, envelope);
  }

  #writeTags(docId: Uint8Array, keyEpoch: number, tags: readonly string[]): void {
    this.#db.run('DELETE FROM entry_tags WHERE doc_id = ?', [docId]);
    const seen = new Set<string>();
    for (const tag of tags) {
      const hmac = tagHmac(this.#tagKey, tag);
      const fingerprint = Array.from(hmac, (b) => b.toString(16)).join('');
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      this.#db.run('INSERT INTO entry_tags (doc_id, tag_enc, tag_hmac) VALUES (?, ?, ?)', [
        docId,
        this.#seal(docId, keyEpoch, utf8(tag)),
        hmac,
      ]);
    }
    this.#sweepTagColours();
  }

  #sweepTagColours(): void {
    this.#db.run(
      'DELETE FROM tag_colours WHERE tag_hmac NOT IN (SELECT tag_hmac FROM entry_tags)',
      [],
    );
    sweepIcons(this.#pinContext());
  }

  #indexEntry(docId: Uint8Array, title: string, bodyState: Uint8Array): void {
    this.#db.run('DELETE FROM entries_fts WHERE doc_id = ?', [docId]);
    this.#addToIndex(docId, title, bodyState);
  }

  // doc_id is not indexed in entries_fts, so each delete reads the whole index: clear many at once.
  #reindexMany(docIds: readonly Uint8Array[]): void {
    for (let at = 0; at < docIds.length; at += 500) {
      const batch = docIds.slice(at, at + 500);
      this.#db.run(`DELETE FROM entries_fts WHERE doc_id IN (${batch.map(() => '?').join(', ')})`, batch);
    }
    for (const docId of docIds) {
      const current = this.get(docId);
      if (current !== null && current.deletedAt === null) this.#addToIndex(docId, current.title, current.bodyState);
    }
  }

  #addToIndex(docId: Uint8Array, title: string, bodyState: Uint8Array): void {
    this.#db.run('INSERT INTO entries_fts (doc_id, title, body) VALUES (?, ?, ?)', [
      docId,
      title,
      indexableText(bodyState),
    ]);
    this.#db.run('DELETE FROM entry_fields WHERE doc_id = ?', [docId]);
    for (const [fieldId, hmac] of fieldLookupRows(this.#fieldKey, bodyState)) {
      this.#db.run('INSERT OR IGNORE INTO entry_fields (doc_id, field_id, value_hmac) VALUES (?, ?, ?)', [docId, fieldId, hmac]);
    }
  }

  #pinContext() {
    return {
      db: this.#db,
      recordKey: this.#recordKey,
      vaultId: this.#vaultId,
      clock: this.#clock,
      randomBytes: this.#randomBytes,
      nowMs: this.#nowMs,
    };
  }

  #unindexEntry(docId: Uint8Array): void {
    this.#db.run('DELETE FROM entries_fts WHERE doc_id = ?', [docId]);
    this.#db.run('DELETE FROM entry_fields WHERE doc_id = ?', [docId]);
  }

  #readTags(docId: Uint8Array): string[] {
    return this.#db
      .query('SELECT tag_enc FROM entry_tags WHERE doc_id = ? ORDER BY tag_hmac', [docId])
      .map((row) => fromUtf8(this.#open(docId, row[0] as Uint8Array)));
  }

  #tagsOf(where: string): Map<string, string[]> {
    const byDoc = new Map<string, string[]>();
    for (const row of this.#db.query(
      `SELECT t.doc_id, t.tag_enc
         FROM entry_tags t JOIN entries e ON e.doc_id = t.doc_id
        WHERE ${where}
        ORDER BY t.doc_id, t.tag_hmac`,
    )) {
      const docId = row[0] as Uint8Array;
      const key = hex(docId);
      const bucket = byDoc.get(key) ?? [];
      bucket.push(fromUtf8(this.#open(docId, row[1] as Uint8Array)));
      byDoc.set(key, bucket);
    }
    return byDoc;
  }

  create(input: CreateEntry): Uint8Array {
    const docId = newDocId(this.#randomBytes);
    const hlc = this.#clock.send();
    const now = this.#nowMs();
    const keyEpoch = 0;

    transact(this.#db, () => {
      this.#db.run(
        `INSERT INTO entries (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          docId,
          this.#seal(docId, keyEpoch, utf8(input.title)),
          this.#seal(docId, keyEpoch, withoutDeletedText(input.bodyState)),
          hlc.wallMs,
          hlc.counter,
          hlc.deviceId,
          keyEpoch,
          null,
          null,
          true,
          now,
          now,
          input.notebookId ?? null,
        ],
      );
      this.#writeTags(docId, keyEpoch, input.tags ?? []);
      this.#indexEntry(docId, input.title, input.bodyState);
    });
    return docId;
  }

  importEntry(input: ImportEntryInput): boolean {
    const existing = this.#db.query('SELECT purged_at FROM entries WHERE doc_id = ?', [input.docId])[0];
    if (existing !== undefined && existing[0] === null) return false;

    const hlc = this.#clock.send();
    const keyEpoch = 0;

    transact(this.#db, () => {
      if (existing !== undefined) this.#db.run('DELETE FROM entries WHERE doc_id = ?', [input.docId]);
      this.#db.run(
        `INSERT INTO entries (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          input.docId,
          this.#seal(input.docId, keyEpoch, utf8(input.title)),
          this.#seal(input.docId, keyEpoch, withoutDeletedText(input.bodyState)),
          hlc.wallMs,
          hlc.counter,
          hlc.deviceId,
          keyEpoch,
          input.deletedAt,
          null,
          true,
          input.createdAt,
          input.updatedAt,
          input.notebookId ?? null,
        ],
      );
      this.#writeTags(input.docId, keyEpoch, input.tags ?? []);
      if (input.deletedAt === null) this.#indexEntry(input.docId, input.title, input.bodyState);
    });
    return true;
  }

  get(docId: Uint8Array): Entry | null {
    const row = this.#db.query(
      `SELECT title_enc, body_state_enc, key_epoch, deleted_at, created_at, updated_at,
              notebook_id
         FROM entries WHERE doc_id = ? AND purged_at IS NULL`,
      [docId],
    )[0];
    if (row === undefined) return null;

    return {
      docId,
      title: fromUtf8(this.#open(docId, row[0] as Uint8Array)),
      bodyState: normalizeBodyState(withoutDeletedText(this.#open(docId, row[1] as Uint8Array))),
      tags: this.#readTags(docId),
      keyEpoch: row[2] as number,
      deletedAt: row[3] as number | null,
      createdAt: row[4] as number,
      updatedAt: row[5] as number,
      notebookId: row[6] instanceof Uint8Array ? row[6] : null,
    };
  }

  list(
    options: { readonly limit?: number; readonly offset?: number; readonly deleted?: boolean } = {},
  ): EntrySummary[] {
    const live = options.deleted !== true;
    const where = live ? 'deleted_at IS NULL' : 'deleted_at IS NOT NULL AND purged_at IS NULL';
    const joined = live
      ? 'e.deleted_at IS NULL'
      : 'e.deleted_at IS NOT NULL AND e.purged_at IS NULL';
    const paged = options.limit === undefined ? '' : ' LIMIT ? OFFSET ?';
    const values = options.limit === undefined ? [] : [options.limit, options.offset ?? 0];

    const tags = this.#tagsOf(joined);
    return this.#db
      .query(
        `SELECT doc_id, title_enc, created_at, updated_at, notebook_id
           FROM entries WHERE ${where}
          ORDER BY updated_at DESC${paged}`,
        values,
      )
      .map((row) => {
        const docId = row[0] as Uint8Array;
        const notebook = row[4];
        return {
          docId,
          title: fromUtf8(this.#open(docId, row[1] as Uint8Array)),
          tags: tags.get(hex(docId)) ?? [],
          createdAt: row[2] as number,
          updatedAt: row[3] as number,
          notebookId: notebook instanceof Uint8Array ? notebook : null,
        };
      });
  }

  tags(): string[] {
    return this.tagsWithColours().map((tag) => tag.name);
  }

  tagsWithColours(): { readonly name: string; readonly colour: TagColour | null }[] {
    const seen = new Set<string>();
    const found: { readonly name: string; readonly colour: TagColour | null }[] = [];
    for (const row of this.#db.query(
      `SELECT t.doc_id, t.tag_enc, t.tag_hmac, c.colour
         FROM entry_tags t JOIN entries e ON e.doc_id = t.doc_id
         LEFT JOIN tag_colours c ON c.tag_hmac = t.tag_hmac
        WHERE e.deleted_at IS NULL`,
    )) {
      const fingerprint = Array.from(row[2] as Uint8Array, (b) => b.toString(16)).join('');
      if (seen.has(fingerprint)) continue;
      seen.add(fingerprint);
      found.push({
        name: fromUtf8(this.#open(row[0] as Uint8Array, row[1] as Uint8Array)),
        colour: isTagColour(row[3]) ? row[3] : null,
      });
    }
    return found.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  setTagColour(tag: string, colour: TagColour | null): boolean {
    const mac = tagHmac(this.#tagKey, tag);
    const carried = this.#db.query('SELECT 1 FROM entry_tags WHERE tag_hmac = ? LIMIT 1', [mac]);
    if (carried.length === 0) return false;
    if (colour === null) this.#db.run('DELETE FROM tag_colours WHERE tag_hmac = ?', [mac]);
    else
      this.#db.run(
        `INSERT INTO tag_colours (tag_hmac, colour) VALUES (?, ?)
           ON CONFLICT (tag_hmac) DO UPDATE SET colour = excluded.colour`,
        [mac, colour],
      );
    return true;
  }

  previews(docIds: readonly Uint8Array[]): Map<string, EntryPreview> {
    const out = new Map<string, EntryPreview>();
    if (docIds.length === 0) return out;
    const wanted = new Set(docIds.map((id) => hex(id)));
    for (const row of this.#db.query(
      'SELECT doc_id, substr(body_state_enc, 1, ?) FROM entries WHERE purged_at IS NULL',
      [HEADER_BYTES],
    )) {
      const docId = row[0] as Uint8Array;
      const key = hex(docId);
      if (!wanted.has(key)) continue;
      const seal = row[1] instanceof Uint8Array ? hex(row[1]) : '';
      const held = this.#previews.get(key);
      if (held !== undefined && held.seal === seal) {
        out.set(key, held.preview);
        continue;
      }
      const body = this.#db.query('SELECT body_state_enc FROM entries WHERE doc_id = ?', [docId])[0]?.[0];
      let preview: EntryPreview = { excerpt: '', thumbnail: null, icon: null, fields: {} };
      if (body instanceof Uint8Array && body.length > 0) {
        try {
          preview = previewOf(this.#open(docId, body));
        } catch { /* ignored */ }
      }
      this.#previews.set(key, { seal, preview });
      out.set(key, preview);
    }
    return out;
  }

  #previews = new Map<string, { readonly seal: string; readonly preview: EntryPreview }>();

  listByTag(
    tag: string,
    options: {
      readonly limit?: number;
      readonly showing?: readonly Uint8Array[];
    } = {},
  ): EntrySummary[] {
    const paged = options.limit === undefined ? '' : ' LIMIT ?';
    const showing = options.showing ?? [];
    const values: (Uint8Array | number | string)[] = [tagHmac(this.#tagKey, tag)];
    if (showing.length > 0) values.push(JSON.stringify(showing.map((blob) => hex(blob).toUpperCase())));
    if (options.limit !== undefined) values.push(options.limit);

    const rows = this.#db.query(
      `SELECT e.doc_id, e.title_enc, e.created_at, e.updated_at, e.notebook_id
         FROM entries e
        WHERE e.deleted_at IS NULL
          AND (EXISTS (SELECT 1 FROM entry_tags t WHERE t.doc_id = e.doc_id AND t.tag_hmac = ?)${
            showing.length === 0
              ? ''
              : ' OR EXISTS (SELECT 1 FROM entry_blobs b WHERE b.doc_id = e.doc_id AND hex(b.blob_id) IN (SELECT value FROM json_each(?)))'
          })
        ORDER BY e.updated_at DESC${paged}`,
      values,
    );
    const tags = this.#tagsOf('e.deleted_at IS NULL');
    return rows.map((row) => {
      const docId = row[0] as Uint8Array;
      const notebook = row[4];
      return {
        docId,
        notebookId: notebook instanceof Uint8Array ? notebook : null,
        title: fromUtf8(this.#open(docId, row[1] as Uint8Array)),
        tags: tags.get(hex(docId)) ?? [],
        createdAt: row[2] as number,
        updatedAt: row[3] as number,
      };
    });
  }

  tagOverview(): { readonly name: string; readonly live: number; readonly trashed: number; readonly colour: TagColour | null }[] {
    const found = new Map<string, { name: string; live: number; trashed: number; colour: TagColour | null }>();
    for (const row of this.#db.query(
      `SELECT t.doc_id, t.tag_enc, t.tag_hmac, c.colour, e.deleted_at IS NULL
         FROM entry_tags t JOIN entries e ON e.doc_id = t.doc_id
         LEFT JOIN tag_colours c ON c.tag_hmac = t.tag_hmac
        WHERE e.purged_at IS NULL`,
    )) {
      const fingerprint = Array.from(row[2] as Uint8Array, (b) => b.toString(16)).join('');
      let tag = found.get(fingerprint);
      if (tag === undefined) {
        tag = {
          name: fromUtf8(this.#open(row[0] as Uint8Array, row[1] as Uint8Array)),
          live: 0,
          trashed: 0,
          colour: isTagColour(row[3]) ? row[3] : null,
        };
        found.set(fingerprint, tag);
      }
      if (Number(row[4]) === 1) tag.live += 1;
      else tag.trashed += 1;
    }
    return [...found.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  }

  tagUsage(tag: string): { readonly live: number; readonly trashed: number } {
    const row = this.#db.query(
      `SELECT COALESCE(SUM(CASE WHEN e.deleted_at IS NULL THEN 1 ELSE 0 END), 0),
              COALESCE(SUM(CASE WHEN e.deleted_at IS NULL THEN 0 ELSE 1 END), 0)
         FROM entry_tags t JOIN entries e ON e.doc_id = t.doc_id
        WHERE t.tag_hmac = ? AND e.purged_at IS NULL`,
      [tagHmac(this.#tagKey, tag)],
    )[0];
    return { live: Number(row?.[0] ?? 0), trashed: Number(row?.[1] ?? 0) };
  }

  removeTag(tag: string): number {
    const mac = tagHmac(this.#tagKey, tag);
    const carrying = this.#db
      .query(
        `SELECT t.doc_id, e.key_epoch FROM entry_tags t JOIN entries e ON e.doc_id = t.doc_id
          WHERE t.tag_hmac = ? AND e.purged_at IS NULL`,
        [mac],
      )
      .map((row) => ({ docId: row[0] as Uint8Array, keyEpoch: row[1] as number }));
    if (carrying.length === 0) return 0;

    transact(this.#db, () => {
      for (const { docId, keyEpoch } of carrying) {
        const hlc = this.#clock.send();
        this.#db.run('DELETE FROM entry_tags WHERE doc_id = ? AND tag_hmac = ?', [docId, mac]);
        this.#retagNotes(docId, keyEpoch, tag, null);
        this.#db.run(
          'UPDATE entries SET hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = ? WHERE doc_id = ?',
          [hlc.wallMs, hlc.counter, hlc.deviceId, true, docId],
        );
      }
      this.#sweepTagColours();
    });
    return carrying.length;
  }

  renameTag(from: string, to: string): number {
    const fromMac = tagHmac(this.#tagKey, from);
    const toMac = tagHmac(this.#tagKey, to);
    const carrying = this.#db
      .query(
        `SELECT t.doc_id, e.key_epoch FROM entry_tags t JOIN entries e ON e.doc_id = t.doc_id
          WHERE t.tag_hmac = ? AND e.purged_at IS NULL`,
        [fromMac],
      )
      .map((row) => ({ docId: row[0] as Uint8Array, keyEpoch: row[1] as number }));
    if (carrying.length === 0) return 0;

    transact(this.#db, () => {
      this.#db.run(
        `INSERT OR IGNORE INTO tag_colours (tag_hmac, colour)
           SELECT ?, colour FROM tag_colours WHERE tag_hmac = ?`,
        [toMac, fromMac],
      );
      moveTagIcon(this.#pinContext(), fromMac, toMac);
      for (const { docId, keyEpoch } of carrying) {
        const hlc = this.#clock.send();
        this.#db.run('DELETE FROM entry_tags WHERE doc_id = ? AND tag_hmac = ?', [docId, fromMac]);
        this.#db.run(
          'INSERT OR IGNORE INTO entry_tags (doc_id, tag_enc, tag_hmac) VALUES (?, ?, ?)',
          [docId, this.#seal(docId, keyEpoch, utf8(to)), toMac],
        );
        this.#retagNotes(docId, keyEpoch, from, to);
        this.#db.run(
          'UPDATE entries SET hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = ? WHERE doc_id = ?',
          [hlc.wallMs, hlc.counter, hlc.deviceId, true, docId],
        );
      }
      this.#sweepTagColours();
    });
    return carrying.length;
  }

  fieldUsage(fieldId: string): number {
    return this.#holding(fieldId).length;
  }

  #holding(fieldId: string): { docId: Uint8Array; keyEpoch: number; bodyState: Uint8Array }[] {
    return this.#db
      .query('SELECT doc_id, key_epoch, body_state_enc FROM entries WHERE purged_at IS NULL')
      .map((row) => {
        const docId = row[0] as Uint8Array;
        return { docId, keyEpoch: row[1] as number, bodyState: this.#open(docId, row[2] as Uint8Array) };
      })
      .filter((entry) => Object.hasOwn(fieldValuesOf(entry.bodyState), fieldId));
  }

  removeFieldValues(fieldId: string): number {
    const holding = this.#holding(fieldId);
    const changed: Uint8Array[] = [];
    for (const { docId, keyEpoch, bodyState } of holding) {
      const next = withFieldValues(bodyState, { [fieldId]: null });
      if (next === null) continue;
      const hlc = this.#clock.send();
      this.#db.run(
        'UPDATE entries SET body_state_enc = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = ? WHERE doc_id = ?',
        [this.#seal(docId, keyEpoch, next), hlc.wallMs, hlc.counter, hlc.deviceId, true, docId],
      );
      changed.push(docId);
    }
    this.#reindexMany(changed);
    return holding.length;
  }

  writeBodyKeepingDates(docId: Uint8Array, bodyState: Uint8Array): boolean {
    const existing = this.#db.query(
      'SELECT key_epoch FROM entries WHERE doc_id = ? AND purged_at IS NULL',
      [docId],
    )[0];
    if (existing === undefined) return false;
    const hlc = this.#clock.send();
    this.#db.run(
      'UPDATE entries SET body_state_enc = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = ? WHERE doc_id = ?',
      [this.#seal(docId, existing[0] as number, withoutDeletedText(bodyState)), hlc.wallMs, hlc.counter, hlc.deviceId, true, docId],
    );
    const current = this.get(docId);
    if (current !== null && current.deletedAt === null) this.#indexEntry(docId, current.title, current.bodyState);
    return true;
  }

  update(docId: Uint8Array, patch: UpdateEntry, options: { readonly keepVersion?: VersionReason } = {}): boolean {
    const existing = this.#db.query(
      'SELECT key_epoch FROM entries WHERE doc_id = ? AND purged_at IS NULL',
      [docId],
    )[0];
    if (existing === undefined) return false;
    const keyEpoch = existing[0] as number;

    transact(this.#db, () => {
      if (options.keepVersion !== undefined && (options.keepVersion === 'import' || readWriting(this.#db).keepVersions)) {
        this.#keepVersion(docId, keyEpoch, options.keepVersion, patch);
      }
      this.#write(docId, keyEpoch, patch);
    });
    return true;
  }

  #retagNotes(docId: Uint8Array, keyEpoch: number, from: string, to: string | null): void {
    const current = this.get(docId);
    if (current === null || current.bodyState.length === 0) return;
    let doc;
    try {
      doc = documentFrom(current.bodyState);
    } catch {
      return;
    }
    if (!markdown.retagNotes(doc, from, to)) return;
    this.#db.run('UPDATE entries SET body_state_enc = ? WHERE doc_id = ?', [this.#seal(docId, keyEpoch, encodeState(doc)), docId]);
  }

  #write(docId: Uint8Array, keyEpoch: number, patch: UpdateEntry): void {
    const hlc = this.#clock.send();
    const now = this.#nowMs();
    const sets: string[] = [];
    const values: (null | number | boolean | Uint8Array)[] = [];
    if (patch.title !== undefined) {
      sets.push('title_enc = ?');
      values.push(this.#seal(docId, keyEpoch, utf8(patch.title)));
    }
    if (patch.bodyState !== undefined) {
      sets.push('body_state_enc = ?');
      values.push(this.#seal(docId, keyEpoch, withoutDeletedText(patch.bodyState)));
    }
    sets.push('hlc_ts_ms = ?', 'hlc_counter = ?', 'hlc_device_id = ?', 'dirty = ?', 'updated_at = ?');
    values.push(hlc.wallMs, hlc.counter, hlc.deviceId, true, now);

    this.#db.run(`UPDATE entries SET ${sets.join(', ')} WHERE doc_id = ?`, [...values, docId]);
    if (patch.tags !== undefined) this.#writeTags(docId, keyEpoch, patch.tags);

    const current = this.get(docId);
    if (current !== null) this.#indexEntry(docId, current.title, current.bodyState);
  }

  setDates(docId: Uint8Array, dates: SetEntryDates): boolean {
    const existing = this.#db.query(
      'SELECT 1 FROM entries WHERE doc_id = ? AND purged_at IS NULL',
      [docId],
    )[0];
    if (existing === undefined) return false;
    if (dates.createdAt === undefined && dates.updatedAt === undefined) return true;

    const hlc = this.#clock.send();
    const sets: string[] = [];
    const values: (null | number | boolean | Uint8Array)[] = [];
    if (dates.createdAt !== undefined) {
      sets.push('created_at = ?');
      values.push(dates.createdAt);
    }
    if (dates.updatedAt !== undefined) {
      sets.push('updated_at = ?');
      values.push(dates.updatedAt);
    }
    sets.push('hlc_ts_ms = ?', 'hlc_counter = ?', 'hlc_device_id = ?', 'dirty = ?');
    values.push(hlc.wallMs, hlc.counter, hlc.deviceId, true);

    this.#db.run(`UPDATE entries SET ${sets.join(', ')} WHERE doc_id = ?`, [...values, docId]);
    return true;
  }

  #keepVersion(docId: Uint8Array, keyEpoch: number, reason: VersionReason, patch: UpdateEntry): void {
    const current = this.get(docId);
    if (current === null) return;
    const titleChanges = patch.title !== undefined && patch.title !== current.title;
    const bodyChanges = patch.bodyState !== undefined && !sameBytes(withoutDeletedText(patch.bodyState), current.bodyState);
    if (!titleChanges && !bodyChanges) return;
    const next = { title: patch.title ?? current.title, bodyState: patch.bodyState ?? current.bodyState };
    if (!anyChange(entryChanges(current, next))) return;
    if (textOf(documentFrom(normalizeBodyState(current.bodyState))) === '') return;
    this.#insertVersion(docId, keyEpoch, reason, current.title, current.bodyState);
  }

  #insertVersion(docId: Uint8Array, keyEpoch: number, reason: VersionReason, title: string, bodyState: Uint8Array): void {
    const titleBytes = utf8(title);
    const last = this.#db.query('SELECT MAX(taken_at) FROM entry_versions WHERE doc_id = ?', [docId])[0]?.[0];
    const now = Math.max(this.#nowMs(), typeof last === 'number' ? last + 1 : 0);
    this.#db.run(
      `INSERT INTO entry_versions
         (version_id, doc_id, taken_at, reason, key_epoch, title_enc, body_state_enc, byte_length)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        this.#randomBytes(16),
        docId,
        now,
        reason,
        keyEpoch,
        this.#seal(docId, keyEpoch, titleBytes),
        this.#seal(docId, keyEpoch, bodyState),
        titleBytes.length + bodyState.length,
      ],
    );
    this.#db.run(
      `DELETE FROM entry_versions
        WHERE doc_id = ? AND taken_at < ?
          AND version_id NOT IN (
            SELECT version_id FROM entry_versions WHERE doc_id = ?
             ORDER BY taken_at DESC, version_id DESC LIMIT ?)`,
      [docId, now - KEEP_VERSIONS_FOR_MS, docId, KEEP_VERSIONS],
    );
  }

  importIdFor(source: string): Uint8Array {
    return importDocId(this.#vaultId, source);
  }

  versions(docId: Uint8Array): VersionSummary[] {
    return this.#db
      .query(
        `SELECT v.version_id, v.taken_at, v.reason, v.byte_length
           FROM entry_versions v JOIN entries e ON e.doc_id = v.doc_id
          WHERE v.doc_id = ? AND e.purged_at IS NULL
          ORDER BY v.taken_at DESC, v.version_id DESC`,
        [docId],
      )
      .map((row) => ({
        versionId: row[0] as Uint8Array,
        takenAt: row[1] as number,
        reason: isVersionReason(row[2]) ? row[2] : 'session',
        byteLength: row[3] as number,
      }));
  }

  version(docId: Uint8Array, versionId: Uint8Array): Version | null {
    const row = this.#db.query(
      `SELECT v.taken_at, v.reason, v.byte_length, v.title_enc, v.body_state_enc
         FROM entry_versions v JOIN entries e ON e.doc_id = v.doc_id
        WHERE v.doc_id = ? AND v.version_id = ? AND e.purged_at IS NULL`,
      [docId, versionId],
    )[0];
    if (row === undefined) return null;
    return {
      versionId,
      takenAt: row[0] as number,
      reason: isVersionReason(row[1]) ? row[1] : 'session',
      byteLength: row[2] as number,
      title: fromUtf8(this.#open(docId, row[3] as Uint8Array)),
      bodyState: normalizeBodyState(withoutDeletedText(this.#open(docId, row[4] as Uint8Array))),
    };
  }

  restoreVersion(docId: Uint8Array, versionId: Uint8Array): boolean {
    const version = this.version(docId, versionId);
    const current = this.get(docId);
    if (version === null || current === null || current.deletedAt !== null) return false;
    transact(this.#db, () => {
      this.#insertVersion(docId, current.keyEpoch, 'restore', current.title, current.bodyState);
      this.#write(docId, current.keyEpoch, {
        title: version.title,
        bodyState: withBodyOf(current.bodyState, version.bodyState),
      });
    });
    return true;
  }

  forgetVersion(docId: Uint8Array, versionId: Uint8Array): boolean {
    return this.#db.run('DELETE FROM entry_versions WHERE doc_id = ? AND version_id = ?', [docId, versionId]).changes > 0;
  }

  forgetVersions(docId: Uint8Array): number {
    return this.#db.run('DELETE FROM entry_versions WHERE doc_id = ?', [docId]).changes;
  }

  forgetAllVersions(): number {
    return this.#db.run('DELETE FROM entry_versions', []).changes;
  }

  versionUsageByEntry(limit: number): {
    readonly docId: Uint8Array;
    readonly title: string;
    readonly trashed: boolean;
    readonly count: number;
    readonly byteLength: number;
  }[] {
    const rows = this.#db.query(
      `SELECT doc_id, count(*), COALESCE(SUM(byte_length), 0) FROM entry_versions
        GROUP BY doc_id ORDER BY 3 DESC, 2 DESC LIMIT ?`,
      [limit],
    );
    const out: { docId: Uint8Array; title: string; trashed: boolean; count: number; byteLength: number }[] = [];
    for (const row of rows) {
      const docId = row[0] as Uint8Array;
      const entry = this.get(docId);
      if (entry === null) continue;
      out.push({ docId, title: entry.title, trashed: entry.deletedAt !== null, count: Number(row[1]), byteLength: Number(row[2]) });
    }
    return out;
  }

  trashUsage(of: TrashScope = {}): { readonly count: number; readonly byteLength: number } {
    const [narrow, args] = trashScope(of);
    const row = this.#db.query(
      `SELECT count(*), COALESCE(SUM(length(title_enc) + length(body_state_enc)), 0)
         FROM entries WHERE deleted_at IS NOT NULL AND purged_at IS NULL${narrow}`,
      args,
    )[0];
    return { count: Number(row?.[0] ?? 0), byteLength: Number(row?.[1] ?? 0) };
  }

  trashedIdsIn(of: TrashScope = {}): Uint8Array[] {
    const [narrow, args] = trashScope(of);
    return this.#db
      .query(`SELECT doc_id FROM entries WHERE deleted_at IS NOT NULL AND purged_at IS NULL${narrow}`, args)
      .map((row) => row[0] as Uint8Array);
  }

  versionUsage(): { readonly count: number; readonly byteLength: number } {
    const row = this.#db.query('SELECT count(*), COALESCE(SUM(byte_length), 0) FROM entry_versions')[0];
    return { count: Number(row?.[0] ?? 0), byteLength: Number(row?.[1] ?? 0) };
  }

  softDelete(docId: Uint8Array, trashedWith?: Uint8Array): boolean {
    const hlc = this.#clock.send();
    const now = this.#nowMs();
    const result = this.#db.run(
      `UPDATE entries
          SET deleted_at = ?, trashed_with = ?, hlc_ts_ms = ?, hlc_counter = ?,
              hlc_device_id = ?, dirty = ?, updated_at = ?
        WHERE doc_id = ? AND deleted_at IS NULL`,
      [now, trashedWith ?? null, hlc.wallMs, hlc.counter, hlc.deviceId, true, now, docId],
    );
    if (result.changes > 0) this.#unindexEntry(docId);
    return result.changes > 0;
  }

  presence(docIds: readonly Uint8Array[]): Map<string, 'live' | 'trashed'> {
    const out = new Map<string, 'live' | 'trashed'>();
    if (docIds.length === 0) return out;
    const wanted = new Set(docIds.map((id) => hex(id)));
    for (const row of this.#db.query('SELECT doc_id, deleted_at FROM entries WHERE purged_at IS NULL')) {
      const key = hex(row[0] as Uint8Array);
      if (wanted.has(key)) out.set(key, row[1] === null ? 'live' : 'trashed');
    }
    return out;
  }

  trashedIds(options: { readonly before?: number } = {}): Uint8Array[] {
    const cutoff = options.before === undefined ? '' : ' AND deleted_at < ?';
    return this.#db
      .query(
        `SELECT doc_id FROM entries WHERE deleted_at IS NOT NULL AND purged_at IS NULL${cutoff}`,
        options.before === undefined ? [] : [options.before],
      )
      .map((row) => row[0] as Uint8Array);
  }

  // Removes the row: nothing is kept to say the entry existed.
  purge(docId: Uint8Array): boolean {
    if (this.#db.query('SELECT 1 FROM entries WHERE doc_id = ?', [docId]).length === 0) return false;

    transact(this.#db, () => {
      this.#db.run('DELETE FROM entries WHERE doc_id = ?', [docId]);
      this.#db.run('DELETE FROM entry_tags WHERE doc_id = ?', [docId]);
      this.#db.run('DELETE FROM entry_versions WHERE doc_id = ?', [docId]);
      this.#db.run('DELETE FROM entry_blobs WHERE doc_id = ?', [docId]);
      this.#sweepTagColours();
      this.#unindexEntry(docId);
      unpinPurged(this.#pinContext(), [docId]);
    });
    return true;
  }

  restore(docId: Uint8Array): boolean {
    const hlc = this.#clock.send();
    const now = this.#nowMs();
    const result = this.#db.run(
      `UPDATE entries
          SET deleted_at = NULL, trashed_with = NULL, hlc_ts_ms = ?, hlc_counter = ?,
              hlc_device_id = ?, dirty = ?, updated_at = ?
        WHERE doc_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL`,
      [hlc.wallMs, hlc.counter, hlc.deviceId, true, now, docId],
    );
    if (result.changes > 0) {
      const restored = this.get(docId);
      if (restored !== null) this.#indexEntry(docId, restored.title, restored.bodyState);
    }
    return result.changes > 0;
  }

  search(query: string, options: { readonly limit?: number } = {}): SearchHit[] {
    if (query.trim() === '') return [];
    return this.find({ q: query, limit: options.limit }).hits;
  }

  find(filters: SearchFilters): { readonly hits: SearchHit[]; readonly total: number } {
    const words = (filters.q ?? '').trim();
    const expression = words === '' ? '' : ftsQuery(words);
    if (words !== '' && expression === '') return { hits: [], total: 0 };

    const where: string[] = ['e.deleted_at IS NULL', 'e.purged_at IS NULL'];
    const values: (Uint8Array | number | string)[] = [];
    if (expression !== '') {
      where.unshift('entries_fts MATCH ?');
      values.push(expression);
    }
    const notebooks = filters.notebooks ?? [];
    if (notebooks.length > 0) {
      where.push(`e.notebook_id IN (${notebooks.map(() => '?').join(', ')})`);
      values.push(...notebooks);
    }
    for (const tag of filters.tags ?? []) {
      const showing = filters.tagFiles?.get(tag) ?? [];
      if (showing.length === 0) {
        where.push('EXISTS (SELECT 1 FROM entry_tags t WHERE t.doc_id = e.doc_id AND t.tag_hmac = ?)');
        values.push(tagHmac(this.#tagKey, tag));
      } else {
        where.push(
          '(EXISTS (SELECT 1 FROM entry_tags t WHERE t.doc_id = e.doc_id AND t.tag_hmac = ?) OR ' +
            'EXISTS (SELECT 1 FROM entry_blobs b WHERE b.doc_id = e.doc_id AND hex(b.blob_id) IN (SELECT value FROM json_each(?))))',
        );
        values.push(tagHmac(this.#tagKey, tag), JSON.stringify(showing.map((blob) => hex(blob).toUpperCase())));
      }
    }
    for (const field of filters.fields ?? []) {
      if (field.value === undefined) {
        where.push('EXISTS (SELECT 1 FROM entry_fields x WHERE x.doc_id = e.doc_id AND x.field_id = ?)');
        values.push(unhexId(field.fieldId));
      } else {
        where.push('EXISTS (SELECT 1 FROM entry_fields x WHERE x.doc_id = e.doc_id AND x.field_id = ? AND x.value_hmac = ?)');
        values.push(unhexId(field.fieldId), fieldHmac(this.#fieldKey, field.fieldId, field.value));
      }
    }
    const dated = filters.dateField === 'updated' ? 'e.updated_at' : 'e.created_at';
    if (filters.from !== undefined) {
      where.push(`${dated} >= ?`);
      values.push(filters.from);
    }
    if (filters.to !== undefined) {
      where.push(`${dated} < ?`);
      values.push(filters.to);
    }
    if (filters.blobs !== undefined) {
      where.push(
        'EXISTS (SELECT 1 FROM entry_blobs b WHERE b.doc_id = e.doc_id AND hex(b.blob_id) IN (SELECT value FROM json_each(?)))',
      );
      values.push(JSON.stringify(filters.blobs.map((blob) => hex(blob).toUpperCase())));
    }

    const from =
      expression === ''
        ? 'FROM entries e'
        : 'FROM entries_fts f JOIN entries e ON e.doc_id = f.doc_id';
    const clause = `${from} WHERE ${where.join(' AND ')}`;
    const total = Number(this.#db.query(`SELECT count(*) ${clause}`, values)[0]?.[0] ?? 0);

    const rows = this.#db.query(
      expression === ''
        ? `SELECT e.doc_id, '' AS snip, 0 AS score, e.created_at, e.updated_at, e.notebook_id, e.title_enc
             ${clause}
            ORDER BY ${dated} DESC
            LIMIT ? OFFSET ?`
        : `SELECT f.doc_id,
                  snippet(entries_fts, 2, '${MATCH_OPEN}', '${MATCH_CLOSE}', '…', 12) AS snip,
                  bm25(entries_fts, 0, 10, 1) AS score,
                  e.created_at, e.updated_at, e.notebook_id, e.title_enc
             ${clause}
            ORDER BY score
            LIMIT ? OFFSET ?`,
      [...values, filters.limit ?? 50, filters.offset ?? 0],
    );

    const previews = expression === '' ? this.previews(rows.map((row) => row[0] as Uint8Array)) : null;
    const tags = this.#tagsOf('e.deleted_at IS NULL');
    const hits = rows.map((row) => {
      const docId = row[0] as Uint8Array;
      const notebook = row[5];
      return {
        docId,
        title: fromUtf8(this.#open(docId, row[6] as Uint8Array)),
        tags: tags.get(hex(docId)) ?? [],
        createdAt: row[3] as number,
        updatedAt: row[4] as number,
        notebookId: notebook instanceof Uint8Array ? notebook : null,
        ...this.#snippetOf(docId, previews === null ? String(row[1]) : null, previews?.get(hex(docId))?.excerpt ?? ''),
        score: row[2] as number,
      };
    });
    return { hits, total };
  }

  #snippetOf(docId: Uint8Array, snippet: string | null, excerpt: string): { snippet: string; inNote?: true } {
    if (snippet === null) return { snippet: excerpt };
    const marked = [...snippet.matchAll(new RegExp(`${MATCH_OPEN}([^${MATCH_CLOSE}]*)${MATCH_CLOSE}`, 'g'))]
      .map((m) => (m[1] as string).trim())
      .filter((word) => word !== '');
    if (marked.length === 0) return { snippet };
    const entry = this.get(docId);
    if (entry === null || entry.bodyState.length === 0) return { snippet };
    try {
      const doc = documentFrom(entry.bodyState);
      const notes = markdown.notesTextOf(doc);
      if (notes === '') return { snippet };
      const writing = textOf(doc).toLowerCase();
      const lower = notes.toLowerCase();
      const words = marked.map((word) => word.toLowerCase());
      if (!words.every((word) => lower.includes(word)) || words.some((word) => writing.includes(word))) return { snippet };
      return { snippet: noteSnippet(notes, words), inNote: true };
    } catch {
      return { snippet };
    }
  }

  reindex(): number {
    const rows = this.#db.query('SELECT doc_id FROM entries WHERE deleted_at IS NULL');
    transact(this.#db, () => {
      this.#db.exec('DELETE FROM entries_fts');
      this.#db.exec('DELETE FROM entry_fields');
      for (const row of rows) {
        const docId = row[0] as Uint8Array;
        const entry = this.get(docId);
        if (entry !== null) this.#indexEntry(docId, entry.title, entry.bodyState);
      }
    });
    return rows.length;
  }

  reindexIfEmpty(): number {
    const indexed = Number(this.#db.query('SELECT count(*) FROM entries_fts')[0]?.[0] ?? 0);
    if (indexed > 0) return 0;
    const live = Number(
      this.#db.query('SELECT count(*) FROM entries WHERE deleted_at IS NULL')[0]?.[0] ?? 0,
    );
    return live === 0 ? 0 : this.reindex();
  }

  reindexFieldsIfEmpty(): number {
    const rows = Number(this.#db.query('SELECT count(*) FROM entry_fields')[0]?.[0] ?? 0);
    if (rows > 0) return 0;
    const defined = Number(this.#db.query('SELECT count(*) FROM fields WHERE deleted_at IS NULL')[0]?.[0] ?? 0);
    if (defined === 0) return 0;
    let filled = 0;
    transact(this.#db, () => {
      for (const row of this.#db.query('SELECT doc_id FROM entries WHERE deleted_at IS NULL AND purged_at IS NULL')) {
        const docId = row[0] as Uint8Array;
        const entry = this.get(docId);
        if (entry === null) continue;
        for (const [fieldId, mac] of fieldLookupRows(this.#fieldKey, entry.bodyState)) {
          this.#db.run('INSERT OR IGNORE INTO entry_fields (doc_id, field_id, value_hmac) VALUES (?, ?, ?)', [docId, fieldId, mac]);
          filled += 1;
        }
      }
    });
    return filled;
  }

  stampOf(docId: Uint8Array): HlcTimestamp | null {
    const row = this.#db.query(
      'SELECT hlc_ts_ms, hlc_counter, hlc_device_id FROM entries WHERE doc_id = ?',
      [docId],
    )[0];
    if (row === undefined) return null;
    return { wallMs: row[0] as number, counter: row[1] as number, deviceId: row[2] as Uint8Array };
  }
}

export function ftsQuery(input: string): string {
  const quoted: string[] = [];
  for (const match of input.matchAll(/"([^"]*)"?|(\S+)/g)) {
    const phrase = match[1] !== undefined;
    const raw = (phrase ? match[1] : match[2]) ?? '';
    const after = input.slice((match.index ?? 0) + match[0].length);
    const prefix = phrase ? after.startsWith('*') : raw.endsWith('*');
    const bare = (phrase ? raw : prefix ? raw.slice(0, -1) : raw).trim().replace(/"/g, '""');
    if (bare === '' || /^\*+$/.test(bare)) continue;
    quoted.push(prefix ? `"${bare}"*` : `"${bare}"`);
  }
  return quoted.join(' ').trim();
}

function noteSnippet(notes: string, words: readonly string[]): string {
  const tokens = notes.split(/\s+/).filter((t) => t !== '');
  const hit = (token: string): boolean => words.some((word) => token.toLowerCase().includes(word));
  const first = Math.max(0, tokens.findIndex(hit));
  const from = Math.max(0, first - 4);
  const to = Math.min(tokens.length, from + 12);
  const marked = tokens.slice(from, to).map((token) => {
    if (!hit(token)) return token;
    const at = words.map((word) => ({ word, i: token.toLowerCase().indexOf(word) })).find((w) => w.i >= 0)!;
    return `${token.slice(0, at.i)}${MATCH_OPEN}${token.slice(at.i, at.i + at.word.length)}${MATCH_CLOSE}${token.slice(at.i + at.word.length)}`;
  });
  return `${from > 0 ? '…' : ''}${marked.join(' ')}${to < tokens.length ? '…' : ''}`;
}

export const MATCH_OPEN = '\uE000';
export const MATCH_CLOSE = '\uE001';

export interface SearchFilters {
  readonly q?: string | undefined;
  readonly notebooks?: readonly Uint8Array[] | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly tagFiles?: ReadonlyMap<string, readonly Uint8Array[]> | undefined;
  readonly dateField?: 'created' | 'updated' | undefined;
  readonly from?: number | undefined;
  readonly to?: number | undefined;
  readonly blobs?: readonly Uint8Array[] | undefined;
  readonly fields?: readonly { readonly fieldId: string; readonly value?: string | undefined }[] | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export function indexableText(bodyState: Uint8Array): string {
  if (bodyState.length === 0) return '';
  try {
    const fields = fieldTextOf(bodyState);
    const doc = documentFrom(bodyState);
    return [textOf(doc), fields, markdown.notesTextOf(doc)].filter((part, i) => i === 0 || part !== '').join('\n\n');
  } catch {
    return '';
  }
}

export function fieldLookupRows(fieldKey: Uint8Array, bodyState: Uint8Array): [Uint8Array, Uint8Array][] {
  const rows: [Uint8Array, Uint8Array][] = [];
  for (const [fieldId, value] of Object.entries(fieldValuesOf(bodyState))) {
    if (!/^[0-9a-f]{32}$/.test(fieldId)) continue;
    for (const term of fieldLookupTerms(value)) rows.push([unhexId(fieldId), fieldHmac(fieldKey, fieldId, term)]);
  }
  return rows;
}

function unhexId(id: string): Uint8Array {
  return Uint8Array.from(id.match(/../g) ?? [], (b) => parseInt(b, 16));
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, i) => byte === b[i]);
}
