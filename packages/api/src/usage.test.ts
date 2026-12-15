import { existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SLOT_COUNT, documentWithText, encodeState, utf8, type Argon2idFn } from '@wrenmi/core';

import { VaultUsageResponse } from '@wrenmi/api-contract';

import { buildRoutes } from './routes.js';
import { ApiFailure } from './router.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const PASSWORDS = Array.from(
  { length: SLOT_COUNT },
  (_, index) => `a sufficiently long test passphrase ${String(index)}`,
);

const DRIVER = SLOT_COUNT - 1;
const PASSWORD = PASSWORDS[DRIVER]!;
const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

let workspace = '';
let containerPath = '';
let argon2id: Argon2idFn;
let sessions: VaultSessionManager;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'usage-api-'));
  containerPath = join(workspace, 'container');

  const created = createContainer(randomBytes, { regionBytes: 512 * 1024, tailBytes: 999 });
  writeFileSync(containerPath, created.bytes);

  argon2id = await loadArgon2id();
  for (const [slot, password] of PASSWORDS.entries()) {
    await createVault({
      path: containerPath,
      slot,
      password: utf8(password),
      argon2id,
      randomBytes,
    });
  }

  sessions = new VaultSessionManager(argon2id);
}, 300_000);

afterAll(async () => {
  if (sessions !== undefined) await sessions.lock();
  if (addonBuilt && containerPath !== '') {
    const { acquireContainerLock } = await import('@wrenmi/container');
    const held = acquireContainerLock(containerPath);
    if (held === null) throw new Error('teardown leaked a container handle');
    held.release();
  }
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

function titles(handle: string): string[] {
  return sessions
    .require(handle)
    .list({ limit: 200 })
    .map((entry) => entry.title)
    .sort();
}

function write(handle: string, count: number, prefix: string): void {
  const repo = sessions.require(handle);
  for (let i = 0; i < count; i++) {
    repo.create({
      title: `${prefix} ${String(i)}`,
      bodyState: encodeState(documentWithText(`body of ${prefix} ${String(i)}`)),
      tags: [],
    });
  }
}

describe.skipIf(!addonBuilt)('per-vault usage', () => {
  it('weighs this vault against its own region and offers a next size', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      write(handle, 5, 'before');
      const report = await sessions.usage(handle);

      expect(report.usage.regionBytes).toBeGreaterThan(0);
      expect(report.usage.regionBytes).toBeLessThan(statSync(containerPath).size);
      expect(report.usage.usedBytes).toBeGreaterThan(0);
      expect(report.usage.usedBytes).toBeLessThanOrEqual(report.usage.regionBytes);

      expect(report.usage.usedBytes + report.usage.headroomBytes).toBeLessThan(
        report.usage.regionBytes,
      );
      expect(report.headroomTextEntries).toBeGreaterThan(0);

      expect(report.nextSize.nominalBytes).toBe(8 * 1024 * 1024);
      expect(report.nextSize.perVaultBytes).toBeGreaterThan(report.usage.regionBytes);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('answers /vault/usage with a body the contract accepts, field for field', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const router = buildRoutes(sessions);
      const found = router.match('GET', '/vault/usage');
      expect(found, 'the usage route is not registered').not.toBeNull();

      const reply = await found!.route.handler({
        method: 'GET',
        path: '/vault/usage',
        params: {},
        query: new URLSearchParams(),
        headers: { 'x-wrenmi-session': handle },
        body: undefined,
      });

      expect(reply.status).toBe(200);
      const parsed = VaultUsageResponse.parse(reply.body);

      expect(parsed.sizeOptions.length).toBeGreaterThan(0);
      for (const option of parsed.sizeOptions) {
        expect(option.nominalBytes).toBeGreaterThan(statSync(containerPath).size);
        expect(option.perVaultBytes).toBeGreaterThan(0);
      }
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('reports on this vault and names nothing outside it', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const report = await sessions.usage(handle);
      expect(Object.keys(report)).not.toContain('linkedJournalsFull');
      expect(Object.keys(report)).not.toContain('linkedJournalsUnaccounted');
      expect(Object.keys(report)).not.toContain('linkedJournalsNeedingRelink');
      expect(report.usage.regionBytes).toBeGreaterThan(0);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('refuses a request with no session, and one with the wrong handle', async () => {
    await expect(sessions.usage(undefined)).rejects.toBeInstanceOf(ApiFailure);
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      await expect(sessions.usage('0'.repeat(64))).rejects.toBeInstanceOf(ApiFailure);
      await expect(sessions.usage(handle)).resolves.toBeDefined();
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)('what a file takes, as the Storage page counts it (2026-11-04)', () => {
  it('is within two pages of what storing it moves the journal by', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const before = (await sessions.usage(handle)).usage.usedBytes;
      const blobs = sessions.requireBlobs(handle);
      const put = blobs.put(randomFillSync(new Uint8Array(40 * 1024)), 'application/octet-stream', 'as-supplied');
      const after = (await sessions.usage(handle)).usage.usedBytes;
      const estimated = blobs.list().find((a) => Buffer.compare(Buffer.from(a.blobId), Buffer.from(put.blobId)) === 0)!.storedBytes;
      expect(estimated).toBeGreaterThan(put.byteLength);
      expect(Math.abs(after - before - estimated)).toBeLessThanOrEqual(2 * 4096);
      blobs.removeMany([put.blobId]);
    } finally {
      await sessions.lock();
    }
  }, 300_000);
});

describe.skipIf(!addonBuilt)('resizing by a size class', () => {
  it('grows the container and leaves every vault in it openable', async () => {
    for (const [slot, password] of PASSWORDS.entries()) {
      const handle = await sessions.unlock(containerPath, utf8(password));
      write(handle, 2, `slot ${String(slot)}`);
      await sessions.lock();
    }

    const driver = await sessions.unlock(containerPath, utf8(PASSWORD));
    write(driver, 6, 'kept');
    const titlesBefore = titles(driver);
    expect(titlesBefore.length).toBeGreaterThanOrEqual(8);
    expect(titlesBefore).toContain('kept 0');

    const before = await sessions.usage(driver);
    const lengthBefore = statSync(containerPath).size;

    const outcome = await sessions.resize(driver);

    expect(sessions.isUnlocked).toBe(false);
    expect(outcome.addedBytes).toBeGreaterThan(0);
    expect(outcome.containerBytes).toBe(statSync(containerPath).size);
    expect(outcome.containerBytes).toBeGreaterThan(lengthBefore);
    expect(outcome.perVaultBytes).toBeGreaterThan(before.usage.regionBytes);

    for (const [slot, password] of PASSWORDS.entries()) {
      const handle = await sessions.unlock(containerPath, utf8(password));
      const found = titles(handle);
      expect(found).toContain(`slot ${String(slot)} 0`);
      expect(found).toContain(`slot ${String(slot)} 1`);
      for (const other of PASSWORDS.keys()) {
        if (other !== slot) expect(found).not.toContain(`slot ${String(other)} 0`);
      }
      if (slot === DRIVER) expect(titles(handle)).toEqual(titlesBefore);
      await sessions.lock();
    }
  }, 600_000);

  it('reports more room afterwards, and moves the ladder on', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    try {
      const after = await sessions.usage(handle);
      expect(after.nextSize.nominalBytes).toBeGreaterThan(8 * 1024 * 1024);
      expect(after.usage.headroomBytes).toBeGreaterThan(0);
      expect(after.usage.warn).toBe(false);
    } finally {
      await sessions.lock();
    }
  }, 300_000);

  it('refuses to resize without a session, and leaves the file untouched', async () => {
    const length = statSync(containerPath).size;
    await expect(sessions.resize(undefined)).rejects.toBeInstanceOf(ApiFailure);
    expect(statSync(containerPath).size).toBe(length);
  }, 300_000);
  it('asks the route for the password, and a wrong one or another journal\'s changes nothing', async () => {
    const handle = await sessions.unlock(containerPath, utf8(PASSWORD));
    const router = buildRoutes(sessions);
    const post = async (body: unknown) => {
      const found = router.match('POST', '/vault/resize')!;
      return found.route.handler({
        method: 'POST',
        path: '/vault/resize',
        params: {},
        query: new URLSearchParams(),
        headers: { 'x-wrenmi-session': handle },
        body,
      });
    };
    const length = statSync(containerPath).size;

    for (const wrong of ['not any password here', PASSWORDS[0]!]) {
      await expect(post({ password: wrong })).rejects.toMatchObject({ status: 401, code: 'INVALID_CREDENTIALS' });
      expect(sessions.isUnlocked).toBe(true);
      expect(statSync(containerPath).size).toBe(length);
    }
    await expect(post(undefined)).rejects.toBeInstanceOf(ApiFailure);
    expect(statSync(containerPath).size).toBe(length);

    const reply = await post({ password: PASSWORD });
    expect(reply.status).toBe(200);
    expect(statSync(containerPath).size).toBeGreaterThan(length);
    expect(sessions.isUnlocked).toBe(false);
  }, 300_000);
});
