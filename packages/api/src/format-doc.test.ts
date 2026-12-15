import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  ARGON2ID_PARAMS,
  AUTH_WRAPS_PER_SLOT,
  BLOB_CHUNK_BYTES,
  BLOB_MAGIC,
  ENVELOPE_MAGIC,
  HKDF_LABELS,
  KEY_RECORD_BYTES,
  MAX_CREDENTIAL_ID_BYTES,
  PADDING_BUCKETS,
  REGION_KEY_BYTES,
  SLOT_COUNT,
  WRAP_ENTRY_BYTES,
} from '@wrenmi/core';
import {
  FILE_HEADER_BYTES,
  FILE_SALT_BYTES,
  KEY_CANDIDATES,
  KEY_RECORD_BLOCKS,
  MAX_TAIL_BYTES,
  QUANTUM_BYTES,
  REGION_ALIGNMENT,
  SLOT_HEADER_MAGIC,
  SLOT_HEADER_NONCE_OFFSET,
  SLOT_HEADER_PLAINTEXT_BYTES,
  SLOT_HEADER_VERSION,
  SLOT_META_BYTES,
  encodeSlotHeader,
  keyRecordOffset,
  metadataMirrorOffset,
  subRegionsFor,
  walCheckpointPages,
} from '@wrenmi/container';

const here = dirname(fileURLToPath(import.meta.url));
const doc = readFileSync(join(here, '..', '..', '..', 'docs', 'container-format.md'), 'utf8');
const text = (bytes: Uint8Array): string => String.fromCharCode(...bytes);

