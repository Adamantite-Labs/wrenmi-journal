import { describe, expect, it } from 'vitest';

import {
  JournalsThisRun,
  pathOfFileUri,
  recentEntries,
  recentsBackend,
  recentsCaveat,
  windowsRecentMatches,
  xbelWithout,
} from './os-recents.js';

const HEADER = `<?xml version="1.0" encoding="UTF-8"?>
<xbel version="1.0"
      xmlns:bookmark="http://www.freedesktop.org/standards/desktop-bookmarks"
      xmlns:mime="http://www.freedesktop.org/standards/shared-mime-info"
>
`;

function bookmark(href: string, mime = 'application/octet-stream'): string {
  return `  <bookmark href="${href}" added="2026-05-17T23:36:02.711847Z" modified="2026-05-17T23:36:02.711850Z" visited="2026-05-17T23:36:02.711847Z">
    <info>
      <metadata owner="http://freedesktop.org">
        <mime:mime-type type="${mime}"/>
        <bookmark:applications>
          <bookmark:application name="Wrenmi Journal" exec="&apos;wrenmi %u&apos;" modified="2026-05-17T23:36:02.711849Z" count="1"/>
        </bookmark:applications>
      </metadata>
    </info>
  </bookmark>
`;
}

describe('editing the freedesktop recent list', () => {
  it('removes the bookmark naming the container', () => {
    const xml = `${HEADER}${bookmark('file:///home/u/backup')}</xbel>\n`;
    const result = xbelWithout(xml, ['/home/u/backup']);
    expect(result.removed).toBe(1);
    expect(result.xml).not.toContain('backup');
    expect(result.xml).toContain('</xbel>');
  });

  it('leaves every other document exactly where it was', () => {
    const xml =
      HEADER +
      bookmark('file:///home/u/taxes.pdf', 'application/pdf') +
      bookmark('file:///home/u/backup') +
      bookmark('file:///home/u/holiday.jpg', 'image/jpeg') +
      '</xbel>\n';

    const result = xbelWithout(xml, ['/home/u/backup']);
    expect(result.removed).toBe(1);
    expect(result.xml).toContain('taxes.pdf');
    expect(result.xml).toContain('holiday.jpg');
    expect(result.xml).not.toContain('backup');
    expect(result.xml.startsWith('<?xml')).toBe(true);
    expect(result.xml.trimEnd().endsWith('</xbel>')).toBe(true);
  });

  it('matches a percent-encoded href, which is how the file stores every path', () => {
    const xml = `${HEADER}${bookmark('file:///home/u/My%20Journal%20Backup')}</xbel>\n`;
    expect(xbelWithout(xml, ['/home/u/My Journal Backup']).removed).toBe(1);
  });

  it('removes a self-closing bookmark too', () => {
    const xml = `${HEADER}  <bookmark href="file:///home/u/backup" added="x"/>\n</xbel>\n`;
    const result = xbelWithout(xml, ['/home/u/backup']);
    expect(result.removed).toBe(1);
    expect(result.xml).not.toContain('backup');
  });

  it('removes several named paths in one pass', () => {
    const xml =
      HEADER +
      bookmark('file:///home/u/one') +
      bookmark('file:///home/u/keep.txt') +
      bookmark('file:///home/u/two') +
      '</xbel>\n';
    const result = xbelWithout(xml, ['/home/u/one', '/home/u/two']);
    expect(result.removed).toBe(2);
    expect(result.xml).toContain('keep.txt');
  });

  it('returns the input untouched when nothing matched', () => {
    const xml = `${HEADER}${bookmark('file:///home/u/taxes.pdf')}</xbel>\n`;
    const result = xbelWithout(xml, ['/home/u/backup']);
    expect(result.removed).toBe(0);
    expect(result.xml).toBe(xml);
  });

  it('does nothing when given no paths', () => {
    const xml = `${HEADER}${bookmark('file:///home/u/backup')}</xbel>\n`;
    expect(xbelWithout(xml, []).xml).toBe(xml);
  });

  it('leaves an entry whose href it cannot decode', () => {
    const xml = `${HEADER}  <bookmark href="file:///home/u/%zz" added="x"/>\n</xbel>\n`;
    expect(xbelWithout(xml, ['/home/u/%zz']).removed).toBe(0);
  });

  it('ignores an href that is not a file URI', () => {
    expect(pathOfFileUri('http://example.com/x')).toBeNull();
    expect(pathOfFileUri('file:///home/u/a%20b')).toBe('/home/u/a b');
  });
});

describe('what each platform can and cannot reach', () => {
  it('names the backend for each platform', () => {
    expect(recentsBackend('linux')).toBe('xbel');
    expect(recentsBackend('freebsd')).toBe('xbel');
    expect(recentsBackend('win32')).toBe('windows-recent');
    expect(recentsBackend('darwin')).toBe('none');
  });

  it('says out loud what a clear does not reach', () => {
    expect(recentsCaveat('win32')).toMatch(/registry/i);
    expect(recentsCaveat('darwin')).toMatch(/cannot/i);
    expect(recentsCaveat('linux')).toBeUndefined();
  });
});

