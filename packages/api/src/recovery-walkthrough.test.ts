import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, pbkdf2Sync, randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

import { argon2id as nobleArgon2id } from '@noble/hashes/argon2.js';
import { xchacha20, xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { mnemonicToEntropy } from '@scure/bip39';
import { wordlist } from '@scure/bip39/wordlists/english.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { documentWithText, encodeState, utf8, withFieldValues } from '@wrenmi/core';

import { destroyEntry } from './empty-trash.js';
import { keyService, type KeyService } from './security-keys.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const keyBuilt = addonBuilt && existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_fido2_test.node'));

const LABELS = {
  kek: 'wrenmi/kek/v1',
  authWrap: 'wrenmi/auth-wrap/v1',
  db: 'wrenmi/db/v1',
  record: 'wrenmi/record/v1',
  blob: 'wrenmi/blob/v1',
  credId: 'wrenmi/cred-id/v1',
  region: 'wrenmi/region/v1',
  slotMagic: 'WJSLOT02',
  recordMagic: 'WJR1',
  chunkMagic: 'WJB1',
  vaultIdQuery: "SELECT value FROM meta WHERE key='vault_id'",
} as const;

const PHRASES = [
  'R = floor(max(0, file_size - 65536) / 3), rounded down to a multiple of 4096',
  'slot i begins at 65536 + i * R, for i in 0..2',
  '8 auth-wrap entries, 72 bytes each (24 nonce + 48 sealed)',
  '576 24 slot header nonce',
  '600 3496 slot header, sealed',
  "salt is the file's first 32 bytes",
  '1024 MiB, 5 iterations, 4 lanes',
  'K_pw = Argon2id(password, file[0:32])',
  'u16be(slot) || u16be(wrap)',
  'try every slot 0..2 and wrap 0..7',
  'nonce=region[576:600]',
  'ct=region[600:4096]',
  'password and key K_pw || K_tok',
  'recovery words K_recovery',
  "slot i's record block b, for b in 0..3, is the 4096 bytes at 4096 * (4 + 4 * i + b); a record is its first 152 bytes.",
  'body = record[24:152] XOR XChaCha20(K_mask, nonce=record[0:24])',
  "bit 7 set means the key's PIN is used; bits 0..6 are n, the credential ID's length, 1..111",
  'rp id = base32 of body[1:17], RFC 4648 alphabet, lower case, no padding',
  'credential ID = body[17:17+n]',
  'Ask the key for hmac-secret on that rp id and credential ID, salt file[0:32],',
  'The 32 bytes it returns are K_tok.',
  'K_recovery = their BIP39 entropy, 32 bytes, its checksum checked.',
  '10 32 MK, the master key',
  '42 16 SQLCipher salt',
  '1146 8 generation: which copy is newer',
  "a second copy of each slot's first 4096 bytes, laid out the same way,",
  'is at 4096 * (1 + i).',
  'in both copies; either copy\'s wrap gives the same K_hdr',
  'use the one with the larger',
  '10 00 02 02 50 40 20 20 there (hex, the same in every database);',
  'bytes 28..31 of the decrypted page, big-endian, are the database\'s page count.',
  'Copy that many 4096-byte pages from (slot start + 4096) to its own file.',
  'the last 80 are IV (16) || HMAC (64)',
  'PBKDF2-HMAC-SHA512(K_db, salt XOR 0x3a per byte, 2 rounds, 32)',
  'HMAC-SHA512(K_hmac, encrypted bytes || IV || u32le(page))',
  "AES-256-CBC, key K_db, the page's IV, bytes 0..4015",
  'encryption covers 24..4015',
  'CBC with ciphertext stealing, CS3',
  'Those 3992 bytes are 249 blocks of 16 and a tail of 8:',
  "blocks 1..248: AES-256-CBC with the page's IV, as on any page",
  'X = AES-256-Decrypt(K_db, block 249), one block, no chaining',
  'plaintext tail = tail XOR X[0:8]',
  'plaintext block 249 = AES-256-Decrypt(K_db, tail || X[8:16]) XOR ciphertext block 248',
  '9 24 nonce',
  'aad = "WJR1" || algo || u32le(key_epoch) || vault_id || doc_id',
  'first 4 bytes are a little-endian length',
  'apply the update (Yjs update format 1) to an empty Yjs document',
  'XML fragment "body" the text. Read it in document order: take each text node, and end a line after each paragraph, heading, blockquote, codeBlock, listItem, bulletList, orderedList and horizontalRule element.',
  'An element with a blobId attribute is an attached file: its blob_id as 32 hex digits (section 10).',
  'map "fields" custom field values, by field_id as 32 hex digits',
  'A body from an early build has plain text in place of elements: read the root "body" as a Yjs text.',
  "entries.created_at and updated_at are the entry's dates, in Unix milliseconds.",
  'A row whose deleted_at is not NULL is in the bin.',
  "notebooks.position_enc the same doc_id; a number as text: the notebook's place among those beside it.",
  "entry_versions.title_enc and entry_versions.body_state_enc doc_id = the row's doc_id, which is the entry's;",
  'that entry as it was at taken_at (Unix milliseconds)',
  "fields.definition_enc doc_id = the row's field_id JSON: a custom field's name, type and options",
  "pins.list_enc doc_id = the row's list_id JSON: the pinned entries, by doc_id as 32 hex digits",
  'name = open blobs.name_enc the same way',
  'blobs.details_enc, opened the same way, is JSON: what was written about the file (description, tags) and the web address it was saved from.',
  "entry_tags.tag_enc doc_id = the entry's doc_id",
  "notebooks.title_enc doc_id = the notebook's own doc_id",
  'entries.notebook_id is the notebook an entry is in; notebooks.parent_id nests notebooks',
  'blobs blob_id (16 bytes), wrapped_key, media_type_enc, byte_length, chunk_count',
  'blob_chunks blob_id, idx, data',
  'entry_blobs doc_id, blob_id',
  'with K_blob in place of K_record and doc_id = blob_id',
  'data = nonce (24) || ciphertext || tag (16)',
  'aad = "WJB1" || blob_id || u32le(idx) || u32le(chunk_count) || u8(1 if idx = chunk_count - 1, else 0)',
  'The plaintexts, joined in order, are the original file: byte_length bytes.',
  'the encrypted bytes are 0..4015, or 24..4015 on page 1',
  'the database (7.1), then the write-ahead log (7.4)',
  'where U = R - 4096, D = floor(U * 70 / 100) and W = floor(U * 22 / 100), each rounded down to a multiple of 4096',
  'Then apply the write-ahead log to that file (7.4).',
  'K_region = HKDF-SHA512(MK, info="wrenmi/region/v1"), 64 bytes',
  'K_data = K_region[0:32], K_tweak = K_region[32:64]',
  'for the 16-byte block C at offset o from the start of the area:',
  'sector = floor(o / 4096), index = floor((o mod 4096) / 16)',
  'T = AES-256-Encrypt(K_tweak, u64le(sector) || u8(1) || 7 zero bytes)',
  'index times: T = T times x in GF(2^128), T read as a little-endian number: shift left by 1 bit; if bit 127 was set, T[0] = T[0] XOR 0x87',
  'plaintext = AES-256-Decrypt(K_data, C XOR T) XOR T',
  'Its integers are big-endian',
  'header 32 bytes: 0..3 magic, 0x377f0682 or 0x377f0683; 8..11 page size; 16..23 salt; 24..31 checksum of bytes 0..23',
  'frames from byte 32, 4120 bytes each: a 24-byte frame header, then one page encrypted as in 7.3.',
  "0..3 page number; 4..7 the database's page count after this frame's commit, or 0 in a frame that does not end a commit; 8..15 salt; 16..23 checksum",
  'Another magic, or a header checksum that does not match, means the log is empty.',
  "Read frames in order and stop at the first whose salt differs from the header's or whose checksum does not match.",
  'Of the frames read, keep those up to the last with a non-zero page count.',
  "Write each kept frame's page over that page of the database file, in order, then cut or extend the file to the page count in the last kept frame.",
  'a pair of u32 (s0, s1), added modulo 2^32.',
  "The header's starts at (0, 0); the first frame's at the header's checksum, each later frame's at the previous frame's.",
  "A frame's runs over its header's bytes 0..7 and then its page.",
  'big-endian when the magic ends in 83 and little-endian when it ends in 82, two words x0, x1 at a time: s0 = s0 + x0 + s1 s1 = s1 + x1 + s0',
] as const;

