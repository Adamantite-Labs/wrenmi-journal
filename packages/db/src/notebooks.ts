import {
  deriveFromMasterKey,
  fromUtf8,
  newDocId,
  openRecord,
  sealRecord,
  utf8,
  type HybridLogicalClock,
  type RandomBytesFn,
} from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import type { EntryRepository } from './entries.js';
import { unpinPurged } from './pins.js';
import { sweepIcons } from './icons.js';
import { MAX_NOTEBOOK_DEPTH } from './schema.js';
import { transact } from './transaction.js';

export type NotebookRole = 'uncategorised';

export interface Notebook {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly parentId: Uint8Array | null;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly role: NotebookRole | null;
  readonly position: number | null;
}

export interface NotebookRepositoryOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly clock: HybridLogicalClock;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
  readonly entries: EntryRepository;
}

export interface NotebookDescendant {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly depth: number;
  readonly entries: number;
}

export interface NotebookContents {
  readonly directEntries: number;
  readonly totalEntries: number;
  readonly descendants: readonly NotebookDescendant[];
}

export interface DissolvedNotebook {
  readonly entries: number;
  readonly notebooks: readonly Uint8Array[];
  readonly entriesTo: Uint8Array | null;
}

export type NotebookRefusal =
  | 'no-such-parent'
  | 'too-deep'
  | 'cycle'
  | 'no-such-notebook'
  | 'would-orphan-entries'
  | 'system-notebook';

export class NotebookTreeError extends Error {
  constructor(readonly reason: NotebookRefusal) {
    super(reason);
    this.name = 'NotebookTreeError';
  }
}

const COLUMNS = `doc_id, title_enc, parent_id, hlc_ts_ms, hlc_counter, hlc_device_id,
                 key_epoch, deleted_at, server_seq, dirty, created_at, updated_at, role`;

export const OPENING_NOTEBOOK_NAME = 'Journal';

export const UNCATEGORISED_NOTEBOOK_NAME = 'Uncategorised';

