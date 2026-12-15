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
import { transact } from './transaction.js';

export const FIELD_TYPES = ['text', 'number', 'date', 'yesno', 'choice', 'rating', 'place', 'weather'] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

export type FieldScope = { readonly kind: 'all' } | { readonly kind: 'notebooks'; readonly notebookIds: readonly string[] };

export const FIELD_ROLES = ['todo', 'done', 'due'] as const;
export type FieldRole = (typeof FIELD_ROLES)[number];
export const ROLE_TYPES: Readonly<Record<FieldRole, FieldType>> = { todo: 'yesno', done: 'yesno', due: 'date' };
export const ROLE_NAMES: Readonly<Record<FieldRole, string>> = { todo: 'To-do', done: 'Done', due: 'Due' };

export const MAX_FIELDS = 100;

interface Definition {
  readonly name: string;
  readonly type: FieldType;
  readonly options: readonly string[];
  readonly scope: FieldScope;
  readonly role?: FieldRole;
  readonly showName?: boolean;
  readonly icon?: string;
}

const ICON_SHAPE = /^(?:emoji:[^\s\p{Cc}]{1,24}|(?:lucide|phosphor):[a-z0-9-]{1,64})$/u;

const shownAs = (from: { readonly showName?: boolean | undefined; readonly icon?: string | null | undefined }): { showName?: true; icon?: string } => ({
  ...(from.showName === true ? { showName: true } : {}),
  ...(typeof from.icon === 'string' && ICON_SHAPE.test(from.icon) ? { icon: from.icon } : {}),
});

export interface Field extends Definition {
  readonly fieldId: Uint8Array;
  readonly position: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type FieldRefusal = 'no-such-field' | 'name-taken' | 'in-use' | 'no-options' | 'too-many' | 'bad-order';

export class FieldError extends Error {
  constructor(readonly reason: FieldRefusal) {
    super(`field refused: ${reason}`);
    this.name = 'FieldError';
  }
}

export interface FieldRepositoryOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly clock: HybridLogicalClock;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
  readonly entries: EntryRepository;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

export class FieldRepository {
  readonly #db: SqlDriver;
  readonly #recordKey: Uint8Array;
  readonly #vaultId: Uint8Array;
  readonly #clock: HybridLogicalClock;
  readonly #randomBytes: RandomBytesFn;
  readonly #nowMs: () => number;
  readonly #entries: EntryRepository;

  constructor(options: FieldRepositoryOptions) {
    this.#db = options.db;
    this.#recordKey = deriveFromMasterKey(options.masterKey, 'record');
    this.#vaultId = options.vaultId;
    this.#clock = options.clock;
    this.#randomBytes = options.randomBytes;
    this.#nowMs = options.nowMs;
    this.#entries = options.entries;
  }

  #seal(fieldId: Uint8Array, keyEpoch: number, definition: Definition): Uint8Array {
    return sealRecord(
      this.#recordKey,
      { vaultId: this.#vaultId, docId: fieldId, keyEpoch },
      utf8(JSON.stringify(definition)),
      this.#randomBytes,
    );
  }