function theCardText(): string {
  const source = readFileSync(join(here, '..', '..', 'ui', 'src', 'recovery-card.ts'), 'utf8');
  const body = /export const RECOVERY_CARD = `([\s\S]*?)`;/u.exec(source)?.[1];
  if (body === undefined) throw new Error('recovery-card.ts has changed shape');
  return body.replace(/\\`/gu, '`').replace(/\\\\/gu, '\\').replace(/\s+/gu, ' ');
}

const u32le = (n: number): Buffer => {
  const b = Buffer.alloc(4);
  b.writeUInt32LE(n);
  return b;
};
const u16be = (n: number): Buffer => {
  const b = Buffer.alloc(2);
  b.writeUInt16BE(n);
  return b;
};
const hkdf = (ikm: Uint8Array, info: string | Buffer, length = 32): Buffer =>
  Buffer.from(hkdfSync('sha512', ikm, Buffer.alloc(0), typeof info === 'string' ? Buffer.from(info) : info, length));
const xopen = (key: Uint8Array, nonce: Uint8Array, sealed: Uint8Array, aad?: Uint8Array): Buffer =>
  Buffer.from(xchacha20poly1305(key, nonce, aad).decrypt(sealed));

const ARGON2 = { m: 1024 * 1024, t: 5, p: 4 };

const derived = new Map<string, Buffer>();

/** This Argon2id is JavaScript and slow, so each password and salt is worked out once. */
function passwordKey(password: string, salt: Buffer): Buffer {
  const asked = `${salt.toString('hex')} ${password}`;
  const known = derived.get(asked) ?? Buffer.from(nobleArgon2id(Buffer.from(password, 'utf8'), salt, { ...ARGON2, dkLen: 32 }));
  derived.set(asked, known);
  return Buffer.from(known);
}

type AskKey = (rpId: string, credentialId: Buffer, salt: Buffer, withPin: boolean) => Promise<Buffer | null>;

type WayIn = { readonly password: string; readonly key?: AskKey } | { readonly words: string };

function base32(bytes: Buffer): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  return bits > 0 ? out + alphabet[(value << (5 - bits)) & 31] : out;
}

async function factorSets(file: Buffer, way: WayIn): Promise<Buffer[]> {
  if ('words' in way) return [Buffer.from(mnemonicToEntropy(way.words.trim().toLowerCase().split(/\s+/u).join(' '), wordlist))];
  const salt = file.subarray(0, 32);
  const kPw = passwordKey(way.password, salt);
  if (way.key === undefined) return [kPw];
  const sets: Buffer[] = [];
  for (let slot = 0; slot < 3; slot++) {
    for (let block = 0; block < 4; block++) {
      const at = 4096 * (4 + 4 * slot + block);
      const record = file.subarray(at, at + 152);
      const mask = hkdf(kPw, Buffer.concat([Buffer.from(LABELS.credId), u16be(slot), u16be(block)]));
      const body = Buffer.from(xchacha20(mask, record.subarray(0, 24), record.subarray(24, 152)));
      const n = body[0]! & 0x7f;
      if (n < 1 || n > 111) continue;
      const secret = await way.key(base32(body.subarray(1, 17)), body.subarray(17, 17 + n), Buffer.from(salt), (body[0]! & 0x80) !== 0);
      if (secret !== null) sets.push(Buffer.concat([kPw, secret]));
    }
  }
  return sets;
}

interface Opened {
  slot: number;
  kDb: Buffer;
  kRecord: Buffer;
  kBlob: Buffer;
  dbSalt: Buffer;
  database: Buffer;
  log: Buffer;
  kRegion: Buffer;
}

function openContainer(file: Buffer, sets: readonly Buffer[]): Opened | null {
  const R = Math.floor(Math.floor(Math.max(0, file.length - 65536) / 3) / 4096) * 4096;
  for (const factors of sets) {
    const kek = hkdf(factors, LABELS.kek);
    for (let slot = 0; slot < 3; slot++) {
      const start = 65536 + slot * R;
      const copies = [start, 4096 * (1 + slot)];
      for (const copy of copies) {
        for (let w = 0; w < 8; w++) {
          const entry = file.subarray(copy + w * 72, copy + w * 72 + 72);
          const wrap = hkdf(kek, Buffer.concat([Buffer.from(LABELS.authWrap), u16be(slot), u16be(w)]));
          let kHdr: Buffer;
          try {
            kHdr = xopen(wrap, entry.subarray(0, 24), entry.subarray(24, 72));
          } catch {
            continue;
          }
          let header: Buffer | undefined;
          for (const at of copies) {
            let opened: Buffer;
            try {
              opened = xopen(kHdr, file.subarray(at + 576, at + 600), file.subarray(at + 600, at + 4096));
            } catch {
              continue;
            }
            if (opened.subarray(0, 8).toString('latin1') !== LABELS.slotMagic) continue;
            if (header === undefined || opened.readBigUInt64LE(1146) > header.readBigUInt64LE(1146)) {
              header = opened;
            }
          }
          if (header === undefined) continue;
          const mk = header.subarray(10, 42);
          const dbSalt = header.subarray(42, 58);
          const kDb = hkdf(mk, LABELS.db);
          const page1 = decryptDatabase(Buffer.from(file.subarray(start + 4096, start + 8192)), kDb);
          const pages = page1.readUInt32BE(28);
          const database = Buffer.from(file.subarray(start + 4096, start + 4096 + pages * 4096));
          const U = R - 4096;
          const D = Math.floor(Math.floor((U * 70) / 100) / 4096) * 4096;
          const W = Math.floor(Math.floor((U * 22) / 100) / 4096) * 4096;
          return {
            slot,
            kDb,
            kRecord: hkdf(mk, LABELS.record),
            kBlob: hkdf(mk, LABELS.blob),
            dbSalt,
            database,
            log: Buffer.from(file.subarray(start + 4096 + D, start + 4096 + D + W)),
            kRegion: hkdf(mk, LABELS.region, 64),
          };
        }
      }
    }
  }
  return null;
}

