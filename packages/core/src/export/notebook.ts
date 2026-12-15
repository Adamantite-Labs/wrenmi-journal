import * as Y from 'yjs';

import { bodyFragment, documentFrom, encodeState } from '../crdt/document.js';
import { fieldValuesOf } from '../crdt/document.js';
import { hex, type ExportEntry, type ExportPayload, type ExportPinItem } from './model.js';

export interface NotebookExport {
  readonly payload: ExportPayload;
  readonly linksOut: number;
}

export function onlyNotebook(payload: ExportPayload, notebookId: Uint8Array): NotebookExport | null {
  const rootId = hex(notebookId);
  if (!payload.notebooks.some((n) => hex(n.docId) === rootId)) return null;

  const inside = new Set([rootId]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const n of payload.notebooks) {
      const id = hex(n.docId);
      if (!inside.has(id) && n.parentId !== null && inside.has(hex(n.parentId))) {
        inside.add(id);
        grew = true;
      }
    }
  }
  const notebooks = payload.notebooks
    .filter((n) => inside.has(hex(n.docId)))
    .map((n) => (hex(n.docId) === rootId ? { ...n, parentId: null } : n));

  const kept = payload.entries.filter((e) => e.notebookId !== null && inside.has(hex(e.notebookId)));
  const keptIds = new Set(kept.map((e) => hex(e.docId)));
  const titles = new Map<string, string>([
    ...payload.entries.map((e): [string, string] => [hex(e.docId), e.title]),
    ...payload.notebooks.map((n): [string, string] => [hex(n.docId), n.title]),
  ]);
  const reachable = (kind: string, id: string): boolean => (kind === 'notebook' ? inside.has(id) : keptIds.has(id));

  let linksOut = 0;
  const entries = kept.map((entry): ExportEntry => {
    const { state, count } = linksToWords(entry.bodyState, reachable, titles);
    linksOut += count;
    return count === 0 ? entry : { ...entry, bodyState: state };
  });

  const used = new Set(entries.flatMap((e) => e.attachments.map(hex)));
  const attachments = payload.attachments.filter((a) => used.has(hex(a.id)));

  const valued = new Set(entries.flatMap((e) => Object.keys(fieldValuesOf(e.bodyState))));
  const fields = payload.fields
    ?.filter((f) => valued.has(hex(f.fieldId)))
    .map((f) => {
      if (f.scope.kind === 'all') return f;
      const ids = f.scope.notebookIds.filter((id) => inside.has(id));
      return { ...f, scope: ids.length === 0 ? ({ kind: 'all' } as const) : { kind: 'notebooks' as const, notebookIds: ids } };
    });

  const pinned = (id: Uint8Array): boolean => keptIds.has(hex(id)) || inside.has(hex(id));
  const pins = payload.pins?.flatMap((item): ExportPinItem[] => {
    if (item.kind === 'pin') return pinned(item.id) ? [item] : [];
    const ids = item.ids.filter(pinned);
    return ids.length === 0 ? [] : [{ ...item, ids }];
  });

  return {
    payload: {
      ...payload,
      entries,
      notebooks,
      attachments,
      ...(fields === undefined ? {} : { fields }),
      ...(pins === undefined ? {} : { pins }),
    },
    linksOut,
  };
}

function linksToWords(
  state: Uint8Array,
  reachable: (kind: string, id: string) => boolean,
  titles: ReadonlyMap<string, string>,
): { state: Uint8Array; count: number } {
  if (state.length === 0) return { state, count: 0 };
  let doc: Y.Doc;
  try {
    doc = documentFrom(state);
  } catch {
    return { state, count: 0 };
  }
  let count = 0;
  doc.transact(() => {
    const visit = (parent: Y.XmlFragment | Y.XmlElement): void => {
      for (let i = parent.length - 1; i >= 0; i--) {
        const child = parent.get(i);
        if (!(child instanceof Y.XmlElement)) continue;
        const name = child.nodeName;
        const id = String(child.getAttribute('docId') ?? '');
        if (name === 'wrenmiLink') {
          const kind = String(child.getAttribute('kind') ?? 'entry');
          if (kind === 'file' || reachable(kind, id)) continue;
          const label = child.getAttribute('label');
          const words = typeof label === 'string' && label !== '' ? label : (titles.get(id) ?? '');
          parent.delete(i, 1);
          if (words !== '') parent.insert(i, [new Y.XmlText(words)]);
          count += 1;
          continue;
        }
        if (name === 'entryEmbed') {
          if (reachable('entry', id)) continue;
          const words = titles.get(id) ?? '';
          const line = new Y.XmlElement('paragraph');
          if (words !== '') line.insert(0, [new Y.XmlText(words)]);
          parent.delete(i, 1);
          parent.insert(i, [line]);
          count += 1;
          continue;
        }
        visit(child);
      }
    };
    visit(bodyFragment(doc));
  });
  return count === 0 ? { state, count } : { state: encodeState(doc), count };
}
