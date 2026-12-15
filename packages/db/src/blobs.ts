import {
  BLOB_CHUNK_BYTES,
  BLOB_ID_BYTES,
  CHUNK_BYTES,
  resealChunks,
  NONCE_BYTES,
  TAG_BYTES,
  blobId,
  chunkCount,
  fromUtf8,
  metadataStateOf,
  openBlob,
  openRecord,
  sealBlob,
  sealRecord,
  utf8,
  type MetadataState,
  type RandomBytesFn,
} from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import { transact } from './transaction.js';

const hex = (bytes: Uint8Array): string =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export interface Attachment {
  readonly blobId: Uint8Array;
  readonly mediaType: string;
  readonly byteLength: number;
}

export type StoredAs = 'as-supplied' | 'high' | 'balanced' | 'maximum' | 'custom';

const STORED_AS: readonly string[] = ['as-supplied', 'high', 'balanced', 'maximum', 'custom'];

function asStoredAs(value: string): StoredAs | null {
  return STORED_AS.includes(value) ? (value as StoredAs) : null;
}

const METADATA_STATES: readonly string[] = ['present', 'clean', 'unreadable', 'unsupported'];

function asMetadataState(value: string): MetadataState | null {
  return METADATA_STATES.includes(value) ? (value as MetadataState) : null;
}

export const ATTACHMENT_NAME_MAX = 255;

export function cleanName(name: string): string | null {
  // eslint-disable-next-line no-control-regex
  const kept = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, ATTACHMENT_NAME_MAX).trim();
  return kept === '' ? null : kept;
}

export const ATTACHMENT_DESCRIPTION_MAX = 2000;
export const ATTACHMENT_TAGS_MAX = 64;
export const ATTACHMENT_TAG_MAX = 128;

export interface AttachmentDetails {
  readonly description: string | null;
  readonly tags: readonly string[];
  readonly source: { readonly kind: 'web'; readonly address: string; readonly savedAt: number } | null;
}

export const NO_DETAILS: AttachmentDetails = Object.freeze({ description: null, tags: Object.freeze([]), source: null });

export function cleanDetails(raw: unknown): AttachmentDetails {
  if (typeof raw !== 'object' || raw === null) return NO_DETAILS;
  const row = raw as Record<string, unknown>;
  const text = typeof row['description'] === 'string'
    // eslint-disable-next-line no-control-regex
    ? row['description'].replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').trim().slice(0, ATTACHMENT_DESCRIPTION_MAX).trim()
    : '';
  const tags: string[] = [];
  if (Array.isArray(row['tags'])) {
    for (const tag of row['tags']) {
      if (typeof tag !== 'string') continue;
      const kept = tag.trim().slice(0, ATTACHMENT_TAG_MAX);
      if (kept !== '' && !tags.includes(kept) && tags.length < ATTACHMENT_TAGS_MAX) tags.push(kept);
    }
  }
  const src = row['source'] as Record<string, unknown> | null | undefined;
  const source =
    typeof src === 'object' && src !== null && src['kind'] === 'web' && typeof src['address'] === 'string' &&
    /^https?:\/\//i.test(src['address']) && src['address'].length <= 2048
      ? { kind: 'web' as const, address: src['address'], savedAt: typeof src['savedAt'] === 'number' && Number.isFinite(src['savedAt']) ? src['savedAt'] : 0 }
      : null;
  return { description: text === '' ? null : text, tags, source };
}

export const PAGE_RESERVE_BYTES = 48;

export function storedBytesOf(byteLength: number, chunkBytes: number, pageSize: number): number {
  if (!(pageSize > PAGE_RESERVE_BYTES + 64) || !(chunkBytes > 0)) return byteLength;
  const sealing = NONCE_BYTES + TAG_BYTES;
  const row = 30;
  const usable = pageSize - PAGE_RESERVE_BYTES;
  const local = Math.floor(((usable - 12) * 32) / 255) - 23;
  const chunks = byteLength === 0 ? 1 : Math.ceil(byteLength / chunkBytes);
  let pages = 0;
  for (let i = 0; i < chunks; i += 1) {
    const payload = Math.max(0, Math.min(chunkBytes, byteLength - i * chunkBytes)) + sealing + row;
    pages += payload <= usable - 35 ? payload / usable : Math.ceil((payload - local) / (usable - 4)) + local / usable;
  }
  return Math.round(pages * pageSize);
}