function cbcDecrypt(key: Buffer, iv: Buffer, data: Buffer): Buffer {
  const d = createDecipheriv('aes-256-cbc', key, iv).setAutoPadding(false);
  return Buffer.concat([d.update(data), d.final()]);
}

function blockDecrypt(key: Buffer, block: Buffer): Buffer {
  const d = createDecipheriv('aes-256-ecb', key, null).setAutoPadding(false);
  return Buffer.concat([d.update(block), d.final()]);
}

function blockEncrypt(key: Buffer, block: Buffer): Buffer {
  const c = createCipheriv('aes-256-ecb', key, null).setAutoPadding(false);
  return Buffer.concat([c.update(block), c.final()]);
}

function decryptLog(area: Buffer, kRegion: Buffer): Buffer {
  const kData = kRegion.subarray(0, 32);
  const kTweak = kRegion.subarray(32, 64);
  const tweaks = Buffer.alloc(area.length);
  for (let o = 0; o < area.length; o += 4096) {
    const input = Buffer.alloc(16);
    input.writeBigUInt64LE(BigInt(o / 4096), 0);
    input[8] = 1;
    const t = blockEncrypt(kTweak, input);
    for (let index = 0; index < 256 && o + index * 16 < area.length; index++) {
      t.copy(tweaks, o + index * 16);
      const top = t[15]! >> 7;
      for (let i = 15; i > 0; i--) t[i] = ((t[i]! << 1) | (t[i - 1]! >> 7)) & 0xff;
      t[0] = (t[0]! << 1) & 0xff;
      if (top === 1) t[0] ^= 0x87;
    }
  }
  const masked = Buffer.from(area.map((b, i) => b ^ tweaks[i]!));
  const d = createDecipheriv('aes-256-ecb', kData, null).setAutoPadding(false);
  const decrypted = Buffer.concat([d.update(masked), d.final()]);
  return Buffer.from(decrypted.map((b, i) => b ^ tweaks[i]!));
}

function applyLog(database: Buffer, log: Buffer): Buffer {
  const magic = log.readUInt32BE(0);
  if (magic !== 0x377f0682 && magic !== 0x377f0683) return database;
  const word = (b: Buffer, at: number): number => (magic === 0x377f0683 ? b.readUInt32BE(at) : b.readUInt32LE(at));
  const sum = (bytes: Buffer, from: readonly [number, number]): [number, number] => {
    let [s0, s1] = from;
    for (let i = 0; i < bytes.length; i += 8) {
      s0 = (s0 + word(bytes, i) + s1) >>> 0;
      s1 = (s1 + word(bytes, i + 4) + s0) >>> 0;
    }
    return [s0, s1];
  };
  let check = sum(log.subarray(0, 24), [0, 0]);
  if (check[0] !== log.readUInt32BE(24) || check[1] !== log.readUInt32BE(28)) return database;
  const frames: { page: number; count: number; bytes: Buffer }[] = [];
  let kept = 0;
  for (let at = 32; at + 4120 <= log.length; at += 4120) {
    const head = log.subarray(at, at + 24);
    const page = log.subarray(at + 24, at + 4120);
    if (!head.subarray(8, 16).equals(log.subarray(16, 24))) break;
    check = sum(Buffer.concat([head.subarray(0, 8), page]), check);
    if (check[0] !== head.readUInt32BE(16) || check[1] !== head.readUInt32BE(20)) break;
    frames.push({ page: head.readUInt32BE(0), count: head.readUInt32BE(4), bytes: page });
    if (head.readUInt32BE(4) !== 0) kept = frames.length;
  }
  if (kept === 0) return database;
  const applied = frames.slice(0, kept);
  const out = Buffer.alloc(Math.max(database.length, ...applied.map((f) => f.page * 4096)));
  database.copy(out);
  for (const frame of applied) frame.bytes.copy(out, (frame.page - 1) * 4096);
  return out.subarray(0, applied[applied.length - 1]!.count * 4096);
}

function decryptDatabase(encrypted: Buffer, key: Buffer): Buffer {
  const PAGE = 4096;
  const RESERVE = 80;
  const n = PAGE - RESERVE;
  const salt = encrypted.subarray(0, 16);
  const hmacKey = pbkdf2Sync(key, Buffer.from(salt.map((b) => b ^ 0x3a)), 2, 32, 'sha512');
  const plain = Buffer.alloc(encrypted.length);
  for (let page = 0; page * PAGE < encrypted.length; page++) {
    const at = page * PAGE;
    const offset = page === 0 ? 24 : 0;
    const body = encrypted.subarray(at + offset, at + n);
    const iv = encrypted.subarray(at + n, at + n + 16);
    const mac = encrypted.subarray(at + n + 16, at + PAGE);
    const expected = createHmac('sha512', hmacKey).update(body).update(iv).update(u32le(page + 1)).digest();
    if (!expected.equals(mac)) throw new Error(`page ${String(page + 1)}: HMAC does not match`);

    let out: Buffer;
    const fragment = body.length % 16;
    if (fragment === 0) {
      out = cbcDecrypt(key, iv, body);
    } else {
      const whole = Math.floor(body.length / 16) - 1;
      const head = cbcDecrypt(key, iv, body.subarray(0, whole * 16));
      const stolen = blockDecrypt(key, body.subarray(whole * 16, whole * 16 + 16));
      const tail = body.subarray(whole * 16 + 16);
      const last = Buffer.from(tail.map((b, i) => b ^ stolen[i]!));
      const previous = whole === 0 ? iv : body.subarray(whole * 16 - 16, whole * 16);
      const penultimate = blockDecrypt(key, Buffer.concat([tail, stolen.subarray(fragment)]));
      out = Buffer.concat([head, Buffer.from(penultimate.map((b, i) => b ^ previous[i]!)), last]);
    }
    if (page === 0) {
      Buffer.from('SQLite format 3\0', 'latin1').copy(plain, 0);
      Buffer.from('1000020250402020', 'hex').copy(plain, 16);
    }
    out.copy(plain, at + offset);
  }
  return plain;
}

function openRecord(envelope: Uint8Array, key: Buffer, vaultId: Uint8Array, docId: Uint8Array): Buffer {
  const env = Buffer.from(envelope);
  if (env.subarray(0, 4).toString('latin1') !== LABELS.recordMagic) throw new Error('not a sealed record');
  const aad = Buffer.concat([env.subarray(0, 4), env.subarray(4, 5), env.subarray(5, 9), vaultId, docId]);
  const padded = xopen(key, env.subarray(9, 33), env.subarray(33), aad);
  return padded.subarray(4, 4 + padded.readUInt32LE(0));
}

