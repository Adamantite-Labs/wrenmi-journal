import { describe, expect, it } from 'vitest';

import { dialogFolder } from './dialog-folder.js';

const HOME = '/Users/someone';
const mac = (execPath: string, writable = true) =>
  dialogFolder({ platform: 'darwin', packaged: true, execPath, home: HOME, writable: () => writable });

describe('where a file dialog opens on a Mac', () => {
  it('opens beside the application on a stick, where a portable copy keeps its containers', () => {
    expect(mac('/Volumes/STICK/Wrenmi Journal/Wrenmi Journal.app/Contents/MacOS/Wrenmi Journal')).toBe('/Volumes/STICK/Wrenmi Journal');
  });

  it('opens in the home folder, never Documents, where beside the application is no place to keep anything', () => {
    expect(mac('/private/var/folders/3h/x/T/AppTranslocation/515D/d/Wrenmi Journal.app/Contents/MacOS/Wrenmi Journal')).toBe(HOME);
    expect(mac('/Applications/Wrenmi Journal.app/Contents/MacOS/Wrenmi Journal')).toBe(HOME);
    expect(mac('/Users/someone/Downloads/Wrenmi Journal/Wrenmi Journal.app/Contents/MacOS/Wrenmi Journal', false)).toBe(HOME);
    expect(mac('/somewhere/odd/Wrenmi Journal')).toBe(HOME);
  });

  it('opens in the home folder for an unpackaged build, whose folder is Electron’s', () => {
    expect(
      dialogFolder({ platform: 'darwin', packaged: false, execPath: '/r/node_modules/electron/dist/Electron.app/Contents/MacOS/Electron', home: HOME, writable: () => true }),
    ).toBe(HOME);
  });

  it('changes nothing on Linux or Windows', () => {
    for (const platform of ['linux', 'win32'] as const) {
      expect(dialogFolder({ platform, packaged: true, execPath: '/opt/wrenmi-journal/wrenmi-journal', home: HOME, writable: () => true })).toBeUndefined();
    }
  });
});
