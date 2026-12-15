import type { ImportedDetails } from '@wrenmi/api-contract';
import { ENTRY_META_FIELD, IMPORTED_KEY, documentFrom, encodeState, hex, markdown, repointLinks } from '@wrenmi/core';
import type { EntryRepository, NotebookRepository } from '@wrenmi/db';

import { DAY_ONE, DAYONE_ENTRY, DAYONE_JOURNAL, journalPlaceholder } from './import-dayone.js';

const WHOLE_ENTRY = new RegExp(`^(?:${DAYONE_ENTRY.source})$`);

function linksInWriting(state: Uint8Array): Set<string> {
  const written = markdown.stateToMarkdown(state).markdown;
  return new Set([...written.matchAll(/<wrenmi:(?:entry|notebook)\/([0-9a-f]{32})>/g)].map((m) => m[1]!));
}
const PAGE = 200;

interface Imported {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly state: Uint8Array;
  readonly details: ImportedDetails;
  readonly createdAt: number;
  readonly updatedAt: number;
}

function detailsOf(state: Uint8Array): ImportedDetails | null {
  const value = documentFrom(state).getMap(ENTRY_META_FIELD).get(IMPORTED_KEY) as unknown;
  if (typeof value !== 'object' || value === null) return null;
  const details = value as ImportedDetails;
  return typeof details.source === 'string' ? details : null;
}

function entryOf(address: string): { journal: string | null; uuid: string } | null {
  const match = WHOLE_ENTRY.exec(address);
  if (match === null) return null;
  return { journal: match[1] ?? null, uuid: (match[2] ?? match[3] ?? '').toUpperCase() };
}

function dayOneEntries(entries: EntryRepository): Imported[] {
  const out: Imported[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const page = entries.list({ limit: PAGE, offset, deleted: false });
    for (const summary of page) {
      const entry = entries.get(summary.docId);
      if (entry === null) continue;
      const details = detailsOf(entry.bodyState);
      if (details?.source !== DAY_ONE) continue;
      out.push({
        docId: summary.docId,
        title: entry.title,
        state: entry.bodyState,
        details,
        createdAt: entry.createdAt,
        updatedAt: entry.updatedAt,
      });
    }
    if (page.length < PAGE) break;
  }
  return out;
}

const addressesOf = (details: ImportedDetails): string[] =>
  Object.values(details.links ?? {}).filter((a): a is string => typeof a === 'string');

function learnJournals(entries: EntryRepository, imported: readonly Imported[], live: ReadonlySet<string>): Map<string, string> {
  const journals = new Map<string, string>();
  const learn = (address: string): void => {
    const found = entryOf(address);
    if (found === null || found.journal === null || journals.has(found.journal)) return;
    const target = entries.get(entries.importIdFor(`dayone:entry:${found.uuid}`));
    if (target !== null && target.deletedAt === null && target.notebookId !== null) {
      journals.set(found.journal, hex(target.notebookId));
    }
  };
  for (const { details } of imported) for (const address of addressesOf(details)) learn(address);
  for (const { details } of imported) {
    for (const [docId, address] of Object.entries(details.links ?? {})) {
      const journal = typeof address === 'string' ? DAYONE_JOURNAL.exec(address)?.[1] : undefined;
      if (journal !== undefined && !journals.has(journal) && live.has(docId)) journals.set(journal, docId);
    }
  }
  return journals;
}

const placeholderFor = (entries: EntryRepository, journal: string): string =>
  hex(journalPlaceholder((source) => entries.importIdFor(source), journal));

export function reconnectDayOneLinks(entries: EntryRepository, notebooks?: NotebookRepository): number {
  const imported = dayOneEntries(entries);
  const live = new Set((notebooks?.list() ?? []).map((n) => hex(n.docId)));
  const journals = learnJournals(entries, imported, live);
  const learned = new Map([...journals].map(([journal, notebook]) => [placeholderFor(entries, journal), notebook]));
  return repointPlaceholders(entries, imported, learned);
}

export function connectDayOneJournal(
  entries: EntryRepository,
  notebooks: NotebookRepository,
  journal: string,
  notebookId: Uint8Array,
): number | null {
  const target = hex(notebookId);
  if (!notebooks.list().some((n) => hex(n.docId) === target)) return null;
  return repointPlaceholders(entries, dayOneEntries(entries), new Map([[placeholderFor(entries, journal), target]]));
}

function repointPlaceholders(entries: EntryRepository, imported: readonly Imported[], learned: ReadonlyMap<string, string>): number {
  let reconnected = 0;
  for (const { docId, state, details, createdAt, updatedAt } of imported) {
    const links: Record<string, string> = { ...(details.links ?? {}) };
    const own = new Map([...learned].filter(([placeholder]) => placeholder in links));
    if (own.size === 0) continue;
    const repointed = repointLinks(state, 'notebook', own);
    if (repointed === null) continue;
    for (const [placeholder, notebook] of own) {
      links[notebook] = links[placeholder]!;
      delete links[placeholder];
    }
    const doc = documentFrom(repointed);
    doc.getMap(ENTRY_META_FIELD).set(IMPORTED_KEY, { ...details, links });
    entries.update(docId, { bodyState: encodeState(doc) }, { keepVersion: 'import' });
    entries.setDates(docId, { createdAt, updatedAt });
    reconnected += own.size;
  }
  return reconnected;
}

export interface WaitingJournal {
  readonly journal: string | null;
  readonly address: string | null;
  readonly links: number;
  readonly from: readonly string[];
}

export function waitingDayOneJournals(entries: EntryRepository, notebooks: NotebookRepository): WaitingJournal[] {
  const live = new Set(notebooks.list().map((n) => hex(n.docId)));
  const groups = new Map<string, { journal: string | null; links: number; from: Set<string> }>();
  for (const { title, state, details } of dayOneEntries(entries)) {
    const inWriting = linksInWriting(state);
    for (const [docId, address] of Object.entries(details.links ?? {})) {
      if (typeof address !== 'string' || !inWriting.has(docId)) continue;
      const journal = DAYONE_JOURNAL.exec(address)?.[1];
      const entry = journal === undefined ? entryOf(address) : null;
      if (journal === undefined && entry === null) continue;
      const here =
        journal !== undefined ? live.has(docId) : entries.get(Uint8Array.from(docId.match(/../g)!.map((b) => parseInt(b, 16)))) !== null;
      if (here) continue;
      const key = journal ?? entry?.journal ?? '';
      const group = groups.get(key) ?? { journal: key === '' ? null : key, links: 0, from: new Set<string>() };
      group.links++;
      group.from.add(title);
      groups.set(key, group);
    }
  }
  return [...groups.values()]
    .map((g) => ({
      journal: g.journal,
      address: g.journal === null ? null : `https://dayone.me/journals/${g.journal}`,
      links: g.links,
      from: [...g.from].sort(),
    }))
    .sort((a, b) => b.links - a.links || (a.journal ?? '').localeCompare(b.journal ?? ''));
}
