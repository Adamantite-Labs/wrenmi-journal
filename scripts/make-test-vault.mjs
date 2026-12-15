import { randomFillSync } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { HybridLogicalClock, documentWithText, encodeState } from '../packages/core/dist/index.js';
import {
  acquireContainerLock,
  createContainer,
  createVault,
  loadArgon2id,
  openVault,
} from '../packages/container/dist/index.js';
import { EntryRepository, ensureVaultId, migrate } from '../packages/db/dist/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const target = join(here, '..', 'fixtures', 'test-vault');

const PASSWORD = 'wrenmi-test-vault-do-not-use-for-real-data';

const randomBytes = (n) => randomFillSync(new Uint8Array(n));

const ENTRIES = [
  {
    title: 'First light',
    body: 'Started the container work today. The VFS spike is the whole risk, so it goes first.',
    tags: ['work', 'wrenmi'],
  },
  {
    title: 'The crash test found something',
    body:
      'A committed transaction did not survive a crash. At all. The sealed header was the only ' +
      'record of the WAL length and it was only written on a clean close.',
    tags: ['work', 'wrenmi', 'bugs'],
  },
  {
    title: 'Walk up the hill',
    body: 'Rained the whole way. Worth it for ten minutes at the top.',
    tags: ['personal'],
  },
  {
    title: 'Untitled',
    body: '',
    tags: [],
  },
];

async function main() {
  mkdirSync(dirname(target), { recursive: true });

  const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
  writeFileSync(target, created.bytes, { flag: 'w' });

  const argon2id = await loadArgon2id();
  const password = new TextEncoder().encode(PASSWORD);

  const lock = acquireContainerLock(target);
  if (lock === null) throw new Error('could not lock the fixture container');

  try {
    await createVault({
      path: target,
      slot: 1,
      password,
      argon2id,
      randomBytes,
    });

    const vault = await openVault({ path: target, password, argon2id, randomBytes });
    if (vault === null) throw new Error('the vault did not open with its own password');

    try {
      migrate(vault.db);
      const vaultId = ensureVaultId(vault.db, randomBytes);
      const repo = new EntryRepository({
        db: vault.db,
        masterKey: vault.session.header.masterKey,
        vaultId,
        clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      });
      for (const entry of ENTRIES) {
        repo.create({ title: entry.title, bodyState: encodeState(documentWithText(entry.body)), tags: entry.tags });
      }
    } finally {
      await vault.close();
    }
  } finally {
    lock.release();
  }

  const { size } = await import('node:fs').then((fs) => fs.statSync(target));
  process.stdout.write(
    `wrote ${target}\n` +
      `  ${String(size)} bytes, vault in slot 1, ${String(ENTRIES.length)} entries\n` +
      `  password: ${PASSWORD}\n`,
  );
}

await main();
