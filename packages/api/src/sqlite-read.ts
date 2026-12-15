import { fromUtf8 } from '@wrenmi/core';

export class NotASqliteError extends Error {}

export type SqlValue = null | number | string | Uint8Array;

export interface SqlTable {
  readonly columns: readonly string[];
  readonly rows: readonly Readonly<Record<string, SqlValue>>[];
}

export interface SqliteFile {
  readonly tables: readonly string[];
  table(name: string): SqlTable | null;
}

const MAGIC = 'SQLite format 3\0';
const LEAF_TABLE = 0x0d;
const INTERIOR_TABLE = 0x05;

function fail(what: string): never {
  throw new NotASqliteError(what);
}

export function looksLikeSqlite(bytes: Uint8Array): boolean {
  return bytes.length >= 100 && fromUtf8(bytes.subarray(0, 16)) === MAGIC;
}

function varint(bytes: Uint8Array, at: number): [number, number] {
  let value = 0n;
  for (let i = 0; i < 9; i++) {
    const byte = bytes[at + i];
    if (byte === undefined) fail('this database is damaged: a number runs past the end of its page');
    if (i === 8) return [Number(BigInt.asIntN(64, (value << 8n) | BigInt(byte))), 9];
    value = (value << 7n) | BigInt(byte & 0x7f);
    if ((byte & 0x80) === 0) return [Number(BigInt.asIntN(64, value)), i + 1];
  }
  return [Number(value), 9];
}

function intOf(bytes: Uint8Array, at: number, n: number): number {
  let value = 0n;
  for (let i = 0; i < n; i++) value = (value << 8n) | BigInt(bytes[at + i] as number);
  return Number(BigInt.asIntN(n * 8, value));
}

function decodeRecord(payload: Uint8Array): SqlValue[] {
  const [headerSize, first] = varint(payload, 0);
  if (headerSize > payload.length || headerSize < first) fail('this database is damaged: a record is shorter than its header');
  const types: number[] = [];
  for (let at = first; at < headerSize; ) {
    const [type, n] = varint(payload, at);
    types.push(type);
    at += n;
  }
  const values: SqlValue[] = [];
  let at = headerSize;
  const take = (n: number): Uint8Array => {
    if (at + n > payload.length) fail('this database is damaged: a value runs past its record');
    const out = payload.subarray(at, at + n);
    at += n;
    return out;
  };
  for (const type of types) {
    if (type === 0) values.push(null);
    else if (type >= 1 && type <= 6) {
      const n = [0, 1, 2, 3, 4, 6, 8][type] as number;
      const bytes = take(n);
      values.push(intOf(bytes, 0, n));
    } else if (type === 7) {
      const bytes = take(8);
      values.push(new DataView(bytes.buffer, bytes.byteOffset, 8).getFloat64(0));
    } else if (type === 8) values.push(0);
    else if (type === 9) values.push(1);
    else if (type >= 12 && type % 2 === 0) values.push(take((type - 12) / 2).slice());
    else if (type >= 13) values.push(fromUtf8(take((type - 13) / 2)));
    else fail('this database is damaged: a value of a type SQLite does not write');
  }
  return values;
}

interface Column {
  readonly name: string;
  readonly rowid: boolean;
  readonly fallback: SqlValue;
}

function splitTopLevel(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let start = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text[i] as string;
    if (quote !== null) {
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === '`') quote = c;
    else if (c === '[') quote = ']';
    else if (c === '(') depth += 1;
    else if (c === ')') depth -= 1;
    else if (c === ',' && depth === 0) {
      out.push(text.slice(start, i));
      start = i + 1;
    }
  }
  out.push(text.slice(start));
  return out.map((part) => part.trim()).filter((part) => part !== '');
}

function literal(text: string | undefined): SqlValue {
  if (text === undefined) return null;
  if (/^[-+]?\d+(\.\d+)?$/.test(text)) return Number(text);
  const quoted = /^'((?:[^']|'')*)'$/.exec(text);
  return quoted === null ? null : (quoted[1] as string).replace(/''/g, "'");
}

export function columnsOf(sql: string): Column[] {
  const open = sql.indexOf('(');
  const close = sql.lastIndexOf(')');
  if (open === -1 || close < open) fail('this database is damaged: a table has no columns');
  const columns: Column[] = [];
  for (const part of splitTopLevel(sql.slice(open + 1, close))) {
    if (/^(constraint|primary|unique|check|foreign)\b/i.test(part)) continue;
    const quoted = /^(?:"((?:[^"]|"")*)"|`((?:[^`]|``)*)`|\[([^\]]*)\]|'((?:[^']|'')*)')\s*/.exec(part);
    const name = quoted !== null ? (quoted[1] ?? quoted[2] ?? quoted[3] ?? quoted[4] ?? '') : (part.split(/\s/)[0] as string);
    const rest = quoted !== null ? part.slice(quoted[0].length) : part.slice(name.length);
    const fallback = /\bdefault\s+('(?:[^']|'')*'|[-+]?\d+(?:\.\d+)?)/i.exec(rest)?.[1];
    columns.push({
      name,
      rowid: /^\s*integer\b/i.test(rest) && /\bprimary\s+key\b/i.test(rest),
      fallback: literal(fallback),
    });
  }
  return columns;
}

