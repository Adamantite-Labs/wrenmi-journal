import { documentFrom, fieldValuesOf, iconOf, normalizeBodyState, type StoredFieldValue } from '../crdt/document.js';
import { notesIn, stateToMarkdown } from '../markdown/index.js';

export interface EntryState {
  readonly title: string;
  readonly bodyState: Uint8Array;
}

export interface FieldChange {
  readonly fieldId: string;
  readonly before: StoredFieldValue | null;
  readonly after: StoredFieldValue | null;
}

export interface EntryChanges {
  readonly words: boolean;
  readonly fields: readonly FieldChange[];
  readonly icon: { readonly before: string | null; readonly after: string | null } | null;
  readonly notes?: boolean;
}

export function anyChange(changes: EntryChanges): boolean {
  return changes.words || changes.fields.length > 0 || changes.icon !== null || changes.notes === true;
}

function iconIn(state: Uint8Array): string | null {
  if (state.length === 0) return null;
  try {
    return iconOf(documentFrom(normalizeBodyState(state)));
  } catch {
    return null;
  }
}

function wordsOf(state: Uint8Array): string {
  try {
    return stateToMarkdown(normalizeBodyState(state), { notes: false }).markdown;
  } catch {
    return '';
  }
}

function notesKey(state: Uint8Array): string {
  if (state.length === 0) return '';
  try {
    return JSON.stringify([...notesIn(documentFrom(normalizeBodyState(state)))].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, n]) => [id, n.content]));
  } catch {
    return '';
  }
}

export function entryChanges(before: EntryState, after: EntryState): EntryChanges {
  const words = before.title !== after.title || wordsOf(before.bodyState) !== wordsOf(after.bodyState);
  const was = fieldValuesOf(before.bodyState);
  const now = fieldValuesOf(after.bodyState);
  const fields = [...new Set([...Object.keys(was), ...Object.keys(now)])]
    .sort()
    .filter((id) => JSON.stringify(was[id] ?? null) !== JSON.stringify(now[id] ?? null))
    .map((fieldId) => ({ fieldId, before: was[fieldId] ?? null, after: now[fieldId] ?? null }));
  const iconBefore = iconIn(before.bodyState);
  const iconAfter = iconIn(after.bodyState);
  return {
    words,
    fields,
    icon: iconBefore === iconAfter ? null : { before: iconBefore, after: iconAfter },
    notes: notesKey(before.bodyState) !== notesKey(after.bodyState),
  };
}