describe('the published container format matches the code', () => {
  it('states the geometry constants', () => {
    expect(doc).toContain(`| \`SLOT_COUNT\` | ${String(SLOT_COUNT)} |`);
    expect(doc).toContain(`| \`FILE_HEADER_BYTES\` | ${String(FILE_HEADER_BYTES)} |`);
    expect(doc).toContain(`| \`FILE_SALT_BYTES\` | ${String(FILE_SALT_BYTES)} |`);
    expect(doc).toContain(`| \`SLOT_META_BYTES\` | ${String(SLOT_META_BYTES)} |`);
    expect(doc).toContain(`| \`REGION_ALIGNMENT\` | ${String(REGION_ALIGNMENT)} |`);
    expect(doc).toContain(`| \`QUANTUM_BYTES\` | ${String(QUANTUM_BYTES)} (512 KiB) |`);
    expect(doc).toContain(`| \`AUTH_WRAPS_PER_SLOT\` | ${String(AUTH_WRAPS_PER_SLOT)} |`);
    expect(doc).toContain(`| \`KEY_RECORD_BLOCKS\` | ${String(KEY_RECORD_BLOCKS)} per slot |`);
    expect(doc).toContain(`0 … ${String(MAX_TAIL_BYTES)} bytes`);
  });

  it('places the second copies and the key records where the code does', () => {
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      expect(metadataMirrorOffset(slot)).toBe(4096 * (1 + slot));
      for (let block = 0; block < KEY_RECORD_BLOCKS; block++) {
        expect(keyRecordOffset(slot, block)).toBe(4096 * (4 + 4 * slot + block));
      }
    }
    expect(keyRecordOffset(SLOT_COUNT - 1, KEY_RECORD_BLOCKS - 1) + 4096).toBe(FILE_HEADER_BYTES);
    expect(doc).toContain('4096·(1 + i)');
    expect(doc).toContain('4096·(4 + 4i + b)');
  });

  it('splits a slot as the formula says', () => {
    for (const regionBytes of [2 * QUANTUM_BYTES, 3 * QUANTUM_BYTES, 200 * QUANTUM_BYTES]) {
      const u = regionBytes - 4096;
      const d = Math.floor((u * 70) / 100) - (Math.floor((u * 70) / 100) % 4096);
      const w = Math.floor((u * 22) / 100) - (Math.floor((u * 22) / 100) % 4096);
      expect(subRegionsFor(regionBytes)).toEqual({ metaBytes: 4096, mainBytes: d, walBytes: w, journalBytes: u - d - w });
    }
    expect(doc).toContain('D = alignDown(floor(U × 70 / 100), 4096)');
    expect(doc).toContain('W = alignDown(floor(U × 22 / 100), 4096)');
  });

  it('gives the checkpoint threshold the mount uses', () => {
    for (const regionBytes of [2 * QUANTUM_BYTES, 8 * QUANTUM_BYTES, 400 * QUANTUM_BYTES]) {
      const w = subRegionsFor(regionBytes).walBytes;
      const f = Math.floor((w - 32) / 4120);
      expect(walCheckpointPages(w)).toBe(Math.max(1, Math.min(Math.floor(f / 2), f - 19)));
    }
    expect(doc).toContain('C = max(1, min(floor(F / 2), F − 19))');
  });

  it('states the Argon2id parameters', () => {
    const { m, t, p } = ARGON2ID_PARAMS;
    expect(doc).toContain(`| ${String(m)} (${String(m / 1048576)} GiB) | ${String(t)} | ${String(p)} |`);
    expect(doc).toContain(`decode all ${String(KEY_CANDIDATES)} security-key records`);
  });

  it('names every HKDF label and magic', () => {
    for (const label of Object.values(HKDF_LABELS)) expect(doc).toContain(`"${label}"`);
    expect(doc).toContain(`magic "${text(SLOT_HEADER_MAGIC)}"`);
    expect(doc).toContain(`magic "${text(ENVELOPE_MAGIC)}"`);
    expect(doc).toContain(`"${text(BLOB_MAGIC)}" ‖ blob_id`);
    expect(doc).toContain(`"wrenmi/region/v1", ${String(REGION_KEY_BYTES)} bytes`);
  });

  it('lays out the wraps, the key records and the slot header as the code does', () => {
    expect(WRAP_ENTRY_BYTES).toBe(72);
    expect(KEY_RECORD_BYTES).toBe(152);
    expect(MAX_CREDENTIAL_ID_BYTES).toBe(111);
    expect(SLOT_HEADER_NONCE_OFFSET).toBe(576);
    expect(SLOT_HEADER_PLAINTEXT_BYTES).toBe(3480);
    expect(doc).toContain('The plaintext is 3480 bytes.');

    const fill = (n: number, v: number): Uint8Array => new Uint8Array(n).fill(v);
    const header = {
      version: SLOT_HEADER_VERSION,
      masterKey: fill(32, 1),
      dbKeySalt: fill(16, 2),
      dbSize: 3,
      walSize: 4,
      flags: 8,
      createdAt: 5,
      credIds: Array.from({ length: 8 }, () => fill(128, 6)),
      keyEpoch: 7,
      pendingMasterKey: fill(32, 9),
      generation: 10,
    };
    const plain = encodeSlotHeader(header);
    const view = new DataView(plain.buffer);
    expect(text(plain.subarray(0, 8))).toBe('WJSLOT02');
    expect(view.getUint16(8, true)).toBe(2);
    expect(plain[10]).toBe(1);
    expect(plain[42]).toBe(2);
    expect(view.getBigUint64(58, true)).toBe(3n);
    expect(view.getBigUint64(66, true)).toBe(4n);
    expect(view.getUint32(74, true)).toBe(8);
    expect(view.getBigUint64(78, true)).toBe(5n);
    expect(plain[86]).toBe(6);
    expect(view.getUint32(1110, true)).toBe(7);
    expect(plain[1114]).toBe(9);
    expect(view.getBigUint64(1146, true)).toBe(10n);
    expect(plain.subarray(1154).every((b) => b === 0)).toBe(true);
    expect(() => encodeSlotHeader({ ...header, flags: 1 })).toThrow();
    expect(() => encodeSlotHeader({ ...header, flags: 2 })).toThrow();
    for (const row of ['1110    4      key_epoch', '1146    8      generation', '1154    2326   zero']) expect(doc).toContain(row);
  });

  it('states the attachment chunk size and the padding sizes', () => {
    expect(doc).toContain(`chunks of ${String(BLOB_CHUNK_BYTES)} bytes`);
    expect(doc).toContain(`| Padding sizes | ${PADDING_BUCKETS.join(', ')} |`);
    expect(doc).toContain(`| Attachment chunk size | ${String(BLOB_CHUNK_BYTES)} bytes |`);
  });
});
