import type { RunResult, SqlDriver, SqlValue } from './driver.js';

export class ReadOnlyJournalError extends Error {
  constructor(what: string) {
    super(`this journal is open read-only: refused ${what}`);
    this.name = 'ReadOnlyJournalError';
  }
}

const TRANSACTION = /^(BEGIN( DEFERRED)?( TRANSACTION)?|COMMIT|END|ROLLBACK)$/i;

const WRITES = /\b(INSERT|UPDATE|DELETE|REPLACE|UPSERT|CREATE|DROP|ALTER|ATTACH|DETACH|VACUUM|REINDEX|ANALYZE|SAVEPOINT|RELEASE)\b/i;

const ASKED = new Set(['user_version', 'application_id', 'query_only', 'schema_version', 'page_count', 'page_size', 'freelist_count', 'journal_mode', 'data_version', 'integrity_check', 'quick_check']);

const ABOUT_A_TABLE = new Set(['table_info', 'table_xinfo', 'index_list', 'index_info', 'index_xinfo', 'foreign_key_list']);

function bare(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/'(?:[^']|'')*'/g, "''")
    .trim()
    .replace(/;\s*$/, '');
}

export function isReadStatement(sql: string): boolean {
  const s = bare(sql);
  if (s.includes(';')) return false;
  if (/^PRAGMA\s/i.test(s)) {
    const asked = /^PRAGMA\s+(\w+)$/i.exec(s);
    if (asked !== null) return ASKED.has((asked[1] as string).toLowerCase());
    const about = /^PRAGMA\s+(\w+)\s*\(\s*"?\w+"?\s*\)$/i.exec(s);
    return about !== null && ABOUT_A_TABLE.has((about[1] as string).toLowerCase());
  }
  if (!/^(SELECT|WITH)\b/i.test(s)) return false;
  return !WRITES.test(s);
}

export function readOnlyDriver(db: SqlDriver): SqlDriver {
  db.exec('PRAGMA query_only = ON');
  if (Number(db.query('PRAGMA query_only')[0]?.[0]) !== 1) throw new ReadOnlyJournalError('to open: query_only did not hold');
  return Object.freeze({
    exec(sql: string): void {
      if (!TRANSACTION.test(bare(sql))) throw new ReadOnlyJournalError(sql.trim().split('\n')[0] ?? 'a script');
      db.exec(sql);
    },
    query(sql: string, params?: readonly SqlValue[]): unknown[][] {
      if (!isReadStatement(sql)) throw new ReadOnlyJournalError(sql.trim().split('\n')[0] ?? 'a query');
      return db.query(sql, params);
    },
    run(sql: string): RunResult {
      throw new ReadOnlyJournalError(sql.trim().split('\n')[0] ?? 'a write');
    },
  });
}
