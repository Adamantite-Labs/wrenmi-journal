import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ARCHIVE_HEADER_BYTES,
  ARCHIVE_SALT_BYTES,
  documentFrom,
  documentWithText,
  encodeState,
  entryFileName,
  readArchiveHeader,
  textOf,
  utf8,
  type Argon2idFn,
  type ExportEntry,
  type SinkName,
} from '@wrenmi/core';

import { SEED_ENTRY_COUNT, createContainerWithVaults } from './creation.js';
import { writeExport, type ExportReport } from './export.js';
import { ApiFailure } from './router.js';
import { SESSION_HEADER, buildRoutes } from './routes.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));

const CROWDED = ['a passphrase for the first journal', 'passphrase two', 'passphrase three'];
const ALONE = 'a passphrase for a journal with no company';
const NEITHER = 'not a password for anything in this test';

const CONTAINER_BYTES = 12 * 1024 * 1024;

let workspace = '';
let crowdedPath = '';
let alonePath = '';
let sessions: VaultSessionManager;
let argon2id: Argon2idFn;

beforeAll(async () => {
  if (!addonBuilt) return;
  const { loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'export-uniformity-'));
  crowdedPath = join(workspace, 'crowded');
  alonePath = join(workspace, 'alone');

  argon2id = await loadArgon2id();

  await createContainerWithVaults({
    path: crowdedPath,
    vaults: CROWDED.map((password) => ({ password: utf8(password) })),
    argon2id,
    containerBytes: CONTAINER_BYTES,
  });
  await createContainerWithVaults({
    path: alonePath,
    vaults: [{ password: utf8(ALONE) }],
    argon2id,
    containerBytes: CONTAINER_BYTES,
  });

  sessions = new VaultSessionManager(argon2id);

  for (const vault of VAULTS()) {
    const canary = `WRENMI-CANARY-${Array.from(randomBytes(16), (b) => b.toString(16).padStart(2, '0')).join('')}`;
    canaries.set(vault.label, canary);
    const handle = await sessions.unlock(vault.path, utf8(vault.password));
    try {
      sessions.require(handle).create({
        title: canary,
        bodyState: encodeState(documentWithText(`the canary for ${vault.label} is ${canary}`)),
        tags: [],
      });
    } finally {
      await sessions.lock();
    }
  }
}, 900_000);

afterAll(async () => {
  if (sessions !== undefined) await sessions.lock().catch(() => undefined);
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

const canaries = new Map<string, string>();

const ENTRIES_PER_VAULT = SEED_ENTRY_COUNT + 1;

const OPENING_PICTURE = /^attachments\/[0-9a-f]{32}\.png$/u;

interface Vault {
  readonly label: string;
  readonly path: string;
  readonly password: string;
}

const VAULTS = (): readonly Vault[] => [
  { label: 'crowded-1', path: crowdedPath, password: CROWDED[0]! },
  { label: 'crowded-2', path: crowdedPath, password: CROWDED[1]! },
  { label: 'crowded-3', path: crowdedPath, password: CROWDED[2]! },
  { label: 'alone', path: alonePath, password: ALONE },
];

let exportsWritten = 0;

interface Exported {
  readonly label: string;
  readonly report: ExportReport;
  readonly destination: string;
}

async function exportVault(
  vault: Vault,
  request: { format: SinkName; encrypted: boolean; packaging: 'zip' | 'folder' },
): Promise<Exported> {
  const destination = join(
    workspace,
    `out-${String(exportsWritten++)}-${vault.label}-${request.format}-` +
      `${request.encrypted ? 'archive' : request.packaging}`,
  );
  const handle = await sessions.unlock(vault.path, utf8(vault.password));
  try {
    const report = await writeExport(
      { destination, ...request },
      {
        entries: sessions.require(handle),
        blobs: sessions.requireBlobs(handle),
        notebooks: sessions.requireNotebooks(handle),
        password: utf8(vault.password),
        argon2id,
        randomBytes,
        nowMs: () => 1_750_000_000_000,
      },
    );
    return { label: vault.label, report, destination };
  } finally {
    await sessions.lock();
  }
}

function named(docIdHex: string, title: string): ExportEntry {
  expect(docIdHex, 'an exported doc_id is not 32 hex characters').toMatch(/^[0-9a-f]{32}$/u);
  return {
    docId: new Uint8Array(Buffer.from(docIdHex, 'hex')),
    title,
    text: '',
    bodyState: new Uint8Array(),
    tags: [],
    createdAt: 0,
    updatedAt: 0,
    deletedAt: null,
    notebookId: null,
    attachments: [],
  };
}

function tree(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const at = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(join(dir, entry.name), at);
      else out.push(at);
    }
  };
  walk(root, '');
  return out.sort();
}

