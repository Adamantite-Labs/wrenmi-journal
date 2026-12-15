#!/usr/bin/env node
import { createInterface } from 'node:readline';
import { stat } from 'node:fs/promises';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomFillSync } from 'node:crypto';

import {
  deriveKpw,
  readArchiveChunks,
  readArchiveHeader,
  readBundle,
  type RandomBytesFn,
} from '@wrenmi/core';

import { loadArgon2id } from './argon2.js';
import { SUGGESTED_CONTAINER_NAMES, adviseContainerName } from './naming.js';
import { createContainerFile } from './create.js';
import { QUANTUM_BYTES, deriveGeometry, subRegionsFor } from './geometry.js';
import { growContainer } from './grow.js';
import { ContainerBusyError, withContainerLock } from './lock.js';
import { changePassword } from './password.js';
import { NO_MASTER_KEY_RECORDS, RotationHeadroomError, rotateMasterKey } from './rotate.js';
import { withVault } from './session.js';
import { createVault } from './vault.js';

const randomBytes: RandomBytesFn = (n) => randomFillSync(new Uint8Array(n));

const PROGRESS_THRESHOLD_BYTES = 32 * 1024 * 1024;

function say(line: string): void {
  try {
    process.stdout.write(`${line}\n`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EPIPE') throw error;
  }
}

let piped: string[] | undefined;

async function nextPipedLine(): Promise<string> {
  if (piped === undefined) {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(Buffer.from(chunk as Buffer));
    piped = Buffer.concat(chunks).toString('utf8').split('\n');
  }
  return piped.shift() ?? '';
}

async function readPassword(prompt: string): Promise<Uint8Array> {
  const encoder = new TextEncoder();
  if (!process.stdin.isTTY) return encoder.encode(await nextPipedLine());

  process.stderr.write(prompt);
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  (rl as unknown as { _writeToOutput: (s: string) => void })._writeToOutput = () => undefined;
  const line = await new Promise<string>((resolve) => {
    rl.question('', (value) => {
      rl.close();
      resolve(value);
    });
  });
  process.stderr.write('\n');
  return encoder.encode(line);
}

interface Flags {
  readonly positional: readonly string[];
  readonly options: Readonly<Record<string, string>>;
}

function parse(argv: readonly string[]): Flags {
  const positional: string[] = [];
  const options: Record<string, string> = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (!arg.startsWith('--')) {
      positional.push(arg);
      continue;
    }
    const [name, inline] = arg.slice(2).split('=', 2);
    options[name!] = inline ?? argv[++i] ?? '';
  }
  return { positional, options };
}

function integer(flags: Flags, name: string, fallback: number): number {
  const raw = flags.options[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) throw new Error(`--${name} must be an integer, got ${raw}`);
  return value;
}

function requirePath(flags: Flags): string {
  const path = flags.positional[1];
  if (path === undefined) throw new Error('a container path is required');
  return path;
}

const USAGE = `wrenmi-container — developer tool

  create <file> [--quanta N] [--tail N]   a headerless container, all random
  geometry <file>                         what the file's length implies (no key)
  add-vault <file> --slot N seal a vault; DESTROYS that slot
  unlock <file>                           does the password open anything?
  sql <file> <statement>                  run one statement against the vault
  dump <file>                             tables and row counts
  export <file> --to <path>               write the vault out as an ordinary
                                          SQLite file. Removes the page
                                          encryption only — record envelopes
                                          stay sealed. WRITES TO DISK UNENCRYPTED
  open-export --from <archive> --to <dir>  open an encrypted export archive and
                                          write its files out. Not an import: it
                                          decrypts, it does not merge.
                                          WRITES TO DISK UNENCRYPTED
  grow <file> [--steps N]                 uniform growth, all slots, no key
  passwd <file>                           change the password
  rotate <file> --no-record-envelopes     new master key, re-keyed database
                                          (the flag is required, and asserts
                                          this vault holds no sealed records)

Passwords are read from the terminal with echo off, or from stdin when piped.
There is no --password flag: it would land in shell history and in ps output.

Give a container a name that claims nothing — ${SUGGESTED_CONTAINER_NAMES.slice(0, 3)
  .map((n) => `"${n}"`)
  .join(", ")}.
A .jpg that no viewer opens is more conspicuous than a file with no extension
at all.`;

function warnAboutClaimedFormat(path: string): void {
  const advice = adviseContainerName(path);
  if (advice.verdict !== 'claims-a-format') return;
  process.stderr.write(`warning: ${advice.message}\n  Use no extension at all.\n`);
}

