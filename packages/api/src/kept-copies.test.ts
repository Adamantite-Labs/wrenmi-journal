import { mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { keptCopiesAt, systemProbe, type Listed, type PlaceProbe } from './kept-copies.js';

const here = dirname(fileURLToPath(import.meta.url));
const windows = process.platform === 'win32';
let root = '';
let made = 0;

beforeAll(() => {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  root = mkdtempSync(join(scratch, 'kept-'));
});

afterAll(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
});

// A made-up home and a made-up disk under it; a name ending in "/" is a folder.
function place(entries: readonly string[]): { home: string; disk: string; probe: PlaceProbe } {
  made += 1;
  const home = join(root, `home-${String(made)}`);
  const disk = join(root, `disk-${String(made)}`);
  mkdirSync(home, { recursive: true });
  mkdirSync(disk, { recursive: true });
  for (const entry of entries) {
    const path = join(disk, entry);
    if (entry.endsWith('/')) mkdirSync(path, { recursive: true });
    else {
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, '');
    }
  }
  const real = systemProbe();
  // Nothing above the scratch folder is looked at, so this machine's own folders decide nothing.
  const list: PlaceProbe['list'] = (folder) => (folder.startsWith(root) ? real.list(folder) : Promise.resolve([]));
  return { home, disk, probe: { ...real, platform: windows ? 'win32' : 'linux', home, env: windows ? { APPDATA: home } : {}, list } };
}

function writeDropboxRecord(home: string, text: string): void {
  const folder = join(home, windows ? 'Dropbox' : '.dropbox');
  mkdirSync(folder);
  writeFileSync(join(folder, 'info.json'), text);
}