describe("Windows' Recent folder", () => {
  const base = (p: string) => p.split(/[\\/]/).pop() ?? p;

  it('matches the shortcut Explorer names after the file', () => {
    const entries = ['backup.lnk', 'taxes.pdf.lnk', 'Backup.LNK'];
    expect(windowsRecentMatches(entries, ['C:\\Users\\u\\backup'], base)).toEqual([
      'backup.lnk',
      'Backup.LNK',
    ]);
  });

  it('leaves shortcuts to other documents alone', () => {
    const entries = ['taxes.pdf.lnk', 'holiday.jpg.lnk'];
    expect(windowsRecentMatches(entries, ['C:\\Users\\u\\backup'], base)).toEqual([]);
  });
});

function memoryFs(files: Record<string, string> = {}, dirs: Record<string, string[]> = {}) {
  const writes: string[] = [];
  const unlinked: string[] = [];
  return {
    writes,
    unlinked,
    files,
    fs: {
      readFile: (path: string) => {
        const got = files[path];
        if (got === undefined) throw new Error('ENOENT');
        return got;
      },
      writeFile: (path: string, data: string) => {
        writes.push(path);
        files[path] = data;
      },
      readdir: (dir: string) => {
        const got = dirs[dir];
        if (got === undefined) throw new Error('ENOENT');
        return got;
      },
      unlink: (path: string) => {
        unlinked.push(path);
      },
    },
  };
}

const PLACES = { xbelFile: '/home/u/.local/share/recently-used.xbel', windowsRecentDir: 'C:/R' };
const PATH = {
  basename: (p: string) => p.split(/[\\/]/).pop() ?? p,
  join: (a: string, b: string) => `${a}/${b}`,
};

describe('the one edit every caller shares (2026-09-24)', () => {
  it('removes the named journals and leaves every other entry alone', () => {
    const disk = memoryFs({
      [PLACES.xbelFile]: `${HEADER}${bookmark('file:///home/u/backup')}${bookmark('file:///home/u/letter.odt')}</xbel>\n`,
    });
    expect(recentEntries('xbel', ['/home/u/backup'], PLACES, disk.fs, PATH, true)).toBe(1);
    expect(disk.writes).toEqual([PLACES.xbelFile]);
    expect(disk.files[PLACES.xbelFile]).not.toContain('file:///home/u/backup');
    expect(disk.files[PLACES.xbelFile]).toContain('file:///home/u/letter.odt');
  });

  it('writes nothing when nothing matched, so the file’s mtime does not move', () => {
    const disk = memoryFs({ [PLACES.xbelFile]: `${HEADER}${bookmark('file:///home/u/letter.odt')}</xbel>\n` });
    expect(recentEntries('xbel', ['/home/u/backup'], PLACES, disk.fs, PATH, true)).toBe(0);
    expect(disk.writes).toEqual([]);
  });

  it('counts without writing when asked only to count', () => {
    const disk = memoryFs({ [PLACES.xbelFile]: `${HEADER}${bookmark('file:///home/u/backup')}</xbel>\n` });
    expect(recentEntries('xbel', ['/home/u/backup'], PLACES, disk.fs, PATH, false)).toBe(1);
    expect(disk.writes).toEqual([]);
  });

  it('treats a desktop with no list as nothing to do, not as a failure', () => {
    expect(recentEntries('xbel', ['/home/u/backup'], PLACES, memoryFs().fs, PATH, true)).toBe(0);
  });

  it('touches nothing on a platform it cannot reach, or with no journals named', () => {
    const disk = memoryFs({ [PLACES.xbelFile]: `${HEADER}${bookmark('file:///home/u/backup')}</xbel>\n` });
    expect(recentEntries('none', ['/home/u/backup'], PLACES, disk.fs, PATH, true)).toBe(0);
    expect(recentEntries('xbel', [], PLACES, disk.fs, PATH, true)).toBe(0);
    expect(disk.writes).toEqual([]);
  });

  it('removes the matching shortcuts from Windows’ Recent folder, joined to it', () => {
    const disk = memoryFs({}, { [PLACES.windowsRecentDir]: ['backup.lnk', 'letter.odt.lnk'] });
    expect(recentEntries('windows-recent', ['D:/journals/backup'], PLACES, disk.fs, PATH, true)).toBe(1);
    expect(disk.unlinked).toEqual(['C:/R/backup.lnk']);
  });
});

describe('the journals this run has had in its hands', () => {
  it('keeps each chosen or opened path once, and ignores nothing-chosen', () => {
    const seen = new JournalsThisRun();
    seen.note('/home/u/backup');
    seen.note(null);
    seen.note('');
    seen.note(undefined);
    seen.note('/home/u/backup');
    seen.note('/media/stick/diary');
    expect(seen.paths).toEqual(['/home/u/backup', '/media/stick/diary']);
  });
});