async function cmdCreate(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  warnAboutClaimedFormat(path);
  const quanta = integer(flags, 'quanta', 1);
  if (quanta < 1) throw new Error('--quanta must be at least 1');
  const regionBytes = QUANTUM_BYTES * quanta;

  let lastReported = 0;
  const created = await createContainerFile(path, randomBytes, {
    regionBytes,
    ...(flags.options.tail === undefined ? {} : { tailBytes: integer(flags, 'tail', 0) }),
    onProgress: (written, total) => {
      if (total < PROGRESS_THRESHOLD_BYTES) return;
      const decile = Math.floor((written / total) * 10);
      if (decile <= lastReported || written === total) return;
      lastReported = decile;
      say(`  ${String(decile * 10)}%`);
    },
  });
  say(`created ${path}`);
  say(`  ${String(created.size)} bytes, R=${String(created.geometry.regionBytes)}`);
  say('  no plaintext structure: every byte is random, including the salt at offset 0');
}

async function cmdGeometry(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const { size } = await stat(path);
  const geometry = deriveGeometry(size);
  const sub = subRegionsFor(geometry.regionBytes);

  say(`${path}: ${String(size)} bytes`);
  say(`  R          ${String(geometry.regionBytes)}`);
  say(`  tail       ${String(geometry.tailBytes)} bytes at ${String(geometry.tailOffset)}`);
  say(`  per slot   ${String(sub.metaBytes)} meta / ${String(sub.mainBytes)} db / ${String(sub.walBytes)} wal / ${String(sub.journalBytes)} journal`);
  say(`  usable     ${geometry.usable ? 'yes' : 'no'}`);
  for (const slot of geometry.slots) {
    say(`  slot ${String(slot.index)}    ${String(slot.offset)}`);
  }
  say('\nEvery file length yields a geometry. This says nothing about whether');
  say('the file is a container, or whether any slot holds a vault.');
}

async function cmdAddVault(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const slot = integer(flags, 'slot', -1);
  if (slot < 0) throw new Error('--slot is required: nothing can report which slots are free');
  if (flags.options.decoy !== undefined) {
    throw new Error(
      '--decoy is withdrawn: a vault does not record its role.\n' +
        'Every vault is created the same way; which one you treat as a decoy is\n' +
        'yours to decide and is not written anywhere.',
    );
  }

  const argon2id = await loadArgon2id();

  const password = await readPassword('new password: ');
  await withContainerLock(path, async () => {
    // The file's own creation time: a later one would show the file existed before this vault.
    const { birthtimeMs } = await stat(path);
    const created = await createVault({
      path,
      slot,
      password,
      argon2id,
      randomBytes,
      ...(birthtimeMs > 0 ? { createdAt: Math.floor(birthtimeMs) } : {}),
    });
    say(`sealed a vault into slot ${String(created.slot)}`);
    say('whatever that slot held before no longer opens with any password');
  });
}

async function cmdUnlock(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const argon2id = await loadArgon2id();
  const password = await readPassword('password: ');

  await withContainerLock(path, async () => {
    const opened = await withVault({ path, password, argon2id, randomBytes }, (_db, session) => session);
    if (opened === null) {
      say('did not open');
      process.exitCode = 1;
      return;
    }
    const { session } = opened;
    say(`opened slot ${String(session.slot)}`);
    say(`  key epoch  ${String(session.header.keyEpoch)}`);
    say(`  created    ${new Date(session.header.createdAt).toISOString()}`);
    say(`  db size    ${String(opened.sizes.dbSize)} bytes`);
    if (session.rotation !== undefined) {
      say(`  rotation   settled: database was under the ${session.rotation.databaseWas} key`);
    }
  });
}

async function cmdSql(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const statement = flags.positional[2];
  if (statement === undefined) throw new Error('a SQL statement is required');

  const argon2id = await loadArgon2id();
  const password = await readPassword('password: ');
  await withContainerLock(path, async () => {
    const opened = await withVault({ path, password, argon2id, randomBytes }, (db) => {
      const rows = db.query(statement);
      return rows;
    });
    if (opened === null) {
      say('did not open');
      process.exitCode = 1;
      return;
    }
    for (const row of opened.result) say(row.map((cell) => String(cell)).join('\t'));
  });
}

