import { describe, expect, it } from 'vitest';

import type { RunResult, SqlDriver } from './driver.js';
import { MIGRATIONS, NewerJournalError, SCHEMA_VERSION, floorsOf, migrate, schemaVersionOf, type Migration } from './migrations.js';

class FakeDriver implements SqlDriver {
  version = 0;
  readonly log: string[] = [];
  failOn: RegExp | undefined;

  exec(sql: string): void {
    const trimmed = sql.trim();
    this.log.push(trimmed.split('\n')[0]!.trim());
    if (this.failOn?.test(trimmed) === true) throw new Error('exec failed');
    const bump = /^PRAGMA user_version = (\d+)$/.exec(trimmed);
    if (bump !== null) this.version = Number(bump[1]);
  }

  readonly meta = new Map<string, Uint8Array>();

  query(sql: string, params: readonly unknown[] = []): unknown[][] {
    this.log.push(sql.trim());
    if (sql.trim() === 'PRAGMA user_version') return [[this.version]];
    if (sql.startsWith('SELECT value FROM meta WHERE key = ?')) {
      const value = this.meta.get(String(params[0]));
      return value === undefined ? [] : [[value]];
    }
    return [];
  }

  run(sql = '', params: readonly unknown[] = []): RunResult {
    if (sql.startsWith('INSERT OR REPLACE INTO meta')) this.meta.set(String(params[0]), params[1] as Uint8Array);
    return { changes: 0, lastInsertRowid: 0 };
  }
}

const text = (b: Uint8Array | undefined): string | undefined => (b === undefined ? undefined : new TextDecoder().decode(b));

describe('the migration list', () => {
  it('is append-only, ordered, and starts at 1', () => {
    const versions = MIGRATIONS.map((m) => m.version);
    expect(versions).toEqual([...versions].sort((a, b) => a - b));
    expect(new Set(versions).size).toBe(versions.length);
    expect(versions[0]).toBe(1);
  });

  it('cannot be mutated at runtime', () => {
    expect(Object.isFrozen(MIGRATIONS)).toBe(true);
    expect(Object.isFrozen(MIGRATIONS[0])).toBe(true);
  });

  it('reports the last version as the schema version', () => {
    expect(SCHEMA_VERSION).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
  });
});

describe('migrate', () => {
  it('takes a fresh database to the current version', () => {
    const db = new FakeDriver();
    const result = migrate(db);
    expect(result.from).toBe(0);
    expect(result.to).toBe(SCHEMA_VERSION);
    expect(result.applied).toHaveLength(MIGRATIONS.length);
    expect(schemaVersionOf(db)).toBe(SCHEMA_VERSION);
  });

  it('is idempotent — a second run applies nothing', () => {
    const db = new FakeDriver();
    migrate(db);
    const again = migrate(db);
    expect(again.applied).toEqual([]);
    expect(again.from).toBe(SCHEMA_VERSION);
    expect(again.to).toBe(SCHEMA_VERSION);
  });

  it('wraps each migration and its version bump in one transaction', () => {
    const db = new FakeDriver();
    migrate(db);
    const begin = db.log.indexOf('BEGIN');
    const bump = db.log.findIndex((line) => line.startsWith('PRAGMA user_version ='));
    const commit = db.log.indexOf('COMMIT');
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(begin).toBeLessThan(bump);
    expect(bump).toBeLessThan(commit);
  });

  it('rolls back and leaves the version untouched when a migration throws', () => {
    const db = new FakeDriver();
    db.failOn = /CREATE TABLE entries/;
    expect(() => migrate(db)).toThrow(/migration 1/);
    expect(db.log).toContain('ROLLBACK');
    expect(db.log).not.toContain('COMMIT');
    expect(schemaVersionOf(db)).toBe(0);
  });

  it('names the migration that failed, and keeps the cause', () => {
    const db = new FakeDriver();
    db.failOn = /CREATE TABLE entries/;
    try {
      migrate(db);
      expect.unreachable('should have thrown');
    } catch (error) {
      expect((error as Error).message).toContain('sync identity');
      expect((error as Error).cause).toBeInstanceOf(Error);
    }
  });
});

