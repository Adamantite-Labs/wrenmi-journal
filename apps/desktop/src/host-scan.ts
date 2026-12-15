import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
// eslint-disable-next-line no-restricted-imports -- see above: this is the code that polices the rule
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Needle {
  readonly label: string;
  readonly encoding: 'utf8' | 'utf16le';
  readonly bytes: Buffer;
}

export interface Hit {
  readonly path: string;
  readonly label: string;
  readonly encoding: 'utf8' | 'utf16le';
}

export function needlesFor(canaries: Readonly<Record<string, string>>): Needle[] {
  return Object.entries(canaries).flatMap(([label, text]) => [
    { label, encoding: 'utf8' as const, bytes: Buffer.from(text, 'utf8') },
    { label, encoding: 'utf16le' as const, bytes: Buffer.from(text, 'utf16le') },
  ]);
}

export function scanFile(
  path: string,
  needles: readonly Needle[],
  hits: Hit[],
  unreadable: string[],
): void {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    try {
      if (statSync(path).size === 0) return;
    } catch { /* ignored */ }
    unreadable.push(path);
    return;
  }
  for (const needle of needles) {
    if (bytes.includes(needle.bytes)) {
      hits.push({ path, label: needle.label, encoding: needle.encoding });
    }
  }
}

export function scanTree(
  dir: string,
  needles: readonly Needle[],
  hits: Hit[],
  unreadable: string[],
  options: { readonly since?: number } = {},
): number {
  let scanned = 0;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    unreadable.push(dir);
    return 0;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      scanned += scanTree(path, needles, hits, unreadable, options);
      continue;
    }
    if (!entry.isFile()) continue;
    if (options.since !== undefined) {
      try {
        if (statSync(path).mtimeMs < options.since) continue;
      } catch {
        unreadable.push(path);
        continue;
      }
    }
    scanFile(path, needles, hits, unreadable);
    scanned += 1;
  }
  return scanned;
}

export interface HostScan {
  readonly hits: Hit[];
  readonly unreadable: string[];
  readonly filesScanned: number;
  readonly userDataFiles: number;
  readonly targets: ReadonlyArray<{ path: string; existed: boolean; files: number; refused: boolean }>;
}

export function scanHost(options: {
  readonly needles: readonly Needle[];
  readonly userDataDir: string;
  readonly since: number;
}): HostScan {
  const hits: Hit[] = [];
  const unreadable: string[] = [];
  let filesScanned = 0;

  const userDataFiles = scanTree(options.userDataDir, options.needles, hits, unreadable);
  filesScanned += userDataFiles;

  filesScanned += scanTree(tmpdir(), options.needles, hits, unreadable, { since: options.since });

  const home = homedir();
  const targets: { path: string; existed: boolean; files: number; refused: boolean }[] = [];
  for (const path of [
    join(home, '.config', 'enchant'),
    join(home, '.hunspell_en_US'),
    join(home, 'Library', 'Spelling'),
    join(home, 'AppData', 'Roaming', 'Microsoft', 'Spelling'),
    join(home, '.local', 'share', 'recently-used.xbel'),
    join(home, '.recently-used.xbel'),
    join(home, 'Library', 'Application Support', 'com.apple.sharedfilelist'),
  ]) {
    if (!existsSync(path)) {
      targets.push({ path, existed: false, files: 0, refused: false });
      continue;
    }
    const directory = statSync(path).isDirectory();
    const files = directory
      ? scanTree(path, options.needles, hits, unreadable)
      : (scanFile(path, options.needles, hits, unreadable), 1);
    targets.push({ path, existed: true, files, refused: directory && refusedToList(path) });
    filesScanned += files;
  }

  return { hits, unreadable, filesScanned, userDataFiles, targets };
}

function refusedToList(dir: string): boolean {
  try {
    readdirSync(dir);
    return false;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return code === 'EPERM' || code === 'EACCES';
  }
}

export function sharedTempDir(): string {
  return tmpdir();
}