export function readSqlite(bytes: Uint8Array): SqliteFile {
  if (!looksLikeSqlite(bytes)) fail('that file is not a SQLite database');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const sizeField = view.getUint16(16);
  const pageSize = sizeField === 1 ? 65536 : sizeField;
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) fail('this database is damaged: its page size is not one SQLite uses');
  const usable = pageSize - (bytes[20] as number);
  if (usable < 480) fail('this database is damaged: too little of each page is usable');
  const encoding = view.getUint32(56);
  if (encoding !== 0 && encoding !== 1) fail('this database is stored as UTF-16, which this build does not read');
  const pages = Math.floor(bytes.length / pageSize);
  if (pages === 0) fail('this database is damaged: it is shorter than one page');

  const pageAt = (n: number): number => {
    if (!Number.isInteger(n) || n < 1 || n > pages) fail(`this database is damaged: it names page ${String(n)}, which is not in the file`);
    return (n - 1) * pageSize;
  };

  const payloadOf = (at: number, length: number): Uint8Array => {
    const most = usable - 35;
    if (length <= most) {
      if (at + length > bytes.length) fail('this database is damaged: a record runs past the end of the file');
      return bytes.subarray(at, at + length);
    }
    const least = Math.floor(((usable - 12) * 32) / 255) - 23;
    const spill = least + ((length - least) % (usable - 4));
    const local = spill <= most ? spill : least;
    const out = new Uint8Array(length);
    out.set(bytes.subarray(at, at + local), 0);
    let filled = local;
    let next = view.getUint32(at + local);
    let hops = 0;
    while (filled < length) {
      if (next === 0 || (hops += 1) > pages) fail('this database is damaged: a record’s overflow chain is broken');
      const start = pageAt(next);
      const chunk = Math.min(usable - 4, length - filled);
      out.set(bytes.subarray(start + 4, start + 4 + chunk), filled);
      filled += chunk;
      next = view.getUint32(start);
    }
    return out;
  };

  const walk = (root: number): { rowid: number; values: SqlValue[] }[] => {
    const rows: { rowid: number; values: SqlValue[] }[] = [];
    const seen = new Set<number>();
    const visit = (page: number, depth: number): void => {
      if (seen.has(page) || depth > 64) fail('this database is damaged: a table visits a page twice');
      seen.add(page);
      const base = pageAt(page);
      const header = page === 1 ? base + 100 : base;
      const type = bytes[header];
      const cells = view.getUint16(header + 3);
      const pointers = header + (type === INTERIOR_TABLE ? 12 : 8);
      if (type !== LEAF_TABLE && type !== INTERIOR_TABLE) fail('this database is damaged: a table holds a page that is not one of its own');
      for (let i = 0; i < cells; i++) {
        const cell = base + view.getUint16(pointers + i * 2);
        if (cell >= base + pageSize) fail('this database is damaged: a cell is outside its page');
        if (type === INTERIOR_TABLE) {
          visit(view.getUint32(cell), depth + 1);
          continue;
        }
        const [length, a] = varint(bytes, cell);
        const [rowid, b] = varint(bytes, cell + a);
        rows.push({ rowid, values: decodeRecord(payloadOf(cell + a + b, length)) });
      }
      if (type === INTERIOR_TABLE) visit(view.getUint32(header + 8), depth + 1);
    };
    visit(root, 0);
    return rows;
  };

  const schema = new Map<string, { root: number; columns: Column[] }>();
  for (const { values } of walk(1)) {
    const [kind, name, , root, sql] = values;
    if (kind !== 'table' || typeof name !== 'string' || typeof root !== 'number' || typeof sql !== 'string') continue;
    if (/\)\s*without\s+rowid\s*;?\s*$/i.test(sql) || root === 0) continue;
    schema.set(name, { root, columns: columnsOf(sql) });
  }

  return {
    tables: [...schema.keys()],
    table(name) {
      const found = schema.get(name);
      if (found === undefined) return null;
      const { root, columns } = found;
      const rows = walk(root).map(({ rowid, values }) =>
        Object.fromEntries(
          columns.map((column, i): [string, SqlValue] => {
            if (column.rowid) return [column.name, rowid];
            return [column.name, i < values.length ? (values[i] as SqlValue) : column.fallback];
          }),
        ),
      );
      return { columns: columns.map((c) => c.name), rows };
    },
  };
}