const LINE_ENDS = new Set(['paragraph', 'heading', 'blockquote', 'codeBlock', 'listItem', 'bulletList', 'orderedList', 'horizontalRule']);

interface Body {
  text: string;
  files: string[];
  fields: Record<string, unknown>;
}

function readBody(update: Buffer): Body {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, update);
  const top = doc.getXmlFragment('body').toArray();
  if (top.some((node) => !(node instanceof Y.XmlElement) && !(node instanceof Y.XmlText))) {
    const early = new Y.Doc();
    Y.applyUpdate(early, update);
    return { text: early.getText('body').toString(), files: [], fields: {} };
  }
  const out: string[] = [];
  const files: string[] = [];
  const walk = (node: unknown): void => {
    if (node instanceof Y.XmlText) {
      for (const part of node.toDelta() as { insert?: unknown }[]) if (typeof part.insert === 'string') out.push(part.insert);
      return;
    }
    if (!(node instanceof Y.XmlElement)) return;
    const blobId = node.getAttribute('blobId');
    if (typeof blobId === 'string') files.push(blobId);
    for (const child of node.toArray()) walk(child);
    if (LINE_ENDS.has(node.nodeName)) out.push('\n');
  };
  for (const node of top) walk(node);
  return { text: out.join('').trim(), files, fields: doc.getMap('fields').toJSON() as Record<string, unknown> };
}

interface Recovered {
  slot: number;
  entries: {
    docId: string;
    title: string;
    body: Buffer;
    text: string;
    fields: Record<string, unknown>;
    created: number;
    versions: { takenAt: number; title: string; text: string }[];
    tags: string[];
    notebook: string | null;
  }[];
  notebooks: { docId: string; name: string; parent: string | null; position: number | null }[];
  files: { blobId: string; mediaType: string; name: string | null; details: unknown; bytes: Buffer; entries: string[] }[];
  fields: { fieldId: string; name: unknown; type: unknown }[];
  pins: unknown;
}

async function readWithTheCard(
  file: Buffer,
  way: string | WayIn,
  scratch: string,
  withLog = true,
): Promise<Recovered | null> {
  const opened = openContainer(file, await factorSets(file, typeof way === 'string' ? { password: way } : way));
  if (opened === null) return null;

  expect(opened.database.subarray(0, 16).equals(opened.dbSalt)).toBe(true);
  const database = withLog ? applyLog(opened.database, decryptLog(opened.log, opened.kRegion)) : opened.database;
  const plainPath = join(scratch, `plain-${String(opened.slot)}.db`);
  writeFileSync(plainPath, decryptDatabase(database, opened.kDb));
  const db = new DatabaseSync(plainPath, { readOnly: true });
  const hex = (b: Uint8Array | null): string | null => (b === null ? null : Buffer.from(b).toString('hex'));
  const rows = <T>(sql: string): T[] => db.prepare(sql).all() as T[];

  try {
    const vaultId = (db.prepare(LABELS.vaultIdQuery).get() as { value: Uint8Array }).value;

    const notebooks = rows<{ doc_id: Uint8Array; title_enc: Uint8Array; parent_id: Uint8Array | null; position_enc: Uint8Array | null }>(
      'SELECT doc_id, title_enc, parent_id, position_enc FROM notebooks WHERE deleted_at IS NULL',
    ).map((n) => ({
      docId: hex(n.doc_id)!,
      name: openRecord(n.title_enc, opened.kRecord, vaultId, n.doc_id).toString('utf8'),
      parent: hex(n.parent_id),
      position: n.position_enc === null ? null : Number(openRecord(n.position_enc, opened.kRecord, vaultId, n.doc_id).toString('utf8')),
    }));

    const entries = rows<{ doc_id: Uint8Array; title_enc: Uint8Array; body_state_enc: Uint8Array; notebook_id: Uint8Array | null; created_at: number }>(
      'SELECT doc_id, title_enc, body_state_enc, notebook_id, created_at FROM entries WHERE deleted_at IS NULL',
    ).map((e) => {
      const body = openRecord(e.body_state_enc, opened.kRecord, vaultId, e.doc_id);
      const read = readBody(body);
      return {
        docId: hex(e.doc_id)!,
        title: openRecord(e.title_enc, opened.kRecord, vaultId, e.doc_id).toString('utf8'),
        body,
        text: read.text,
        fields: read.fields,
        created: e.created_at,
        versions: rows<{ taken_at: number; title_enc: Uint8Array; body_state_enc: Uint8Array }>(
          `SELECT taken_at, title_enc, body_state_enc FROM entry_versions WHERE hex(doc_id) = '${hex(e.doc_id)!.toUpperCase()}' ORDER BY taken_at`,
        ).map((v) => ({
          takenAt: v.taken_at,
          title: openRecord(v.title_enc, opened.kRecord, vaultId, e.doc_id).toString('utf8'),
          text: readBody(openRecord(v.body_state_enc, opened.kRecord, vaultId, e.doc_id)).text,
        })),
        tags: rows<{ tag_enc: Uint8Array }>(
          `SELECT tag_enc FROM entry_tags WHERE hex(doc_id) = '${hex(e.doc_id)!.toUpperCase()}'`,
        ).map((t) => openRecord(t.tag_enc, opened.kRecord, vaultId, e.doc_id).toString('utf8')),
        notebook: hex(e.notebook_id),
      };
    });

    const fields = rows<{ field_id: Uint8Array; definition_enc: Uint8Array }>(
      'SELECT field_id, definition_enc FROM fields WHERE deleted_at IS NULL',
    ).map((f) => {
      const definition = JSON.parse(openRecord(f.definition_enc, opened.kRecord, vaultId, f.field_id).toString('utf8')) as Record<string, unknown>;
      return { fieldId: hex(f.field_id)!, name: definition['name'], type: definition['type'] };
    });

    const pins = rows<{ list_id: Uint8Array; list_enc: Uint8Array }>('SELECT list_id, list_enc FROM pins').map(
      (row) => JSON.parse(openRecord(row.list_enc, opened.kRecord, vaultId, row.list_id).toString('utf8')) as unknown,
    )[0];

    const files = rows<{
      blob_id: Uint8Array;
      wrapped_key: Uint8Array;
      media_type_enc: Uint8Array;
      name_enc: Uint8Array | null;
      details_enc: Uint8Array | null;
      byte_length: number;
      chunk_count: number;
    }>('SELECT blob_id, wrapped_key, media_type_enc, name_enc, details_enc, byte_length, chunk_count FROM blobs').map((b) => {
      const id = Buffer.from(b.blob_id);
      const kFile = openRecord(b.wrapped_key, opened.kBlob, vaultId, id);
      const mediaType = openRecord(b.media_type_enc, opened.kBlob, vaultId, id).toString('utf8');
      const name = b.name_enc === null ? null : openRecord(b.name_enc, opened.kBlob, vaultId, id).toString('utf8');
      const details = b.details_enc === null ? null : (JSON.parse(openRecord(b.details_enc, opened.kBlob, vaultId, id).toString('utf8')) as unknown);
      const chunks = rows<{ idx: number; data: Uint8Array }>(
        `SELECT idx, data FROM blob_chunks WHERE hex(blob_id) = '${id.toString('hex').toUpperCase()}' ORDER BY idx`,
      );
      expect(chunks.length).toBe(b.chunk_count);
      const parts = chunks.map(({ idx, data }) => {
        const sealed = Buffer.from(data);
        const aad = Buffer.concat([
          Buffer.from(LABELS.chunkMagic),
          id,
          u32le(idx),
          u32le(b.chunk_count),
          Buffer.from([idx === b.chunk_count - 1 ? 1 : 0]),
        ]);
        return xopen(kFile, sealed.subarray(0, 24), sealed.subarray(24), aad);
      });
      const bytes = Buffer.concat(parts);
      expect(bytes.length).toBe(b.byte_length);
      const owners = rows<{ doc_id: Uint8Array }>(
        `SELECT doc_id FROM entry_blobs WHERE hex(blob_id) = '${id.toString('hex').toUpperCase()}'`,
      ).map((o) => hex(o.doc_id)!);
      return { blobId: id.toString('hex'), mediaType, name, details, bytes, entries: owners };
    });

    return { slot: opened.slot, entries, notebooks, files, fields, pins };
  } finally {
    db.close();
  }
}

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const PASSWORD = 'the-journal-a-reader-was-given';
const OTHER_PASSWORD = 'a-password-this-reader-never-sees';
const KEYED_PASSWORD = 'a-journal-behind-a-security-key';
const KEY_PIN = '135790';
const PHOTO = readFileSync(join(here, '..', '..', '..', 'fixtures', 'attachments', 'yellow-coupe.png'));
const SMALL = Buffer.from(randomBytes(70_000));
const TINY = Buffer.from([0x2a]);

