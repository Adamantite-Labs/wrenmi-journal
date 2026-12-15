import { randomFillSync } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  ascii,
  documentWithText,
  encodeState,
  hkdfSha512,
  utf8,
  type Argon2idFn,
} from '@wrenmi/core';
import {
  QUANTUM_BYTES,
  SLOT_COUNT,
  acquireContainerLock,
  diffImages,
  openVault,
  snapshotContainer,
  summarise,
  type ContainerDiff,
  type ContainerImage,
} from '@wrenmi/container';
import { EntryRepository, ensureVaultId, migrate } from '@wrenmi/db';

import { createContainerWithVaults } from './creation.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const argon2id: Argon2idFn = async (password, salt, params) =>
  Promise.resolve(
    hkdfSha512(
      Uint8Array.from([...password, ...salt]),
      ascii(`guard/${String(params.m)}/${String(params.t)}/${String(params.p)}`),
      params.dkLen,
    ),
  );

const SURRENDERED = 'the journal they would hand over';
const HIDDEN = 'the journal they would not';
const PASSWORDS = [SURRENDERED, HIDDEN];

let workspace = '';
let home = '';
let images = '';
let path = '';
let lock: ReturnType<typeof acquireContainerLock> = null;
let snapshots = 0;
const slotOf = new Map<string, number>();

async function snapshot(): Promise<ContainerImage> {
  snapshots += 1;
  return snapshotContainer(path, join(images, `image-${String(snapshots)}.bin`));
}

async function inVault<T>(
  password: string,
  fn: (repo: EntryRepository) => T,
): Promise<{ result: T; slot: number }> {
  const vault = await openVault({ path, password: utf8(password), argon2id, randomBytes });
  if (vault === null) throw new Error(`the vault for ${password} did not open`);
  try {
    migrate(vault.db);
    const repo = new EntryRepository({
      db: vault.db,
      masterKey: vault.session.header.masterKey,
      vaultId: ensureVaultId(vault.db, randomBytes),
      clock: new HybridLogicalClock(randomBytes(16), () => Date.now()),
      randomBytes,
      nowMs: () => Date.now(),
    });
    return { result: fn(repo), slot: vault.session.slot };
  } finally {
    await vault.close();
  }
}

async function writeAnEntry(password: string, title: string): Promise<number> {
  const { slot } = await inVault(password, (repo) => {
    repo.create({
      title,
      bodyState: encodeState(documentWithText(`${title} — something worth keeping.`)),
    });
  });
  return slot;
}

function describeDiff(title: string, diff: ContainerDiff): string {
  const slots = diff.slotsTouched.map(String).join(', ');
  return (
    `${title}: ${String(diff.ranges.length)} range(s) across ` +
    `${String(diff.slotsTouched.length)} slot(s) [${slots}]\n` +
    summarise(diff)
      .map((line) => `    ${line}`)
      .join('\n')
  );
}

describe('the workflow that un-skips everything above', () => {
  const workflow = join(here, '..', '..', '..', '.github', 'workflows', 'native.yml');

  function pathLists(): string[][] {
    const text = readFileSync(workflow, 'utf8');
    const lists: string[][] = [];
    let current: string[] | null = null;
    for (const line of text.split('\n')) {
      if (/^\s*paths:\s*$/.test(line)) {
        current = [];
        lists.push(current);
        continue;
      }
      const item = /^\s*-\s*'([^']+)'\s*$/.exec(line);
      if (current !== null && item !== null) current.push(item[1]!);
      else if (current !== null && line.trim() !== '' && item === null) current = null;
    }
    return lists;
  }

  it('read the workflow at all, so the assertions below are not vacuous', () => {
    expect(existsSync(workflow)).toBe(true);
    const lists = pathLists();
    expect(lists.length).toBe(2);
    expect(lists[0]!.length).toBeGreaterThan(5);
  });

  it('builds the addon for every package whose change can move a write', () => {
    const mustCover = [
      'packages/container/**',
      'packages/api/**',
      'packages/db/**',
      'packages/core/**',
    ];
    for (const list of pathLists()) {
      for (const path of mustCover) expect(list).toContain(path);
    }
  });

  it('keeps the push and pull_request lists identical', () => {
    const [push, pull] = pathLists();
    expect(pull).toEqual(push);
  });
});

