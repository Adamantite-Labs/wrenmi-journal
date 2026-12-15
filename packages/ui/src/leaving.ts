import { ONLY_REMEDY, hostArtifacts, type HostPlatform } from './host-artifacts.js';
import { T } from './terms.js';

export const INVENTORY_IS_WHAT_GOES =
  `Only the ${T.App} data listed here is removed. ${T.App} cannot remove anything listed below it.`;

export function whatStays(platform: HostPlatform): readonly string[] {
  return hostArtifacts(platform).items;
}

export const WHAT_STAYS_REMEDY = ONLY_REMEDY;

export const ONLY_DURABLE_IF_YOU_STOP =
  `${T.App} will close when finished. If you open it again, new local app data will be created. ` +
  `Use this when you no longer want ${T.App}’s local app data left on this computer.`;

export function dataDirectoryLine(kind: 'removed-at-exit' | 'left-shared'): string {
  return kind === 'removed-at-exit'
    ? `${T.App}’s own folder on this machine is deleted as it closes.`
    : 'This is a development build, whose folder is shared with other unpackaged Electron ' +
        'applications, so its named files are removed and the folder itself is left alone.';
}

export const CLOSES_THE_APP =
  `${T.App} closes when this finishes. The folder cannot be removed while it is in use.`;

export const PORTABLE_IS_STRONGER =
  `If you want this every time, do not leave the record to be removed: run ${T.App} portably, ` +
  'so it is never written.';

export const FILE_MEANINGS: Readonly<Record<string, string>> = {
  device: 'Installation identifier',
  'window.json': 'Window size and position',
  'portable-disclosed': 'Removable-media warning, marked as read',
};

export function fileMeaning(name: string): string {
  return FILE_MEANINGS[name] ?? name;
}

export const CANNOT_BE_COUNTED: readonly string[] = [
  `Entries this desktop kept for ${T.containers} you opened in earlier sessions. ${T.App} no longer ` +
    'keeps a list of which files those were, so it can only clear the one you have open.',
  `What the operating system recorded about ${T.App} having run. Those need administrator or ` +
    'forensic access, and they are not this application’s to read.',
];

export const NOTHING_OF_OURS =
  'This application has written none of its own files here yet. That is not the same as this ' +
  `machine holding nothing. The two below cannot be counted from inside ${T.App}.`;