const hexOf = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export class NotebookRepository {
  readonly #db: SqlDriver;
  readonly #recordKey: Uint8Array;
  readonly #vaultId: Uint8Array;
  readonly #clock: HybridLogicalClock;
  readonly #randomBytes: RandomBytesFn;
  readonly #nowMs: () => number;
  readonly #entries: EntryRepository;

  constructor(options: NotebookRepositoryOptions) {
    this.#db = options.db;
    this.#recordKey = deriveFromMasterKey(options.masterKey, 'record');
    this.#vaultId = options.vaultId;
    this.#clock = options.clock;
    this.#randomBytes = options.randomBytes;
    this.#nowMs = options.nowMs;
    this.#entries = options.entries;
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

  #row(docId: Uint8Array): { parentId: Uint8Array | null; role: NotebookRole | null } | undefined {
    const found = this.#db.query(
      'SELECT parent_id, role FROM notebooks WHERE doc_id = ? AND deleted_at IS NULL',
      [docId],
    )[0];
    if (found === undefined) return undefined;
    const parent = found[0];
    return {
      parentId: parent instanceof Uint8Array ? parent : null,
      role: found[1] === 'uncategorised' ? 'uncategorised' : null,
    };
  }

  #refuseIfSystem(docId: Uint8Array): void {
    if (this.#row(docId)?.role != null) throw new NotebookTreeError('system-notebook');
  }

  #depthOf(docId: Uint8Array): number {
    let depth = 1;
    let at = this.#row(docId);
    while (at?.parentId != null && depth <= MAX_NOTEBOOK_DEPTH) {
      depth += 1;
      at = this.#row(at.parentId);
    }
    return depth;
  }

  #isSelfOrDescendant(candidate: Uint8Array, of: Uint8Array): boolean {
    const target = String(of);
    let at: { parentId: Uint8Array | null } | undefined = { parentId: candidate };
    for (let step = 0; step <= MAX_NOTEBOOK_DEPTH + 1; step += 1) {
      const here = at?.parentId;
      if (here == null) return false;
      if (String(here) === target) return true;
      at = this.#row(here);
    }
    return true;
  }

  #checkParent(parentId: Uint8Array | null, childDepth: number): void {
    if (parentId === null) {
      if (childDepth > MAX_NOTEBOOK_DEPTH) throw new NotebookTreeError('too-deep');
      return;
    }
    if (this.#row(parentId) === undefined) throw new NotebookTreeError('no-such-parent');
    if (this.#depthOf(parentId) + childDepth > MAX_NOTEBOOK_DEPTH) {
      throw new NotebookTreeError('too-deep');
    }
  }

  #undelete(docId: Uint8Array): void {
    const hlc = this.#clock.send();
    const now = this.#nowMs();
    this.#db.run(
      `UPDATE notebooks
          SET deleted_at = NULL, trashed_with = NULL, hlc_ts_ms = ?, hlc_counter = ?,
              hlc_device_id = ?, dirty = 1, updated_at = ?
        WHERE doc_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL`,
      [hlc.wallMs, hlc.counter, hlc.deviceId, now, docId],
    );
  }

  #liveSubtree(docId: Uint8Array): Uint8Array[] {
    const found: Uint8Array[] = [docId];
    const walk = (parent: Uint8Array, depth: number): void => {
      if (depth > MAX_NOTEBOOK_DEPTH) return;
      for (const row of this.#db.query(
        'SELECT doc_id FROM notebooks WHERE parent_id = ? AND deleted_at IS NULL',
        [parent],
      )) {
        const child = row[0] as Uint8Array;
        found.push(child);
        walk(child, depth + 1);
      }
    };
    walk(docId, 1);
    return found;
  }

  #liveEntriesIn(notebookIds: readonly Uint8Array[]): Uint8Array[] {
    const found: Uint8Array[] = [];
    for (const id of notebookIds) {
      for (const row of this.#db.query(
        'SELECT doc_id FROM entries WHERE notebook_id = ? AND deleted_at IS NULL',
        [id],
      )) {
        found.push(row[0] as Uint8Array);
      }
    }
    return found;
  }

  #countEntriesIn(notebookIds: readonly Uint8Array[]): number {
    return this.#liveEntriesIn(notebookIds).length;
  }

  #subtreeDepth(docId: Uint8Array): number {
    const children = this.#db.query(
      'SELECT doc_id FROM notebooks WHERE parent_id = ? AND deleted_at IS NULL',
      [docId],
    );
    let deepest = 1;
    for (const child of children) {
      deepest = Math.max(deepest, 1 + this.#subtreeDepth(child[0] as Uint8Array));
    }
    return deepest;
  }

  #insert(title: string, parentId: Uint8Array | null, role: NotebookRole | null): Uint8Array {
    const docId = newDocId(this.#randomBytes);
    const hlc = this.#clock.send();
    const now = this.#nowMs();
    const keyEpoch = 0;

    transact(this.#db, () => {
      this.#db.run(
        `INSERT INTO notebooks (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          docId,
          this.#seal(docId, keyEpoch, utf8(title)),
          parentId,
          hlc.wallMs,
          hlc.counter,
          hlc.deviceId,
          keyEpoch,
          null,
          null,
          true,
          now,
          now,
          role,
        ],
      );
    });
    return docId;
  }

  create(input: { readonly title: string; readonly parentId: Uint8Array | null }): Uint8Array {
    this.#checkParent(input.parentId, 1);
    if (input.parentId !== null) this.#refuseIfSystem(input.parentId);
    return this.#insert(input.title, input.parentId, null);
  }

  ensureHome(): Uint8Array {
    const found = this.#db.query(
      `SELECT doc_id FROM notebooks
        WHERE deleted_at IS NULL AND parent_id IS NULL AND role IS NULL
        ORDER BY created_at, doc_id
        LIMIT 1`,
    )[0];
    if (found !== undefined) return found[0] as Uint8Array;
    return this.create({ title: OPENING_NOTEBOOK_NAME, parentId: null });
  }

  ensureUncategorised(): Uint8Array {
    const live = this.#db.query(
      `SELECT doc_id FROM notebooks
        WHERE role = 'uncategorised' AND deleted_at IS NULL
        ORDER BY created_at, doc_id
        LIMIT 1`,
    )[0];
    if (live !== undefined) return live[0] as Uint8Array;

    const trashed = this.#db.query(
      `SELECT doc_id FROM notebooks
        WHERE role = 'uncategorised' AND deleted_at IS NOT NULL AND purged_at IS NULL
        ORDER BY created_at, doc_id
        LIMIT 1`,
    )[0];
    if (trashed !== undefined) {
      const docId = trashed[0] as Uint8Array;
      transact(this.#db, () => {
        this.#undelete(docId);
        const hlc = this.#clock.send();
        this.#db.run(
          `UPDATE notebooks
              SET parent_id = NULL, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?,
                  dirty = 1, updated_at = ?
            WHERE doc_id = ? AND parent_id IS NOT NULL
              AND parent_id NOT IN (SELECT doc_id FROM notebooks WHERE deleted_at IS NULL)`,
          [hlc.wallMs, hlc.counter, hlc.deviceId, this.#nowMs(), docId],
        );
      });
      return docId;
    }

    return this.#insert(UNCATEGORISED_NOTEBOOK_NAME, null, 'uncategorised');
  }

  adopt(entryId: Uint8Array): Uint8Array | null {
    const found = this.#db.query(
      `SELECT notebook_id FROM entries
        WHERE doc_id = ? AND deleted_at IS NULL AND purged_at IS NULL`,
      [entryId],
    )[0];
    if (found === undefined) return null;
    const notebookId = found[0];
    if (notebookId instanceof Uint8Array && this.#row(notebookId) !== undefined) return null;

    const into = this.ensureUncategorised();
    this.placeEntry(entryId, into);
    return into;
  }

  requireLive(docId: Uint8Array): void {
    if (this.#row(docId) === undefined) throw new NotebookTreeError('no-such-notebook');
  }

  requireCanHoldNewEntry(docId: Uint8Array): void {
    this.requireLive(docId);
    this.#refuseIfSystem(docId);
  }

  list(options: { readonly deleted?: boolean } = {}): Notebook[] {
    const where =
      options.deleted === true
        ? 'deleted_at IS NOT NULL AND purged_at IS NULL'
        : 'deleted_at IS NULL';
    return this.#db
      .query(
        `SELECT doc_id, title_enc, parent_id, created_at, updated_at, role, ${this.#hasPosition() ? 'position_enc' : 'NULL'}
           FROM notebooks WHERE ${where}`,
      )
      .map((row) => {
        const docId = row[0] as Uint8Array;
        const parent = row[2];
        const placed = row[6] instanceof Uint8Array ? this.#positionOf(docId, row[6]) : null;
        return {
          position: placed !== null && Number.isSafeInteger(placed) && placed >= 0 ? placed : null,
          docId,
          title: fromUtf8(this.#open(docId, row[1] as Uint8Array)),
          parentId: parent instanceof Uint8Array ? parent : null,
          createdAt: row[3] as number,
          updatedAt: row[4] as number,
          role: row[5] === 'uncategorised' ? 'uncategorised' : null,
        };
      });
  }

  rename(docId: Uint8Array, title: string): void {
    this.#refuseIfSystem(docId);
    const existing = this.#db.query(
      'SELECT key_epoch FROM notebooks WHERE doc_id = ? AND deleted_at IS NULL',
      [docId],
    )[0];
    if (existing === undefined) throw new NotebookTreeError('no-such-notebook');
    const keyEpoch = existing[0] as number;
    const hlc = this.#clock.send();

    transact(this.#db, () => {
      this.#db.run(
        `UPDATE notebooks
            SET title_enc = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?,
                dirty = 1, updated_at = ?
          WHERE doc_id = ?`,
        [
          this.#seal(docId, keyEpoch, utf8(title)),
          hlc.wallMs,
          hlc.counter,
          hlc.deviceId,
          this.#nowMs(),
          docId,
        ],
      );
    });
  }

  #positionOf(docId: Uint8Array, sealed: Uint8Array): number | null {
    try {
      return Number(fromUtf8(this.#open(docId, sealed)));
    } catch {
      return null;
    }
  }

  #hasPosition(): boolean {
    return this.#db.query('PRAGMA table_info(notebooks)').some((column) => column[1] === 'position_enc');
  }

  place(docId: Uint8Array, parentId: Uint8Array | null, order: readonly Uint8Array[]): void {
    if (this.#row(docId) === undefined) throw new NotebookTreeError('no-such-notebook');
    const current = this.#row(docId)!.parentId;
    const moving = (current === null) !== (parentId === null) || (current !== null && parentId !== null && hexOf(current) !== hexOf(parentId));
    if (moving && parentId !== null) {
      if (hexOf(parentId) === hexOf(docId)) throw new NotebookTreeError('cycle');
      if (this.#isSelfOrDescendant(parentId, docId)) throw new NotebookTreeError('cycle');
    }
    if (moving) this.#checkParent(parentId, this.#subtreeDepth(docId));

    const children = this.#db
      .query(
        parentId === null
          ? 'SELECT doc_id, key_epoch FROM notebooks WHERE parent_id IS NULL AND deleted_at IS NULL'
          : 'SELECT doc_id, key_epoch FROM notebooks WHERE parent_id = ? AND deleted_at IS NULL',
        parentId === null ? [] : [parentId],
      )
      .map((row) => ({ docId: row[0] as Uint8Array, keyEpoch: row[1] as number }));
    const byHex = new Map(children.map((child) => [hexOf(child.docId), child]));
    const moved = this.#db.query('SELECT key_epoch FROM notebooks WHERE doc_id = ?', [docId])[0];
    byHex.set(hexOf(docId), { docId, keyEpoch: (moved?.[0] as number | undefined) ?? 0 });
    const listed = [...new Set(order.map(hexOf))].filter((id) => byHex.has(id));
    if (!listed.includes(hexOf(docId))) listed.push(hexOf(docId));
    const rest = [...byHex.keys()].filter((id) => !listed.includes(id));
    const sequence = [...listed, ...rest];

    const hlc = this.#clock.send();
    const now = this.#nowMs();
    transact(this.#db, () => {
      if (moving) {
        this.#db.run(
          `UPDATE notebooks SET parent_id = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1, updated_at = ?
            WHERE doc_id = ?`,
          [parentId, hlc.wallMs, hlc.counter, hlc.deviceId, now, docId],
        );
      }
      sequence.forEach((id, at) => {
        const child = byHex.get(id)!;
        this.#db.run(
          `UPDATE notebooks SET position_enc = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1
            WHERE doc_id = ?`,
          [this.#seal(child.docId, child.keyEpoch, utf8(String(at))), hlc.wallMs, hlc.counter, hlc.deviceId, child.docId],
        );
      });
    });
  }

  move(docId: Uint8Array, parentId: Uint8Array | null): void {
    if (this.#row(docId) === undefined) throw new NotebookTreeError('no-such-notebook');
    if (parentId !== null) {
      if (String(parentId) === String(docId)) throw new NotebookTreeError('cycle');
      if (this.#isSelfOrDescendant(parentId, docId)) throw new NotebookTreeError('cycle');
    }
    this.#checkParent(parentId, this.#subtreeDepth(docId));

    const hlc = this.#clock.send();
    transact(this.#db, () => {
      this.#db.run(
        `UPDATE notebooks
            SET parent_id = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?,
                dirty = 1, updated_at = ?${this.#hasPosition() ? ', position_enc = NULL' : ''}
          WHERE doc_id = ?`,
        [parentId, hlc.wallMs, hlc.counter, hlc.deviceId, this.#nowMs(), docId],
      );
    });
  }

  remove(docId: Uint8Array): void {
    if (this.#row(docId) === undefined) throw new NotebookTreeError('no-such-notebook');
    const subtree = this.#liveSubtree(docId);
    const hlc = this.#clock.send();
    const now = this.#nowMs();

    transact(this.#db, () => {
      for (const id of subtree) {
        this.#db.run(
          `UPDATE notebooks
              SET deleted_at = ?, trashed_with = ?, hlc_ts_ms = ?, hlc_counter = ?,
                  hlc_device_id = ?, dirty = 1, updated_at = ?
            WHERE doc_id = ? AND deleted_at IS NULL`,
          [
            now,
            String(id) === String(docId) ? null : docId,
            hlc.wallMs,
            hlc.counter,
            hlc.deviceId,
            now,
            id,
          ],
        );
      }
      for (const entryId of this.#liveEntriesIn(subtree)) {
        this.#entries.softDelete(entryId, docId);
      }
    });
  }

  dissolve(docId: Uint8Array): DissolvedNotebook {
    const row = this.#row(docId);
    if (row === undefined) throw new NotebookTreeError('no-such-notebook');
    this.#refuseIfSystem(docId);

    const children = this.#db
      .query('SELECT doc_id, deleted_at FROM notebooks WHERE parent_id = ? AND purged_at IS NULL', [docId])
      .map((r) => ({ docId: r[0] as Uint8Array, live: r[1] === null }));
    const direct = this.#db
      .query('SELECT doc_id, deleted_at FROM entries WHERE notebook_id = ? AND purged_at IS NULL', [docId])
      .map((r) => ({ docId: r[0] as Uint8Array, live: r[1] === null }));
    const liveDirect = direct.filter((e) => e.live).length;
    const entriesTo = row.parentId ?? (liveDirect > 0 ? this.ensureUncategorised() : null);

    const hlc = this.#clock.send();
    transact(this.#db, () => {
      for (const child of children) {
        this.#db.run(
          `UPDATE notebooks
              SET parent_id = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1
            WHERE doc_id = ?`,
          [row.parentId, hlc.wallMs, hlc.counter, hlc.deviceId, child.docId],
        );
      }
      for (const entry of direct) {
        const to = entry.live ? entriesTo : row.parentId;
        if (to === null) continue;
        this.#db.run(
          `UPDATE entries
              SET notebook_id = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1
            WHERE doc_id = ?`,
          [to, hlc.wallMs, hlc.counter, hlc.deviceId, entry.docId],
        );
      }
      this.#db.run('DELETE FROM notebooks WHERE doc_id = ?', [docId]);
      unpinPurged(
        {
          db: this.#db,
          recordKey: this.#recordKey,
          vaultId: this.#vaultId,
          clock: this.#clock,
          randomBytes: this.#randomBytes,
          nowMs: this.#nowMs,
        },
        [docId],
      );
      sweepIcons({
        db: this.#db,
        recordKey: this.#recordKey,
        vaultId: this.#vaultId,
        clock: this.#clock,
        randomBytes: this.#randomBytes,
        nowMs: this.#nowMs,
      });
    });
    return {
      entries: liveDirect,
      notebooks: children.filter((c) => c.live).map((c) => c.docId),
      entriesTo: liveDirect > 0 ? entriesTo : null,
    };
  }

  sweptEntries(docId: Uint8Array, limit: number): Uint8Array[] {
    return this.#db
      .query('SELECT doc_id FROM entries WHERE trashed_with = ? AND purged_at IS NULL ORDER BY created_at, doc_id LIMIT ?', [
        docId,
        limit,
      ])
      .map((r) => r[0] as Uint8Array);
  }

  contentsOf(docId: Uint8Array): NotebookContents {
    if (this.#row(docId) === undefined) throw new NotebookTreeError('no-such-notebook');

    const descendants: NotebookDescendant[] = [];
    const walk = (parent: Uint8Array, depth: number): void => {
      if (depth > MAX_NOTEBOOK_DEPTH) return;
      const children = this.#db
        .query(
          `SELECT doc_id, title_enc FROM notebooks
            WHERE parent_id = ? AND deleted_at IS NULL`,
          [parent],
        )
        .map((row) => {
          const childId = row[0] as Uint8Array;
          return { docId: childId, title: fromUtf8(this.#open(childId, row[1] as Uint8Array)) };
        })
        .sort((a, b) => a.title.localeCompare(b.title));

      for (const child of children) {
        descendants.push({
          docId: child.docId,
          title: child.title,
          depth,
          entries: this.#countEntriesIn([child.docId]),
        });
        walk(child.docId, depth + 1);
      }
    };
    walk(docId, 1);

    const directEntries = this.#countEntriesIn([docId]);
    return {
      directEntries,
      totalEntries: directEntries + descendants.reduce((sum, d) => sum + d.entries, 0),
      descendants,
    };
  }

  restore(docId: Uint8Array): boolean {
    const found = this.#db.query(
      'SELECT parent_id FROM notebooks WHERE doc_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL',
      [docId],
    )[0];
    if (found === undefined) return false;
    const parent = found[0];

    transact(this.#db, () => {
      let at: Uint8Array | null = parent instanceof Uint8Array ? parent : null;
      for (let step = 0; at !== null && step <= MAX_NOTEBOOK_DEPTH + 1; step += 1) {
        const here: Uint8Array = at;
        this.#undelete(here);
        const above = this.#db.query('SELECT parent_id FROM notebooks WHERE doc_id = ?', [here])[0];
        const next = above?.[0];
        at = next instanceof Uint8Array ? next : null;
      }

      this.#undelete(docId);
      for (const row of this.#db.query(
        'SELECT doc_id FROM notebooks WHERE trashed_with = ? AND purged_at IS NULL',
        [docId],
      )) {
        this.#undelete(row[0] as Uint8Array);
      }
      for (const row of this.#db.query(
        'SELECT doc_id FROM entries WHERE trashed_with = ? AND purged_at IS NULL',
        [docId],
      )) {
        this.#entries.restore(row[0] as Uint8Array);
      }
    });
    return true;
  }

  trashedIds(options: { readonly before?: number } = {}): Uint8Array[] {
    const cutoff = options.before === undefined ? '' : ' AND deleted_at < ?';
    return this.#db
      .query(
        `SELECT doc_id FROM notebooks WHERE deleted_at IS NOT NULL AND purged_at IS NULL${cutoff}
          ORDER BY trashed_with IS NOT NULL`,
        options.before === undefined ? [] : [options.before],
      )
      .map((row) => row[0] as Uint8Array);
  }

  purge(docId: Uint8Array): Uint8Array[] | null {
    const found = this.#db.query(
      'SELECT doc_id FROM notebooks WHERE doc_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL',
      [docId],
    )[0];
    if (found === undefined) return null;

    const notebooks = [
      docId,
      ...this.#db
        .query('SELECT doc_id FROM notebooks WHERE trashed_with = ? AND purged_at IS NULL', [docId])
        .map((row) => row[0] as Uint8Array),
    ];
    const entries = this.#db
      .query('SELECT doc_id FROM entries WHERE trashed_with = ? AND purged_at IS NULL', [docId])
      .map((row) => row[0] as Uint8Array);

    transact(this.#db, () => {
      for (const id of notebooks) this.#db.run('DELETE FROM notebooks WHERE doc_id = ?', [id]);
      unpinPurged(
        {
          db: this.#db,
          recordKey: this.#recordKey,
          vaultId: this.#vaultId,
          clock: this.#clock,
          randomBytes: this.#randomBytes,
          nowMs: this.#nowMs,
        },
        notebooks,
      );
      sweepIcons({
        db: this.#db,
        recordKey: this.#recordKey,
        vaultId: this.#vaultId,
        clock: this.#clock,
        randomBytes: this.#randomBytes,
        nowMs: this.#nowMs,
      });
    });
    return entries;
  }

  placeEntry(entryId: Uint8Array, notebookId: Uint8Array): void {
    if (this.#row(notebookId) === undefined) {
      throw new NotebookTreeError('no-such-parent');
    }
    const existing = this.#db.query('SELECT 1 FROM entries WHERE doc_id = ?', [entryId]);
    if (existing.length === 0) throw new NotebookTreeError('no-such-notebook');

    const hlc = this.#clock.send();
    transact(this.#db, () => {
      this.#db.run(
        `UPDATE entries
            SET notebook_id = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?,
                dirty = 1, updated_at = ?
          WHERE doc_id = ?`,
        [notebookId, hlc.wallMs, hlc.counter, hlc.deviceId, this.#nowMs(), entryId],
      );
    });
  }
}
