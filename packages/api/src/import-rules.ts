import type { ImportSourceApp, ImportSourceRules } from '@wrenmi/api-contract';

import type { ImportJournal } from './import-model.js';

export class ImportOutOfBoundsError extends Error {}

export class WrongImportSourceError extends Error {
  constructor(
    message: string,
    readonly found: ImportSourceApp | null,
  ) {
    super(message);
  }
}

export function sizeOf(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GiB`;
  return `${String(Math.round(bytes / 1024 ** 2))} MiB`;
}

export function checkJournal(journal: ImportJournal, rules: ImportSourceRules): void {
  if (journal.entries.length > rules.maxEntries) {
    throw new ImportOutOfBoundsError(
      `this export names ${String(journal.entries.length)} entries; an import takes at most ${String(rules.maxEntries)}`,
    );
  }
  const inRange = (ms: number): boolean => ms >= rules.earliest && ms <= rules.latest;
  journal.entries.forEach((entry, i) => {
    for (const [what, ms] of [
      ['created', entry.createdAt],
      ['last edited', entry.updatedAt],
      ['trashed', entry.deletedAt],
    ] as const) {
      if (ms !== null && !inRange(ms)) {
        throw new ImportOutOfBoundsError(
          `entry ${String(i + 1)} says it was ${what} in ${String(new Date(ms).getUTCFullYear())}, which no journal can have been`,
        );
      }
    }
  });
}