let scratch = '';
let containerPath = '';
let made: {
  entryA: string;
  entryB: string;
  entryEarly: string;
  outer: string;
  inner: string;
  passes: string;
  field: string;
  photo: string;
  small: string;
  tiny: string;
} | null = null;
let keyed: { entry: string; words: string; ask: AskKey; askSecond: AskKey } | null = null;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
  const root = join(here, '..', 'build', 'test-scratch');
  mkdirSync(root, { recursive: true });
  scratch = mkdtempSync(join(root, 'recovery-walkthrough-'));
  containerPath = join(scratch, 'container');
  writeFileSync(containerPath, createContainer(randomBytes, { regionBytes: 24 * 1024 * 1024 }).bytes);
  const argon2id = await loadArgon2id();
  await createVault({ path: containerPath, slot: 2, password: utf8(PASSWORD), argon2id, randomBytes });
  await createVault({ path: containerPath, slot: 0, password: utf8(OTHER_PASSWORD), argon2id, randomBytes });

  let virtualKeys: Awaited<ReturnType<typeof import('@wrenmi/container/testing').loadVirtualKeys>> | null = null;
  let keyPath = '';
  let secondKeyPath = '';
  let plugged = '';
  if (keyBuilt) {
    const { loadVirtualKeys } = await import('@wrenmi/container/testing');
    virtualKeys = loadVirtualKeys();
    keyPath = virtualKeys.create('walkthrough', { pin: KEY_PIN, alwaysUv: true });
    secondKeyPath = virtualKeys.create('walkthrough-second', { pin: KEY_PIN, alwaysUv: true });
    plugged = keyPath;
    await createVault({ path: containerPath, slot: 1, password: utf8(KEYED_PASSWORD), argon2id, randomBytes });
  }
  const swappable = (fido2: KeyService['fido2']): KeyService => ({
    fido2,
    presentAll: () => keyService(fido2, plugged).presentAll(),
    present: () => keyService(fido2, plugged).present(),
    several: async () => false,
  });
  const sessions = new VaultSessionManager(argon2id, virtualKeys === null ? {} : { keys: swappable(virtualKeys.fido2) });
  const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');

  let handle = await sessions.unlock(containerPath, utf8(PASSWORD));
  const entries = sessions.require(handle);
  const blobs = sessions.requireBlobs(handle);
  const notebooks = sessions.requireNotebooks(handle);
  const outer = notebooks.create({ title: 'Travel', parentId: null });
  const inner = notebooks.create({ title: 'Lakes — 2024', parentId: outer });
  const passes = notebooks.create({ title: 'Passes', parentId: outer });
  notebooks.place(passes, outer, [passes, inner]);
  const entryA = entries.create({
    title: 'Walchensee, a draft',
    bodyState: encodeState(documentWithText('Stopped by the lake.')),
    tags: ['cars', 'mountains'],
    notebookId: inner,
  });
  entries.update(
    entryA,
    { title: 'Walchensee', bodyState: encodeState(documentWithText('Stopped above the lake on the way up.\nThe road was empty.')) },
    { keepVersion: 'session' },
  );
  const entryB = entries.create({
    title: 'Receipts',
    bodyState: encodeState(documentWithText('Kept for the tax return.')),
    tags: ['paperwork'],
    notebookId: outer,
  });
  const field = sessions.requireFields(handle).create({ name: 'Kilometres', type: 'number', options: [], scope: { kind: 'all' } });
  entries.update(entryB, { bodyState: withFieldValues(entries.get(entryB)!.bodyState, { [hex(field)]: 412 })! });
  sessions.requirePins(handle).pin(entryB);
  const early = new Y.Doc();
  early.getText('body').insert(0, 'Written by an early build.');
  const entryEarly = entries.create({ title: 'An early entry', bodyState: Y.encodeStateAsUpdate(early), tags: [] });
  const photo = blobs.put(PHOTO, 'image/png', 'as-supplied', 'yellow coupe.png');
  blobs.setDetails(photo.blobId, { description: 'Parked above the lake.', tags: ['cars'] });
  const small = blobs.put(SMALL, 'application/octet-stream', 'as-supplied');
  const tiny = blobs.put(TINY, 'text/plain', 'as-supplied');
  blobs.link(entryA, photo.blobId);
  blobs.link(entryB, small.blobId);
  blobs.link(entryB, tiny.blobId);
  await sessions.lock();

  handle = await sessions.unlock(containerPath, utf8(OTHER_PASSWORD));
  const other = sessions.require(handle);
  other.create({ title: 'Not for this reader', bodyState: encodeState(documentWithText('private')), tags: ['elsewhere'] });
  sessions.requireBlobs(handle).put(Buffer.from('another journal’s file'), 'text/plain', 'as-supplied');
  await sessions.lock();

  if (virtualKeys !== null) {
    const keys = virtualKeys;
    handle = await sessions.unlock(containerPath, utf8(KEYED_PASSWORD));
    const entry = sessions.require(handle).create({ title: 'Behind the key', bodyState: encodeState(documentWithText('Opened with a key.')), tags: [] });
    await sessions.addKey(handle, utf8(KEYED_PASSWORD), KEY_PIN);
    expect(await sessions.verifyPassword(handle, utf8(KEYED_PASSWORD), KEY_PIN, true)).toBe(true);
    plugged = secondKeyPath;
    expect(await sessions.addKey(handle, utf8(KEYED_PASSWORD), KEY_PIN)).toHaveLength(2);
    plugged = keyPath;
    const words = await sessions.makeRecoveryWords(handle, utf8(KEYED_PASSWORD), KEY_PIN);
    await sessions.lock();
    const askOn =
      (path: string): AskKey =>
      async (rpId, credentialId, salt, withPin) => {
        try {
          return Buffer.from(await keys.fido2.hmacSecret({ path, rpId, credentialId, salt, pin: withPin ? KEY_PIN : null }));
        } catch {
          return null;
        }
      };
    keyed = { entry: hex(entry), words, ask: askOn(keyPath), askSecond: askOn(secondKeyPath) };
  }

  made = {
    entryA: hex(entryA),
    entryB: hex(entryB),
    entryEarly: hex(entryEarly),
    outer: hex(outer),
    inner: hex(inner),
    passes: hex(passes),
    field: hex(field),
    photo: hex(photo.blobId),
    small: hex(small.blobId),
    tiny: hex(tiny.blobId),
  };
}, 600_000);

