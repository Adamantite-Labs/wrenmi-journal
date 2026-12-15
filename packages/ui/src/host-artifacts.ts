import { T } from './terms.js';

export type HostPlatform = 'linux' | 'darwin' | 'win32' | 'other';

export interface HostArtifacts {
  readonly summary: string;
  readonly items: readonly string[];
}

export function hostArtifacts(platform: HostPlatform): HostArtifacts {
  switch (platform) {
    case 'win32':
      return {
        summary:
          'Between them, these records show that this application ran here, when, and how often.',
        items: [
          'Prefetch files, which Windows writes to speed up programs it has seen before',
          'Amcache and the compatibility cache, which keep a note of the executable itself',
          'UserAssist, a record in the registry of what this account has run',
          'SRUM, which logs which applications used the network and the disk',
          'Jump lists, if anything on the desktop offered one',
          'The Program Compatibility Assistant’s record of the program’s path, with the drive it ran from',
        ],
      };
    case 'darwin':
      return {
        summary:
          'macOS records that the application was checked and run, in several places at once.',
        items: [
          'A Gatekeeper first-run record in the system policy database',
          'Application usage in knowledgeC.db',
          'Entries in the unified log',
          'A quarantine attribute on the executable itself, if it was downloaded',
          'A preferences file named after the application, in this account’s Library',
          'A cache the graphics driver keeps for the application’s shaders',
          'LaunchServices’ list of every place the application was opened from',
          `On a USB stick: a Spotlight index and a file-event log, and on exFAT a ._ file beside the ${T.container}`,
        ],
      };
    case 'linux':
      return {
        summary: 'Linux keeps fewer records, but it does keep some.',
        items: [
          'An AppImage mounts itself under /tmp while it runs, and that is visible to anything watching',
          'Launching it from a desktop icon can leave an entry in the system journal',
          'Launching it from a terminal leaves it in that shell’s history',
          'Opening it from Files adds the AppImage to the recent-files list',
        ],
      };
    case 'other':
      return {
        summary:
          `${T.App} does not recognise this system, so it cannot tell what is recorded here. ` +
          'Assume the most, not the least.',
        items: [
          'Operating systems generally keep a record that a program was run, when, and by whom',
          'That record is written by the system, not by this application, and it is not ours to erase',
        ],
      };
  }
}

export const ONLY_REMEDY =
  'If it matters that nobody can tell this application was run here, use a machine you ' +
  'control, or boot from your own medium. Nothing this application does can remove the ' +
  'records above, because it is not the thing writing them.';
