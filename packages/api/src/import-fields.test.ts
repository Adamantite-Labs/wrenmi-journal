import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  HybridLogicalClock,
  deriveFromMasterKey,
  encodeState,
  fieldValuesOf,
  hex,
  markdown,
  newDocument,
  utf8,
  withFieldValues,
  type Argon2idFn,
} from '@wrenmi/core';
import {
  BlobRepository,
  EntryRepository,
  NotebookRepository,
  FieldRepository,
  PinRepository,
  migrate,
  ensureVaultId,
} from '@wrenmi/db';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';
import type { SqlDriver } from '@wrenmi/db';

import { writeExport } from './export.js';
import { writeZip } from './zip.js';
import { readZip } from './zip-read.js';
import { ImportRunLog } from './import-runs.js';
import { openImportSource } from './import-source.js';
import { commitImport, reviewImport, undoImport, type ImportContext, type VaultCapacity } from './import.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const randomBytes = (n: number): Uint8Array => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x5a);

const masterKeyFor = (slotIndex: number): Uint8Array =>
  new Uint8Array(32).fill(0x5a + slotIndex);
const PASSWORD = utf8('correct horse battery staple');

let workspace = '';
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];

async function containersPlaceFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  const make = (): void => {
    const path = join(workspace, `container-${String(containers.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 });
    writeFileSync(path, created.bytes);
    const lock = acquireContainerLock(path);
    containers.push({ path, geometry: created.geometry, release: () => lock?.release() });
  };
  if (containers.length === 0) make();
  const perContainer = containers[0]!.geometry.slots.length;
  while (containers.length <= Math.floor(index / perContainer)) make();
  const container = containers[Math.floor(index / perContainer)]!;
  return { path: container.path, slot: container.geometry.slots[index % perContainer]! };
}
let header: SlotHeader;
let argon2id: Argon2idFn;
const sizesBySlot = new Map<number, SlotSizes>();

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader, loadArgon2id } = await import('@wrenmi/container');
  argon2id = await loadArgon2id();
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'import-fields-'));

  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());

}, 120_000);

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

const logs = new Map<number, ImportRunLog>();

async function withRepos<T>(
  slotIndex: number,
  run: (
    entries: EntryRepository,
    blobs: BlobRepository,
    notebooks: NotebookRepository,
    runs: ImportRunLog,
    fields: FieldRepository,
    pins: PinRepository,
  ) => Promise<T> | T,
): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await containersPlaceFor(slotIndex);
  const { result, sizes } = await withMountedSlot(
    {
      path: place.path,
      slot: place.slot,
      header,
      sizes: sizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 },
    },
    async (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      let ticks = 0;
      const entries = new EntryRepository({
        db,
        masterKey: masterKeyFor(slotIndex),
        vaultId,
        clock: new HybridLogicalClock(
          new Uint8Array(16).fill(slotIndex + 1),
          () => 1_756_000_000_000 + ticks++,
        ),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      });
      const blobs = new BlobRepository({
        db,
        blobKey: deriveFromMasterKey(masterKeyFor(slotIndex), 'blob'),
        vaultId,
        randomBytes,
        nowMs: () => 1_756_000_000_000,
      });
      const notebooks = new NotebookRepository({
        db,
        masterKey: masterKeyFor(slotIndex),
        vaultId,
        clock: new HybridLogicalClock(
          new Uint8Array(16).fill(slotIndex + 1),
          () => 1_756_000_000_000 + ticks++,
        ),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
        entries,
      });
      const runs = logs.get(slotIndex) ?? new ImportRunLog({ randomBytes, nowMs: () => 1_756_000_000_000 + ticks });
      logs.set(slotIndex, runs);
      const fields = new FieldRepository({
        db,
        masterKey: masterKeyFor(slotIndex),
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(slotIndex + 1), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
        entries,
      });
      const pins = new PinRepository({
        db,
        masterKey: masterKeyFor(slotIndex),
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(slotIndex + 1), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      });
      return await run(entries, blobs, notebooks, runs, fields, pins);
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

const roomy = (
  entries: EntryRepository,
  blobs: BlobRepository,
  notebooks: NotebookRepository,
): ImportContext => ({
  entries,
  blobs,
  notebooks,
  nowMs: () => 1_758_000_000_000,
  capacity: (): VaultCapacity => ({
    usedBytes: 0,
    regionBytes: 10_000_000,
    maxAttachmentBytes: 1_000_000,
    boundBy: 'wal',
  }),
});

const valuesIn = (entries: EntryRepository): Record<string, unknown>[] =>
  entries.list({ limit: 50, offset: 0, deleted: false }).map((e) => ({ ...fieldValuesOf(entries.get(e.docId)!.bodyState) }));

describe.skipIf(!addonBuilt)('custom fields through an import', () => {
  const dayone = (zip: string): string => join(here, '..', '..', '..', 'fixtures', 'markdown', 'dayone', zip);
  const context = (
    entries: EntryRepository,
    blobs: BlobRepository,
    notebooks: NotebookRepository,
    runs: ImportRunLog,
    fields: FieldRepository,
  ): ImportContext => ({
    ...roomy(entries, blobs, notebooks),
    capacity: (): VaultCapacity => ({ usedBytes: 0, regionBytes: 100_000_000, maxAttachmentBytes: 8_000_000, boundBy: 'wal' }),
    runs,
    fields,
  });
  const open = (zip: string, entries: EntryRepository) =>
    openImportSource(dayone(zip), { app: 'dayone', password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });

  it('Day One: offers its details as fields, makes them, and puts each value under its field', async () => {
    const outcome = await withRepos(0, async (entries, blobs, notebooks, runs, fields) => {
      const source = await open('selected-entries-without-media.zip', entries);
      const review = await reviewImport(source, context(entries, blobs, notebooks, runs, fields));
      const report = await commitImport(source, context(entries, blobs, notebooks, runs, fields));
      const made = fields.list();
      return { review: review.fields, report, made, values: valuesIn(entries) };
    });
    expect(outcome.review.map((f) => [f.name, f.type, f.entries, f.match])).toEqual([
      ['Time zone', 'text', 2, null],
      ['Device', 'text', 2, null],
    ]);
    expect(outcome.report.fieldsCreated).toBe(2);
    expect(outcome.made.map((f) => f.name)).toEqual(['Time zone', 'Device']);
    const zone = hex(outcome.made[0]!.fieldId);
    const device = hex(outcome.made[1]!.fieldId);
    for (const values of outcome.values) {
      expect(values[zone]).toBe('Europe/London');
      expect(String(values[device])).toContain('Desktop');
    }
  }, 300_000);

  it('a re-run finds the same fields, writes nothing and makes nothing', async () => {
    const outcome = await withRepos(0, async (entries, blobs, notebooks, runs, fields) => {
      const source = await open('selected-entries-without-media.zip', entries);
      const review = await reviewImport(source, context(entries, blobs, notebooks, runs, fields));
      const report = await commitImport(source, context(entries, blobs, notebooks, runs, fields));
      return { matches: review.fields.map((f) => f.match?.same), report, count: fields.list().length };
    });
    expect(outcome.matches).toEqual([true, true]);
    expect(outcome.report).toMatchObject({ entriesWritten: 0, fieldsCreated: 0, runId: null });
    expect(outcome.count).toBe(2);
  }, 300_000);

  it('puts values into a field of the journal’s own, and leaves one out when asked', async () => {
    const outcome = await withRepos(1, async (entries, blobs, notebooks, runs, fields) => {
      const mine = fields.create({ name: 'Where I was', type: 'text', options: [], scope: { kind: 'all' } });
      const source = await open('selected-entries-without-media.zip', entries);
      const review = await reviewImport(source, context(entries, blobs, notebooks, runs, fields));
      const [zone, device] = review.fields;
      const report = await commitImport(source, context(entries, blobs, notebooks, runs, fields), {
        entries: new Set(review.entries.map((e) => e.id)),
        notebooks: new Set(review.notebooks.map((n) => n.id)),
        attachments: new Set(),
        fields: new Map([
          [zone!.id, { kind: 'into', fieldId: hex(mine) }],
          [device!.id, { kind: 'leave' }],
        ]),
      });
      return { report, names: fields.list().map((f) => f.name), values: valuesIn(entries), mine: hex(mine) };
    });
    expect(outcome.report.fieldsCreated).toBe(0);
    expect(outcome.names).toEqual(['Where I was']);
    for (const values of outcome.values) expect(values).toEqual({ [outcome.mine]: 'Europe/London' });
  }, 300_000);

  it('refuses to put values into a field of another type, writing nothing', async () => {
    const outcome = await withRepos(2, async (entries, blobs, notebooks, runs, fields) => {
      const rating = fields.create({ name: 'Rating', type: 'rating', options: [], scope: { kind: 'all' } });
      const source = await open('selected-entries-without-media.zip', entries);
      const review = await reviewImport(source, context(entries, blobs, notebooks, runs, fields));
      const refused = await commitImport(source, context(entries, blobs, notebooks, runs, fields), {
        entries: new Set(review.entries.map((e) => e.id)),
        notebooks: new Set(),
        attachments: new Set(),
        fields: new Map([[review.fields[0]!.id, { kind: 'into', fieldId: hex(rating) }]]),
      }).then(
        () => 'written',
        (error: unknown) => (error as { reason?: string }).reason ?? String(error),
      );
      return { refused, written: entries.list({ limit: 50, offset: 0, deleted: false }).length };
    });
    expect(outcome).toEqual({ refused: 'in-use', written: 0 });
  }, 300_000);

  it('an undo takes back the fields the run made, and keeps one the person has used since', async () => {
    const outcome = await withRepos(3, async (entries, blobs, notebooks, runs, fields) => {
      const source = await open('selected-entries-without-media.zip', entries);
      const report = await commitImport(source, context(entries, blobs, notebooks, runs, fields));
      const [zone] = fields.list();
      const own = entries.create({ title: 'Mine', bodyState: encodeState(newDocument()), notebookId: notebooks.ensureHome() });
      entries.update(own, { bodyState: withFieldValues(entries.get(own)!.bodyState, { [hex(zone!.fieldId)]: 'Europe/Lisbon' })! });
      const undone = undoImport(unhexed(report.runId!), { entries, blobs, notebooks, runs, fields });
      return { undone, names: fields.list().map((f) => f.name) };
    });
    expect(outcome.undone).toMatchObject({ deleted: 2 });
    expect(outcome.names).toEqual(['Time zone']);
  }, 300_000);

  it('a Wrenmi Journal export brings its fields back under the same ids, scoped to the notebooks it made', async () => {
    const exportPath = join(workspace, 'with-fields.zip');
    const source = await withRepos(4, async (entries, blobs, notebooks, _runs, fields) => {
      const travel = notebooks.create({ title: 'Travel', parentId: null });
      const mood = fields.create({ name: 'Mood', type: 'choice', options: ['calm', 'tired'], scope: { kind: 'all' } });
      const place = fields.create({ name: 'Place', type: 'place', options: [], scope: { kind: 'notebooks', notebookIds: [hex(travel)] } });
      const docId = entries.create({ title: 'Lisbon', bodyState: encodeState(newDocument()), notebookId: travel });
      entries.update(docId, {
        bodyState: withFieldValues(entries.get(docId)!.bodyState, {
          [hex(mood)]: 'calm',
          [hex(place)]: { name: 'Belém', locality: 'Lisbon' },
        })!,
      });
      await writeExport(
        { destination: exportPath, format: 'json', packaging: 'zip', encrypted: false },
        { entries, blobs, notebooks, fields, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      );
      return { docId, mood: hex(mood), place: hex(place) };
    });

    const target = await withRepos(5, async (entries, blobs, notebooks, runs, fields) => {
      const opened = await openImportSource(exportPath, { app: 'wrenmi', password: PASSWORD, argon2id });
      const report = await commitImport(opened, context(entries, blobs, notebooks, runs, fields));
      const travel = notebooks.list().find((n) => n.title === 'Travel')!;
      return {
        report,
        fields: fields.list().map((f) => ({ id: hex(f.fieldId), name: f.name, type: f.type, options: f.options, scope: f.scope })),
        values: fieldValuesOf(entries.get(source.docId)!.bodyState),
        travel: hex(travel.docId),
      };
    });
    expect(target.report.fieldsCreated).toBe(2);
    expect(target.fields).toEqual([
      { id: source.mood, name: 'Mood', type: 'choice', options: ['calm', 'tired'], scope: { kind: 'all' } },
      { id: source.place, name: 'Place', type: 'place', options: [], scope: { kind: 'notebooks', notebookIds: [target.travel] } },
    ]);
    expect(target.values).toEqual({ [source.mood]: 'calm', [source.place]: { name: 'Belém', locality: 'Lisbon' } });
  }, 300_000);
});

describe.skipIf(!addonBuilt)('pins through an import', () => {
  const dayone = (zip: string): string => join(here, '..', '..', '..', 'fixtures', 'markdown', 'dayone', zip);
  const context = (
    entries: EntryRepository,
    blobs: BlobRepository,
    notebooks: NotebookRepository,
    runs: ImportRunLog,
    fields: FieldRepository,
    pins: PinRepository,
  ): ImportContext => ({
    ...roomy(entries, blobs, notebooks),
    capacity: (): VaultCapacity => ({ usedBytes: 0, regionBytes: 100_000_000, maxAttachmentBytes: 8_000_000, boundBy: 'wal' }),
    runs,
    fields,
    pins,
  });

  const pinnedDayOne = (): string => {
    const members = readZip(readFileSync(dayone('selected-entries-without-media.zip'))).map((m) => {
      if (m.path !== 'Journal.json') return m;
      const journal = JSON.parse(Buffer.from(m.bytes).toString('utf8')) as { entries: Record<string, unknown>[] };
      journal.entries[0]!['isPinned'] = true;
      return { path: m.path, bytes: utf8(JSON.stringify(journal)) };
    });
    const path = join(workspace, `pinned-dayone-${String(Date.now())}.zip`);
    writeFileSync(path, writeZip(members));
    return path;
  };
  const open = (path: string, entries: EntryRepository) =>
    openImportSource(path, { app: 'dayone', password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });

  it('Day One: pins what it pinned unless told otherwise, makes no Pinned field, and an undo takes the pin back', async () => {
    const path = pinnedDayOne();
    const outcome = await withRepos(6, async (entries, blobs, notebooks, runs, fields, pins) => {
      const source = await open(path, entries);
      const review = await reviewImport(source, context(entries, blobs, notebooks, runs, fields, pins));
      const report = await commitImport(source, context(entries, blobs, notebooks, runs, fields, pins));
      const pinned = pins.list();
      undoImport(unhexed(report.runId!), { entries, notebooks, blobs, runs, fields });
      return { offered: review.fields.find((f) => f.name === 'Pinned'), pinned, made: fields.list().map((f) => f.name), after: pins.stored() };
    });
    expect(outcome.offered).toMatchObject({ pins: true, entries: 1 });
    expect(outcome.pinned).toHaveLength(1);
    expect(outcome.pinned[0]).toMatchObject({ type: 'pin', kind: 'entry' });
    expect(outcome.made).not.toContain('Pinned');
    expect(outcome.after).toEqual([]);
  }, 300_000);

  it('Day One: pins nothing when *Pinned* is left out', async () => {
    const path = pinnedDayOne();
    const outcome = await withRepos(7, async (entries, blobs, notebooks, runs, fields, pins) => {
      const source = await open(path, entries);
      const review = await reviewImport(source, context(entries, blobs, notebooks, runs, fields, pins));
      const pinnedField = review.fields.find((f) => f.name === 'Pinned')!;
      await commitImport(source, context(entries, blobs, notebooks, runs, fields, pins), {
        entries: new Set(review.entries.map((e) => e.id)),
        notebooks: new Set(review.notebooks.map((n) => n.id)),
        attachments: new Set(),
        fields: new Map([[pinnedField.id, { kind: 'leave' }]]),
      });
      return { pinned: pins.list(), made: fields.list().map((f) => f.name) };
    });
    expect(outcome.pinned).toEqual([]);
    expect(outcome.made).not.toContain('Pinned');
  }, 300_000);

  it('a Wrenmi Journal export carries its pins, groups and colours, and an import pins the same entry, its copy of the notebook, and the group by name', async () => {
    const exportPath = join(workspace, 'with-pins.zip');
    const source = await withRepos(8, async (entries, blobs, notebooks, _runs, fields, pins) => {
      const travel = notebooks.create({ title: 'Travel', parentId: null });
      const docId = entries.create({ title: 'Lisbon', bodyState: encodeState(newDocument()), notebookId: travel });
      const later = entries.create({ title: 'Porto', bodyState: encodeState(newDocument()), notebookId: travel });
      entries.create({ title: 'Not pinned', bodyState: encodeState(newDocument()), notebookId: travel });
      pins.pin(docId);
      pins.pin(travel);
      const group = pins.createGroup('By Thursday');
      pins.pin(later, group);
      pins.setColour({ kind: 'pin', docId: hex(docId) }, 'fern');
      pins.setColour({ kind: 'group', groupId: group }, 'amethyst');
      await writeExport(
        { destination: exportPath, format: 'json', packaging: 'zip', encrypted: false },
        { entries, blobs, notebooks, fields, pins, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      );
      return { docId: hex(docId), later: hex(later) };
    });

    const target = await withRepos(9, async (entries, blobs, notebooks, runs, fields, pins) => {
      const opened = await openImportSource(exportPath, { app: 'wrenmi', password: PASSWORD, argon2id });
      await commitImport(opened, context(entries, blobs, notebooks, runs, fields, pins));
      const travel = notebooks.list().find((n) => n.title === 'Travel')!;
      const pinned = pins.list();
      return {
        pinned: pinned.map((i) => (i.type === 'pin' ? [i.docId, i.kind] : [i.name, i.pins.map((p) => p.docId)])),
        colours: pinned.map((i) => i.colour),
        travel: hex(travel.docId),
      };
    });
    expect(target.pinned).toEqual([
      [source.docId, 'entry'],
      [target.travel, 'notebook'],
      ['By Thursday', [source.later]],
    ]);
    expect(target.colours).toEqual(['fern', null, 'amethyst']);
  }, 300_000);
});

describe.skipIf(!addonBuilt)('an Obsidian vault into a journal', () => {
  const obsidian = (name: string): string => join(here, '..', '..', '..', 'fixtures', 'markdown', 'obsidian', name);
  const context = (
    entries: EntryRepository,
    blobs: BlobRepository,
    notebooks: NotebookRepository,
    runs: ImportRunLog,
    fields: FieldRepository,
    pins: PinRepository,
  ): ImportContext => ({
    ...roomy(entries, blobs, notebooks),
    capacity: (): VaultCapacity => ({ usedBytes: 0, regionBytes: 100_000_000, maxAttachmentBytes: 8_000_000, boundBy: 'wal' }),
    runs,
    fields,
    pins,
  });
  const open = (path: string, entries: EntryRepository, password = '') =>
    openImportSource(path, { app: 'obsidian', password: utf8(password), argon2id, idFor: (s) => entries.importIdFor(s) });

  it('brings the locked zip in: its links reach the entries made, its bookmarks are pins, and a re-run adds nothing', async () => {
    const outcome = await withRepos(10, async (entries, blobs, notebooks, runs, fields, pins) => {
      const first = await commitImport(await open(obsidian('vault-locked-password1.zip'), entries, 'password1'), context(entries, blobs, notebooks, runs, fields, pins));
      const deep = entries.list().find((e) => e.title === 'a note here')!;
      const linked = [...markdown.stateToMarkdown(entries.get(deep.docId)!.bodyState).markdown.matchAll(/wrenmi:entry\/([0-9a-f]{32})/g)].map(
        (m) => entries.get(unhexed(m[1]!))?.title ?? null,
      );
      const pinned = pins.list().map((p) => (p.type === 'pin' ? [p.kind, p.kind === 'entry' ? entries.get(unhexed(p.docId))?.title : notebooks.list().find((n) => hex(n.docId) === p.docId)?.title] : ['group']));
      const again = await commitImport(await open(obsidian('vault-locked-password1.zip'), entries, 'password1'), context(entries, blobs, notebooks, runs, fields, pins));
      return { first, again, linked, pinned, pinsAfter: pins.list().length };
    });
    expect(outcome.first).toMatchObject({ entriesWritten: 3, notebooksCreated: 6 });
    expect(outcome.linked).toEqual(['somethingInteresting']);
    expect(outcome.pinned).toEqual([
      ['entry', 'entry that references whole content of other wiki'],
      ['entry', 'a note here'],
      ['notebook', 'another folder'],
    ]);
    expect(outcome.again).toMatchObject({ entriesWritten: 0 });
    expect(outcome.pinsAfter).toBe(3);
  }, 300_000);

  it('folds a vault twelve folders deep into the journal’s ten levels', async () => {
    const root = join(workspace, `deep-vault-${String(Date.now())}`);
    const levels = Array.from({ length: 12 }, (_, i) => `L${String(i + 1)}`);
    mkdirSync(join(root, ...levels), { recursive: true });
    writeFileSync(join(root, ...levels, 'Bottom.md'), 'At the bottom.');
    const outcome = await withRepos(11, async (entries, blobs, notebooks, runs, fields, pins) => {
      await commitImport(await open(root, entries), context(entries, blobs, notebooks, runs, fields, pins));
      const all = notebooks.list();
      const byId = new Map(all.map((n) => [hex(n.docId), n]));
      const depth = (n: (typeof all)[number]): number => (n.parentId === null ? 1 : 1 + depth(byId.get(hex(n.parentId))!));
      const bottom = entries.list().find((e) => e.title === 'Bottom')!;
      const home = byId.get(hex(bottom.notebookId!))!;
      return { deepest: Math.max(...all.map(depth)), home: home.title, homeDepth: depth(home) };
    });
    expect(outcome.deepest).toBeLessThanOrEqual(10);
    expect(outcome.homeDepth).toBe(10);
    expect(outcome.home).toContain(' / L12');
  }, 300_000);
});

describe.skipIf(!addonBuilt)('Joplin into a journal', () => {
  const joplin = (...parts: string[]): string => join(here, '..', '..', '..', 'fixtures', 'markdown', 'joplin', ...parts);
  const context = (
    entries: EntryRepository,
    blobs: BlobRepository,
    notebooks: NotebookRepository,
    runs: ImportRunLog,
    fields: FieldRepository,
    pins: PinRepository,
  ): ImportContext => ({
    ...roomy(entries, blobs, notebooks),
    capacity: (): VaultCapacity => ({ usedBytes: 0, regionBytes: 100_000_000, maxAttachmentBytes: 8_000_000, boundBy: 'wal' }),
    runs,
    fields,
    pins,
  });
  const open = (path: string, entries: EntryRepository, password = '') =>
    openImportSource(path, { app: 'joplin', password: utf8(password), argon2id, idFor: (s) => entries.importIdFor(s) });

  it('brings Joplin’s encrypted sync folder in with its password: every note, and every picture decrypted into the journal', async () => {
    const outcome = await withRepos(13, async (entries, blobs, notebooks, runs, fields, pins) => {
      const first = await commitImport(await open(joplin('e2ee-on', 'sync.zip'), entries, 'password1'), context(entries, blobs, notebooks, runs, fields, pins));
      const note = entries.list().find((e) => e.title === 'a new note here')!;
      const text = markdown.stateToMarkdown(entries.get(note.docId)!.bodyState).markdown;
      const again = await commitImport(await open(joplin('e2ee-on', 'sync.zip'), entries, 'password1'), context(entries, blobs, notebooks, runs, fields, pins));
      return { first, again, text };
    });
    expect(outcome.first).toMatchObject({ entriesWritten: 7, attachmentsWritten: 4, attachmentsMissing: 0 });
    expect(outcome.text).toMatch(/!\[Screenshot 2026-10-26 at 09\.36\.10\.png\]\(wrenmi:[0-9a-f]{32}\)/);
    expect(outcome.again).toMatchObject({ entriesWritten: 0 });
  }, 300_000);

  it('brings the export file with its picture and tags, then the profile adds only what the export did not have', async () => {
    const outcome = await withRepos(12, async (entries, blobs, notebooks, runs, fields, pins) => {
      const jex = await commitImport(await open(joplin('e2ee-on', 'export.jex'), entries), context(entries, blobs, notebooks, runs, fields, pins));
      const note = entries.list().find((e) => e.title === 'a new note here')!;
      const text = markdown.stateToMarkdown(entries.get(note.docId)!.bodyState).markdown;
      const privacy = entries.list().find((e) => e.title === '5. Joplin Privacy Policy')!;
      const profile = await commitImport(await open(joplin('e2ee-on', 'profile'), entries), context(entries, blobs, notebooks, runs, fields, pins));
      const again = await commitImport(await open(joplin('e2ee-on', 'profile'), entries), context(entries, blobs, notebooks, runs, fields, pins));
      return { jex, profile, again, text, tags: privacy.tags, titles: notebooks.list().map((n) => n.title) };
    });
    expect(outcome.jex).toMatchObject({ entriesWritten: 3, attachmentsWritten: 1, attachmentsMissing: 0 });
    expect(outcome.text).toMatch(/!\[Screenshot 2026-10-26 at 09\.36\.10\.png\]\(wrenmi:[0-9a-f]{32}\)/);
    expect([...outcome.tags].sort()).toEqual(['another-tag', 'onetag']);
    expect(outcome.titles).toEqual(expect.arrayContaining(['😘 Folder notebook with emoji', '🤑 deeper level of notebook']));
    expect(outcome.profile).toMatchObject({ entriesWritten: 4, attachmentsMissing: 3 });
    expect(outcome.again).toMatchObject({ entriesWritten: 0 });
  }, 300_000);

  it('puts Joplin’s to-dos into the fields doing those jobs here, whatever they are called, and makes the rest with the job', async () => {
    const outcome = await withRepos(14, async (entries, blobs, notebooks, runs, fields, pins) => {
      const roles = fields.ensureRoles();
      fields.update(roles.due, { name: 'Deadline' });
      fields.remove(roles.done);
      const ids = { todo: 'a'.repeat(32), done: 'b'.repeat(32), due: 'c'.repeat(32) };
      const source = {
        app: 'joplin' as const,
        journal: {
          exportedAt: null,
          notebooks: [],
          fields: [
            { id: ids.todo, name: 'To-do', type: 'yesno' as const, options: [], scope: { kind: 'all' as const }, role: 'todo' as const },
            { id: ids.done, name: 'Done', type: 'yesno' as const, options: [], scope: { kind: 'all' as const }, role: 'done' as const },
            { id: ids.due, name: 'Due', type: 'date' as const, options: [], scope: { kind: 'all' as const }, role: 'due' as const },
          ],
          entries: [
            {
              docId: unhexed('d'.repeat(32)),
              title: 'Call back',
              bodyState: withFieldValues(encodeState(newDocument()), { [ids.todo]: true, [ids.done]: true, [ids.due]: '2024-03-22' })!,
              tags: [],
              createdAt: 1,
              updatedAt: 1,
              deletedAt: null,
              attachments: [],
              notebookId: null,
            },
          ],
          attachments: [],
        },
        read: () => Promise.resolve(undefined),
        has: () => Promise.resolve(false),
      };
      const review = await reviewImport(source, context(entries, blobs, notebooks, runs, fields, pins));
      await commitImport(source, context(entries, blobs, notebooks, runs, fields, pins));
      const listed = fields.list();
      const [entry] = entries.list({});
      return {
        matches: review.fields.map((f) => f.match?.name ?? null),
        listed: listed.map((f) => [f.name, f.role ?? null]),
        values: fieldValuesOf(entries.get(entry!.docId)!.bodyState),
        roles: Object.fromEntries(listed.filter((f) => f.role !== undefined).map((f) => [f.role, hex(f.fieldId)])),
      };
    });
    expect(outcome.matches).toEqual(['To-do', null, 'Deadline']);
    expect(outcome.listed).toEqual([
      ['To-do', 'todo'],
      ['Deadline', 'due'],
      ['Done', 'done'],
    ]);
    expect(outcome.values).toEqual({ [outcome.roles['todo']!]: true, [outcome.roles['done']!]: true, [outcome.roles['due']!]: '2024-03-22' });
  }, 300_000);

  it('makes a field with how it was shown where it came from: its name before the value, and its icon', async () => {
    const outcome = await withRepos(15, async (entries, blobs, notebooks, runs, fields, pins) => {
      const id = 'e'.repeat(32);
      const source = {
        app: 'wrenmi' as const,
        journal: {
          exportedAt: null,
          notebooks: [],
          fields: [{ id, name: 'Energy', type: 'number' as const, options: [], scope: { kind: 'all' as const }, showName: true as const, icon: 'lucide:zap' }],
          entries: [
            {
              docId: unhexed('f'.repeat(32)),
              title: 'A good day',
              bodyState: withFieldValues(encodeState(newDocument()), { [id]: 8 })!,
              tags: [],
              createdAt: 1,
              updatedAt: 1,
              deletedAt: null,
              attachments: [],
              notebookId: null,
            },
          ],
          attachments: [],
        },
        read: () => Promise.resolve(undefined),
        has: () => Promise.resolve(false),
      };
      await commitImport(source, context(entries, blobs, notebooks, runs, fields, pins));
      return fields.list().map((f) => [f.name, f.showName ?? false, f.icon ?? null]);
    });
    expect(outcome).toEqual([['Energy', true, 'lucide:zap']]);
  }, 300_000);
});

function unhexed(text: string): Uint8Array {
  return Uint8Array.from(text.match(/../g) ?? [], (b) => parseInt(b, 16));
}
