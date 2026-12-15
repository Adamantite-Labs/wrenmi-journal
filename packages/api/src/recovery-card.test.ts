import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  BLOB_MAGIC,
  FORMAT_VERSION,
  SLOT_COUNT,
  AUTH_WRAPS_PER_SLOT,
  ARGON2ID_PARAMS,
  KEY_RECORD_BYTES,
  REGION_KEY_BYTES,
} from '@wrenmi/core';

const BLOB_MAGIC_TEXT = String.fromCharCode(...BLOB_MAGIC);
import {
  FILE_HEADER_BYTES,
  FILE_SALT_BYTES,
  SLOT_META_BYTES,
  REGION_ALIGNMENT,
  SLOT_HEADER_NONCE_OFFSET,
  SLOT_HEADER_OFFSET,
  DB_KEY_SALT_BYTES,
  WAL_FILE_HEADER_BYTES,
  WAL_FRAME_BYTES,
  keyRecordOffset,
  subRegionsFor,
} from '@wrenmi/container';

const here = dirname(fileURLToPath(import.meta.url));
const card = readFileSync(
  join(here, '..', '..', 'ui', 'src', 'recovery-card.ts'),
  'utf8',
);

describe('the recovery card matches the format it describes', () => {
  it('names the format version this build actually writes', () => {
    expect(card).toContain(`RECOVERY_FORMAT_VERSION = ${String(FORMAT_VERSION)}`);
    expect(card).toContain(`Container format version \${String(RECOVERY_FORMAT_VERSION)}`);
    expect(card).toContain(`"WJSLOT0${String(FORMAT_VERSION)}"`);
  });

  it('states the geometry constants a reader computes slots from', () => {
    expect(card).toContain(`floor(max(0, file_size - ${String(FILE_HEADER_BYTES)}) / ${String(SLOT_COUNT)})`);
    expect(card).toContain(`multiple of ${String(REGION_ALIGNMENT)}`);
    expect(card).toContain(`${String(FILE_HEADER_BYTES)} + i * R`);
    expect(card).toContain(`0..${String(SLOT_COUNT - 1)}`);
    expect(card).toContain(`always ${String(SLOT_COUNT)} slots`);
    expect(card).toContain(`file's first ${String(FILE_SALT_BYTES)} bytes`);
    expect(card).toContain(`file[0:${String(FILE_SALT_BYTES)}]`);
  });

  it('states the slot layout offsets', () => {
    expect(card).toContain(`${String(SLOT_HEADER_NONCE_OFFSET)}    24   slot header nonce`);
    expect(card).toContain(`${String(SLOT_HEADER_OFFSET)}  ${String(SLOT_META_BYTES - SLOT_HEADER_OFFSET)}   slot header, sealed`);
    expect(card).toContain(`region[${String(SLOT_HEADER_NONCE_OFFSET)}:${String(SLOT_HEADER_OFFSET)}]`);
    expect(card).toContain(`ct=region[${String(SLOT_HEADER_OFFSET)}:${String(SLOT_META_BYTES)}]`);
    expect(card).toContain(`${String(SLOT_META_BYTES)}   ..   the database (7.1), then the write-ahead log (7.4), then the`);
    expect(card).toContain(`${String(AUTH_WRAPS_PER_SLOT)} auth-wrap entries`);
    expect(card).toContain(`42   ${String(DB_KEY_SALT_BYTES)}   SQLCipher salt`);
  });

  it('splits a slot into its three areas as the code does', () => {
    expect(card).toContain('where U = R - 4096, D = floor(U * 70 / 100) and W = floor(U * 22 / 100), each');
    expect(card).toContain('rounded down to a multiple of 4096, and J = U - D - W.');
    const alignDown = (v: number): number => v - (v % 4096);
    for (const R of [4096 * 2, 512 * 1024, 24 * 1024 * 1024, 34_410_496, 4096 * 999_983]) {
      const U = R - 4096;
      const D = alignDown(Math.floor((U * 70) / 100));
      const W = alignDown(Math.floor((U * 22) / 100));
      expect(subRegionsFor(R)).toEqual({ metaBytes: SLOT_META_BYTES, mainBytes: D, walBytes: W, journalBytes: U - D - W });
    }
  });

  it('gives the write-ahead log the frame size and key length the code uses', () => {
    expect(WAL_FILE_HEADER_BYTES).toBe(32);
    expect(WAL_FRAME_BYTES).toBe(4120);
    expect(card).toContain(`frames  from byte ${String(WAL_FILE_HEADER_BYTES)}, ${String(WAL_FRAME_BYTES)} bytes each`);
    expect(card).toContain(`K_region = HKDF-SHA512(MK, info="wrenmi/region/v1"), ${String(REGION_KEY_BYTES)} bytes`);
  });

  it('states the Argon2id parameters, with the real figures', () => {
    const { m, t, p } = ARGON2ID_PARAMS;
    expect(card).toContain(`${String(m / 1024)} MiB, ${String(t)} iterations, ${String(p)} lanes`);
  });

  it('quotes the HKDF labels exactly, since one wrong byte derives a different key', () => {
    for (const label of [
      'wrenmi/kek/v1',
      'wrenmi/auth-wrap/v1',
      'wrenmi/db/v1',
      'wrenmi/record/v1',
      'wrenmi/blob/v1',
      'wrenmi/cred-id/v1',
      'wrenmi/region/v1',
    ]) {
      expect(card).toContain(`"${label}"`);
    }
  });

  it('describes the second encryption layer, which is the half most easily missed', () => {
    expect(card).toContain('second encryption layer');
    expect(card).toContain(`"${BLOB_MAGIC_TEXT}"`);
    expect(card).toContain('K_blob');
    expect(card).toContain('SQLite3MultipleCiphers');
    expect(card).toContain('encryption covers 24..4015');
    expect(card).toContain('ciphertext stealing, CS3');
    expect(card).toContain('"WJR1"');
    expect(card).toContain("SELECT value FROM meta WHERE key='vault_id'");
  });

  it('reads as a specification: no precautions, no journals, no account of hiding', () => {
    const whole = /export const RECOVERY_CARD = `([\s\S]*?)`;/u.exec(card)?.[1] ?? '';
    expect(whole).not.toBe('');
    const text = whole.replaceAll('hmac-secret', 'hmac');
    for (const phrase of [
      /\bkeep (this|it)\b/iu,
      /\baway from\b/iu,
      /\bhide|hidden|conceal|secret|deniab/iu,
      /\bjournals\b/iu,
      /\b(other|another|more than one)\s+(journal|slot)/iu,
      /\b(each|every)\s+journal/iu,
      /\bdefeat|deliberately|designed\b/iu,
      /\bdeclares itself as nothing\b/iu,
    ]) {
      expect(text, String(phrase)).not.toMatch(phrase);
    }
    expect(text).toMatch(/INPUTS\n {2}1\. The container file\.\n {2}2\. One way into the journal in it:/u);
  });

  it('states every way in: the password, the password and a key, the recovery words', () => {
    expect(card).toContain('a. its password; or');
    expect(card).toContain("b. its password and its security key, with the key's PIN where 5.4 says; or");
    expect(card).toContain('c. its recovery words: 24 words.');
    expect(card).toContain('password and key         K_pw || K_tok');
    expect(card).toContain('recovery words           K_recovery');
    expect(card).toContain('4096 * (4 + 4 * i + b); a record is its first 152 bytes.');
    for (const [i, b] of [[0, 0], [1, 2], [2, 3]] as const) expect(keyRecordOffset(i, b)).toBe(4096 * (4 + 4 * i + b));
    expect(KEY_RECORD_BYTES).toBe(152);
    expect(card).toContain('bit 7 set means the key\'s PIN is used');
    expect(card).toContain('base32 of body[1:17], RFC 4648 alphabet, lower case, no padding');
    expect(card).toContain('salt file[0:32]');
    expect(card).toContain('BIP39 English word list');
    expect(card).toContain('their BIP39 entropy, 32 bytes, its checksum checked');
    expect(card).toContain('no PBKDF2 is applied');
  });
});
