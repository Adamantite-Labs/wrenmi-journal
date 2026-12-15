import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomFillSync } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import { BODY_FIELD, HybridLogicalClock, documentFrom, textOf } from '@wrenmi/core';

import { EntryRepository, ensureVaultId, migrate, SCHEMA_VERSION, schemaVersionOf } from './index.js';

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = join(here, '..', '..', '..');
const FIXTURE = join(ROOT, 'fixtures', 'test-vault');
const PASSWORD = 'wrenmi-test-vault-do-not-use-for-real-data';

const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);
const fixturePresent = existsSync(FIXTURE);

const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
let workspace = '';
let copy = '';

beforeAll(() => {
  if (!addonBuilt || !fixturePresent) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'fixture-'));
  copy = join(workspace, 'vault');
  copyFileSync(FIXTURE, copy);
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt || !fixturePresent)('the committed test vault', () => {
  it('still opens under the frozen format', async () => {
    const { loadArgon2id, openVault, acquireContainerLock } = await import('@wrenmi/container');
    const argon2id = await loadArgon2id();
    const lock = acquireContainerLock(copy);
    expect(lock).not.toBeNull();

    try {
      const vault = await openVault({
        path: copy,
        password: new TextEncoder().encode(PASSWORD),
        argon2id,
        randomBytes,
      });
      expect(vault, 'the committed container did not open with its documented password').not.toBeNull();

      try {
        expect(vault!.session.slot).toBe(1);

        const before = schemaVersionOf(vault!.db);
        expect(before).toBeGreaterThanOrEqual(1);
        const applied = migrate(vault!.db);
        expect(schemaVersionOf(vault!.db)).toBe(SCHEMA_VERSION);
        if (before < SCHEMA_VERSION) expect(applied.applied.length).toBeGreaterThan(0);

        const repo = new EntryRepository({
          db: vault!.db,
          masterKey: vault!.session.header.masterKey,
          vaultId: ensureVaultId(vault!.db, randomBytes),
          clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
          randomBytes,
          nowMs: () => Date.now(),
        });

        const entries = repo.list();
        expect(entries.length).toBeGreaterThanOrEqual(4);
        expect(entries.map((e) => e.title)).toContain('First light');

        const found = entries.find((e) => e.title === 'Walk up the hill');
        expect(found).toBeDefined();
        const full = repo.get(found!.docId);
        expect(full!.tags).toContain('personal');

        expect(textOf(documentFrom(full!.bodyState))).toContain('Rained the whole way');

        for (const summary of entries) {
          const entry = repo.get(summary.docId);
          const children = documentFrom(entry!.bodyState).getXmlFragment(BODY_FIELD).toArray();
          expect(
            children.every((child) => child instanceof Y.XmlElement),
            `body of ${JSON.stringify(summary.title)} is not a fragment of elements`,
          ).toBe(true);
        }
      } finally {
        await vault!.close();
      }
    } finally {
      lock?.release();
    }
  }, 300_000);

  it('is not a SQLite file, whatever it is called', async () => {
    const { readFileSync } = await import('node:fs');
    const head = readFileSync(FIXTURE).subarray(0, 16);
    expect(Buffer.from(head).toString('latin1')).not.toContain('SQLite');
  });

});

describe('the committed test vault, as a tracked file', () => {
  function modified(): boolean | null {
    try {
      execFileSync('git', ['diff', '--quiet', 'HEAD', '--', FIXTURE], {
        cwd: ROOT,
        stdio: 'ignore',
      });
      return false;
    } catch (error) {
      return (error as { status?: number }).status === 1 ? true : null;
    }
  }

  const answer = fixturePresent ? modified() : null;

  it.skipIf(answer === null)('has not been written to', () => {
    expect(
      answer,
      [
        'fixtures/test-vault differs from the committed version.',
        '',
        'Opening a container writes to it: the schema migrates, the WAL moves,',
        'and the sealed header records new sizes on close. This file is the',
        'format-freeze canary the end-to-end battery reads, so a vault someone',
        'has been using is a battery that fails on their entries.',
        '',
        'To keep what is in there:  npm run vault:scratch',
        '  (copies it to fixtures/scratch/vault, which is git-ignored)',
        'To discard it:             git checkout -- fixtures/test-vault',
        '',
        'If you regenerated it on purpose, commit it and this passes.',
      ].join('\n'),
    ).toBe(false);
  });
});