function everything(folder: string): string[] {
  const seen: string[] = [];
  const walk = (at: string): void => {
    for (const entry of readdirSync(at, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const path = join(at, entry.name);
      const found = statSync(path, { bigint: true });
      seen.push(`${path} ${String(found.size)} ${String(found.mtimeNs)} ${String(found.ctimeNs)}`);
      if (entry.isDirectory()) walk(path);
    }
  };
  walk(folder);
  return seen;
}

describe('a folder that keeps copies of what is in it, recognised from the folder alone', () => {
  it('says nothing about an ordinary folder, or about one that does not exist', async () => {
    const { disk, probe } = place(['plain/deeper/']);
    expect(await keptCopiesAt(join(disk, 'plain', 'deeper', 'journal'), probe)).toBeNull();
    expect(await keptCopiesAt(join(disk, 'nowhere', 'journal'), probe)).toBeNull();
  });

  it('knows a Syncthing folder by its marker, from any depth inside it', async () => {
    const { disk, probe } = place(['Sync/.stfolder/', 'Sync/a/b/', 'beside/']);
    expect(await keptCopiesAt(join(disk, 'Sync', 'journal'), probe)).toBe('syncthing');
    expect(await keptCopiesAt(join(disk, 'Sync', 'a', 'b', 'journal'), probe)).toBe('syncthing');
    expect(await keptCopiesAt(join(disk, 'beside', 'journal'), probe)).toBeNull();
  });

  it('knows a Nextcloud or ownCloud folder by the database its client keeps there, and no other file', async () => {
    const { disk, probe } = place(['Cloud/.sync_0123456789ab.db', 'Cloud/in/', 'Older/._sync_abcdef012345.db', 'Mine/.sync_notes.db', 'Mine/.sync_0123456789AB.db', 'Folder/.sync_0123456789ab.db/']);
    expect(await keptCopiesAt(join(disk, 'Cloud', 'in', 'journal'), probe)).toBe('nextcloud');
    expect(await keptCopiesAt(join(disk, 'Older', 'journal'), probe)).toBe('nextcloud');
    expect(await keptCopiesAt(join(disk, 'Mine', 'journal'), probe)).toBeNull();
    expect(await keptCopiesAt(join(disk, 'Folder', 'journal'), probe)).toBeNull();
  });

  it('knows a Dropbox folder from Dropbox’s own record of it, through a link too, and from its cache folder', async () => {
    const { home, disk, probe } = place(['Dropbox/notes/', 'elsewhere/', 'Moved/.dropbox.cache/', 'Moved/x/']);
    writeDropboxRecord(home, JSON.stringify({ personal: { path: join(disk, 'Dropbox'), host: 1 } }));
    symlinkSync(join(disk, 'Dropbox', 'notes'), join(disk, 'shortcut'), 'junction');
    expect(await keptCopiesAt(join(disk, 'Dropbox', 'notes', 'journal'), probe)).toBe('dropbox');
    expect(await keptCopiesAt(join(disk, 'shortcut', 'journal'), probe)).toBe('dropbox');
    expect(await keptCopiesAt(join(disk, 'elsewhere', 'journal'), probe)).toBeNull();
    expect(await keptCopiesAt(join(disk, 'Moved', 'x', 'journal'), probe)).toBe('dropbox');
  });

  it('reads a record that is damaged, empty or enormous as no record', async () => {
    for (const text of ['{', '[]', 'null', '{"personal":7}', '{"personal":{"path":7}}', `{"personal":{"path":"${'x'.repeat(70_000)}"}}`]) {
      const { home, disk, probe } = place(['Dropbox/']);
      writeDropboxRecord(home, text);
      expect(await keptCopiesAt(join(disk, 'Dropbox', 'journal'), probe), text.slice(0, 30)).toBeNull();
    }
  });

  it.skipIf(windows)('knows a folder snapper takes snapshots of, and puts a sync folder first', async () => {
    const { disk, probe } = place(['vol/.snapshots/', 'vol/home/me/', 'file/.snapshots', 'file/me/', 'both/.snapshots/', 'both/Sync/.stfolder/']);
    expect(await keptCopiesAt(join(disk, 'vol', 'home', 'me', 'journal'), probe)).toBe('snapshots');
    expect(await keptCopiesAt(join(disk, 'file', 'me', 'journal'), probe)).toBeNull();
    expect(await keptCopiesAt(join(disk, 'both', 'Sync', 'journal'), probe)).toBe('syncthing');
  });

  it('leaves every folder it looked at exactly as it was', async () => {
    const { home, disk, probe } = place(['Sync/.stfolder/', 'Sync/a/', 'Cloud/.sync_0123456789ab.db', 'vol/.snapshots/', 'vol/x/']);
    writeDropboxRecord(home, JSON.stringify({ personal: { path: join(disk, 'Sync') } }));
    const before = [...everything(home), ...everything(disk)];
    for (const folder of ['Sync/a', 'Cloud', 'vol/x']) await keptCopiesAt(join(disk, folder, 'journal'), probe);
    expect([...everything(home), ...everything(disk)]).toEqual(before);
  });
});

// A made-up computer: the folders listed, and nothing else.
function pretend(
  platform: NodeJS.Platform,
  options: {
    readonly home: string;
    readonly env?: Record<string, string>;
    readonly folders?: Record<string, readonly Listed[]>;
    readonly files?: Record<string, string>;
    readonly devices?: Record<string, number>;
    readonly type?: number;
  },
): { probe: PlaceProbe; listed: string[] } {
  const listed: string[] = [];
  const probe: PlaceProbe = {
    platform,
    home: options.home,
    env: options.env ?? {},
    real: (path) => Promise.resolve(path),
    list: (folder) => {
      listed.push(folder);
      return Promise.resolve(options.folders?.[folder] ?? []);
    },
    text: (path) => Promise.resolve(options.files?.[path] ?? null),
    device: (path) => Promise.resolve(options.devices?.[path] ?? 1),
    type: () => Promise.resolve(options.type ?? 0xef53),
  };
  return { probe, listed };
}

describe('on a Mac, from the path alone', () => {
  const home = '/Users/sam';

  it('knows iCloud Drive and each cloud drive kept under Library/CloudStorage', async () => {
    const { probe } = pretend('darwin', { home });
    const at = (path: string) => keptCopiesAt(`${home}/${path}/journal`, probe);
    expect(await at('Library/Mobile Documents/com~apple~CloudDocs/Notes')).toBe('icloud-drive');
    expect(await at('Library/CloudStorage/Dropbox/Notes')).toBe('dropbox');
    expect(await at('Library/CloudStorage/GoogleDrive-sam@example.org/My Drive')).toBe('google-drive');
    expect(await at('Library/CloudStorage/OneDrive-Personal')).toBe('onedrive');
    expect(await at('Library/CloudStorage/Box-Box/Notes')).toBe('box');
    expect(await at('Library/CloudStorage/ProtonDrive-sam@example.org')).toBe('proton-drive');
    expect(await at('Library/CloudStorage/Nextcloud-sam@example.org')).toBe('nextcloud');
    expect(await at('Library/CloudStorage/SomethingNew-sam')).toBe('cloud-drive');
    expect(await at('Library/CloudStorage')).toBeNull();
    expect(await at('Library/CloudStorageOther/Dropbox')).toBeNull();
    expect(await at('Documents')).toBeNull();
  });

  it('lists no folder at all, so the system has nothing to ask the person about', async () => {
    const { probe, listed } = pretend('darwin', {
      home,
      folders: { [`${home}/Documents/Sync`]: [{ name: '.stfolder', directory: true }] },
    });
    expect(await keptCopiesAt(`${home}/Documents/Sync/journal`, probe)).toBeNull();
    expect(listed).toEqual([]);
  });

  it('knows a Dropbox folder in its older place from Dropbox’s record', async () => {
    const { probe } = pretend('darwin', {
      home,
      files: { [`${home}/.dropbox/info.json`]: JSON.stringify({ business: { path: `${home}/Dropbox (Work)` } }) },
    });
    expect(await keptCopiesAt(`${home}/Dropbox (Work)/a/journal`, probe)).toBe('dropbox');
    expect(await keptCopiesAt(`${home}/Dropbox/journal`, probe)).toBeNull();
  });
});

describe('on Windows', () => {
  const home = 'C:\\Users\\sam';

  it('knows the OneDrive folders the system names, whatever the letters’ case', async () => {
    const { probe } = pretend('win32', {
      home,
      env: { OneDrive: `${home}\\OneDrive`, OneDriveCommercial: `${home}\\OneDrive - Example` },
    });
    expect(await keptCopiesAt(`${home}\\OneDrive\\Documents\\journal`, probe)).toBe('onedrive');
    expect(await keptCopiesAt('c:\\users\\SAM\\onedrive\\journal', probe)).toBe('onedrive');
    expect(await keptCopiesAt(`${home}\\OneDrive - Example\\journal`, probe)).toBe('onedrive');
    expect(await keptCopiesAt(`${home}\\OneDriveNot\\journal`, probe)).toBeNull();
    expect(await keptCopiesAt('D:\\journal', probe)).toBeNull();
  });

  it('knows Dropbox from its record under the application-data folders, and Syncthing by its marker', async () => {
    const { probe } = pretend('win32', {
      home,
      env: { APPDATA: `${home}\\AppData\\Roaming`, LOCALAPPDATA: `${home}\\AppData\\Local` },
      files: { [`${home}\\AppData\\Local\\Dropbox\\info.json`]: JSON.stringify({ personal: { path: 'D:\\Dropbox' } }) },
      folders: { 'E:\\Sync': [{ name: '.stfolder', directory: true }] },
    });
    expect(await keptCopiesAt('D:\\Dropbox\\x\\journal', probe)).toBe('dropbox');
    expect(await keptCopiesAt('E:\\Sync\\deep\\er\\journal', probe)).toBe('syncthing');
    expect(await keptCopiesAt('E:\\Other\\journal', probe)).toBeNull();
  });
});

describe('on Linux, snapshots', () => {
  it('counts a snapshot folder only on the same disk as the file', async () => {
    const { probe } = pretend('linux', {
      home: '/home/sam',
      folders: { '/': [{ name: '.snapshots', directory: true }] },
      devices: { '/': 1, '/home': 2, '/home/sam': 2 },
    });
    expect(await keptCopiesAt('/home/sam/journal', probe)).toBeNull();
    expect(await keptCopiesAt('/journal', probe)).toBe('snapshots');
  });

  it('does not count a folder further up as the same disk once one in between is another', async () => {
    const { probe } = pretend('linux', {
      home: '/home/sam',
      folders: { '/': [{ name: '.snapshots', directory: true }] },
      devices: { '/': 1, '/mnt': 2, '/mnt/stick': 1 },
    });
    expect(await keptCopiesAt('/mnt/stick/journal', probe)).toBeNull();
  });

  it('knows a ZFS dataset that has snapshots, looking at the top of the dataset', async () => {
    const zfs = { home: '/home/sam', type: 0x2fc12fc1, devices: { '/': 1, '/tank': 7, '/tank/notes': 7 } };
    const withSnapshots = pretend('linux', { ...zfs, folders: { '/tank/.zfs/snapshot': [{ name: 'daily-1', directory: true }] } });
    expect(await keptCopiesAt('/tank/notes/journal', withSnapshots.probe)).toBe('snapshots');
    expect(await keptCopiesAt('/tank/notes/journal', pretend('linux', zfs).probe)).toBeNull();
    const other = pretend('linux', { ...zfs, type: 0xef53, folders: { '/tank/.zfs/snapshot': [{ name: 'daily-1', directory: true }] } });
    expect(await keptCopiesAt('/tank/notes/journal', other.probe)).toBeNull();
  });
});
