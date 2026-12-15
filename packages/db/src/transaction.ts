import type { SqlDriver } from './driver.js';

export class VaultFullError extends Error {
  override readonly name = 'VaultFullError';

  constructor(options?: { cause?: unknown }) {
    super('the vault has no room left in its region', options);
  }
}

function isFull(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /database or disk is full|SQLITE_FULL/i.test(message);
}

export function transact<T>(db: SqlDriver, fn: () => T): T {
  db.exec('BEGIN');
  let result: T;
  try {
    result = fn();
    db.exec('COMMIT');
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch { /* ignored */ }
    throw isFull(error) ? new VaultFullError({ cause: error }) : error;
  }
  return result;
}
