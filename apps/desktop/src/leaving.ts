import { join } from 'node:path';
import { WINDOW_BOUNDS_FILE } from './window-bounds.js';

export const OWN_FILES: readonly string[] = [
  'device',
  WINDOW_BOUNDS_FILE,
  'portable-disclosed',
];

export interface LeavingPlan {
  readonly files: readonly string[];
  readonly directoryAtExit: string | null;
}

export function planLeaving(userData: string, packaged: boolean): LeavingPlan {
  const files = OWN_FILES.map((name) => join(userData, name));
  return Object.freeze({
    files,
    directoryAtExit: packaged ? userData : null,
  });
}

export interface InventoryFile {
  readonly name: string;
  readonly bytes: number;
  readonly modified: number;
}

export interface FileProbe {
  (path: string): { readonly bytes: number; readonly modified: number } | null;
}

export function inventoryOwnFiles(userData: string, probe: FileProbe): readonly InventoryFile[] {
  const found: InventoryFile[] = [];
  for (const name of OWN_FILES) {
    const stat = probe(join(userData, name));
    if (stat !== null) found.push({ name, bytes: stat.bytes, modified: stat.modified });
  }
  return Object.freeze(found);
}
