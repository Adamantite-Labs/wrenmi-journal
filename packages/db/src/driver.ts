export type SqlValue = null | number | bigint | boolean | string | Uint8Array;

export interface RunResult {
  readonly changes: number;
  readonly lastInsertRowid: number;
}

export interface SqlDriver {
  exec(sql: string): void;
  query(sql: string, params?: readonly SqlValue[]): unknown[][];
  run(sql: string, params?: readonly SqlValue[]): RunResult;
}
