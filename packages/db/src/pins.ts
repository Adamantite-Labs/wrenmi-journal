import {
  deriveFromMasterKey,
  fromUtf8,
  openRecord,
  sealRecord,
  utf8,
  type HybridLogicalClock,
  type RandomBytesFn,
} from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import { TAG_COLOURS, type TagColour } from './colours.js';
import { transact } from './transaction.js';
import { ICON } from './icons.js';

export const MAX_PINS = 100;
export const MAX_PIN_GROUPS = 20;
export const MAX_PIN_GROUP_NAME = 100;

export type PinKind = 'entry' | 'notebook';

export type PinRefusal =
  | 'no-such-item'
  | 'too-many'
  | 'too-many-groups'
  | 'no-such-group'
  | 'name-taken'
  | 'bad-name'
  | 'bad-move';

export class PinError extends Error {
  constructor(readonly reason: PinRefusal) {
    super(`pin refused: ${reason}`);
    this.name = 'PinError';
  }
}

export type StoredPinItem =
  | { readonly kind: 'pin'; readonly id: string; readonly colour?: TagColour }
  | {
      readonly kind: 'group';
      readonly groupId: string;
      readonly name: string;
      readonly open: boolean;
      readonly colour?: TagColour;
      readonly icon?: string;
      readonly ids: readonly string[];
    };

export interface LivePin {
  readonly docId: string;
  readonly kind: PinKind;
}

export type LivePinItem =
  | ({ readonly type: 'pin'; readonly colour: TagColour | null } & LivePin)
  | {
      readonly type: 'group';
      readonly groupId: string;
      readonly name: string;
      readonly open: boolean;
      readonly colour: TagColour | null;
      readonly icon: string | null;
      readonly pins: readonly LivePin[];
    };

export type PinSubject = { readonly kind: 'pin'; readonly docId: string } | { readonly kind: 'group'; readonly groupId: string };

