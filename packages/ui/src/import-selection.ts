import type { ImportPreviewResponse, ReviewAttachment, ReviewEntry, ReviewNotebook } from '@wrenmi/api-contract';

export type Preview = ImportPreviewResponse;

export type ReviewNode =
  | {
      readonly kind: 'notebook';
      readonly notebook: ReviewNotebook;
      readonly children: readonly ReviewNode[];
      readonly leaves: readonly string[];
    }
  | { readonly kind: 'entry'; readonly entry: ReviewEntry };

export type Resolution = 'keep' | 'replace' | 'copy';
export type Resolutions = ReadonlyMap<string, Resolution>;

export const isNew = (entry: ReviewEntry): boolean => !entry.alreadyHere && !entry.changed;

const resolved = (resolutions: Resolutions, id: string): Resolution => resolutions.get(id) ?? 'keep';

export const newestOf = (entry: ReviewEntry): Resolution =>
  entry.hereUpdatedAt !== null && entry.updatedAt > entry.hereUpdatedAt ? 'replace' : 'keep';

export const entryKey = (id: string): string => `e:${id}`;
export const notebookKey = (id: string): string => `n:${id}`;

export function buildTree(preview: Preview): ReviewNode[] {
  const byId = new Map(preview.notebooks.map((n) => [n.id, n]));
  const inCycle = (id: string): boolean => {
    const seen = new Set<string>();
    for (let at = byId.get(id); at !== undefined; at = at.parentId === null ? undefined : byId.get(at.parentId)) {
      if (seen.has(at.id)) return true;
      seen.add(at.id);
    }
    return false;
  };
  const parentOf = (n: ReviewNotebook): string | null =>
    n.parentId !== null && byId.has(n.parentId) && !inCycle(n.id) ? n.parentId : null;

  const notebooksUnder = new Map<string | null, ReviewNotebook[]>();
  for (const notebook of preview.notebooks) {
    const parent = parentOf(notebook);
    notebooksUnder.set(parent, [...(notebooksUnder.get(parent) ?? []), notebook]);
  }
  const entriesUnder = new Map<string | null, ReviewEntry[]>();
  for (const entry of preview.entries) {
    const home = entry.notebookId !== null && byId.has(entry.notebookId) ? entry.notebookId : null;
    entriesUnder.set(home, [...(entriesUnder.get(home) ?? []), entry]);
  }

  const holdsEntries = (id: string): boolean =>
    (entriesUnder.get(id)?.length ?? 0) > 0 || (notebooksUnder.get(id) ?? []).some((child) => holdsEntries(child.id));

  const build = (parent: string | null): ReviewNode[] => {
    const notebooks: ReviewNode[] = (notebooksUnder.get(parent) ?? []).map((notebook) => {
      const children = build(notebook.id);
      const beneath = allLeaves(children);
      const leaves = beneath.some((key) => key.startsWith('e:'))
        ? beneath
        : holdsEntries(notebook.id)
          ? beneath
          : [notebookKey(notebook.id), ...beneath];
      return { kind: 'notebook', notebook, children, leaves };
    });
    const entries: ReviewNode[] = (entriesUnder.get(parent) ?? []).map((entry) => ({ kind: 'entry', entry }));
    return [...notebooks, ...entries];
  };
  return build(null);
}

function allLeaves(tree: readonly ReviewNode[]): string[] {
  return tree.flatMap((node) =>
    node.kind === 'notebook' ? node.leaves : isNew(node.entry) ? [entryKey(node.entry.id)] : [],
  );
}

export function defaultSelection(tree: readonly ReviewNode[]): Set<string> {
  return new Set(allLeaves(tree));
}

export function defaultResolutions(preview: Preview): Map<string, Resolution> {
  return new Map(preview.entries.filter((e) => e.changed).map((e) => [e.id, newestOf(e)]));
}

export function notebookState(node: ReviewNode & { kind: 'notebook' }, chosen: ReadonlySet<string>): 'all' | 'some' | 'none' {
  const on = node.leaves.filter((key) => chosen.has(key)).length;
  if (on === 0) return 'none';
  return on === node.leaves.length ? 'all' : 'some';
}

export function toggleNotebook(node: ReviewNode & { kind: 'notebook' }, chosen: ReadonlySet<string>): Set<string> {
  const next = new Set(chosen);
  const turnOff = notebookState(node, chosen) === 'all';
  for (const key of node.leaves) {
    if (turnOff) next.delete(key);
    else next.add(key);
  }
  return next;
}

export function toggleKey(key: string, chosen: ReadonlySet<string>): Set<string> {
  const next = new Set(chosen);
  if (next.has(key)) next.delete(key);
  else next.add(key);
  return next;
}

export function visibleAttachments(
  preview: Preview,
  chosen: ReadonlySet<string>,
  resolutions: Resolutions = new Map(),
): ReviewAttachment[] {
  const here = new Set(preview.entries.filter((e) => !isNew(e)).map((e) => e.id));
  return preview.attachments.filter(
    (a) =>
      a.fills ||
      a.entries.some((id) => chosen.has(entryKey(id)) || (here.has(id) && resolved(resolutions, id) !== 'keep')) ||
      (a.state === 'already-here' && a.entries.some((id) => here.has(id))),
  );
}

