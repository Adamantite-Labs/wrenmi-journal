import { readFile, readdir, realpath, stat, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { posix, win32 } from 'node:path';

import type { KeptBy } from '@wrenmi/api-contract';

export interface Listed {
  readonly name: string;
  readonly directory: boolean;
}

export interface PlaceProbe {
  readonly platform: NodeJS.Platform;
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  real(path: string): Promise<string | null>;
  list(folder: string): Promise<readonly Listed[]>;
  text(path: string): Promise<string | null>;
  device(path: string): Promise<number | null>;
  type(path: string): Promise<number | null>;
}

const SMALL_FILE_BYTES = 64 * 1024;
const MAX_DEPTH = 64;
const ZFS = 0x2fc12fc1;

const SYNC_JOURNAL = /^\._?sync_[0-9a-f]{12}\.db$/;

const CLOUD_STORAGE: readonly (readonly [string, KeptBy])[] = [
  ['Dropbox', 'dropbox'],
  ['GoogleDrive', 'google-drive'],
  ['OneDrive', 'onedrive'],
  ['Box', 'box'],
  ['ProtonDrive', 'proton-drive'],
  ['Nextcloud', 'nextcloud'],
];

export function systemProbe(): PlaceProbe {
  return {
    platform: process.platform,
    home: homedir(),
    env: process.env,
    real: (path) => realpath(path).catch(() => null),
    list: async (folder) => {
      try {
        return (await readdir(folder, { withFileTypes: true })).map((entry) => ({
          name: entry.name,
          directory: entry.isDirectory(),
        }));
      } catch {
        return [];
      }
    },
    text: async (path) => {
      try {
        const found = await stat(path);
        if (!found.isFile() || found.size > SMALL_FILE_BYTES) return null;
        return await readFile(path, 'utf8');
      } catch {
        return null;
      }
    },
    device: async (path) => {
      try {
        return (await stat(path)).dev;
      } catch {
        return null;
      }
    },
    type: async (path) => {
      try {
        return Number((await statfs(path)).type);
      } catch {
        return null;
      }
    },
  };
}

function dropboxFolders(text: string | null): string[] {
  if (text === null) return [];
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== 'object' || parsed === null) return [];
    return Object.values(parsed)
      .map((account: unknown) =>
        typeof account === 'object' && account !== null ? (account as { path?: unknown }).path : undefined,
      )
      .filter((path): path is string => typeof path === 'string' && path !== '');
  } catch {
    return [];
  }
}

// Reads where the file is, never the file. Silence is not a promise that no copies are kept.
export async function keptCopiesAt(containerPath: string, probe: PlaceProbe = systemProbe()): Promise<KeptBy | null> {
  const p = probe.platform === 'win32' ? win32 : posix;
  const folder = await probe.real(p.dirname(p.resolve(containerPath)));
  if (folder === null) return null;

  const within = (parent: string | null | undefined): string | null => {
    if (parent === null || parent === undefined || parent === '') return null;
    const rest = p.relative(parent, folder);
    if (rest === '..' || rest.startsWith(`..${p.sep}`) || p.isAbsolute(rest)) return null;
    return rest;
  };
  const home = (await probe.real(probe.home)) ?? probe.home;

  if (probe.platform === 'darwin') {
    if (within(p.join(home, 'Library', 'Mobile Documents')) !== null) return 'icloud-drive';
    const rest = within(p.join(home, 'Library', 'CloudStorage'));
    if (rest !== null && rest !== '') {
      const provider = rest.split(p.sep)[0] ?? '';
      return CLOUD_STORAGE.find(([prefix]) => provider.startsWith(prefix))?.[1] ?? 'cloud-drive';
    }
  }

  if (probe.platform === 'win32') {
    for (const name of ['OneDrive', 'OneDriveConsumer', 'OneDriveCommercial']) {
      const given = probe.env[name];
      if (given === undefined || given === '') continue;
      if (within((await probe.real(given)) ?? given) !== null) return 'onedrive';
    }
  }

  const records =
    probe.platform === 'win32'
      ? [probe.env['APPDATA'], probe.env['LOCALAPPDATA']]
          .filter((base): base is string => base !== undefined && base !== '')
          .map((base) => p.join(base, 'Dropbox', 'info.json'))
      : [p.join(home, '.dropbox', 'info.json')];
  for (const record of records) {
    for (const given of dropboxFolders(await probe.text(record))) {
      if (within((await probe.real(given)) ?? given) !== null) return 'dropbox';
    }
  }

  // macOS asks the person before a program lists some folders, so nothing is listed there.
  if (probe.platform === 'darwin') return null;

  const device = await probe.device(folder);
  let sameDisk = device !== null;
  let synced: KeptBy | null = null;
  let snapshots = false;
  let top = folder;
  let at = folder;
  for (let depth = 0; depth < MAX_DEPTH; depth += 1) {
    const listed = await probe.list(at);
    // Once a folder above is on another disk, nothing further up is this disk again.
    if (sameDisk && (await probe.device(at)) !== device) sameDisk = false;
    if (sameDisk) top = at;
    if (synced === null) {
      if (listed.some((entry) => entry.name === '.stfolder')) synced = 'syncthing';
      else if (listed.some((entry) => entry.directory && entry.name === '.dropbox.cache')) synced = 'dropbox';
      else if (listed.some((entry) => !entry.directory && SYNC_JOURNAL.test(entry.name))) synced = 'nextcloud';
    }
    if (probe.platform === 'linux' && sameDisk && listed.some((entry) => entry.directory && entry.name === '.snapshots')) {
      snapshots = true;
    }
    const up = p.dirname(at);
    if (up === at) break;
    at = up;
  }
  if (synced !== null) return synced;
  if (snapshots) return 'snapshots';

  if (probe.platform === 'linux' && (await probe.type(folder)) === ZFS) {
    if ((await probe.list(p.join(top, '.zfs', 'snapshot'))).length > 0) return 'snapshots';
  }
  return null;
}
