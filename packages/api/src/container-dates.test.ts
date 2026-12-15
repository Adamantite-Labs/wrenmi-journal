import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { documentWithText, encodeState, type Argon2idFn } from '@wrenmi/core';

import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));
const randomBytes = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  randomFillSync(b);
  return b;
};
const DECOY = new TextEncoder().encode('the one I would hand over');
const OTHER = new TextEncoder().encode('the one I write in');

let workspace = '';
let path = '';
let argon2id: Argon2idFn;
let slots: { index: number; ranges: [number, number][] }[] = [];

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, deriveGeometry, loadArgon2id, SLOT_META_BYTES } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'dates-'));
  path = join(workspace, 'container');
  writeFileSync(path, createContainer(randomBytes, { regionBytes: 512 * 1024 }).bytes);
  argon2id = await loadArgon2id();
  await createVault({ path, slot: 0, password: DECOY, argon2id, randomBytes });
  await createVault({ path, slot: 2, password: OTHER, argon2id, randomBytes });
  slots = deriveGeometry(statSync(path).size).slots.map((s) => ({
    index: s.index,
    ranges: [
      [s.offset, s.offset + s.regionBytes],
      [s.mirrorOffset, s.mirrorOffset + SLOT_META_BYTES],
    ],
  }));
  const sessions = new VaultSessionManager(argon2id);
  for (const password of [DECOY, OTHER]) {
    await sessions.unlock(path, password);
    await sessions.lock();
  }
}, 300_000);

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function changedSlots(before: Buffer, after: Buffer): number[] {
  const found = new Set<number>();
  for (let i = 0; i < after.length; i += 1) {
    if (before[i] === after[i]) continue;
    const slot = slots.find((s) => s.ranges.some(([from, to]) => i >= from && i < to));
    found.add(slot?.index ?? -1);
  }
  return [...found].sort();
}

const pause = () => new Promise((resolve) => setTimeout(resolve, 50));

describe.skipIf(!addonBuilt)('the container’s date says opened, never written', () => {
  it('moves at the opening and at the lock of a session that only read, and no byte of the file changes', async () => {
    const sessions = new VaultSessionManager(argon2id);
    for (const password of [DECOY, OTHER]) {
      const before = readFileSync(path);
      const dated = statSync(path, { bigint: true }).mtimeNs;
      await pause();
      const handle = await sessions.unlock(path, password);
      const opened = statSync(path, { bigint: true }).mtimeNs;
      expect(opened).toBeGreaterThan(dated);
      expect(changedSlots(before, readFileSync(path))).toEqual([]);
      sessions.require(handle).list({});
      await pause();
      await sessions.lock();
      expect(statSync(path, { bigint: true }).mtimeNs).toBeGreaterThan(opened);
      expect(readFileSync(path).equals(before)).toBe(true);
    }
  }, 120_000);

  it('changes only that journal’s slot when the session wrote', async () => {
    const sessions = new VaultSessionManager(argon2id);
    for (const [password, slot] of [[DECOY, 0], [OTHER, 2]] as const) {
      const before = readFileSync(path);
      const handle = await sessions.unlock(path, password);
      sessions.require(handle).create({ title: 'written', bodyState: encodeState(documentWithText('a line')), tags: [] });
      await sessions.lock();
      expect(changedSlots(before, readFileSync(path))).toEqual([slot]);
    }
  }, 120_000);
});