export interface PinContext {
  readonly db: SqlDriver;
  readonly recordKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly clock: HybridLogicalClock;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const isId = (value: unknown): value is string => typeof value === 'string' && /^(?:[0-9a-f]{2}){16}$/u.test(value);
const colourIn = (value: unknown): { colour?: TagColour } =>
  typeof value === 'string' && (TAG_COLOURS as readonly string[]).includes(value) ? { colour: value as TagColour } : {};

const iconIn = (value: unknown): { icon?: string } => (typeof value === 'string' && ICON.test(value) ? { icon: value } : {});

function row(db: SqlDriver): { listId: Uint8Array; envelope: Uint8Array; keyEpoch: number } | null {
  const found = db.query('SELECT list_id, list_enc, key_epoch FROM pins LIMIT 1')[0];
  return found === undefined
    ? null
    : { listId: found[0] as Uint8Array, envelope: found[1] as Uint8Array, keyEpoch: found[2] as number };
}

function parse(text: string): StoredPinItem[] {
  const parsed = JSON.parse(text) as { items?: unknown; ids?: unknown };
  const seen = new Set<string>();
  const seenGroups = new Set<string>();
  const once = (id: unknown): id is string => isId(id) && !seen.has(id) && (seen.add(id), true);
  if (!Array.isArray(parsed.items)) {
    return Array.isArray(parsed.ids) ? parsed.ids.filter(once).map((id) => ({ kind: 'pin' as const, id })) : [];
  }
  const out: StoredPinItem[] = [];
  for (const raw of parsed.items as unknown[]) {
    if (typeof raw !== 'object' || raw === null) continue;
    const item = raw as Record<string, unknown>;
    if (item['kind'] === 'pin' && once(item['id'])) out.push({ kind: 'pin', id: item['id'] as string, ...colourIn(item['colour']) });
    if (item['kind'] === 'group' && isId(item['groupId']) && !seenGroups.has(item['groupId']) && typeof item['name'] === 'string') {
      seenGroups.add(item['groupId']);
      out.push({
        kind: 'group',
        groupId: item['groupId'],
        name: item['name'],
        open: item['open'] !== false,
        ...colourIn(item['colour']),
        ...iconIn(item['icon']),
        ids: Array.isArray(item['ids']) ? item['ids'].filter(once) : [],
      });
    }
  }
  return out;
}

export function storedPinItems(context: PinContext): StoredPinItem[] {
  const found = row(context.db);
  if (found === null) return [];
  try {
    return parse(fromUtf8(openRecord(context.recordKey, { vaultId: context.vaultId, docId: found.listId }, found.envelope)));
  } catch {
    return [];
  }
}

export function storedPins(context: PinContext): string[] {
  return storedPinItems(context).flatMap((item) => (item.kind === 'pin' ? [item.id] : item.ids));
}

function writePins(context: PinContext, items: readonly StoredPinItem[]): void {
  const hlc = context.clock.send();
  const now = context.nowMs();
  const found = row(context.db);
  const listId = found?.listId ?? context.randomBytes(16);
  const keyEpoch = found?.keyEpoch ?? 0;
  const envelope = sealRecord(
    context.recordKey,
    { vaultId: context.vaultId, docId: listId, keyEpoch },
    utf8(JSON.stringify({ items })),
    context.randomBytes,
  );
  if (found === null) {
    context.db.run(
      `INSERT INTO pins (list_id, list_enc, hlc_ts_ms, hlc_counter, hlc_device_id, key_epoch, dirty, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      [listId, envelope, hlc.wallMs, hlc.counter, hlc.deviceId, keyEpoch, now, now],
    );
    return;
  }
  context.db.run(
    `UPDATE pins SET list_enc = ?, hlc_ts_ms = ?, hlc_counter = ?, hlc_device_id = ?, dirty = 1, updated_at = ?
      WHERE list_id = ?`,
    [envelope, hlc.wallMs, hlc.counter, hlc.deviceId, now, listId],
  );
}

function without(items: readonly StoredPinItem[], ids: ReadonlySet<string>): StoredPinItem[] {
  return items
    .filter((item) => item.kind !== 'pin' || !ids.has(item.id))
    .map((item) => (item.kind === 'group' ? { ...item, ids: item.ids.filter((id) => !ids.has(id)) } : item));
}

export function unpinPurged(context: PinContext, docIds: readonly Uint8Array[]): void {
  const gone = new Set(docIds.map(hex));
  const stored = storedPinItems(context);
  if (!storedPins(context).some((id) => gone.has(id))) return;
  writePins(context, without(stored, gone));
}

export interface PinRepositoryOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly clock: HybridLogicalClock;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
}

export class PinRepository {
  readonly #context: PinContext;

  constructor(options: PinRepositoryOptions) {
    this.#context = {
      db: options.db,
      recordKey: deriveFromMasterKey(options.masterKey, 'record'),
      vaultId: options.vaultId,
      clock: options.clock,
      randomBytes: options.randomBytes,
      nowMs: options.nowMs,
    };
  }

  #kindOf(docId: string): PinKind | null {
    const { db } = this.#context;
    const bytes = unhex(docId);
    if (db.query('SELECT 1 FROM entries WHERE doc_id = ? AND deleted_at IS NULL', [bytes]).length > 0) return 'entry';
    if (db.query('SELECT 1 FROM notebooks WHERE doc_id = ? AND deleted_at IS NULL AND purged_at IS NULL', [bytes]).length > 0) {
      return 'notebook';
    }
    return null;
  }

  #items(): StoredPinItem[] {
    return storedPinItems(this.#context);
  }

  #write(items: readonly StoredPinItem[]): void {
    transact(this.#context.db, () => writePins(this.#context, items));
  }

  #group(items: readonly StoredPinItem[], groupId: string): Extract<StoredPinItem, { kind: 'group' }> {
    const found = items.find((item) => item.kind === 'group' && item.groupId === groupId);
    if (found === undefined || found.kind !== 'group') throw new PinError('no-such-group');
    return found;
  }

  #name(items: readonly StoredPinItem[], name: string, except: string | null): string {
    const trimmed = name.trim();
    if (trimmed === '' || trimmed.length > MAX_PIN_GROUP_NAME) throw new PinError('bad-name');
    const folded = trimmed.toLocaleLowerCase();
    if (items.some((item) => item.kind === 'group' && item.groupId !== except && item.name.toLocaleLowerCase() === folded)) {
      throw new PinError('name-taken');
    }
    return trimmed;
  }

  list(): LivePinItem[] {
    const live = (id: string): LivePin | null => {
      const kind = this.#kindOf(id);
      return kind === null ? null : { docId: id, kind };
    };
    const out: LivePinItem[] = [];
    for (const item of this.#items()) {
      if (item.kind === 'pin') {
        const pin = live(item.id);
        if (pin !== null) out.push({ type: 'pin', ...pin, colour: item.colour ?? null });
        continue;
      }
      out.push({
        type: 'group',
        groupId: item.groupId,
        name: item.name,
        open: item.open,
        colour: item.colour ?? null,
        icon: item.icon ?? null,
        pins: item.ids.map(live).filter((pin): pin is LivePin => pin !== null),
      });
    }
    return out;
  }

  stored(): StoredPinItem[] {
    return this.#items();
  }

  pin(docId: Uint8Array, groupId: string | null = null): void {
    const id = hex(docId);
    if (this.#kindOf(id) === null) throw new PinError('no-such-item');
    const items = this.#items();
    const pinned = storedPins(this.#context);
    if (pinned.includes(id)) {
      if (groupId !== null) this.move({ kind: 'pin', docId: id }, groupId, null);
      return;
    }
    if (pinned.length >= MAX_PINS) throw new PinError('too-many');
    if (groupId === null) {
      this.#write([...items, { kind: 'pin', id }]);
      return;
    }
    this.#group(items, groupId);
    this.#write(items.map((item) => (item.kind === 'group' && item.groupId === groupId ? { ...item, ids: [...item.ids, id] } : item)));
  }

  pinMany(docIds: readonly Uint8Array[], groupId: string | null = null): number {
    const items = this.#items();
    const pinned = new Set(storedPins(this.#context));
    const adding: string[] = [];
    for (const docId of docIds) {
      const id = hex(docId);
      if (pinned.size + adding.length >= MAX_PINS) break;
      if (pinned.has(id) || adding.includes(id) || this.#kindOf(id) === null) continue;
      adding.push(id);
    }
    if (adding.length === 0) return 0;
    const next =
      groupId === null
        ? [...items, ...adding.map((id) => ({ kind: 'pin' as const, id }))]
        : items.map((item) => (item.kind === 'group' && item.groupId === groupId ? { ...item, ids: [...item.ids, ...adding] } : item));
    this.#write(next);
    return adding.length;
  }

  unpin(docId: Uint8Array): void {
    const id = hex(docId);
    if (!storedPins(this.#context).includes(id)) return;
    this.#write(without(this.#items(), new Set([id])));
  }

  createGroup(name: string): string {
    const items = this.#items();
    const clean = this.#name(items, name, null);
    if (items.filter((item) => item.kind === 'group').length >= MAX_PIN_GROUPS) throw new PinError('too-many-groups');
    const groupId = hex(this.#context.randomBytes(16));
    this.#write([...items, { kind: 'group', groupId, name: clean, open: true, ids: [] }]);
    return groupId;
  }

  groupNamed(name: string): string | null {
    const items = this.#items();
    const folded = name.trim().toLocaleLowerCase();
    const found = items.find((item) => item.kind === 'group' && item.name.toLocaleLowerCase() === folded);
    if (found !== undefined && found.kind === 'group') return found.groupId;
    try {
      return this.createGroup(name.trim().slice(0, MAX_PIN_GROUP_NAME));
    } catch (error) {
      if (error instanceof PinError) return null;
      throw error;
    }
  }

  updateGroup(groupId: string, patch: { readonly name?: string; readonly open?: boolean }): void {
    const items = this.#items();
    this.#group(items, groupId);
    const name = patch.name === undefined ? undefined : this.#name(items, patch.name, groupId);
    this.#write(
      items.map((item) =>
        item.kind === 'group' && item.groupId === groupId
          ? { ...item, ...(name === undefined ? {} : { name }), ...(patch.open === undefined ? {} : { open: patch.open }) }
          : item,
      ),
    );
  }

  removeGroup(groupId: string): void {
    const items = this.#items();
    const group = this.#group(items, groupId);
    this.#write(
      items.flatMap((item) =>
        item === group ? group.ids.map((id) => ({ kind: 'pin' as const, id })) : [item],
      ),
    );
  }

  setColour(subject: PinSubject, colour: TagColour | null): void {
    const items = this.#items();
    const target =
      subject.kind === 'group'
        ? this.#group(items, subject.groupId)
        : items.find((item) => item.kind === 'pin' && item.id === subject.docId);
    if (target === undefined) throw new PinError('no-such-item');
    this.#write(
      items.map((item) => {
        if (item !== target) return item;
        const next = { ...item };
        delete next.colour;
        return colour === null ? next : { ...next, colour };
      }),
    );
  }

  setGroupIcon(groupId: string, icon: string | null): void {
    if (icon !== null && !ICON.test(icon)) throw new PinError('no-such-item');
    const items = this.#items();
    const target = this.#group(items, groupId);
    this.#write(
      items.map((item) => {
        if (item !== target) return item;
        const next = { ...item };
        delete next.icon;
        return icon === null ? next : { ...next, icon };
      }),
    );
  }

  move(subject: PinSubject, groupId: string | null, before: string | null): void {
    const items = this.#items();
    if (subject.kind === 'group' && groupId !== null) throw new PinError('bad-move');
    if (groupId !== null) this.#group(items, groupId);

    let moving: StoredPinItem;
    let rest: StoredPinItem[];
    if (subject.kind === 'group') {
      moving = this.#group(items, subject.groupId);
      rest = items.filter((item) => item !== moving);
    } else {
      if (!storedPins(this.#context).includes(subject.docId)) throw new PinError('no-such-item');
      const loose = items.find((item) => item.kind === 'pin' && item.id === subject.docId);
      moving = loose !== undefined && groupId === null ? loose : { kind: 'pin', id: subject.docId };
      rest = without(items, new Set([subject.docId]));
    }
    if (before !== null && (before === (subject.kind === 'pin' ? subject.docId : subject.groupId))) return;

    if (groupId === null) {
      const at =
        before === null
          ? rest.length
          : rest.findIndex((item) => (item.kind === 'pin' ? item.id === before : item.groupId === before));
      if (at < 0) throw new PinError('bad-move');
      this.#write([...rest.slice(0, at), moving, ...rest.slice(at)]);
      return;
    }
    const id = subject.kind === 'pin' ? subject.docId : '';
    this.#write(
      rest.map((item) => {
        if (item.kind !== 'group' || item.groupId !== groupId) return item;
        const at = before === null ? item.ids.length : item.ids.indexOf(before);
        if (at < 0) throw new PinError('bad-move');
        return { ...item, ids: [...item.ids.slice(0, at), id, ...item.ids.slice(at)] };
      }),
    );
  }
}

function unhex(id: string): Uint8Array {
  return Uint8Array.from(id.match(/../g) ?? [], (b) => parseInt(b, 16));
}