export function picturesInOrder(shown: readonly ReviewAttachment[]): ReviewAttachment[] {
  const rank = (a: ReviewAttachment): number => (a.state === 'new' ? 0 : a.state === 'already-here' ? 2 : 1);
  return [...shown].sort((a, b) => rank(a) - rank(b) || b.byteLength - a.byteLength);
}

export function openOnChanges(preview: Preview): Set<string> {
  const byId = new Map(preview.notebooks.map((n) => [n.id, n]));
  const open = new Set<string>();
  for (const entry of preview.entries) {
    if (!entry.changed) continue;
    for (let at = entry.notebookId === null ? undefined : byId.get(entry.notebookId); at !== undefined && !open.has(at.id); ) {
      open.add(at.id);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
  }
  return open;
}

export function defaultPictures(preview: Preview): Set<string> {
  return new Set(preview.attachments.filter((a) => a.state === 'new').map((a) => a.id));
}

export function requestOf(
  preview: Preview,
  chosen: ReadonlySet<string>,
  pictures: ReadonlySet<string>,
  resolutions: Resolutions = new Map(),
): { entries: string[]; notebooks: string[]; attachments: string[]; replace: string[]; copy: string[] } {
  const changed = preview.entries.filter((e) => e.changed);
  return {
    entries: preview.entries.filter((e) => isNew(e) && chosen.has(entryKey(e.id))).map((e) => e.id),
    notebooks: preview.notebooks.filter((n) => chosen.has(notebookKey(n.id))).map((n) => n.id),
    attachments: visibleAttachments(preview, chosen, resolutions)
      .filter((a) => a.state === 'new' && pictures.has(a.id))
      .map((a) => a.id),
    replace: changed.filter((e) => resolved(resolutions, e.id) === 'replace').map((e) => e.id),
    copy: changed.filter((e) => resolved(resolutions, e.id) === 'copy').map((e) => e.id),
  };
}

export interface Estimate {
  readonly entryCount: number;
  readonly pictureCount: number;
  readonly notebookCount: number;
  readonly entryBytes: number;
  readonly pictureBytes: number;
  readonly totalBytes: number;
  readonly roomBytes: number;
  readonly fits: boolean;
  readonly fillAfter: number;
  readonly losesRotation: boolean;
  readonly withPlaceholders: number;
  readonly empty: boolean;
}

export function estimate(
  preview: Preview,
  chosen: ReadonlySet<string>,
  pictures: ReadonlySet<string>,
  resolutions: Resolutions = new Map(),
): Estimate {
  const request = requestOf(preview, chosen, pictures, resolutions);
  const byId = new Map(preview.notebooks.map((n) => [n.id, n]));

  const made = new Set<string>();
  const hang = (id: string | null): void => {
    const seen = new Set<string>();
    for (let at = id === null ? undefined : byId.get(id); at !== undefined && !seen.has(at.id); ) {
      seen.add(at.id);
      made.add(at.id);
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
  };
  for (const id of request.notebooks) hang(id);
  const landing = preview.entries.filter((e) => request.entries.includes(e.id) || request.copy.includes(e.id));
  for (const entry of landing) hang(entry.notebookId);
  const entries = [...landing, ...preview.entries.filter((e) => request.replace.includes(e.id))];

  const writesAny = landing.length > 0 || made.size > 0;
  const entryBytes =
    entries.reduce((sum, e) => sum + e.byteLength, 0) + (writesAny ? preview.room.notebookBytes * (made.size + 1) : 0);
  const sent = new Set(request.attachments);
  const pictureBytes = preview.attachments.filter((a) => sent.has(a.id)).reduce((sum, a) => sum + a.byteLength, 0);
  const totalBytes = entryBytes + pictureBytes;
  const roomBytes = Math.max(0, preview.room.ceilingBytes - preview.room.usedBytes);
  const after = preview.room.usedBytes + totalBytes;

  const left = new Set(
    visibleAttachments(preview, chosen, resolutions)
      .filter((a) => a.state !== 'already-here' && !sent.has(a.id))
      .map((a) => a.id),
  );
  const withPlaceholders = entries.filter((e) =>
    preview.attachments.some((a) => left.has(a.id) && a.entries.includes(e.id)),
  ).length;

  return {
    entryCount: entries.length,
    pictureCount: sent.size,
    notebookCount: made.size,
    entryBytes,
    pictureBytes,
    totalBytes,
    roomBytes,
    fits: totalBytes <= roomBytes,
    fillAfter: preview.room.regionBytes === 0 ? 0 : after / preview.room.regionBytes,
    losesRotation: preview.room.usedBytes <= preview.room.rotationBytes && after > preview.room.rotationBytes,
    withPlaceholders,
    empty: !writesAny && sent.size === 0 && request.replace.length === 0,
  };
}
