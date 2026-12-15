import { describe, expect, it, vi } from 'vitest';

import type { SqlDriver } from './driver.js';
import { VaultFullError, transact } from './transaction.js';

function fakeDriver(options: { failOn?: RegExp; failWith?: Error } = {}): {
  db: SqlDriver;
  statements: string[];
} {
  const statements: string[] = [];
  const db: SqlDriver = {
    exec: (sql) => {
      statements.push(sql);
      if (options.failOn?.test(sql) === true) {
        throw options.failWith ?? new Error(`exec failed: ${sql}`);
      }
    },
    query: () => [],
    run: () => ({ changes: 0, lastInsertRowid: 0 }),
  };
  return { db, statements };
}

describe('transact', () => {
  it('commits, and returns what the body returned', () => {
    const { db, statements } = fakeDriver();
    expect(transact(db, () => 42)).toBe(42);
    expect(statements).toEqual(['BEGIN', 'COMMIT']);
  });

  it('rolls back and re-throws the body\'s own error', () => {
    const { db, statements } = fakeDriver();
    const boom = new Error('the body decided otherwise');
    expect(() => transact(db, () => { throw boom; })).toThrow(boom);
    expect(statements).toEqual(['BEGIN', 'ROLLBACK']);
  });

  it('keeps the original error when the rollback itself fails', () => {
    const { db } = fakeDriver({
      failOn: /ROLLBACK/,
      failWith: new Error('cannot rollback - no transaction is active'),
    });
    expect(() => transact(db, () => { throw new Error('the real problem'); })).toThrow(
      'the real problem',
    );
  });

  it('reports a full region as a VaultFullError, with the cause kept', () => {
    const { db } = fakeDriver();
    let thrown: unknown;
    try {
      transact(db, () => {
        throw new Error('exec failed: database or disk is full');
      });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(VaultFullError);
    expect((thrown as VaultFullError).cause).toBeInstanceOf(Error);
    expect(String((thrown as VaultFullError).cause)).toMatch(/disk is full/);
  });

  it('names no vault, slot, or path in what it says', () => {
    const error = new VaultFullError();
    expect(error.message).not.toMatch(/slot|vault \d|\/|\\/);
  });

  it('recognises a full region however SQLite phrases it', () => {
    for (const message of ['database or disk is full', 'SQLITE_FULL: oh dear']) {
      const { db } = fakeDriver();
      expect(() => transact(db, () => { throw new Error(message); })).toThrow(VaultFullError);
    }
    const { db } = fakeDriver();
    expect(() => transact(db, () => { throw new Error('no such table: entries'); })).toThrow(
      /no such table/,
    );
  });

  it('rolls back exactly once, even when the body already failed', () => {
    const { db, statements } = fakeDriver();
    const spy = vi.spyOn(db, 'exec');
    expect(() => transact(db, () => { throw new Error('x'); })).toThrow();
    expect(statements.filter((s) => s === 'ROLLBACK')).toHaveLength(1);
    spy.mockRestore();
  });
});