describe('the path an older container takes', () => {
  it('applies the feeding drop and the attachment column, in that order, to a version-5 database', () => {
    const db = new FakeDriver();
    db.version = 5;

    const result = migrate(db);

    expect(result.from).toBe(5);
    expect(result.to).toBe(SCHEMA_VERSION);

    expect(result.applied).toEqual([
      MIGRATIONS.find((m) => m.version === 6)!.name,
      MIGRATIONS.find((m) => m.version === 7)!.name,
      MIGRATIONS.find((m) => m.version === 8)!.name,
      MIGRATIONS.find((m) => m.version === 9)!.name,
      MIGRATIONS.find((m) => m.version === 10)!.name,
      MIGRATIONS.find((m) => m.version === 11)!.name,
      MIGRATIONS.find((m) => m.version === 12)!.name,
      MIGRATIONS.find((m) => m.version === 13)!.name,
      MIGRATIONS.find((m) => m.version === 14)!.name,
      MIGRATIONS.find((m) => m.version === 15)!.name,
      MIGRATIONS.find((m) => m.version === 16)!.name,
      MIGRATIONS.find((m) => m.version === 17)!.name,
      MIGRATIONS.find((m) => m.version === 18)!.name,
      MIGRATIONS.find((m) => m.version === 19)!.name,
      MIGRATIONS.find((m) => m.version === 20)!.name,
      MIGRATIONS.find((m) => m.version === 21)!.name,
      MIGRATIONS.find((m) => m.version === 22)!.name,
    ]);
    expect(result.applied[0]).toContain('feeding');
    expect(result.applied[1]).toContain('attachment');
    expect(result.applied[2]).toContain('notebooks');
    expect(result.applied[3]).toContain('notebook delete');
    expect(result.applied[4]).toContain('orphans');
    expect(result.applied[5]).toContain('colour');
  });

  it('records what a notebook delete took without rewriting a row', () => {
    const nine = MIGRATIONS.find((m) => m.version === 9)!.up;
    const statements = nine.replace(/--[^\n]*/g, '');
    expect(statements).toMatch(/ALTER TABLE entries ADD COLUMN trashed_with/i);
    expect(statements).toMatch(/ALTER TABLE notebooks ADD COLUMN trashed_with/i);
    expect(statements).toMatch(/ALTER TABLE notebooks ADD COLUMN purged_at/i);
    expect(statements).not.toMatch(/UPDATE|NOT NULL|DEFAULT/i);
  });

  it('names what a notebook is for without rewriting a row', () => {
    const ten = MIGRATIONS.find((m) => m.version === 10)!.up;
    const statements = ten.replace(/--[^\n]*/g, '');
    expect(statements).toMatch(/ALTER TABLE notebooks ADD COLUMN role/i);
    expect(statements).not.toMatch(/UPDATE|INSERT|NOT NULL|DEFAULT/i);
  });

  it('adds the attachment column without rewriting a single row', () => {
    const seven = MIGRATIONS.find((m) => m.version === 7)!.up;
    const statements = seven.replace(/--[^\n]*/g, '');
    expect(statements).toMatch(/ALTER TABLE blobs ADD COLUMN/i);
    expect(statements).not.toMatch(/UPDATE|NOT NULL|DEFAULT/i);
  });

  it('drops the table by statement, not merely by bumping the version', () => {
    const db = new FakeDriver();
    db.version = 5;
    migrate(db);
    const dropped = MIGRATIONS.find((m) => m.version === 6)!.up;
    expect(dropped).toMatch(/DROP\s+TABLE\s+IF\s+EXISTS\s+feeding/i);
    expect(db.version).toBe(SCHEMA_VERSION);
  });

  it('leaves a container already converted alone', () => {
    const db = new FakeDriver();
    db.version = SCHEMA_VERSION;
    expect(migrate(db).applied).toEqual([]);
  });
});

describe('sync identity', () => {
  it('has every sync-identity column in the FIRST migration', () => {
    const first = MIGRATIONS[0]!.up;
    for (const column of [
      'doc_id',
      'hlc_ts_ms',
      'hlc_counter',
      'hlc_device_id',
      'key_epoch',
      'deleted_at',
      'dirty',
      'server_seq',
    ]) {
      expect(first, `${column} must be in the first migration`).toContain(column);
    }
  });

  it('stores content only as sealed envelopes', () => {
    const first = MIGRATIONS[0]!.up;
    expect(first).toContain('title_enc');
    expect(first).toContain('body_state_enc');
    expect(first).not.toMatch(/\btitle\s+TEXT/i);
    expect(first).not.toMatch(/\bbody\s+TEXT/i);
  });
});