async function cmdDump(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const argon2id = await loadArgon2id();
  const password = await readPassword('password: ');

  await withContainerLock(path, async () => {
    const opened = await withVault({ path, password, argon2id, randomBytes }, (db) => {
      const tables = db
        .query("SELECT name FROM sqlite_schema WHERE type='table' ORDER BY name")
        .map((row) => String(row[0]));
      return tables.map((name) => ({
        name,
        rows: Number(db.query(`SELECT count(*) FROM "${name.replace(/"/g, '""')}"`)[0]?.[0] ?? 0),
      }));
    });
    if (opened === null) {
      say('did not open');
      process.exitCode = 1;
      return;
    }
    say(`slot ${String(opened.session.slot)}, key epoch ${String(opened.session.header.keyEpoch)}`);
    if (opened.result.length === 0) say('  (no tables)');
    for (const table of opened.result) say(`  ${table.name.padEnd(24)} ${String(table.rows)} rows`);
  });
}

async function cmdExport(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const to = flags.options.to;
  if (to === undefined || to === '') throw new Error('--to <path> is required');
  if (existsSync(to)) throw new Error(`${to} already exists`);

  const argon2id = await loadArgon2id();
  const password = await readPassword('password: ');

  await withContainerLock(path, async () => {
    const opened = await withVault({ path, password, argon2id, randomBytes }, (db) => {
      const virtualTables = db
        .query("SELECT name FROM sqlite_schema WHERE type='table' AND sql LIKE 'CREATE VIRTUAL%'")
        .map((row) => String(row[0]));
      const derived = (name: string): boolean =>
        virtualTables.some((virt) => name === virt || name.startsWith(`${virt}_`));

      const objects = db
        .query('SELECT type, name, sql FROM sqlite_schema WHERE sql IS NOT NULL')
        .map((row) => ({ type: String(row[0]), name: String(row[1]), sql: String(row[2]) }))
        .filter((object) => !derived(object.name));

      const out = new DatabaseSync(to);
      let copied = 0;
      try {
        for (const object of objects) {
          if (object.type === 'table') out.exec(object.sql);
        }

        for (const object of objects) {
          if (object.type !== 'table') continue;
          const quoted = `"${object.name.replace(/"/g, '""')}"`;
          const columns = db
            .query(`PRAGMA table_info(${quoted})`)
            .map((row) => `"${String(row[1]).replace(/"/g, '""')}"`);
          if (columns.length === 0) continue;
          const insert = out.prepare(
            `INSERT INTO ${quoted} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
          );
          for (let offset = 0; ; offset += 500) {
            const rows = db.query(`SELECT * FROM ${quoted} LIMIT 500 OFFSET ${String(offset)}`);
            for (const row of rows) {
              insert.run(...(row as never[]));
              copied += 1;
            }
            if (rows.length < 500) break;
          }
        }

        for (const object of objects) {
          if (object.type !== 'table') out.exec(object.sql);
        }
      } catch (error) {
        out.close();
        rmSync(to, { force: true });
        throw error;
      }
      out.close();
      return copied;
    });
    if (opened === null) {
      say('did not open');
      process.exitCode = 1;
      return;
    }
    say(`wrote ${to} — ${String(opened.result)} rows`);
    say('');
    say('');
    say('This removes the page encryption only. Entry titles and bodies, tags and');
    say('attachment keys are still sealed as record envelopes — you have the');
    say('journal\'s shape, not its words. Opening those needs K_record and');
    say('XChaCha20-Poly1305.');
    say('');
    say('The search index is not included. It is rebuilt');
    say('from the entries on first use.');
    say('');
    say('THIS FILE HAS NO PASSWORD ON IT. Anyone who can read it learns when every');
    say('entry was written and edited, how many there are, how many tags, and which');
    say('device wrote them — none of which the container discloses. Put it somewhere');
    say('you chose deliberately, and delete it when you are done: on a disk that has');
    say('been written to, a deleted file is not a destroyed one.');
  });
}

async function cmdGrow(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const steps = integer(flags, 'steps', 1);
  await withContainerLock(path, async (lock) => {
    const { before, after, addedBytes } = await growContainer(path, { steps, randomBytes, release: () => lock.release() });
    say(`grew every slot: R ${String(before.regionBytes)} -> ${String(after.regionBytes)}`);
    say(`  +${String(addedBytes)} bytes, no key required`);
    say(`  the file discloses that it grew, and nothing about which vault needed it`);
  });
}

async function cmdPasswd(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const argon2id = await loadArgon2id();
  const oldPassword = await readPassword('current password: ');
  const newPassword = await readPassword('new password: ');

  await withContainerLock(path, async () => {
    const changed = await changePassword({
      path,
      oldPassword,
      newPassword,
      argon2id,
      randomBytes,
    });
    if (changed === null) {
      say('did not open');
      process.exitCode = 1;
      return;
    }
    say(`re-sealed ${String(changed.wraps.length)} auth-wrap(s) in slot ${String(changed.slot)}`);
    say('MK, the key epoch and every record are untouched; no other device needs to know');
  });
}

async function cmdRotate(flags: Flags): Promise<void> {
  const path = requirePath(flags);
  const argon2id = await loadArgon2id();
  const password = await readPassword('password: ');

  if (!('no-record-envelopes' in flags.options)) {
    say('rotate needs --no-record-envelopes, and will not guess');
    say('Rotation reseals record envelopes under the new MK. That is');
    say('implemented — in the application, which is the only layer that');
    say('can see both the rotation and the schema. This harness cannot: it would');
    say('have to depend on the package that depends on it. Plain SQL rows survive');
    say('a rotation here; anything the application sealed under MK would not, and');
    say('MK is not kept. Pass the flag only for a vault you know holds none, and');
    say('rotate a real journal from the application instead.');
    process.exitCode = 1;
    return;
  }

  await withContainerLock(path, async () => {
    let rotated;
    try {
      rotated = await rotateMasterKey({
        path,
        password,
        argon2id,
        randomBytes,
        reencrypt: NO_MASTER_KEY_RECORDS,
      });
    } catch (error) {
      if (error instanceof RotationHeadroomError) {
        say(error.message);
        say('nothing was changed; the vault is exactly as it was');
        process.exitCode = 1;
        return;
      }
      throw error;
    }
    if (rotated === null) {
      say('did not open');
      process.exitCode = 1;
      return;
    }
    say(`rotated slot ${String(rotated.slot)} to key epoch ${String(rotated.keyEpoch)}`);
    say('the database is re-keyed and the old K_db no longer opens it');
    say('data an adversary already copied stays readable with the key they had');
  });
}

async function cmdOpenExport(flags: Flags): Promise<void> {
  const from = flags.options.from;
  if (from === undefined || from === '') throw new Error('--from <archive> is required');
  const to = flags.options.to;
  if (to === undefined || to === '') throw new Error('--to <directory> is required');
  if (existsSync(to)) throw new Error(`${to} already exists`);

  const bytes = new Uint8Array(readFileSync(from));
  const header = readArchiveHeader(bytes);

  const argon2id = await loadArgon2id();
  const password = await readPassword('password: ');
  const key = await deriveKpw(argon2id, password, header.salt);

  let payload: Uint8Array;
  try {
    payload = readArchiveChunks(key, bytes, header);
  } catch {
    throw new Error('that password did not open this archive, or the file is damaged');
  }

  const files = readBundle(payload);
  const root = resolve(to);
  mkdirSync(root, { recursive: true });
  for (const file of files) {
    const target = resolve(join(root, file.path));
    if (target !== root && !target.startsWith(root + sep)) {
      throw new Error(`refusing to write outside ${to}: ${file.path}`);
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.bytes, { flag: 'wx' });
  }

  process.stdout.write(`opened ${String(files.length)} files into ${to}\n`);
  process.stdout.write(
    'these are plaintext: anyone who opens them reads the journal, and deleting them does not remove the bytes\n',
  );
}

const COMMANDS: Record<string, (flags: Flags) => Promise<void>> = {
  create: cmdCreate,
  geometry: cmdGeometry,
  'add-vault': cmdAddVault,
  unlock: cmdUnlock,
  sql: cmdSql,
  dump: cmdDump,
  export: cmdExport,
  'open-export': cmdOpenExport,
  grow: cmdGrow,
  passwd: cmdPasswd,
  rotate: cmdRotate,
};

export async function main(argv: readonly string[]): Promise<void> {
  process.stdout.on('error', (error: NodeJS.ErrnoException) => {
    if (error.code !== 'EPIPE') throw error;
  });

  const flags = parse(argv);
  const command = flags.positional[0];
  if (command === undefined || command === 'help' || flags.options.help !== undefined) {
    say(USAGE);
    return;
  }
  const run = COMMANDS[command];
  if (run === undefined) {
    say(USAGE);
    throw new Error(`unknown command: ${command}`);
  }
  await run(flags);
}

if (process.argv[1] === import.meta.filename) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    if (error instanceof ContainerBusyError) {
      process.stderr.write(`${error.message}\n`);
      process.exitCode = 2;
      return;
    }
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
