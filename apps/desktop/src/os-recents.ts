export type RecentsBackend =
  | 'xbel'
  | 'windows-recent'
  | 'none';

export function recentsBackend(platform: NodeJS.Platform): RecentsBackend {
  if (platform === 'win32') return 'windows-recent';
  if (platform === 'darwin') return 'none';
  return 'xbel';
}

export function recentsCaveat(platform: NodeJS.Platform): string | undefined {
  if (platform === 'win32') {
    return (
      'Windows also records opened files in shell registry keys that hold no ' +
      'readable paths. Those are not touched: removing one entry is not ' +
      'possible, and removing the key would erase your history for every ' +
      'application.'
    );
  }
  if (platform === 'darwin') {
    return (
      'macOS keeps its recent items in a store this application cannot edit ' +
      'safely. Nothing here can remove them.'
    );
  }
  return undefined;
}

export function pathOfFileUri(href: string): string | null {
  if (!href.startsWith('file://')) return null;
  try {
    return decodeURIComponent(href.slice('file://'.length));
  } catch {
    return null;
  }
}

export function xbelWithout(
  xml: string,
  paths: readonly string[],
): { readonly xml: string; readonly removed: number } {
  if (paths.length === 0) return { xml, removed: 0 };
  const wanted = new Set(paths);

  let removed = 0;
  const out = xml.replace(
    /[ \t]*<bookmark\b[^>]*?(?:\/>|>[\s\S]*?<\/bookmark>)\n?/g,
    (element) => {
      const href = /\bhref="([^"]*)"/.exec(element)?.[1];
      if (href === undefined) return element;
      const path = pathOfFileUri(href);
      if (path === null || !wanted.has(path)) return element;
      removed++;
      return '';
    },
  );

  return removed === 0 ? { xml, removed: 0 } : { xml: out, removed };
}

export function windowsRecentMatches(
  entries: readonly string[],
  paths: readonly string[],
  basename: (p: string) => string,
): readonly string[] {
  const wanted = new Set(paths.map((p) => `${basename(p)}.lnk`.toLowerCase()));
  return entries.filter((entry) => wanted.has(entry.toLowerCase()));
}

export interface RecentsFs {
  readonly readFile: (path: string) => string;
  readonly writeFile: (path: string, data: string) => void;
  readonly readdir: (dir: string) => readonly string[];
  readonly unlink: (path: string) => void;
}

export interface RecentsPlaces {
  readonly xbelFile: string;
  readonly windowsRecentDir: string;
}

export function recentEntries(
  backend: RecentsBackend,
  paths: readonly string[],
  places: RecentsPlaces,
  fs: RecentsFs,
  path: { readonly basename: (p: string) => string; readonly join: (a: string, b: string) => string },
  remove: boolean,
): number {
  if (backend === 'none' || paths.length === 0) return 0;
  try {
    if (backend === 'xbel') {
      const result = xbelWithout(fs.readFile(places.xbelFile), paths);
      if (remove && result.removed > 0) fs.writeFile(places.xbelFile, result.xml);
      return result.removed;
    }
    const matches = windowsRecentMatches(fs.readdir(places.windowsRecentDir), paths, path.basename);
    if (remove) for (const match of matches) fs.unlink(path.join(places.windowsRecentDir, match));
    return matches.length;
  } catch {
    return 0;
  }
}

export class JournalsThisRun {
  readonly #paths = new Set<string>();

  note(path: string | null | undefined): void {
    if (typeof path === 'string' && path !== '') this.#paths.add(path);
  }

  get paths(): readonly string[] {
    return [...this.#paths];
  }
}