describe.skipIf(!addonBuilt)('a vault writes inside its own slot and nowhere else', () => {
  beforeAll(async () => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    workspace = mkdtempSync(join(scratch, 'forensics-guard-'));
    home = join(workspace, 'home');
    images = join(workspace, 'images');
    mkdirSync(home);
    mkdirSync(images);
    path = join(home, 'container');

    await createContainerWithVaults({
      path,
      vaults: PASSWORDS.map((password) => ({ password: utf8(password) })),
      containerBytes: QUANTUM_BYTES * SLOT_COUNT + 65536,
      argon2id,
    });

    lock = acquireContainerLock(path);
    if (lock === null) throw new Error('could not lock the container');

    for (const password of PASSWORDS) {
      const { slot } = await inVault(password, () => undefined);
      slotOf.set(password, slot);
    }
  }, 120_000);

  afterAll(() => {
    lock?.release();
    if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
  });

  it('gave each password a slot of its own', () => {
    expect(slotOf.size).toBe(PASSWORDS.length);
    expect(new Set(slotOf.values()).size).toBe(PASSWORDS.length);
  });

  it('confines a write to the slot it was written in', async () => {
    const before = await snapshot();
    const slot = await writeAnEntry(SURRENDERED, 'Tuesday');
    const diff = await diffImages(before, await snapshot());

    expect(diff.identical).toBe(false);
    expect(slot).toBe(slotOf.get(SURRENDERED));

    expect(diff.slotsTouched).toEqual([slot]);
  });

  it('leaves the other vault byte-identical when one is written to', async () => {
    const hidden = slotOf.get(HIDDEN)!;
    const before = await snapshot();
    await writeAnEntry(SURRENDERED, 'Wednesday');
    const diff = await diffImages(before, await snapshot());

    expect(diff.identical).toBe(false);
    expect(diff.slotsTouched).not.toContain(hidden);
  });

  it('does not change the container’s length when a vault is written to', async () => {
    const lengthBefore = statSync(path).size;
    await writeAnEntry(HIDDEN, 'Thursday');
    expect(statSync(path).size).toBe(lengthBefore);
  });

  it('confines a write to the hidden vault just as tightly', async () => {
    const surrendered = slotOf.get(SURRENDERED)!;
    const before = await snapshot();
    const slot = await writeAnEntry(HIDDEN, 'Friday');
    const diff = await diffImages(before, await snapshot());

    expect(diff.identical).toBe(false);
    expect(slot).toBe(slotOf.get(HIDDEN));
    expect(diff.slotsTouched).toEqual([slot]);
    expect(diff.slotsTouched).not.toContain(surrendered);
  });

  it('confines an edit and a permanent delete to the slot they happened in', async () => {
    const hidden = slotOf.get(HIDDEN)!;
    const { result: docId, slot } = await inVault(SURRENDERED, (repo) =>
      repo.create({
        title: 'Saturday',
        bodyState: encodeState(documentWithText('the first version')),
      }),
    );

    const before = await snapshot();
    await inVault(SURRENDERED, (repo) => {
      repo.update(docId, {
        title: 'Saturday, revised',
        bodyState: encodeState(documentWithText('the second version, which is longer')),
      });
      repo.softDelete(docId);
      repo.purge(docId);
    });
    const diff = await diffImages(before, await snapshot());

    expect(diff.identical).toBe(false);
    expect(diff.slotsTouched).toEqual([slot]);
    expect(diff.slotsTouched).not.toContain(hidden);
  });

  it('never puts a file beside the container', () => {
    expect(readdirSync(home)).toEqual(['container']);
  });

  it('reports what it measured, so a failure here is readable', async () => {
    const before = await snapshot();
    const slot = await writeAnEntry(SURRENDERED, 'Sunday');
    const diff = await diffImages(before, await snapshot());
    console.log(
      describeDiff(`one entry written to slot ${String(slot)} of ${String(SLOT_COUNT)}`, diff),
    );
    expect(diff.slotsTouched).toEqual([slot]);
  });
});