afterAll(() => {
  if (scratch !== '') rmSync(scratch, { recursive: true, force: true });
});

const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

describe('the reader uses only what the card says', () => {
  it('finds every label and every layout it relies on in the card, word for word', () => {
    const card = theCardText();
    for (const label of Object.values(LABELS)) {
      expect(card, `the card does not say ${label}`).toContain(label);
    }
    for (const phrase of PHRASES) {
      expect(card, `the card does not say: ${phrase}`).toContain(phrase);
    }
  });
});

describe.skipIf(!addonBuilt)('following the format documentation, and nothing else', () => {
  it('recovers the entries, their tags and the notebooks they sit in', async () => {
    const got = (await readWithTheCard(readFileSync(containerPath), PASSWORD, scratch))!;
    expect(got, 'the card did not open the journal with its own password').not.toBeNull();
    expect(got.slot).toBe(2);

    const byName = new Map(got.notebooks.map((n) => [n.name, n]));
    expect(byName.get('Travel')?.parent).toBeNull();
    expect(byName.get('Lakes — 2024')?.parent).toBe(made!.outer);

    const a = got.entries.find((e) => e.docId === made!.entryA)!;
    expect(a.title).toBe('Walchensee');
    expect(a.tags.sort()).toEqual(['cars', 'mountains']);
    expect(a.notebook).toBe(made!.inner);
    expect(a.body.includes(Buffer.from('Stopped above the lake on the way up.'))).toBe(true);

    const b = got.entries.find((e) => e.docId === made!.entryB)!;
    expect(b.title).toBe('Receipts');
    expect(b.tags).toEqual(['paperwork']);
    expect(b.notebook).toBe(made!.outer);
  }, 300_000);

  it('reads the text of a body, an early one too, and what the entry was before it was changed', async () => {
    const got = (await readWithTheCard(readFileSync(containerPath), PASSWORD, scratch))!;
    const a = got.entries.find((e) => e.docId === made!.entryA)!;
    expect(a.text).toBe('Stopped above the lake on the way up.\nThe road was empty.');
    expect(a.versions).toHaveLength(1);
    expect(a.versions[0]!.title).toBe('Walchensee, a draft');
    expect(a.versions[0]!.text).toBe('Stopped by the lake.');
    expect(a.versions[0]!.takenAt).toBeGreaterThanOrEqual(a.created);
    expect(Math.abs(Date.now() - a.created)).toBeLessThan(3_600_000);
    expect(got.entries.find((e) => e.docId === made!.entryEarly)?.text).toBe('Written by an early build.');
    expect(got.entries.find((e) => e.docId === made!.entryB)?.versions).toEqual([]);
  }, 300_000);

  it('recovers a custom field and its value, the order of notebooks, and what is pinned', async () => {
    const got = (await readWithTheCard(readFileSync(containerPath), PASSWORD, scratch))!;
    expect(got.fields).toEqual([{ fieldId: made!.field, name: 'Kilometres', type: 'number' }]);
    expect(got.entries.find((e) => e.docId === made!.entryB)?.fields).toEqual({ [made!.field]: 412 });
    expect(got.entries.find((e) => e.docId === made!.entryA)?.fields).toEqual({});

    const place = (id: string) => got.notebooks.find((n) => n.docId === id)?.position;
    expect(place(made!.passes)).toBe(0);
    expect(place(made!.inner)).toBe(1);

    expect(JSON.stringify(got.pins)).toContain(made!.entryB);
    expect(JSON.stringify(got.pins)).not.toContain(made!.entryA);
  }, 300_000);

  it('shows in an entry’s record that its text and its field were written separately', async () => {
    const got = (await readWithTheCard(readFileSync(containerPath), PASSWORD, scratch))!;
    const writers = (id: string): number => {
      const doc = new Y.Doc();
      Y.applyUpdate(doc, got.entries.find((e) => e.docId === id)!.body);
      return doc.store.clients.size;
    };
    expect(writers(made!.entryA)).toBe(1);
    expect(writers(made!.entryB)).toBe(2);
  }, 300_000);

  it('recovers every attached file byte for byte, with its type, its name and its entry', async () => {
    const got = (await readWithTheCard(readFileSync(containerPath), PASSWORD, scratch))!;
    const file = (id: string) => got.files.find((f) => f.blobId === id)!;

    expect(sha(file(made!.photo).bytes)).toBe(sha(PHOTO));
    expect(file(made!.photo).mediaType).toBe('image/png');
    expect(file(made!.photo).name).toBe('yellow coupe.png');
    expect(file(made!.photo).details).toMatchObject({ description: 'Parked above the lake.', tags: ['cars'] });
    expect(file(made!.small).name).toBeNull();
    expect(file(made!.photo).entries).toEqual([made!.entryA]);

    expect(sha(file(made!.small).bytes)).toBe(sha(SMALL));
    expect(file(made!.small).mediaType).toBe('application/octet-stream');

    expect(file(made!.tiny).bytes.equals(TINY)).toBe(true);
    expect(file(made!.tiny).entries).toEqual([made!.entryB]);

    expect(got.files).toHaveLength(3);
  }, 300_000);

  it('recovers everything from the second copy when the first was destroyed by a power cut', async () => {
    const file = Buffer.from(readFileSync(containerPath));
    const R = Math.floor((file.length - 65536) / 3 / 4096) * 4096;
    randomFillSync(file.subarray(65536 + 2 * R, 65536 + 2 * R + 4096));
    const got = (await readWithTheCard(file, PASSWORD, scratch))!;
    expect(got, 'the card did not open the journal from its second copy').not.toBeNull();
    expect(got.slot).toBe(2);
    expect(got.entries.find((e) => e.docId === made!.entryA)?.title).toBe('Walchensee');
    expect(sha(got.files.find((f) => f.blobId === made!.photo)!.bytes)).toBe(sha(PHOTO));
  }, 300_000);

  it('gives this reader nothing of the other journal, and the wrong password nothing at all', async () => {
    const got = (await readWithTheCard(readFileSync(containerPath), PASSWORD, scratch))!;
    expect(got.entries.map((e) => e.title)).not.toContain('Not for this reader');
    expect(got.entries.flatMap((e) => e.tags)).not.toContain('elsewhere');
    expect(await readWithTheCard(readFileSync(containerPath), 'not-a-password-here', scratch)).toBeNull();
  }, 300_000);
});