export interface StoredAttachment {
  readonly blobId: Uint8Array;
  readonly mediaType: string;
  readonly byteLength: number;
  readonly createdAt: number;
  readonly storedAs: StoredAs | null;
  readonly metadata: MetadataState | null;
  readonly name: string | null;
  readonly details: AttachmentDetails;
  readonly storedBytes: number;
  readonly repackSavesBytes: number;
  readonly references: number;
}

export interface BlobRepositoryOptions {
  readonly db: SqlDriver;
  readonly blobKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
  readonly measureMetadata?: (plaintext: Uint8Array) => MetadataState;
}

export class BlobRepository {
  readonly #db: SqlDriver;
  readonly #blobKey: Uint8Array;
  readonly #vaultId: Uint8Array;
  readonly #randomBytes: RandomBytesFn;
  readonly #nowMs: () => number;
  readonly #measure: (plaintext: Uint8Array) => MetadataState;

  constructor(options: BlobRepositoryOptions) {
    this.#measure = options.measureMetadata ?? metadataStateOf;
    this.#db = options.db;
    this.#blobKey = options.blobKey;
    this.#vaultId = options.vaultId;
    this.#randomBytes = options.randomBytes;
    this.#nowMs = options.nowMs;
  }

  holds(plaintext: Uint8Array): boolean {
    const id = blobId(this.#blobKey, plaintext);
    return this.#db.query('SELECT 1 FROM blobs WHERE blob_id = ?', [id])[0] !== undefined;
  }

  put(plaintext: Uint8Array, mediaType: string, storedAs?: StoredAs, name?: string): Attachment {
    const id = blobId(this.#blobKey, plaintext);

    const existing = this.#db.query('SELECT byte_length, name_enc FROM blobs WHERE blob_id = ?', [id])[0];
    if (existing !== undefined) {
      if (existing[1] === null && name !== undefined) this.rename(id, name);
      return { blobId: id, mediaType, byteLength: existing[0] as number };
    }
    const named = name === undefined ? null : cleanName(name);

    const sealed = sealBlob(this.#blobKey, plaintext, this.#randomBytes);
    const context = { vaultId: this.#vaultId, docId: id, keyEpoch: 0 };

    transact(this.#db, () => {
      this.#db.run(
        `INSERT INTO blobs (blob_id, wrapped_key, media_type_enc, byte_length, chunk_count, created_at, stored_as_enc, metadata_enc, name_enc)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          id,
          sealRecord(this.#blobKey, context, sealed.fileKey, this.#randomBytes),
          sealRecord(this.#blobKey, context, utf8(mediaType), this.#randomBytes),
          sealed.byteLength,
          sealed.chunks.length,
          this.#nowMs(),
          storedAs === undefined
            ? null
            : sealRecord(this.#blobKey, context, utf8(storedAs), this.#randomBytes),
          sealRecord(this.#blobKey, context, utf8(this.#measure(plaintext)), this.#randomBytes),
          named === null ? null : sealRecord(this.#blobKey, context, utf8(named), this.#randomBytes),
        ],
      );
      sealed.chunks.forEach((chunk, index) => {
        this.#db.run('INSERT INTO blob_chunks (blob_id, idx, data) VALUES (?, ?, ?)', [
          id,
          index,
          chunk,
        ]);
      });
    });

    return { blobId: id, mediaType, byteLength: sealed.byteLength };
  }

  mediaTypes(): { readonly blobId: Uint8Array; readonly mediaType: string }[] {
    const out: { blobId: Uint8Array; mediaType: string }[] = [];
    for (const row of this.#db.query('SELECT blob_id, media_type_enc FROM blobs', [])) {
      const blobId = row[0] as Uint8Array;
      try {
        out.push({ blobId, mediaType: fromUtf8(openRecord(this.#blobKey, { vaultId: this.#vaultId, docId: blobId }, row[1] as Uint8Array)) });
      } catch { /* ignored */ }
    }
    return out;
  }

  list(): StoredAttachment[] {
    const rows = this.#db.query(
      `SELECT b.blob_id, b.media_type_enc, b.byte_length, b.created_at, b.stored_as_enc,
              (SELECT COUNT(*) FROM entry_blobs eb WHERE eb.blob_id = b.blob_id), b.metadata_enc, b.name_enc,
              ${this.#hasDetails() ? 'b.details_enc' : 'NULL'},
              (SELECT length(c.data) FROM blob_chunks c WHERE c.blob_id = b.blob_id AND c.idx = 0)
       FROM blobs b
       ORDER BY b.byte_length DESC, b.created_at DESC`,
      [],
    );

    const pageSize = Number(this.#db.query('PRAGMA page_size')[0]?.[0] ?? 0);
    return rows.map((row) => {
      const id = row[0] as Uint8Array;
      const context = { vaultId: this.#vaultId, docId: id };
      const storedRaw = row[4] as Uint8Array | null;
      return {
        blobId: id,
        mediaType: fromUtf8(openRecord(this.#blobKey, context, row[1] as Uint8Array)),
        byteLength: row[2] as number,
        createdAt: row[3] as number,
        storedAs: storedRaw === null ? null : asStoredAs(fromUtf8(openRecord(this.#blobKey, context, storedRaw))),
        metadata: this.#openMetadata(id, row[6] as Uint8Array | null),
        name: this.#openName(id, row[7] as Uint8Array | null),
        details: this.#openDetails(id, row[8] as Uint8Array | null),
        ...this.#weigh(row[2] as number, Number(row[9] ?? 0), pageSize),
        references: row[5] as number,
      };
    });
  }

  get(id: Uint8Array): { readonly bytes: Uint8Array; readonly mediaType: string } | null {
    if (id.length !== BLOB_ID_BYTES) return null;
    const row = this.#db.query(
      'SELECT wrapped_key, media_type_enc, chunk_count FROM blobs WHERE blob_id = ?',
      [id],
    )[0];
    if (row === undefined) return null;

    const context = { vaultId: this.#vaultId, docId: id };
    const fileKey = openRecord(this.#blobKey, context, row[0] as Uint8Array);
    const mediaType = fromUtf8(openRecord(this.#blobKey, context, row[1] as Uint8Array));

    const chunks = this.#db
      .query('SELECT data FROM blob_chunks WHERE blob_id = ? ORDER BY idx', [id])
      .map((chunkRow) => chunkRow[0] as Uint8Array);

    const expected = row[2] as number;
    if (chunks.length !== expected) {
      throw new Error(
        `blob has ${String(chunks.length)} chunks, expected ${String(expected)}`,
      );
    }

    return { bytes: openBlob(fileKey, id, chunks), mediaType };
  }

  describe(id: Uint8Array): (Attachment & { readonly createdAt: number }) | null {
    const row = this.#db.query('SELECT media_type_enc, byte_length, created_at FROM blobs WHERE blob_id = ?', [
      id,
    ])[0];
    if (row === undefined) return null;
    return {
      blobId: id,
      mediaType: fromUtf8(
        openRecord(this.#blobKey, { vaultId: this.#vaultId, docId: id }, row[0] as Uint8Array),
      ),
      byteLength: row[1] as number,
      createdAt: row[2] as number,
    };
  }

  link(docId: Uint8Array, id: Uint8Array): void {
    this.#db.run('INSERT OR IGNORE INTO entry_blobs (doc_id, blob_id) VALUES (?, ?)', [docId, id]);
  }

  linkedTo(docId: Uint8Array): Uint8Array[] {
    return this.#db
      .query('SELECT blob_id FROM entry_blobs WHERE doc_id = ?', [docId])
      .map((row) => row[0] as Uint8Array);
  }

  #deleteBlob(id: Uint8Array): void {
    for (;;) {
      const next = this.#db.query('SELECT idx FROM blob_chunks WHERE blob_id = ? LIMIT 1', [id]);
      const idx = next[0]?.[0];
      if (idx === undefined) break;
      transact(this.#db, () => {
        this.#db.run('DELETE FROM blob_chunks WHERE blob_id = ? AND idx = ?', [
          id,
          idx as number,
        ]);
      });
    }
    transact(this.#db, () => {
      this.#db.run('DELETE FROM blobs WHERE blob_id = ?', [id]);
    });
  }

  removeMany(ids: readonly Uint8Array[]): {
    readonly deleted: Uint8Array[];
    readonly stillReferenced: Uint8Array[];
    readonly freedBytes: number;
  } {
    const deleted: Uint8Array[] = [];
    const stillReferenced: Uint8Array[] = [];
    let freedBytes = 0;

    for (const id of ids) {
      if (id.length !== BLOB_ID_BYTES) continue;
      const row = this.#db.query('SELECT byte_length FROM blobs WHERE blob_id = ?', [id])[0];
      if (row === undefined) continue;

      if (this.referenceCount(id) > 0) {
        stillReferenced.push(id);
        continue;
      }

      const size = row[0] as number;
      this.#deleteBlob(id);
      deleted.push(id);
      freedBytes += size;
    }

    return { deleted, stillReferenced, freedBytes };
  }

  reconcile(docId: Uint8Array, present: readonly Uint8Array[]): {
    readonly linked: number;
    readonly unlinked: number;
    readonly deleted: number;
  } {
    const wanted = new Set(present.map((id) => hex(id)));
    let linked = 0;
    let unlinked = 0;
    let deleted = 0;

    const orphaned: Uint8Array[] = [];
    transact(this.#db, () => {
      for (const id of this.linkedTo(docId)) {
        if (wanted.has(hex(id))) continue;
        this.#db.run('DELETE FROM entry_blobs WHERE doc_id = ? AND blob_id = ?', [docId, id]);
        unlinked++;
        if (this.referenceCount(id) === 0) orphaned.push(id);
      }

      const known = new Set(this.linkedTo(docId).map((id) => hex(id)));
      for (const id of present) {
        if (known.has(hex(id))) continue;
        if (this.get(id) === null) continue;
        this.#db.run('INSERT OR IGNORE INTO entry_blobs (doc_id, blob_id) VALUES (?, ?)', [
          docId,
          id,
        ]);
        linked++;
      }
    });

    for (const id of orphaned) {
      this.#deleteBlob(id);
      deleted++;
    }

    return { linked, unlinked, deleted };
  }

  storedAsOf(id: Uint8Array): StoredAs | null {
    const row = this.#db.query('SELECT stored_as_enc FROM blobs WHERE blob_id = ?', [id])[0];
    const sealed = row?.[0] as Uint8Array | null | undefined;
    if (sealed === null || sealed === undefined) return null;
    return asStoredAs(
      fromUtf8(openRecord(this.#blobKey, { vaultId: this.#vaultId, docId: id }, sealed)),
    );
  }

  metadataOf(id: Uint8Array): MetadataState | null {
    const row = this.#db.query('SELECT metadata_enc FROM blobs WHERE blob_id = ?', [id])[0];
    return this.#openMetadata(id, (row?.[0] as Uint8Array | null | undefined) ?? null);
  }

  measureMetadata(id: Uint8Array, plaintext: Uint8Array): MetadataState {
    const state = this.#measure(plaintext);
    const context = { vaultId: this.#vaultId, docId: id, keyEpoch: 0 };
    this.#db.run('UPDATE blobs SET metadata_enc = ? WHERE blob_id = ?', [
      sealRecord(this.#blobKey, context, utf8(state), this.#randomBytes),
      id,
    ]);
    return state;
  }

  nameOf(id: Uint8Array): string | null {
    const row = this.#db.query('SELECT name_enc FROM blobs WHERE blob_id = ?', [id])[0];
    return this.#openName(id, (row?.[0] as Uint8Array | null | undefined) ?? null);
  }

  rename(id: Uint8Array, name: string | null): boolean {
    if (!this.has(id)) return false;
    const named = name === null ? null : cleanName(name);
    const context = { vaultId: this.#vaultId, docId: id, keyEpoch: 0 };
    this.#db.run('UPDATE blobs SET name_enc = ? WHERE blob_id = ?', [
      named === null ? null : sealRecord(this.#blobKey, context, utf8(named), this.#randomBytes),
      id,
    ]);
    return true;
  }

  #detailsColumn: boolean | undefined;
  #hasDetails(): boolean {
    this.#detailsColumn ??= this.#db.query('PRAGMA table_info(blobs)').some((column) => column[1] === 'details_enc');
    return this.#detailsColumn;
  }

  detailsOf(id: Uint8Array): AttachmentDetails {
    if (!this.#hasDetails()) return NO_DETAILS;
    const row = this.#db.query('SELECT details_enc FROM blobs WHERE blob_id = ?', [id])[0];
    return this.#openDetails(id, (row?.[0] as Uint8Array | null | undefined) ?? null);
  }

  setDetails(id: Uint8Array, patch: Partial<AttachmentDetails>): AttachmentDetails | null {
    if (!this.has(id) || !this.#hasDetails()) return null;
    const given = Object.fromEntries(Object.entries(patch).filter(([, value]) => value !== undefined));
    const next = cleanDetails({ ...this.detailsOf(id), ...given });
    const empty = next.description === null && next.tags.length === 0 && next.source === null;
    const context = { vaultId: this.#vaultId, docId: id, keyEpoch: 0 };
    this.#db.run('UPDATE blobs SET details_enc = ? WHERE blob_id = ?', [
      empty ? null : sealRecord(this.#blobKey, context, utf8(JSON.stringify(next)), this.#randomBytes),
      id,
    ]);
    return next;
  }

  fileTagsByEntry(): Map<string, string[]> {
    const out = new Map<string, string[]>();
    for (const [tag, ids] of this.filesByTag()) {
      for (const id of ids) {
        for (const docId of this.entriesShowing(id)) {
          const key = hex(docId);
          const had = out.get(key) ?? [];
          if (!had.includes(tag)) out.set(key, [...had, tag]);
        }
      }
    }
    return out;
  }

  static cutAt(byteLength: number, firstSealed: number): number {
    const first = firstSealed - NONCE_BYTES - TAG_BYTES;
    return byteLength > BLOB_CHUNK_BYTES && first > BLOB_CHUNK_BYTES ? CHUNK_BYTES : BLOB_CHUNK_BYTES;
  }

  #weigh(byteLength: number, firstSealed: number, pageSize: number): { storedBytes: number; repackSavesBytes: number } {
    const cut = BlobRepository.cutAt(byteLength, firstSealed);
    const stored = storedBytesOf(byteLength, cut, pageSize);
    const packed = cut === BLOB_CHUNK_BYTES ? stored : storedBytesOf(byteLength, BLOB_CHUNK_BYTES, pageSize);
    return { storedBytes: stored, repackSavesBytes: Math.max(0, stored - packed) };
  }

  repack(limit: number): { readonly repacked: number; readonly remaining: number; readonly failed: number } {
    const cutOld = this.#db
      .query(
        `SELECT b.blob_id, b.byte_length, (SELECT length(c.data) FROM blob_chunks c WHERE c.blob_id = b.blob_id AND c.idx = 0)
           FROM blobs b ORDER BY b.byte_length DESC`,
      )
      .filter((row) => BlobRepository.cutAt(row[1] as number, Number(row[2] ?? 0)) === CHUNK_BYTES)
      .map((row) => row[0] as Uint8Array);
    let repacked = 0;
    let failed = 0;
    for (const id of cutOld.slice(0, Math.max(0, limit))) {
      try {
        const row = this.#db.query('SELECT wrapped_key FROM blobs WHERE blob_id = ?', [id])[0];
        if (row === undefined) continue;
        const fileKey = openRecord(this.#blobKey, { vaultId: this.#vaultId, docId: id }, row[0] as Uint8Array);
        const held = this.get(id);
        if (held === null) continue;
        const chunks = resealChunks(fileKey, id, held.bytes, this.#randomBytes);
        transact(this.#db, () => {
          this.#db.run('DELETE FROM blob_chunks WHERE blob_id = ?', [id]);
          chunks.forEach((chunk, index) => {
            this.#db.run('INSERT INTO blob_chunks (blob_id, idx, data) VALUES (?, ?, ?)', [id, index, chunk]);
          });
          this.#db.run('UPDATE blobs SET chunk_count = ? WHERE blob_id = ?', [chunks.length, id]);
        });
        fileKey.fill(0);
        repacked += 1;
      } catch {
        failed += 1;
      }
    }
    return { repacked, remaining: cutOld.length - repacked, failed };
  }

  filesByTag(): Map<string, Uint8Array[]> {
    const out = new Map<string, Uint8Array[]>();
    if (!this.#hasDetails()) return out;
    for (const row of this.#db.query('SELECT blob_id FROM blobs WHERE details_enc IS NOT NULL')) {
      const id = row[0] as Uint8Array;
      for (const tag of this.detailsOf(id).tags) out.set(tag, [...(out.get(tag) ?? []), id]);
    }
    return out;
  }

  retag(from: string, to: string | null): number {
    if (!this.#hasDetails()) return 0;
    let changed = 0;
    for (const row of this.#db.query('SELECT blob_id FROM blobs WHERE details_enc IS NOT NULL')) {
      const id = row[0] as Uint8Array;
      const details = this.detailsOf(id);
      if (!details.tags.includes(from)) continue;
      const tags = details.tags.flatMap((tag) => (tag === from ? (to === null ? [] : [to]) : [tag]));
      this.setDetails(id, { tags });
      changed += 1;
    }
    return changed;
  }

  #openDetails(id: Uint8Array, sealed: Uint8Array | null): AttachmentDetails {
    if (sealed === null) return NO_DETAILS;
    try {
      return cleanDetails(JSON.parse(fromUtf8(openRecord(this.#blobKey, { vaultId: this.#vaultId, docId: id }, sealed))));
    } catch {
      return NO_DETAILS;
    }
  }

  #openName(id: Uint8Array, sealed: Uint8Array | null): string | null {
    if (sealed === null) return null;
    return cleanName(fromUtf8(openRecord(this.#blobKey, { vaultId: this.#vaultId, docId: id }, sealed)));
  }

  #openMetadata(id: Uint8Array, sealed: Uint8Array | null): MetadataState | null {
    if (sealed === null) return null;
    return asMetadataState(
      fromUtf8(openRecord(this.#blobKey, { vaultId: this.#vaultId, docId: id }, sealed)),
    );
  }

  entriesShowing(id: Uint8Array): Uint8Array[] {
    return this.#db
      .query('SELECT doc_id FROM entry_blobs WHERE blob_id = ?', [id])
      .map((row) => row[0] as Uint8Array);
  }

  has(id: Uint8Array): boolean {
    if (id.length !== BLOB_ID_BYTES) return false;
    return this.#db.query('SELECT 1 FROM blobs WHERE blob_id = ?', [id]).length > 0;
  }

  releasePreview(docIds: readonly Uint8Array[]): { readonly files: number; readonly fileBytes: number; readonly keptFiles: number } {
    const going = new Set(docIds.map((id) => hex(id)));
    const seen = new Set<string>();
    let files = 0;
    let fileBytes = 0;
    let keptFiles = 0;
    for (const docId of docIds) {
      for (const blobId of this.linkedTo(docId)) {
        const key = hex(blobId);
        if (seen.has(key)) continue;
        seen.add(key);
        if (this.entriesShowing(blobId).every((other) => going.has(hex(other)))) {
          files += 1;
          fileBytes += Number(this.#db.query('SELECT byte_length FROM blobs WHERE blob_id = ?', [blobId])[0]?.[0] ?? 0);
        } else {
          keptFiles += 1;
        }
      }
    }
    return { files, fileBytes, keptFiles };
  }

  referenceCount(id: Uint8Array): number {
    return Number(
      this.#db.query('SELECT count(*) FROM entry_blobs WHERE blob_id = ?', [id])[0]?.[0] ?? 0,
    );
  }

  static chunksFor(byteLength: number): number {
    return chunkCount(byteLength);
  }
}