  #open(fieldId: Uint8Array, envelope: Uint8Array): Definition {
    const parsed = JSON.parse(fromUtf8(openRecord(this.#recordKey, { vaultId: this.#vaultId, docId: fieldId }, envelope))) as Partial<Definition>;
    const type = FIELD_TYPES.includes(parsed.type as FieldType) ? (parsed.type as FieldType) : 'text';
    const role = FIELD_ROLES.includes(parsed.role as FieldRole) && ROLE_TYPES[parsed.role as FieldRole] === type ? (parsed.role as FieldRole) : undefined;
    return {
      ...(role === undefined ? {} : { role }),
      name: typeof parsed.name === 'string' ? parsed.name : '',
      type,
      options: Array.isArray(parsed.options) ? parsed.options.filter((o): o is string => typeof o === 'string') : [],
      scope:
        parsed.scope?.kind === 'notebooks' && Array.isArray(parsed.scope.notebookIds)
          ? { kind: 'notebooks', notebookIds: parsed.scope.notebookIds.filter((id) => typeof id === 'string') }
          : { kind: 'all' },
      ...shownAs(parsed),
    };
  }

  list(): Field[] {
    return this.#db
      .query(
        `SELECT field_id, definition_enc, position, created_at, updated_at
           FROM fields WHERE deleted_at IS NULL ORDER BY position, field_id`,
      )
      .map((row) => {
        const fieldId = row[0] as Uint8Array;
        return {
          fieldId,
          ...this.#open(fieldId, row[1] as Uint8Array),
          position: row[2] as number,
          createdAt: row[3] as number,
          updatedAt: row[4] as number,
        };
      });
  }

  known(fieldId: Uint8Array): boolean {
    return this.#db.query('SELECT 1 FROM fields WHERE field_id = ?', [fieldId]).length > 0;
  }

  get(fieldId: Uint8Array): Field | null {
    return this.list().find((field) => hex(field.fieldId) === hex(fieldId)) ?? null;
  }

  #checkName(name: string, except: Uint8Array | null): void {
    const wanted = name.trim().toLocaleLowerCase();
    const clash = this.list().some(
      (field) => field.name.trim().toLocaleLowerCase() === wanted && (except === null || hex(field.fieldId) !== hex(except)),
    );
    if (clash) throw new FieldError('name-taken');
  }

  create(
    input: Omit<Definition, 'icon' | 'showName'> & {
      readonly fieldId?: Uint8Array;
      readonly showName?: boolean | undefined;
      readonly icon?: string | null | undefined;
    },
  ): Uint8Array {
    const live = this.list();
    if (live.length >= MAX_FIELDS) throw new FieldError('too-many');
    this.#checkName(input.name, null);
    if (input.type === 'choice' && input.options.length === 0) throw new FieldError('no-options');

    const fieldId = input.fieldId ?? newDocId(this.#randomBytes);
    const hlc = this.#clock.send();
    const now = this.#nowMs();
    const keyEpoch = 0;
    const position = live.reduce((max, field) => Math.max(max, field.position), -1) + 1;
    const role =
      input.role !== undefined && ROLE_TYPES[input.role] === input.type && !live.some((field) => field.role === input.role)
        ? input.role
        : undefined;
    const definition: Definition = {
      name: input.name.trim(),
      type: input.type,
      options: input.type === 'choice' ? [...input.options] : [],
      scope: input.scope,
      ...(role === undefined ? {} : { role }),
      ...shownAs(input),
    };
    transact(this.#db, () => {
      this.#db.run(
        `INSERT INTO fields (field_id, definition_enc, position, hlc_ts_ms, hlc_counter, hlc_device_id,
                             key_epoch, deleted_at, purged_at, server_seq, dirty, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, 1, ?, ?)`,
        [fieldId, this.#seal(fieldId, keyEpoch, definition), position, hlc.wallMs, hlc.counter, hlc.deviceId, keyEpoch, now, now],
      );
    });
    return fieldId;
  }

  update(
    fieldId: Uint8Array,
    patch: {
      readonly name?: string;
      readonly type?: FieldType;
      readonly options?: readonly string[];
      readonly scope?: FieldScope;
      readonly showName?: boolean;
      readonly icon?: string | null;
    },
  ): void {
    const current = this.get(fieldId);
    if (current === null) throw new FieldError('no-such-field');
    if (patch.name !== undefined) this.#checkName(patch.name, fieldId);
    const type = patch.type ?? current.type;
    if (type !== current.type && this.#entries.fieldUsage(hex(fieldId)) > 0) throw new FieldError('in-use');
    if (current.role !== undefined && type !== current.type) throw new FieldError('in-use');
    const options = type === 'choice' ? [...(patch.options ?? current.options)] : [];
    if (type === 'choice' && options.length === 0) throw new FieldError('no-options');

    const keyEpoch = this.#db.query('SELECT key_epoch FROM fields WHERE field_id = ?', [fieldId])[0]![0] as number;
    const hlc = this.#clock.send();
    const definition: Definition = {
      name: (patch.name ?? current.name).trim(),
      type,
      options,
      scope: patch.scope ?? current.scope,
      ...(current.role === undefined ? {} : { role: current.role }),
      ...shownAs({
        showName: patch.showName ?? current.showName,
        icon: patch.icon === undefined ? current.icon : patch.icon,
      }),
    };
    transact(this.#db, () => {
      this.#db.run(
        `UPDATE fields SET definition_enc = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1, updated_at = ?
          WHERE field_id = ?`,
        [this.#seal(fieldId, keyEpoch, definition), hlc.wallMs, hlc.counter, hlc.deviceId, this.#nowMs(), fieldId],
      );
    });
  }

  ensureRoles(): Readonly<Record<FieldRole, Uint8Array>> {
    const out: Partial<Record<FieldRole, Uint8Array>> = {};
    for (const role of FIELD_ROLES) {
      const live = this.list();
      const holder = live.find((field) => field.role === role);
      if (holder !== undefined) {
        out[role] = holder.fieldId;
        continue;
      }
      const named = live.find(
        (field) =>
          field.role === undefined &&
          field.type === ROLE_TYPES[role] &&
          field.name.trim().toLocaleLowerCase() === ROLE_NAMES[role].toLocaleLowerCase(),
      );
      if (named !== undefined) {
        this.#adopt(named, role);
        out[role] = named.fieldId;
        continue;
      }
      const taken = new Set(live.map((field) => field.name.trim().toLocaleLowerCase()));
      let name = ROLE_NAMES[role];
      for (let n = 2; taken.has(name.toLocaleLowerCase()); n += 1) name = `${ROLE_NAMES[role]} (${String(n)})`;
      out[role] = this.create({ name, type: ROLE_TYPES[role], options: [], scope: { kind: 'all' }, role });
    }
    return out as Record<FieldRole, Uint8Array>;
  }

  #adopt(field: Field, role: FieldRole): void {
    const keyEpoch = this.#db.query('SELECT key_epoch FROM fields WHERE field_id = ?', [field.fieldId])[0]![0] as number;
    const hlc = this.#clock.send();
    const definition: Definition = { name: field.name, type: field.type, options: field.options, scope: field.scope, role, ...shownAs(field) };
    transact(this.#db, () => {
      this.#db.run(
        `UPDATE fields SET definition_enc = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1, updated_at = ?
          WHERE field_id = ?`,
        [this.#seal(field.fieldId, keyEpoch, definition), hlc.wallMs, hlc.counter, hlc.deviceId, this.#nowMs(), field.fieldId],
      );
    });
  }

  order(fieldIds: readonly Uint8Array[]): void {
    const live = new Set(this.list().map((field) => hex(field.fieldId)));
    const named = fieldIds.map(hex);
    if (named.length !== live.size || new Set(named).size !== named.length || named.some((id) => !live.has(id))) {
      throw new FieldError('bad-order');
    }
    transact(this.#db, () => {
      fieldIds.forEach((fieldId, position) => {
        const hlc = this.#clock.send();
        this.#db.run(
          'UPDATE fields SET position = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1 WHERE field_id = ?',
          [position, hlc.wallMs, hlc.counter, hlc.deviceId, fieldId],
        );
      });
    });
  }

  remove(fieldId: Uint8Array): number {
    const row = this.#db.query('SELECT 1 FROM fields WHERE field_id = ? AND deleted_at IS NULL', [fieldId])[0];
    if (row === undefined) throw new FieldError('no-such-field');
    let changed = 0;
    transact(this.#db, () => {
      changed = this.#entries.removeFieldValues(hex(fieldId));
      this.#db.run('DELETE FROM fields WHERE field_id = ?', [fieldId]);
    });
    return changed;
  }
}