function keysOf(value: unknown, into: string[] = []): string[] {
  if (typeof value !== 'object' || value === null) return into;
  for (const [key, nested] of Object.entries(value)) {
    into.push(key);
    if (Array.isArray(nested)) for (const item of nested) keysOf(item, into);
    else keysOf(nested, into);
  }
  return into;
}

describe.skipIf(!addonBuilt)('a readable export looks the same whichever vault wrote it', () => {
  it('names every exported file exactly what the naming rule names it, for every vault', async () => {
    const seen: { label: string; files: string[]; expected: string[] }[] = [];
    for (const vault of VAULTS()) {
      const asJson = await exportVault(vault, {
        format: 'json',
        encrypted: false,
        packaging: 'folder',
      });
      const document = JSON.parse(
        readFileSync(join(asJson.destination, 'journal.json'), 'utf8'),
      ) as { entries: { docId: string; title: string }[] };

      const asMarkdown = await exportVault(vault, {
        format: 'markdown',
        encrypted: false,
        packaging: 'folder',
      });

      seen.push({
        label: vault.label,
        files: tree(asMarkdown.destination),
        expected: document.entries
          .map((entry) => `entries/${entryFileName(named(entry.docId, entry.title), 'md')}`)
          .sort(),
      });
    }

    for (const one of seen) {
      expect(one.expected.length, `${one.label} exported a different number of entries`).toBe(
        ENTRIES_PER_VAULT,
      );
      expect(
        one.files.filter((file) => !OPENING_PICTURE.test(file)),
        `${one.label} did not name its files the way the rule names them`,
      ).toEqual(one.expected);
      expect(one.files.filter((file) => OPENING_PICTURE.test(file)), `${one.label}`).toHaveLength(1);
    }

    expect(seen.length).toBe(4);
    expect(new Set(seen.flatMap((one) => one.files)).size).toBe(4 * (ENTRIES_PER_VAULT + 1));
  }, 900_000);

  it('gives the JSON document the same shape for every vault, naming no slot or type', async () => {
    const shapes: { label: string; keys: string[] }[] = [];
    for (const vault of VAULTS()) {
      const done = await exportVault(vault, {
        format: 'json',
        encrypted: false,
        packaging: 'folder',
      });
      const files = tree(done.destination);
      expect(files.filter((file) => !OPENING_PICTURE.test(file)), `${vault.label} did not write one JSON document`).toEqual(['journal.json']);
      expect(files.filter((file) => OPENING_PICTURE.test(file)), `${vault.label}`).toHaveLength(1);
      const document: unknown = JSON.parse(
        readFileSync(join(done.destination, 'journal.json'), 'utf8'),
      );
      shapes.push({ label: vault.label, keys: [...new Set(keysOf(document))].sort() });
    }

    const first = shapes[0]!;
    expect(first.keys.length, 'the document has no keys, so this asserts nothing').toBeGreaterThan(
      8,
    );
    for (const shape of shapes) {
      expect(shape.keys, `${shape.label} wrote a document with different fields`).toEqual(
        first.keys,
      );
      for (const key of shape.keys) {
        expect(key, `"${key}" must not cross this boundary`).not.toMatch(
          /slot|decoy|epoch|profile|vaultcount|siblings|occupied/iu,
        );
      }
    }
  }, 900_000);

  it('reports the same thing, field for field, whichever vault it was', async () => {
    const reports: Exported[] = [];
    for (const vault of VAULTS()) {
      reports.push(
        await exportVault(vault, { format: 'markdown', encrypted: false, packaging: 'zip' }),
      );
    }

    const first = reports[0]!.report;
    for (const one of reports) {
      expect(Object.keys(one.report).sort(), `${one.label}`).toEqual(Object.keys(first).sort());
      expect(one.report.files, `${one.label} wrote a different number of files`).toBe(first.files);
      expect(one.report.encrypted, `${one.label}`).toBe(false);
      expect(one.report.locked, `${one.label}`).toBe(false);
      expect(one.report.bytes, `${one.label} wrote nothing`).toBeGreaterThan(0);
    }
  }, 900_000);
});

describe.skipIf(!addonBuilt)('an archive discloses nothing about where it came from', () => {
  it('writes a header that differs only in the salt and the length', async () => {
    const first = await exportVault(
      { label: 'crowded-2', path: crowdedPath, password: CROWDED[1]! },
      { format: 'markdown', encrypted: true, packaging: 'zip' },
    );
    const second = await exportVault(
      { label: 'alone', path: alonePath, password: ALONE },
      { format: 'markdown', encrypted: true, packaging: 'zip' },
    );

    const headerOf = (path: string): Buffer =>
      readFileSync(path).subarray(0, ARCHIVE_HEADER_BYTES);
    const a = headerOf(first.destination);
    const b = headerOf(second.destination);

    expect(a.subarray(0, 20).equals(b.subarray(0, 20))).toBe(true);
    expect(a.subarray(44).equals(b.subarray(44))).toBe(true);
    const saltA = a.subarray(20, 20 + ARCHIVE_SALT_BYTES);
    const saltB = b.subarray(20, 20 + ARCHIVE_SALT_BYTES);
    expect(saltA.equals(saltB), 'two archives were written with the same salt').toBe(false);

    const parsedA = readArchiveHeader(new Uint8Array(a));
    const parsedB = readArchiveHeader(new Uint8Array(b));
    expect(parsedA.version).toBe(parsedB.version);

    for (const one of [first, second]) {
      expect(one.report.encrypted, `${one.label}`).toBe(true);
      expect(one.report.locked, `${one.label}`).toBe(false);
      expect(one.report.files, `${one.label}`).toBe(ENTRIES_PER_VAULT + 1);
    }
  }, 900_000);
});

