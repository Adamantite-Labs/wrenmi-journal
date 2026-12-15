import { join } from 'node:path';

export type StorageKind = 'temporary' | 'installed' | 'given';

export const INSTALLED_FLAG = '--installed';

export const PORTABLE_FLAG = '--portable';

const USER_DATA_DIR_SWITCH = '--user-data-dir=';

export function storageKind(argv: readonly string[]): StorageKind {
  if (argv.includes(PORTABLE_FLAG)) return 'temporary';
  if (argv.some((arg) => arg.startsWith(USER_DATA_DIR_SWITCH))) return 'given';
  if (argv.includes(INSTALLED_FLAG)) return 'installed';
  return 'temporary';
}

export const TEMPORARY_PREFIX = 'wrenmi-';

/** None on an ordinary launch: the backend then draws an id for this run alone. */
export function deviceIdFile(kind: StorageKind, userData: string): string | undefined {
  return kind === 'temporary' ? undefined : join(userData, 'device');
}