describe('the oldest builds that may read and write a journal', () => {
  it('every migration says what an older build may do with it', () => {
    for (const m of MIGRATIONS) expect(['unaffected', 'read-only', 'refused']).toContain(m.olderBuilds);
  });

  it('raises the floors from what each migration says', () => {
    const list = [
      { version: 1, olderBuilds: 'refused' },
      { version: 2, olderBuilds: 'unaffected' },
      { version: 3, olderBuilds: 'read-only' },
      { version: 4, olderBuilds: 'unaffected' },
    ] as unknown as Migration[];
    expect(floorsOf(list, 4)).toEqual({ read: 1, write: 3 });
    expect(floorsOf(list, 2)).toEqual({ read: 1, write: 1 });
  });

  it('writes the floors on every migrate, and never lowers them', () => {
    const db = new FakeDriver();
    migrate(db);
    const floors = floorsOf(MIGRATIONS, SCHEMA_VERSION);
    expect(text(db.meta.get('read_floor'))).toBe(String(floors.read));
    expect(text(db.meta.get('write_floor'))).toBe(String(floors.write));
    db.meta.set('write_floor', new TextEncoder().encode(String(SCHEMA_VERSION)));
    migrate(db);
    expect(text(db.meta.get('write_floor'))).toBe(String(SCHEMA_VERSION));
  });

  it('refuses a newer journal whose floors are above this build, before writing anything', () => {
    const db = new FakeDriver();
    db.version = SCHEMA_VERSION + 1;
    db.meta.set('read_floor', new TextEncoder().encode('1'));
    db.meta.set('write_floor', new TextEncoder().encode(String(SCHEMA_VERSION + 1)));
    const writes = (): string[] => db.log.filter((line) => !line.startsWith('SELECT') && !line.startsWith('PRAGMA user_version'));
    expect(() => migrate(db)).toThrow(NewerJournalError);
    try {
      migrate(db);
    } catch (error) {
      expect((error as NewerJournalError).readable).toBe(true);
    }
    db.meta.set('read_floor', new TextEncoder().encode(String(SCHEMA_VERSION + 1)));
    try {
      migrate(db);
    } catch (error) {
      expect((error as NewerJournalError).readable).toBe(false);
    }
    expect(writes()).toEqual([]);
    expect(db.version).toBe(SCHEMA_VERSION + 1);
  });

  it('records which version set the write floor, and hands it back to an older build', () => {
    const db = new FakeDriver();
    migrate(db, '1.0.0');
    expect(text(db.meta.get('write_floor_by'))).toBe('1.0.0');
    migrate(db, '1.1.0');
    expect(text(db.meta.get('write_floor_by'))).toBe('1.0.0');
    db.version = SCHEMA_VERSION + 1;
    db.meta.set('write_floor', new TextEncoder().encode(String(SCHEMA_VERSION + 1)));
    db.meta.set('write_floor_by', new TextEncoder().encode('1.2.0'));
    expect(() => migrate(db, '1.0.0')).toThrow(expect.objectContaining({ readable: true, writableFrom: '1.2.0' }));
    db.meta.set('write_floor_by', new TextEncoder().encode('<b>soon</b>'));
    expect(() => migrate(db, '1.0.0')).toThrow(expect.objectContaining({ writableFrom: undefined }));
  });

  it('refuses a newer journal with no floors: a build that cannot be reasoned about', () => {
    const db = new FakeDriver();
    db.version = SCHEMA_VERSION + 1;
    expect(() => migrate(db)).toThrow(NewerJournalError);
  });

  it('opens a newer journal whose newer migrations all leave older builds unaffected, and changes nothing', () => {
    const db = new FakeDriver();
    db.version = SCHEMA_VERSION + 2;
    const floors = floorsOf(MIGRATIONS, SCHEMA_VERSION);
    db.meta.set('read_floor', new TextEncoder().encode(String(floors.read)));
    db.meta.set('write_floor', new TextEncoder().encode(String(floors.write)));
    expect(migrate(db)).toEqual({ from: SCHEMA_VERSION + 2, to: SCHEMA_VERSION + 2, applied: [] });
    expect(db.version).toBe(SCHEMA_VERSION + 2);
  });
});