describe.skipIf(!keyBuilt)('every way in, from the card alone', () => {

  it('opens a journal behind a key with its password and the key, with the key\'s PIN', async () => {
    const got = await readWithTheCard(readFileSync(containerPath), { password: KEYED_PASSWORD, key: keyed!.ask }, scratch);
    expect(got, 'the card did not open the journal with its password and key').not.toBeNull();
    expect(got!.slot).toBe(1);
    expect(got!.entries.find((e) => e.docId === keyed!.entry)?.title).toBe('Behind the key');
  }, 300_000);

  it('does not open that journal with its password alone, nor with the key asked without its PIN', async () => {
    const file = readFileSync(containerPath);
    expect(await readWithTheCard(file, KEYED_PASSWORD, scratch)).toBeNull();
    const noPin: AskKey = (rpId, id, salt) => keyed!.ask(rpId, id, salt, false);
    expect(await readWithTheCard(file, { password: KEYED_PASSWORD, key: noPin }, scratch)).toBeNull();
  }, 300_000);

  it('opens it with either of its two keys, each plugged in alone, through its own key record', async () => {
    const file = readFileSync(containerPath);
    const answered = async (ask: AskKey): Promise<{ slot: number | undefined; credentials: string[] }> => {
      const credentials: string[] = [];
      const watched: AskKey = async (rpId, id, salt, withPin) => {
        const secret = await ask(rpId, id, salt, withPin);
        if (secret !== null) credentials.push(id.toString('hex'));
        return secret;
      };
      const got = await readWithTheCard(file, { password: KEYED_PASSWORD, key: watched }, scratch);
      expect(got?.entries.find((e) => e.docId === keyed!.entry)?.title).toBe('Behind the key');
      return { slot: got?.slot, credentials };
    };
    const first = await answered(keyed!.ask);
    const second = await answered(keyed!.askSecond);
    expect(first.slot).toBe(1);
    expect(second.slot).toBe(1);
    expect(first.credentials).toHaveLength(1);
    expect(second.credentials).toHaveLength(1);
    expect(second.credentials[0]).not.toBe(first.credentials[0]);
  }, 300_000);

  it('opens it with its recovery words alone, as BIP39 entropy', async () => {
    const got = await readWithTheCard(readFileSync(containerPath), { words: keyed!.words.toUpperCase() }, scratch);
    expect(got, 'the card did not open the journal with its recovery words').not.toBeNull();
    expect(got!.slot).toBe(1);
    expect(got!.entries.find((e) => e.docId === keyed!.entry)?.title).toBe('Behind the key');
  }, 300_000);

  it('still opens the journal without a key from its password alone', async () => {
    expect((await readWithTheCard(readFileSync(containerPath), PASSWORD, scratch))?.slot).toBe(2);
  }, 300_000);
});

describe.skipIf(!addonBuilt)('a backup made with the journal open', () => {
  it('holds an entry written just before it, read from the copy with the card alone', async () => {
    const { loadArgon2id } = await import('@wrenmi/container');
    const sessions = new VaultSessionManager(await loadArgon2id());
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    const notebookId = sessions.requireNotebooks(handle).create({ title: 'Last thing', parentId: null });
    const entry = sessions.require(handle).create({
      title: 'Written just before the backup',
      bodyState: encodeState(documentWithText('Still open when it was copied.')),
      tags: [],
      notebookId,
    });
    sessions.holdForBackup(handle);
    const copy = Buffer.from(readFileSync(containerPath));
    sessions.releaseBackup(handle, true);
    await sessions.lock();

    const got = await readWithTheCard(copy, PASSWORD, scratch);
    expect(got, 'the card did not open a copy made with the journal open').not.toBeNull();
    expect(got!.entries.find((e) => e.docId === Buffer.from(entry).toString('hex'))?.title).toBe('Written just before the backup');
  }, 300_000);
});

describe.skipIf(!addonBuilt)('a copy taken before the application could close the journal', () => {
  it('holds what was committed but still only in the write-ahead log, read with the card alone', async () => {
    const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
    const argon2id = await loadArgon2id();
    const path = join(scratch, 'unclosed');
    writeFileSync(path, createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 }).bytes);
    await createVault({ path, slot: 1, password: utf8(PASSWORD), argon2id, randomBytes });
    const sessions = new VaultSessionManager(argon2id);
    const hex = (id: Uint8Array): string => Buffer.from(id).toString('hex');

    let handle = await sessions.unlock(path, utf8(PASSWORD));
    const closed = hex(sessions.require(handle).create({ title: 'Closed cleanly', bodyState: encodeState(documentWithText('Before the lock.')), tags: [] }));
    await sessions.lock();

    handle = await sessions.unlock(path, utf8(PASSWORD));
    const notebookId = sessions.requireNotebooks(handle).create({ title: 'Started that night', parentId: null });
    const open = hex(
      sessions.require(handle).create({
        title: 'Never closed',
        bodyState: encodeState(documentWithText('The power went before the lock.')),
        tags: ['unsaved'],
        notebookId,
      }),
    );
    const notebook = hex(notebookId);
    const copy = Buffer.from(readFileSync(path));
    await sessions.lock();

    const pagesOnly = (await readWithTheCard(copy, PASSWORD, scratch, false))!;
    expect(pagesOnly.entries.find((e) => e.docId === closed)?.title).toBe('Closed cleanly');
    expect(pagesOnly.entries.find((e) => e.docId === open), 'the entry reached the database pages, so the log was not tested').toBeUndefined();

    const got = (await readWithTheCard(copy, PASSWORD, scratch))!;
    expect(got.entries.find((e) => e.docId === closed)?.title).toBe('Closed cleanly');
    const recovered = got.entries.find((e) => e.docId === open);
    expect(recovered?.title).toBe('Never closed');
    expect(recovered?.tags).toEqual(['unsaved']);
    expect(recovered?.notebook).toBe(notebook);
    expect(got.notebooks.find((n) => n.docId === notebook)?.name).toBe('Started that night');
  }, 300_000);
});

