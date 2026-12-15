import {
  deriveFromMasterKey,
  deriveTagKey,
  envelopeKeyEpoch,
  fromUtf8,
  openRecord,
  sealRecord,
  tagHmac,
  utf8,
  type HybridLogicalClock,
  type RandomBytesFn,
} from '@wrenmi/core';

import type { SqlDriver } from './driver.js';
import { META_KEYS } from './schema.js';
import { transact } from './transaction.js';

export const ICONS_RECORD_ID = new TextEncoder().encode('wrenmi.iconset.1');

export const ICON = /^(?:emoji:[^\s\p{Cc}]{1,24}|(?:lucide|phosphor):[a-z0-9-]{1,64})$/u;

export interface StoredIcons {
  readonly notebooks: Readonly<Record<string, string>>;
  readonly tags: Readonly<Record<string, string>>;
}

export interface IconContext {
  readonly db: SqlDriver;
  readonly recordKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly randomBytes: RandomBytesFn;
  readonly clock?: HybridLogicalClock;
  readonly nowMs?: () => number;
}

const hex = (bytes: Uint8Array): string => Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
const unhex = (text: string): Uint8Array => Uint8Array.from(text.match(/../g) ?? [], (h) => parseInt(h, 16));
const EMPTY: StoredIcons = Object.freeze({ notebooks: {}, tags: {} });

function row(db: SqlDriver): Uint8Array | null {
  const found = db.query('SELECT value FROM meta WHERE key = ?', [META_KEYS.icons])[0]?.[0];
  return found instanceof Uint8Array ? found : null;
}

export function parseIcons(text: string): StoredIcons {
  const parsed = JSON.parse(text) as { notebooks?: unknown; tags?: unknown };
  const pick = (value: unknown, id: RegExp): Record<string, string> => {
    const out: Record<string, string> = {};
    if (typeof value !== 'object' || value === null) return out;
    for (const [key, icon] of Object.entries(value as Record<string, unknown>)) {
      if (id.test(key) && typeof icon === 'string' && ICON.test(icon)) out[key] = icon;
    }
    return out;
  };
  return { notebooks: pick(parsed.notebooks, /^[0-9a-f]{32}$/u), tags: pick(parsed.tags, /^[0-9a-f]{64}$/u) };
}

export function storedIcons(context: IconContext): StoredIcons {
  const found = row(context.db);
  if (found === null) return EMPTY;
  try {
    return parseIcons(fromUtf8(openRecord(context.recordKey, { vaultId: context.vaultId, docId: ICONS_RECORD_ID }, found)));
  } catch {
    return EMPTY;
  }
}

function writeIcons(context: IconContext, icons: StoredIcons): void {
  const found = row(context.db);
  const keyEpoch = found === null ? 0 : envelopeKeyEpoch(found);
  const envelope = sealRecord(
    context.recordKey,
    { vaultId: context.vaultId, docId: ICONS_RECORD_ID, keyEpoch },
    utf8(JSON.stringify(icons)),
    context.randomBytes,
  );
  context.db.run('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [
    META_KEYS.icons,
    envelope,
  ]);
}

export function sweepIcons(context: IconContext): void {
  const icons = storedIcons(context);
  const tags = Object.keys(icons.tags);
  const notebooks = Object.keys(icons.notebooks);
  if (tags.length === 0 && notebooks.length === 0) return;
  const keptTags = Object.fromEntries(
    Object.entries(icons.tags).filter(
      ([mac]) => context.db.query('SELECT 1 FROM entry_tags WHERE tag_hmac = ? LIMIT 1', [unhex(mac)]).length > 0,
    ),
  );
  const keptNotebooks = Object.fromEntries(
    Object.entries(icons.notebooks).filter(
      ([id]) => context.db.query('SELECT 1 FROM notebooks WHERE doc_id = ? AND purged_at IS NULL', [unhex(id)]).length > 0,
    ),
  );
  if (Object.keys(keptTags).length === tags.length && Object.keys(keptNotebooks).length === notebooks.length) return;
  writeIcons(context, { notebooks: keptNotebooks, tags: keptTags });
}

export function moveTagIcon(context: IconContext, from: Uint8Array, to: Uint8Array): void {
  const icons = storedIcons(context);
  const icon = icons.tags[hex(from)];
  if (icon === undefined || icons.tags[hex(to)] !== undefined) return;
  writeIcons(context, { ...icons, tags: { ...icons.tags, [hex(to)]: icon } });
}

export interface IconRepositoryOptions {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly clock: HybridLogicalClock;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
}

export class IconRepository {
  readonly #context: IconContext;
  readonly #tagKey: Uint8Array;

  constructor(options: IconRepositoryOptions) {
    const recordKey = deriveFromMasterKey(options.masterKey, 'record');
    this.#context = { db: options.db, recordKey, vaultId: options.vaultId, randomBytes: options.randomBytes };
    this.#tagKey = deriveTagKey(recordKey);
  }

  notebooks(): Readonly<Record<string, string>> {
    return storedIcons(this.#context).notebooks;
  }

  tagIcon(tag: string): string | null {
    return storedIcons(this.#context).tags[hex(tagHmac(this.#tagKey, tag))] ?? null;
  }

  setNotebookIcon(docId: Uint8Array, icon: string | null): boolean {
    if (icon !== null && !ICON.test(icon)) return false;
    if (this.#context.db.query('SELECT 1 FROM notebooks WHERE doc_id = ? AND purged_at IS NULL', [docId]).length === 0) return false;
    transact(this.#context.db, () => {
      const icons = storedIcons(this.#context);
      const notebooks = { ...icons.notebooks };
      if (icon === null) delete notebooks[hex(docId)];
      else notebooks[hex(docId)] = icon;
      writeIcons(this.#context, { ...icons, notebooks });
    });
    return true;
  }

  setTagIcon(tag: string, icon: string | null): boolean {
    if (icon !== null && !ICON.test(icon)) return false;
    const mac = tagHmac(this.#tagKey, tag);
    if (this.#context.db.query('SELECT 1 FROM entry_tags WHERE tag_hmac = ? LIMIT 1', [mac]).length === 0) return false;
    transact(this.#context.db, () => {
      const icons = storedIcons(this.#context);
      const tags = { ...icons.tags };
      if (icon === null) delete tags[hex(mac)];
      else tags[hex(mac)] = icon;
      writeIcons(this.#context, { ...icons, tags });
    });
    return true;
  }
}
