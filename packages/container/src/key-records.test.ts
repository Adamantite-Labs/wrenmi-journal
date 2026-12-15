import { ascii, hkdfSha512, type Argon2idFn, type RandomBytesFn } from '@wrenmi/core';
import { randomBytes as nodeRandom } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { destroyVault, eraseVault } from './destroy.js';
import { regionsOf } from './forensics.js';
import {
  FILE_HEADER_BYTES,
  KEY_RECORD_BLOCKS,
  QUANTUM_BYTES,
  SLOT_COUNT,
  SLOT_META_BYTES,
  deriveGeometry,
  keyRecordOffset,
  metadataMirrorOffset,
} from './geometry.js';
import { createVault } from './vault.js';

const random: RandomBytesFn = (n) => new Uint8Array(nodeRandom(n));
const argon2id: Argon2idFn = async (password, _salt, params) =>
  hkdfSha512(password, ascii(`stub/${String(params.m)}`), params.dkLen);

const scratch = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'key-records-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe('security-key record blocks', () => {
  it('sit in the file header, four per slot, clear of the salt and the second copies', () => {
    const taken = new Set<number>();
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      taken.add(metadataMirrorOffset(slot));
      for (let block = 0; block < KEY_RECORD_BLOCKS; block++) {
        const at = keyRecordOffset(slot, block);
        expect(at % SLOT_META_BYTES).toBe(0);
        expect(at).toBeGreaterThan(0);
        expect(at + SLOT_META_BYTES).toBeLessThanOrEqual(FILE_HEADER_BYTES);
        expect(taken.has(at)).toBe(false);
        taken.add(at);
      }
    }
    expect(taken.size).toBe(SLOT_COUNT * (1 + KEY_RECORD_BLOCKS));
  });

  it("belong to their slot in the forensic map, so a write there says whose it was", () => {
    const geometry = deriveGeometry(createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 0 }).bytes.length);
    const regions = regionsOf(geometry);
    for (let slot = 0; slot < SLOT_COUNT; slot++) {
      const at = keyRecordOffset(slot, 2);
      const owner = regions.find((r) => r.from <= at && at < r.to);
      expect(owner?.kind).toBe('slot-meta');
      expect(owner?.slot).toBe(slot);
    }
    const header = regions.filter((r) => r.to <= FILE_HEADER_BYTES).reduce((n, r) => n + (r.to - r.from), 0);
    expect(header).toBe(FILE_HEADER_BYTES);
  });

  it.each(['reset', 'delete'] as const)('go back to fill when a journal is %s', async (how) => {
    const path = join(workspace, `${how}.wjc`);
    writeFileSync(path, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 0 }).bytes);
    const password = ascii('kept');
    await createVault({ path, slot: 1, password, argon2id, randomBytes: random });
    const planted = random(SLOT_META_BYTES);
    const bytes = readFileSync(path);
    for (let block = 0; block < KEY_RECORD_BLOCKS; block++) bytes.set(planted, keyRecordOffset(1, block));
    const otherSlot = Buffer.from(bytes.subarray(keyRecordOffset(2, 0), keyRecordOffset(2, 0) + SLOT_META_BYTES));
    writeFileSync(path, bytes);

    if (how === 'reset') {
      await destroyVault({ path, slot: 1, password, argon2id, randomBytes: random });
    } else {
      await eraseVault({ path, slot: 1, randomBytes: random });
    }

    const after = readFileSync(path);
    for (let block = 0; block < KEY_RECORD_BLOCKS; block++) {
      const at = keyRecordOffset(1, block);
      expect(Buffer.from(after.subarray(at, at + SLOT_META_BYTES)).equals(Buffer.from(planted))).toBe(false);
    }
    expect(Buffer.from(after.subarray(keyRecordOffset(2, 0), keyRecordOffset(2, 0) + SLOT_META_BYTES)).equals(otherSlot)).toBe(true);
  });
});
