import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { utf8, type Argon2idFn } from '@wrenmi/core';
import { ExportRequest } from '@wrenmi/api-contract';
import { QUANTUM_BYTES, SLOT_COUNT, loadArgon2id } from '@wrenmi/container';

import { createContainerWithVaults } from './creation.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MINE = 'the password for this vault';
const THEIRS = 'the password for the other one';

let workspace = '';
let path = '';
let argon2id: Argon2idFn;

describe.skipIf(!addonBuilt)('the export password check', () => {
  let sessions: VaultSessionManager;
  let handle = '';

  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'export-controls-'));
    argon2id = await loadArgon2id();
    path = join(workspace, 'container');

    await createContainerWithVaults({
      path,
      vaults: [{ password: utf8(MINE) }, { password: utf8(THEIRS) }],
      containerBytes: QUANTUM_BYTES * 2 * SLOT_COUNT + 65536,
      argon2id,
      deviceId: randomBytes(16),
    });

    sessions = new VaultSessionManager(argon2id);
    handle = await sessions.unlock(path, utf8(MINE));
  }, 900_000);

  afterAll(async () => {
    await sessions.lock().catch(() => undefined);
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('accepts the mounted vault’s own password', async () => {
    expect(await sessions.verifyPassword(handle, utf8(MINE))).toBe(true);
  }, 300_000);

  it('refuses a password that opens a different vault in the same container', async () => {
    expect(await sessions.verifyPassword(handle, utf8(THEIRS))).toBe(false);
  }, 300_000);

  it('refuses a password that opens nothing, in the same words', async () => {
    expect(await sessions.verifyPassword(handle, utf8('neither of them'))).toBe(false);
  }, 300_000);

  it('does not write to the container', async () => {
    const { statSync } = await import('node:fs');
    const before = statSync(path).mtimeMs;
    await sessions.verifyPassword(handle, utf8(MINE));
    expect(statSync(path).mtimeMs).toBe(before);
  }, 300_000);
});

describe('what the contract refuses', () => {
  const base = { password: 'x', destination: '/somewhere', format: 'markdown' as const };

  it('defaults to an encrypted archive when nothing is said', () => {
    const parsed = ExportRequest.parse(base);
    expect(parsed.encrypted).toBe(true);
  });

  it('refuses a plaintext export that was not acknowledged', () => {
    expect(() => ExportRequest.parse({ ...base, encrypted: false })).toThrow();
  });

  it('allows a plaintext export that was', () => {
    const parsed = ExportRequest.parse({
      ...base,
      encrypted: false,
      acknowledgedPlaintext: true,
    });
    expect(parsed.encrypted).toBe(false);
  });

  it('does not need an acknowledgement for the encrypted default', () => {
    expect(() => ExportRequest.parse({ ...base, encrypted: true })).not.toThrow();
  });
});

describe('what the contract says about places', () => {
  it('has no way to leave them out: an old caller’s key is dropped, not obeyed', () => {
    const parsed = ExportRequest.parse({
      password: 'x',
      destination: '/somewhere.zip',
      format: 'json',
      encrypted: false,
      acknowledgedPlaintext: true,
      leaveOutPlaces: true,
    });
    expect('leaveOutPlaces' in parsed).toBe(false);
  });
});

describe('what the contract refuses about a lock', () => {
  const readable = {
    password: 'the journal password',
    destination: '/somewhere.zip',
    format: 'markdown' as const,
    encrypted: false,
    acknowledgedPlaintext: true,
  };
  const PHRASE = 'ritual sponsor mango velvet tribe olive';

  it('takes a lock on a readable zip', () => {
    const parsed = ExportRequest.parse({ ...readable, zipPassphrase: PHRASE });
    expect(parsed.zipPassphrase).toBe(PHRASE);
  });

  it('leaves an export unlocked when nothing is said, which is the ordinary case', () => {
    expect(ExportRequest.parse(readable).zipPassphrase).toBeUndefined();
  });

  it('refuses a lock that is the password opening this journal', () => {
    expect(() =>
      ExportRequest.parse({ ...readable, zipPassphrase: readable.password }),
    ).toThrow();
  });

  it('refuses a lock short enough to have been invented', () => {
    expect(() => ExportRequest.parse({ ...readable, zipPassphrase: 'hunter2' })).toThrow();
  });

  it('refuses a lock on a folder, which has nothing to lock', () => {
    expect(() =>
      ExportRequest.parse({ ...readable, packaging: 'folder', zipPassphrase: PHRASE }),
    ).toThrow();
  });

  it('refuses a lock on an archive, which is encrypted already', () => {
    expect(() =>
      ExportRequest.parse({
        ...readable,
        encrypted: true,
        acknowledgedPlaintext: false,
        zipPassphrase: PHRASE,
      }),
    ).toThrow();
  });
});