// The pages on the database's freelist, from its trunk pages.
function freePages(plain: Buffer): number[] {
  const out: number[] = [];
  for (let trunk = plain.readUInt32BE(32); trunk !== 0; ) {
    const at = (trunk - 1) * 4096;
    const leaves = plain.readUInt32BE(at + 4);
    for (let i = 0; i < leaves; i++) out.push(plain.readUInt32BE(at + 8 + 4 * i));
    trunk = plain.readUInt32BE(at);
  }
  return out;
}

// How many pages of the database area, from one page on, carry the HMAC of a page of this database.
function pagesThatOpen(area: Buffer, key: Buffer, from: number): number {
  const hmacKey = pbkdf2Sync(key, Buffer.from(area.subarray(0, 16).map((b) => b ^ 0x3a)), 2, 32, 'sha512');
  let opened = 0;
  for (let page = from; (page + 1) * 4096 <= area.length; page++) {
    const at = page * 4096;
    const mac = createHmac('sha512', hmacKey).update(area.subarray(at, at + 4032)).update(u32le(page + 1)).digest();
    if (mac.equals(area.subarray(at + 4032, at + 4096))) opened++;
  }
  return opened;
}

describe.skipIf(!addonBuilt)('what a reader with the password finds of what was deleted for good', () => {
  it('finds no id and no word of it in the database, zeros in the pages it freed, and no page past the end', async () => {
    const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
    const argon2id = await loadArgon2id();
    const path = join(scratch, 'deleted');
    writeFileSync(path, createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 }).bytes);
    await createVault({ path, slot: 1, password: utf8(PASSWORD), argon2id, randomBytes });
    const sessions = new VaultSessionManager(argon2id);
    const text = (words: string): Uint8Array => encodeState(documentWithText(words));

    const byHand = async (): Promise<{ holds: (needle: Uint8Array | string) => boolean; freed: boolean[]; pastTheEnd: number }> => {
      const file = readFileSync(path);
      const opened = openContainer(file, await factorSets(file, { password: PASSWORD }));
      expect(opened).not.toBeNull();
      const plain = decryptDatabase(opened!.database, opened!.kDb);
      const R = Math.floor(Math.floor((file.length - 65536) / 3) / 4096) * 4096;
      const D = Math.floor(Math.floor(((R - 4096) * 70) / 100) / 4096) * 4096;
      const start = 65536 + opened!.slot * R + 4096;
      const lower = plain.toString('latin1').toLowerCase();
      return {
        holds: (needle) => (typeof needle === 'string' ? lower.includes(needle) : plain.includes(needle)),
        freed: freePages(plain).map((page) => plain.subarray((page - 1) * 4096, (page - 1) * 4096 + 4016).every((b) => b === 0)),
        pastTheEnd: pagesThatOpen(file.subarray(start, start + D), opened!.kDb, plain.length / 4096),
      };
    };

    let handle = await sessions.unlock(path, utf8(PASSWORD));
    let entries = sessions.require(handle);
    let blobs = sessions.requireBlobs(handle);
    const book = sessions.requireNotebooks(handle).create({ title: 'A notebook', parentId: null });
    for (let i = 0; i < 20; i++) {
      entries.create({ title: `Keptcanary ${String(i)}`, bodyState: text('ordinary words '.repeat(40)), tags: [] });
    }
    const holder = entries.create({ title: 'Holds a file', bodyState: text('x'), tags: [] });
    blobs.link(holder, blobs.put(randomBytes(1_200_000), 'application/octet-stream').blobId);
    const short = entries.create({ title: 'Zebracanary', bodyState: text('Quaggacanary and a few words'), tags: ['okapi'], notebookId: book });
    const long = entries.create({ title: 'Long', bodyState: text(`${'some words '.repeat(4000)} Tundracanary`), tags: [], notebookId: book });
    await sessions.lock();

    const written = await byHand();
    for (const needle of [short, long, book, 'zebracanary', 'quaggacanary', 'tundracanary', 'keptcanary']) {
      expect(written.holds(needle)).toBe(true);
    }

    // A tidy makes the database shorter; the long entry's last pages were past its new end.
    handle = await sessions.unlock(path, utf8(PASSWORD));
    entries = sessions.require(handle);
    destroyEntry({ entries, blobs: sessions.requireBlobs(handle) }, holder);
    const tidied = sessions.compact(handle);
    await sessions.lock();
    expect(tidied.reclaimedBytes).toBeGreaterThan(1_000_000);
    expect((await byHand()).pastTheEnd).toBe(0);

    handle = await sessions.unlock(path, utf8(PASSWORD));
    entries = sessions.require(handle);
    blobs = sessions.requireBlobs(handle);
    for (const docId of [short, long]) {
      entries.softDelete(docId);
      destroyEntry({ entries, blobs }, docId);
    }
    const books = sessions.requireNotebooks(handle);
    books.remove(book);
    expect(books.purge(book)).toEqual([]);
    await sessions.lock();

    const after = await byHand();
    for (const needle of [short, long, book, 'zebracanary', 'quaggacanary', 'tundracanary']) {
      expect(after.holds(needle)).toBe(false);
    }
    expect(after.holds('keptcanary')).toBe(true);
    expect(after.freed.length).toBeGreaterThan(0);
    expect(after.freed.every(Boolean)).toBe(true);
    expect(after.pastTheEnd).toBe(0);
  }, 300_000);
});

describe.skipIf(!addonBuilt)('what page 1 shows a reader with the password', () => {
  it('does not count the sessions that wrote to the journal', async () => {
    const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');
    const argon2id = await loadArgon2id();
    const path = join(scratch, 'sessions');
    writeFileSync(path, createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 }).bytes);
    await createVault({ path, slot: 1, password: utf8(PASSWORD), argon2id, randomBytes });
    const sessions = new VaultSessionManager(argon2id);
    const pageOne = async (): Promise<{ counter: number; validFor: number; pages: number }> => {
      const file = readFileSync(path);
      const opened = openContainer(file, await factorSets(file, { password: PASSWORD }));
      expect(opened).not.toBeNull();
      const page = decryptDatabase(opened!.database.subarray(0, 4096), opened!.kDb);
      return { counter: page.readUInt32BE(24), validFor: page.readUInt32BE(92), pages: page.readUInt32BE(28) };
    };

    const seen: Awaited<ReturnType<typeof pageOne>>[] = [];
    for (let session = 0; session < 4; session++) {
      const handle = await sessions.unlock(path, utf8(PASSWORD));
      sessions.require(handle).create({
        title: `Session ${String(session)}`,
        bodyState: encodeState(documentWithText(Buffer.from(randomBytes(30_000)).toString('base64'))),
        tags: [],
      });
      await sessions.lock();
      seen.push(await pageOne());
    }

    for (let i = 1; i < seen.length; i++) expect(seen[i]!.pages).toBeGreaterThan(seen[i - 1]!.pages);
    expect(seen.map((page) => page.counter)).toEqual(seen.map(() => 1));
    expect(seen.map((page) => page.validFor)).toEqual(seen.map(() => 1));
  }, 300_000);
});