describe.skipIf(!addonBuilt)('what one password can export, and what it cannot', () => {
  it('exports nothing of the journals sharing the container', async () => {
    const titlesOf = async (vault: Vault): Promise<string[]> => {
      const handle = await sessions.unlock(vault.path, utf8(vault.password));
      try {
        return sessions.require(handle).list({ limit: 100 }).map((entry) => entry.title);
      } finally {
        await sessions.lock();
      }
    };

    const wordsOf = async (vault: Vault): Promise<string> => {
      const handle = await sessions.unlock(vault.path, utf8(vault.password));
      try {
        const repo = sessions.require(handle);
        return repo
          .list({ limit: 100 })
          .map((entry) => {
            const full = repo.get(entry.docId);
            return full === null
              ? entry.title
              : `${entry.title}\n${textOf(documentFrom(full.bodyState))}`;
          })
          .join('\n');
      } finally {
        await sessions.lock();
      }
    };

    const mine = await titlesOf(VAULTS()[0]!);
    const myWords = await wordsOf(VAULTS()[0]!);
    const theirs = [...(await titlesOf(VAULTS()[1]!)), ...(await titlesOf(VAULTS()[2]!))];

    expect(mine.length).toBe(ENTRIES_PER_VAULT);
    expect(theirs.length).toBe(2 * ENTRIES_PER_VAULT);

    const myCanary = canaries.get(VAULTS()[0]!.label)!;
    const theirCanaries = [VAULTS()[1]!, VAULTS()[2]!].map((v) => canaries.get(v.label)!);
    expect(mine).toContain(myCanary);
    for (const canary of theirCanaries) {
      expect(theirs, 'a neighbour is not holding its own canary').toContain(canary);
      expect(mine, 'two vaults were given the same canary').not.toContain(canary);
    }

    const done = await exportVault(VAULTS()[0]!, {
      format: 'json',
      encrypted: false,
      packaging: 'folder',
    });
    const document = readFileSync(join(done.destination, 'journal.json'), 'utf8');

    expect(document).toContain(myCanary);
    for (const title of mine) expect(document).toContain(title);
    for (const canary of theirCanaries) {
      expect(document, 'an export carried a neighbouring journal’s canary').not.toContain(canary);
    }
    for (const title of theirs) {
      if (mine.includes(title) || myWords.includes(title)) continue;
      expect(document, 'an export carried a neighbouring journal’s writing').not.toContain(title);
    }
  }, 900_000);

  it('refuses a neighbour’s password in exactly the words it refuses a wrong one', async () => {
    const refusal = async (vault: Vault, password: string): Promise<string> => {
      const handle = await sessions.unlock(vault.path, utf8(vault.password));
      try {
        const found = buildRoutes(sessions).match('POST', '/vault/export');
        expect(found, 'the export route is not registered').not.toBeNull();
        try {
          await found!.route.handler({
            method: 'POST',
            path: '/vault/export',
            params: {},
            query: new URLSearchParams(),
            headers: { [SESSION_HEADER]: handle },
            body: {
              password,
              destination: join(workspace, `refused-${vault.label}-${String(Date.now())}`),
              format: 'markdown',
              encrypted: true,
              acknowledgedPlaintext: false,
              packaging: 'zip',
            },
          });
        } catch (error) {
          if (!(error instanceof ApiFailure)) throw error;
          return `${String(error.status)} ${error.code} ${error.message}`;
        }
        return 'the export was allowed';
      } finally {
        await sessions.lock();
      }
    };

    const crowdedVault = VAULTS()[0]!;
    const neighbour = await refusal(crowdedVault, CROWDED[1]!);
    const nonsense = await refusal(crowdedVault, NEITHER);
    const soleOccupant = await refusal(VAULTS()[3]!, NEITHER);

    expect(neighbour, 'a neighbour’s password authorised this export').not.toBe(
      'the export was allowed',
    );
    expect(neighbour).toBe(nonsense);
    expect(neighbour).toBe(soleOccupant);
    expect(readdirSync(workspace).filter((name) => name.startsWith('refused-'))).toEqual([]);
  }, 900_000);
});
