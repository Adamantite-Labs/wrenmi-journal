import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as Y from 'yjs';

import {
  ENTRY_META_FIELD,
  FIELDS_MAP,
  IMPORTED_KEY,
  HybridLogicalClock,
  THUMBNAIL_KEY,
  attachmentIdsIn,
  bodyFragment,
  deriveFromMasterKey,
  documentFrom,
  encodeState,
  hex,
  markdown,
  newDocument,
  utf8,
  withIcon,
  previewOf,
  repointLinks,
  type Argon2idFn,
} from '@wrenmi/core';
import {
  BlobRepository,
  EntryRepository,
  NotebookRepository,
  IconRepository,
  migrate,
  ensureVaultId,
} from '@wrenmi/db';
import { IMPORT_SOURCES } from '@wrenmi/api-contract';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';
import type { SqlDriver } from '@wrenmi/db';

import { writeExport } from './export.js';
import { journalPlaceholder } from './import-dayone.js';
import { connectDayOneJournal, reconnectDayOneLinks, waitingDayOneJournals } from './import-dayone-links.js';
import { ImportRunLog } from './import-runs.js';
import { combineSources, openImportSource } from './import-source.js';
import { commitImport, planImport, reviewImport, undoImport, type ImportContext, type VaultCapacity } from './import.js';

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
    const created = createContainer(randomBytes, { regionBytes: containers.length >= 2 ? 16 * 1024 * 1024 : 512 * 1024 });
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
  workspace = mkdtempSync(join(scratch, 'import-roundtrip-'));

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
    icons: IconRepository,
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
      const icons = new IconRepository({
        db,
        masterKey: masterKeyFor(slotIndex),
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(slotIndex + 1), () => 1_756_000_000_000 + ticks++),
        randomBytes,
        nowMs: () => 1_756_000_000_000 + ticks,
      });
      return await run(entries, blobs, notebooks, runs, icons);
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

function bodyWithImage(text: string, blobId: string): Uint8Array {
  const doc = newDocument();
  const fragment = bodyFragment(doc);
  doc.transact(() => {
    const first = new Y.XmlElement('paragraph');
    first.insert(0, [new Y.XmlText(text)]);
    const image = new Y.XmlElement('attachmentImage');
    image.setAttribute('blobId', blobId);
    const last = new Y.XmlElement('paragraph');
    last.insert(0, [new Y.XmlText('and afterwards.')]);
    fragment.insert(0, [first, image, last]);
  });
  return encodeState(doc);
}

const newDocumentState = (): Uint8Array => encodeState(newDocument());

const PHOTO = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 4, 5, 6, 7, 8, 9]);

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

describe.skipIf(!addonBuilt)('one vault into another', () => {
  it('moves entries and photographs between two real vaults', async () => {
    const exportPath = join(workspace, 'from-slot-0');

    const sourceBlobId = await withRepos(0, (entries, blobs, notebooks) => {
      const stored = blobs.put(PHOTO, 'image/jpeg');
      const id = hex(stored.blobId);
      const travel = notebooks.create({ title: 'Travel', parentId: null });
      entries.create({
        title: 'A day worth keeping',
        bodyState: bodyWithImage('It rained,', id),
        tags: ['weather'],
        notebookId: travel,
      });
      return id;
    });

    await withRepos(0, async (entries, blobs, notebooks) =>
      writeExport(
        { destination: exportPath, format: 'json', encrypted: true, packaging: 'folder' },
        { entries, blobs, notebooks, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      ),
    );

    const outcome = await withRepos(1, async (entries, blobs, notebooks) => {
      const source = await openImportSource(exportPath, { app: 'wrenmi', password: PASSWORD, argon2id });
      const context = roomy(entries, blobs, notebooks);
      const plan = await planImport(source, context);
      const report = await commitImport(source, context);
      return {
        plan,
        report,
        entries: entries.list({ limit: 50, offset: 0, deleted: false }),
        notebooks: notebooks.list(),
      };
    });

    expect(outcome.plan.entriesNew).toBe(1);
    const dated = outcome.notebooks.find((n) => n.title === outcome.report.notebookTitle);
    const travel = outcome.notebooks.find((n) => n.title === 'Travel');
    expect(outcome.report.notebookTitle).toMatch(/^Imported from Wrenmi Journal \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}:\d{2}$/u);
    expect(dated?.parentId).toBeNull();
    expect(travel?.parentId).toEqual(dated?.docId);
    expect(outcome.entries[0]?.notebookId).toEqual(travel?.docId);
    expect(outcome.report.entriesWritten).toBe(1);
    expect(outcome.report.attachmentsWritten).toBe(1);
    expect(outcome.entries).toHaveLength(1);
    expect(outcome.entries[0]?.title).toBe('A day worth keeping');

    await withRepos(1, (entries, blobs) => {
      const stored = blobs.list();
      expect(stored).toHaveLength(1);
      const localId = hex(stored[0]!.blobId);
      expect(localId).not.toBe(sourceBlobId);

      const written = entries.get(outcome.entries[0]!.docId);
      expect(attachmentIdsIn(written!.bodyState)).toEqual([localId]);

      expect(stored[0]!.references, 'an imported photograph is referenced by nothing').toBe(1);
      expect(blobs.entriesShowing(stored[0]!.blobId).map(hex)).toEqual([
        hex(outcome.entries[0]!.docId),
      ]);
    });
  }, 300_000);

  it('takes one notebook out and into another journal, encrypted or as Markdown, with nothing from beside it', async () => {
    const LINKED = (to: Uint8Array): Uint8Array => {
      const doc = newDocument();
      markdown.writeFragment(bodyFragment(doc), {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'See ' }, { type: 'wrenmiLink', attrs: { kind: 'entry', docId: hex(to) } }] }],
      });
      return encodeState(doc);
    };
    const made = await withRepos(24, (entries, blobs, notebooks) => {
      const kitchen = notebooks.create({ title: 'Kitchen renovation', parentId: null });
      const tiles = notebooks.create({ title: 'Tiles', parentId: kitchen });
      const garden = notebooks.create({ title: 'Garden', parentId: null });
      const roses = entries.create({ title: 'Roses', bodyState: bodyWithImage('Red,', hex(blobs.put(PHOTO, 'image/jpeg').blobId)), tags: [], notebookId: garden });
      entries.create({ title: 'Plan', bodyState: LINKED(roses), tags: ['house'], notebookId: kitchen });
      entries.create({ title: 'Grout', bodyState: newDocumentState(), tags: [], notebookId: tiles });
      return { kitchen };
    });
    for (const format of ['json', 'markdown'] as const) {
      const out = join(workspace, `one-notebook.${format}`);
      const report = await withRepos(24, async (entries, blobs, notebooks) =>
        writeExport(
          { destination: out, format, encrypted: format === 'json', packaging: 'folder', notebookId: made.kitchen },
          { entries, blobs, notebooks, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
        ),
      );
      expect(report.linksOut).toBe(1);
      const back = await withRepos(format === 'json' ? 25 : 26, async (entries, blobs, notebooks) => {
        const source = await openImportSource(out, {
          app: format === 'json' ? 'wrenmi' : 'markdown',
          password: format === 'json' ? PASSWORD : new Uint8Array(0),
          argon2id,
          idFor: (s) => entries.importIdFor(s),
        });
        const result = await commitImport(source, roomy(entries, blobs, notebooks));
        const byId = new Map(notebooks.list().map((n) => [hex(n.docId), n]));
        const pathOf = (id: Uint8Array | null): string => {
          const parts: string[] = [];
          for (let at = id === null ? undefined : byId.get(hex(id)); at !== undefined; at = at.parentId === null ? undefined : byId.get(hex(at.parentId))) parts.unshift(at.title);
          return parts.slice(1).join(' / ');
        };
        const all = entries.list({ limit: 50, offset: 0, deleted: false });
        return {
          result,
          stored: blobs.list().length,
          where: Object.fromEntries(all.map((e) => [e.title, pathOf(entries.get(e.docId)!.notebookId)])),
          plan: markdown.stateToMarkdown(entries.get(all.find((e) => e.title === 'Plan')!.docId)!.bodyState).markdown,
        };
      });
      expect(back.where, format).toEqual({ Plan: 'Kitchen renovation', Grout: 'Kitchen renovation / Tiles' });
      expect(back.stored, format).toBe(0);
      expect(back.plan.trim(), format).toBe('See Roses');
    }
  }, 300_000);

  it('carries the icons of a notebook and an entry out and into another vault', async () => {
    const exportPath = join(workspace, 'icons-from-slot-40');
    await withRepos(40, (entries, _blobs, notebooks, _runs, icons) => {
      const travel = notebooks.create({ title: 'Travel', parentId: null });
      icons.setNotebookIcon(travel, 'lucide:plane');
      entries.create({ title: 'Lisbon', bodyState: withIcon(newDocumentState(), 'emoji:🌞').state, tags: [], notebookId: travel });
    });
    await withRepos(40, async (entries, blobs, notebooks, _runs, icons) =>
      writeExport(
        { destination: exportPath, format: 'json', encrypted: true, packaging: 'folder' },
        { entries, blobs, notebooks, icons, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      ),
    );
    const outcome = await withRepos(41, async (entries, blobs, notebooks, _runs, icons) => {
      const source = await openImportSource(exportPath, { app: 'wrenmi', password: PASSWORD, argon2id });
      await commitImport(source, { ...roomy(entries, blobs, notebooks), icons });
      const travel = notebooks.list().find((n) => n.title === 'Travel')!;
      const lisbon = entries.list({ limit: 10, offset: 0, deleted: false }).find((e) => e.title === 'Lisbon')!;
      return { notebook: icons.notebooks()[hex(travel.docId)], entry: previewOf(entries.get(lisbon.docId)!.bodyState).icon };
    });
    expect(outcome).toEqual({ notebook: 'lucide:plane', entry: 'emoji:🌞' });
  }, 300_000);

  it('keeps the photograph where it was in the entry, not at the end', async () => {
    await withRepos(1, (entries) => {
      const only = entries.list({ limit: 1, offset: 0, deleted: false })[0]!;
      const state = entries.get(only.docId)!.bodyState;
      const doc = new Y.Doc();
      Y.applyUpdate(doc, state);
      const kinds = [...bodyFragment(doc).toArray()].map((node) =>
        node instanceof Y.XmlElement ? node.nodeName : 'text',
      );
      expect(kinds).toEqual(['paragraph', 'attachmentImage', 'paragraph']);
    });
  }, 120_000);

  it('running it again writes nothing and duplicates nothing', async () => {
    const exportPath = join(workspace, 'from-slot-0');
    const report = await withRepos(1, async (entries, blobs, notebooks) => {
      const source = await openImportSource(exportPath, { app: 'wrenmi', password: PASSWORD, argon2id });
      return await commitImport(source, roomy(entries, blobs, notebooks));
    });

    expect(report.entriesWritten).toBe(0);
    expect(report.entriesSkipped).toBe(1);

    await withRepos(1, (entries, blobs) => {
      expect(entries.list({ limit: 50, offset: 0, deleted: false })).toHaveLength(1);
      expect(blobs.list()).toHaveLength(1);
    });
  }, 300_000);

  it('imports a readable zip as well as an archive', async () => {
    const zipPath = join(workspace, 'readable.zip');
    await withRepos(0, async (entries, blobs, notebooks) =>
      writeExport(
        { destination: zipPath, format: 'json', encrypted: false, packaging: 'zip' },
        { entries, blobs, notebooks, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      ),
    );

    const report = await withRepos(2, async (entries, blobs, notebooks) => {
      const source = await openImportSource(zipPath, { app: 'wrenmi', password: PASSWORD, argon2id });
      return await commitImport(source, roomy(entries, blobs, notebooks));
    });

    expect(report.entriesWritten).toBe(1);
    expect(report.attachmentsWritten).toBe(1);
  }, 300_000);

  it('knows a photograph this vault already holds, under its own key, and does not store it twice', async () => {
    const exportPath = join(workspace, 'from-slot-0');
    const outcome = await withRepos(3, async (entries, blobs, notebooks) => {
      const mine = blobs.put(PHOTO, 'image/jpeg');
      const source = await openImportSource(exportPath, { app: 'wrenmi', password: PASSWORD, argon2id });
      const context = roomy(entries, blobs, notebooks);
      const review = await reviewImport(source, context);
      const report = await commitImport(source, context, {
        entries: new Set(review.entries.map((e) => e.id)),
        notebooks: new Set(),
        attachments: new Set(),
      });
      const written = entries.list({ limit: 50, offset: 0, deleted: false })[0]!;
      return {
        states: review.attachments.map((a) => a.state),
        report,
        mine: hex(mine.blobId),
        shown: attachmentIdsIn(entries.get(written.docId)!.bodyState),
        stored: blobs.list().length,
      };
    });

    expect(outcome.states).toEqual(['already-here']);
    expect(outcome.report.entriesWritten).toBe(1);
    expect(outcome.shown).toEqual([outcome.mine]);
    expect(outcome.stored).toBe(1);
  }, 300_000);
});

describe.skipIf(!addonBuilt)('a journal goes out as JSON and comes back identical', () => {
  const PICTURE = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const SECOND = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 5, 6, 7, 8]);
  const kitchenSink = readFileSync(join(here, '..', '..', '..', 'fixtures', 'markdown', 'kitchen-sink.md'), 'utf8');

  interface Snapshot {
    readonly title: string;
    readonly tags: readonly string[];
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly trashed: boolean;
    readonly body: string;
    readonly meta: unknown;
    readonly markdown: string;
    readonly versions: number;
  }

  function snapshot(entries: EntryRepository, docId: Uint8Array, rename: (text: string) => string): Snapshot {
    const entry = entries.get(docId)!;
    const doc = documentFrom(entry.bodyState);
    return {
      title: entry.title,
      tags: [...entry.tags].sort(),
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      trashed: entry.deletedAt !== null,
      body: rename(bodyFragment(doc).toJSON()),
      meta: JSON.parse(rename(JSON.stringify(doc.getMap(ENTRY_META_FIELD).toJSON()))),
      markdown: rename(markdown.stateToMarkdown(entry.bodyState).markdown),
      versions: entries.versions(docId).length,
    };
  }

  for (const [slot, shape] of [
    [5, { packaging: 'folder', encrypted: true }],
    [6, { packaging: 'zip', encrypted: false }],
  ] as const) {
    it(`every entry comes back identical from ${shape.encrypted ? 'an encrypted archive' : 'a readable zip'}`, async () => {
      const exportPath = join(workspace, `complete-${String(slot)}${shape.packaging === 'zip' ? '.zip' : ''}`);

      const source = await withRepos(4, (entries, blobs, notebooks) => {
        if (entries.list({ limit: 1, offset: 0, deleted: false }).length === 0) {
          const place = notebooks.create({ title: 'Everything', parentId: null });
          const first = hex(blobs.put(PICTURE, 'image/png').blobId);
          const second = hex(blobs.put(SECOND, 'image/png').blobId);

          const sink = entries.create({
            title: 'Kitchen sink',
            bodyState: markdown.markdownToState(kitchenSink).state,
            tags: ['all', 'of it'],
            notebookId: place,
          });
          entries.setDates(sink, { createdAt: 1_600_000_000_000, updatedAt: 1_650_000_000_000 });
          entries.update(sink, { title: 'Kitchen sink, again' }, { keepVersion: 'session' });

          const pictured = documentFrom(
            markdown.markdownToState(
              `First ![](wrenmi:${first}) then ![](wrenmi:${second}).\n\nSee <wrenmi:entry/${hex(sink)}>.\n`,
            ).state,
          );
          pictured.getMap(ENTRY_META_FIELD).set(THUMBNAIL_KEY, second);
          entries.create({ title: 'Two pictures', bodyState: encodeState(pictured), tags: [], notebookId: place });

          const binned = entries.create({
            title: 'Thrown away',
            bodyState: markdown.markdownToState('Not finished deleting this.\n').state,
            tags: ['bin'],
            notebookId: place,
          });
          entries.softDelete(binned);
        }
        const all = [
          ...entries.list({ limit: 50, offset: 0, deleted: false }),
          ...entries.list({ limit: 50, offset: 0, deleted: true }),
        ];
        return {
          ids: all.map((e) => e.docId),
          blobs: blobs.list().map((b) => hex(b.blobId)),
          snapshots: new Map(all.map((e) => [hex(e.docId), snapshot(entries, e.docId, (t) => t)])),
        };
      });
      expect(source.ids).toHaveLength(3);
      expect(source.snapshots.get(hex(source.ids.find((id) => source.snapshots.get(hex(id))!.title.startsWith('Kitchen'))!))!.versions).toBe(1);

      await withRepos(4, async (entries, blobs, notebooks) =>
        writeExport(
          { destination: exportPath, format: 'json', ...shape },
          { entries, blobs, notebooks, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
        ),
      );

      const target = await withRepos(slot, async (entries, blobs, notebooks) => {
        const opened = await openImportSource(exportPath, { app: 'wrenmi', password: PASSWORD, argon2id });
        const report = await commitImport(opened, roomy(entries, blobs, notebooks));
        const local = new Map<string, string>();
        for (const [bytes, sourceId] of [
          [PICTURE, source.blobs[0]!],
          [SECOND, source.blobs[1]!],
        ] as const) {
          const stored = blobs.list().find((b) => Buffer.from(blobs.get(b.blobId)!.bytes).equals(Buffer.from(bytes)));
          if (stored !== undefined) local.set(hex(stored.blobId), sourceId);
        }
        const back = (text: string): string => [...local].reduce((t, [mine, theirs]) => t.split(mine).join(theirs), text);
        return {
          report,
          mapped: local.size,
          snapshots: new Map(source.ids.map((id) => [hex(id), entries.get(id) === null ? null : snapshot(entries, id, back)])),
        };
      });

      expect(target.report.entriesWritten).toBe(3);
      expect(target.mapped).toBe(2);
      for (const [docId, before] of source.snapshots) {
        const after = target.snapshots.get(docId);
        expect(after, `${before.title} arrived under its own id`).not.toBeNull();
        expect({ ...after!, versions: 0 }, before.title).toEqual({ ...before, versions: 0 });
        expect(after!.versions, `${before.title}: no history travels`).toBe(0);
      }
    }, 300_000);
  }
});

describe.skipIf(!addonBuilt)('Day One into a real vault', () => {
  const dayone = (zip: string): string => join(here, '..', '..', '..', 'fixtures', 'markdown', 'dayone', zip);
  const withRuns = (entries: EntryRepository, blobs: BlobRepository, notebooks: NotebookRepository, runs: ImportRunLog): ImportContext => ({
    ...roomy(entries, blobs, notebooks),
    capacity: (): VaultCapacity => ({ usedBytes: 0, regionBytes: 100_000_000, maxAttachmentBytes: 8_000_000, boundBy: 'wal' }),
    runs,
  });
  const open = (zip: string, entries: EntryRepository) =>
    openImportSource(dayone(zip), { app: 'dayone', password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });

  it('brings the entries and their photographs, into a notebook named for the journal, and records the run', async () => {
    const outcome = await withRepos(7, async (entries, blobs, notebooks, runs) => {
      const source = await open('selected-entries-with-media.zip', entries);
      expect(source.app).toBe('dayone');
      const review = await reviewImport(source, withRuns(entries, blobs, notebooks, runs));
      const report = await commitImport(source, withRuns(entries, blobs, notebooks, runs));
      const written = entries.list({ limit: 50, offset: 0, deleted: false });
      return {
        review,
        report,
        titles: written.map((e) => e.title).sort(),
        shown: written.map((e) => attachmentIdsIn(entries.get(e.docId)!.bodyState)).flat(),
        stored: blobs.list().map((b) => hex(b.blobId)),
        tree: notebooks.list().map((n) => n.title),
        runs: runs.list(),
      };
    });
    expect(outcome.review.entries.every((e) => Object.keys(e.kept).length === 0)).toBe(true);
    expect(outcome.report).toMatchObject({ entriesWritten: 2, attachmentsWritten: 2, attachmentsMissing: 0 });
    expect(outcome.titles).toEqual(['Another title goes here', 'title of the journal goes here (with image)']);
    expect(outcome.shown.sort()).toEqual(outcome.stored.sort());
    expect(outcome.tree).toEqual(expect.arrayContaining(['Journal', outcome.report.notebookTitle]));
    expect(outcome.runs).toHaveLength(1);
    expect(outcome.runs[0]).toMatchObject({ source: 'dayone', created: 2, replaced: 0, undoneAt: null });
    expect(outcome.report.runId).toBe(hex(outcome.runs[0]!.runId));
  }, 300_000);

  it('brings nothing twice when run again', async () => {
    const report = await withRepos(7, async (entries, blobs, notebooks, runs) =>
      commitImport(await open('selected-entries-with-media.zip', entries), withRuns(entries, blobs, notebooks, runs)),
    );
    expect(report).toMatchObject({ entriesWritten: 0, entriesSkipped: 2, attachmentsWritten: 0, runId: null });
  }, 300_000);

  it('imports an export without its media, as placeholders a later run with the media fills', async () => {
    const first = await withRepos(8, async (entries, blobs, notebooks, runs) =>
      commitImport(await open('selected-entries-without-media.zip', entries), withRuns(entries, blobs, notebooks, runs)),
    );
    expect(first).toMatchObject({ entriesWritten: 2, attachmentsWritten: 0, attachmentsMissing: 2 });

    const second = await withRepos(8, async (entries, blobs, notebooks, runs) => {
      const report = await commitImport(await open('selected-entries-with-media.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const shown = entries
        .list({ limit: 50, offset: 0, deleted: false })
        .flatMap((e) => attachmentIdsIn(entries.get(e.docId)!.bodyState));
      return { report, shown, stored: blobs.list().map((b) => hex(b.blobId)) };
    });
    expect(second.report).toMatchObject({ entriesWritten: 0, attachmentsWritten: 2 });
    expect(second.shown.sort()).toEqual(second.stored.sort());
  }, 300_000);

  it('undoes a run: what it added is deleted for good, with its pictures and its notebook', async () => {
    const outcome = await withRepos(7, (entries, blobs, notebooks, runs) => {
      const [run] = runs.list();
      const one = entries.list({ limit: 50, offset: 0, deleted: false })[0]!;
      entries.softDelete(one.docId);
      const report = undoImport(run!.runId, { entries, notebooks, blobs, runs });
      return {
        report,
        live: entries.list({ limit: 50, offset: 0, deleted: false }).length,
        trashed: entries.list({ limit: 50, offset: 0, deleted: true }).length,
        stored: blobs.list().length,
        notebooks: notebooks.list().map((n) => n.title),
        trashedNotebooks: notebooks.list({ deleted: true }).map((n) => n.title),
        again: undoImport(run!.runId, { entries, notebooks, blobs, runs }),
        undoneAt: runs.list()[0]!.undoneAt,
      };
    });
    expect(outcome.report).toEqual({ deleted: 2, restored: 0, untouched: 0, done: true });
    expect(outcome.live).toBe(0);
    expect(outcome.trashed).toBe(0);
    expect(outcome.stored).toBe(0);
    expect(outcome.notebooks.some((t) => t.startsWith('Imported '))).toBe(false);
    expect(outcome.trashedNotebooks).toEqual([]);
    expect(outcome.again).toBeNull();
    expect(outcome.undoneAt).not.toBeNull();
  }, 300_000);

  it('brings the same export in again after an undo, as new entries rather than *already here*', async () => {
    const outcome = await withRepos(7, async (entries, blobs, notebooks, runs) => {
      const source = await open('selected-entries-with-media.zip', entries);
      const review = await reviewImport(source, withRuns(entries, blobs, notebooks, runs));
      const report = await commitImport(source, withRuns(entries, blobs, notebooks, runs));
      return {
        alreadyHere: review.entries.filter((e) => e.alreadyHere || e.changed).length,
        report,
        titles: entries.list({ limit: 50, offset: 0, deleted: false }).map((e) => e.title).sort(),
      };
    });
    expect(outcome.alreadyHere).toBe(0);
    expect(outcome.report).toMatchObject({ entriesWritten: 2, entriesSkipped: 0, attachmentsWritten: 2 });
    expect(outcome.titles).toEqual(['Another title goes here', 'title of the journal goes here (with image)']);
  }, 300_000);

  it('leaves no notebook behind after an undo: the dated one and every one inside it go', async () => {
    const outcome = await withRepos(10, async (entries, blobs, notebooks, runs) => {
      const names = (): string[] => notebooks.list().map((n) => n.title).sort();
      const all = (): number => notebooks.list().length + notebooks.list({ deleted: true }).length;
      const before = names();
      const source = await open('selected-entries-with-media.zip', entries);
      const report = await commitImport(source, withRuns(entries, blobs, notebooks, runs));
      const during = names();
      const undone = undoImport(unhexed(report.runId!), { entries, notebooks, blobs, runs });
      return { before, during, after: names(), inTrash: notebooks.list({ deleted: true }).map((n) => n.title), all: all(), undone };
    });
    expect(outcome.during.length).toBeGreaterThan(outcome.before.length);
    expect(outcome.after).toEqual(outcome.before);
    expect(outcome.inTrash).toEqual([]);
  }, 300_000);

  it('names the source, and undoes in batches after its notebook was removed with its contents kept', async () => {
    const outcome = await withRepos(17, async (entries, blobs, notebooks, runs) => {
      const names = (): string[] => notebooks.list().map((n) => n.title).sort();
      const before = names();
      const report = await commitImport(await open('selected-entries-with-media.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const dated = notebooks.list().find((n) => n.title === report.notebookTitle)!;
      notebooks.dissolve(dated.docId);
      const removed = { names: names(), live: entries.list({ limit: 50, offset: 0, deleted: false }).length };
      const runId = unhexed(report.runId!);
      const steps = [];
      for (let step = undoImport(runId, { entries, notebooks, blobs, runs }, { limit: 1 }); ; ) {
        steps.push(step);
        if (step === null || step.done) break;
        step = undoImport(runId, { entries, notebooks, blobs, runs }, { limit: 1 });
      }
      return {
        title: report.notebookTitle,
        before,
        removed,
        steps,
        after: names(),
        live: entries.list({ limit: 50, offset: 0, deleted: false }).length,
        stored: blobs.list().length,
        undone: runs.list().find((r) => hex(r.runId) === report.runId)!.undoneAt,
      };
    });
    expect(outcome.title).toMatch(/^Imported from Day One \d{1,2} [A-Z][a-z]{2} \d{4}, \d{2}:\d{2}:\d{2}$/u);
    expect(outcome.removed.names).not.toContain(outcome.title);
    expect(outcome.removed.live).toBe(2);
    expect(outcome.steps).toEqual([
      { deleted: 1, restored: 0, untouched: 0, done: false },
      { deleted: 1, restored: 0, untouched: 0, done: true },
    ]);
    expect(outcome.undone).not.toBeNull();
    expect(outcome.live).toBe(0);
    expect(outcome.stored).toBe(0);
    expect(outcome.after).toEqual(outcome.before);
  }, 300_000);

  it('records a run that made only notebooks, so its undo takes them back too', async () => {
    const outcome = await withRepos(11, async (entries, blobs, notebooks, runs) => {
      const names = (): string[] => notebooks.list().map((n) => n.title).sort();
      await commitImport(await open('selected-entries-with-media.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const afterFirst = names();
      const source = await open('selected-entries-with-media.zip', entries);
      const again = await commitImport(source, withRuns(entries, blobs, notebooks, runs), {
        entries: new Set(),
        notebooks: new Set(source.journal.notebooks.map((n) => n.id)),
        attachments: new Set(),
      });
      const afterSecond = names();
      const undone = undoImport(unhexed(again.runId!), { entries, notebooks, blobs, runs });
      return { afterFirst, afterSecond, again, undone, afterUndo: names() };
    });
    expect(outcome.again.entriesWritten).toBe(0);
    expect(outcome.again.runId).not.toBeNull();
    expect(outcome.afterSecond.length).toBeGreaterThan(outcome.afterFirst.length);
    expect(outcome.undone).toEqual({ deleted: 0, restored: 0, untouched: 0, done: true });
    expect(outcome.afterUndo).toEqual(outcome.afterFirst);
  }, 300_000);

  it('undoes a replacement by putting back what it replaced, with its dates', async () => {
    const outcome = await withRepos(9, async (entries, blobs, notebooks, runs) => {
      await commitImport(await open('selected-entries-with-media.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const mine = entries.list({ limit: 50, offset: 0, deleted: false }).find((e) => e.title === 'Another title goes here')!;
      entries.update(mine.docId, { title: 'My own title' });
      entries.setDates(mine.docId, { createdAt: 1_700_000_000_000, updatedAt: 1_700_000_100_000 });

      const source = await open('selected-entries-with-media.zip', entries);
      const id = hex(mine.docId);
      const report = await commitImport(source, withRuns(entries, blobs, notebooks, runs), {
        entries: new Set(),
        notebooks: new Set(),
        attachments: new Set(),
        replace: new Set([id]),
      });
      const replaced = entries.get(mine.docId)!.title;
      const undone = undoImport(unhexed(report.runId!), { entries, notebooks, blobs, runs });
      const back = entries.get(mine.docId)!;
      return { report, replaced, undone, title: back.title, createdAt: back.createdAt, updatedAt: back.updatedAt };
    });
    expect(outcome.report).toMatchObject({ entriesReplaced: 1 });
    expect(outcome.replaced).toBe('Another title goes here');
    expect(outcome.undone).toEqual({ deleted: 0, restored: 1, untouched: 0, done: true });
    expect(outcome.title).toBe('My own title');
    expect([outcome.createdAt, outcome.updatedAt]).toEqual([1_700_000_000_000, 1_700_000_100_000]);
  }, 300_000);
});

describe.skipIf(!addonBuilt)('Day One links across separate imports, in a real vault', () => {
  const dayone = (zip: string): string => join(here, '..', '..', '..', 'fixtures', 'markdown', 'dayone', zip);
  const open = (zip: string, entries: EntryRepository) =>
    openImportSource(dayone(zip), { app: 'dayone', password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });
  const withRuns = (entries: EntryRepository, blobs: BlobRepository, notebooks: NotebookRepository, runs: ImportRunLog): ImportContext => ({
    ...roomy(entries, blobs, notebooks),
    runs,
  });
  const linksIn = (state: Uint8Array): string[] =>
    [...markdown.stateToMarkdown(state).markdown.matchAll(/<wrenmi:(entry|notebook)\/([0-9a-f]{32})>/g)].map((m) => `${m[1]!}:${m[2]!}`);

  it('connects both ways, Food first, and teaches Food which notebook Therapy is', async () => {
    const outcome = await withRepos(12, async (entries, blobs, notebooks, runs) => {
      await commitImport(await open('food-links-to-therapy.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const foodId = entries.importIdFor('dayone:entry:709FB6A1622D5E23897416C00BE40988');
      const therapyId = entries.importIdFor('dayone:entry:2D3749BD4248559880FC91C8493C6376');
      const before = { links: linksIn(entries.get(foodId)!.bodyState), therapy: entries.get(therapyId) };
      const firstPass = reconnectDayOneLinks(entries);

      await commitImport(await open('therapy-links-to-food.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const secondPass = reconnectDayOneLinks(entries);
      const food = entries.get(foodId)!;
      const therapy = entries.get(therapyId)!;
      return {
        before,
        firstPass,
        secondPass,
        food: linksIn(food.bodyState),
        foodMarkdown: markdown.stateToMarkdown(food.bodyState).markdown,
        therapy: linksIn(therapy.bodyState),
        therapyNotebook: hex(therapy.notebookId!),
        foodId: hex(foodId),
        therapyId: hex(therapyId),
        placeholder: hex(journalPlaceholder((x) => entries.importIdFor(x), '105459909551')),
        foodLinks: (documentFrom(food.bodyState).getMap(ENTRY_META_FIELD).get('imported') as { links?: Record<string, string> }).links,
        dates: [food.createdAt, food.updatedAt, therapy.createdAt, therapy.updatedAt],
        versions: entries.versions(foodId).length,
      };
    });
    expect(outcome.before.links).toEqual(
      expect.arrayContaining([`entry:${outcome.therapyId}`, `notebook:${outcome.placeholder}`]),
    );
    expect(outcome.before.therapy).toBeNull();
    expect(outcome.firstPass).toBe(0);
    expect(outcome.therapy).toEqual([`entry:${outcome.foodId}`]);
    expect(outcome.food).toEqual(expect.arrayContaining([`entry:${outcome.therapyId}`, `notebook:${outcome.therapyNotebook}`]));
    expect(outcome.foodMarkdown).not.toContain('dayone.me');
    expect(outcome.foodMarkdown).not.toContain(outcome.placeholder);
    expect(outcome.secondPass).toBe(1);
    expect(outcome.foodLinks).toEqual({
      [outcome.therapyId]: 'https://dayone.me/journals/105459909551/2D3749BD4248559880FC91C8493C6376',
      [outcome.therapyNotebook]: 'https://dayone.me/journals/105459909551',
    });
    expect(outcome.versions).toBeGreaterThan(0);
    expect(outcome.dates).toEqual([
      Date.parse('2026-10-23T10:16:07Z'),
      Date.parse('2026-10-23T10:17:40Z'),
      Date.parse('2026-10-23T10:16:34Z'),
      Date.parse('2026-10-23T10:17:03Z'),
    ]);
  }, 300_000);

  it('connects the same way with Therapy first: the pass after Food learns from Food’s own addresses', async () => {
    const outcome = await withRepos(13, async (entries, blobs, notebooks, runs) => {
      await commitImport(await open('therapy-links-to-food.zip', entries), withRuns(entries, blobs, notebooks, runs));
      await commitImport(await open('food-links-to-therapy.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const count = reconnectDayOneLinks(entries);
      const food = entries.get(entries.importIdFor('dayone:entry:709FB6A1622D5E23897416C00BE40988'))!;
      const therapy = entries.get(entries.importIdFor('dayone:entry:2D3749BD4248559880FC91C8493C6376'))!;
      return { count, food: linksIn(food.bodyState), therapy: linksIn(therapy.bodyState), therapyNotebook: hex(therapy.notebookId!), foodId: hex(food.docId), therapyId: hex(therapy.docId) };
    });
    expect(outcome.count).toBe(1);
    expect(outcome.therapy).toEqual([`entry:${outcome.foodId}`]);
    expect(outcome.food).toEqual(expect.arrayContaining([`entry:${outcome.therapyId}`, `notebook:${outcome.therapyNotebook}`]));
  }, 300_000);

  it('imports both ZIPs chosen together as one run: linked both ways, and one undo takes both', async () => {
    const outcome = await withRepos(14, async (entries, blobs, notebooks, runs) => {
      const sources = [await open('food-links-to-therapy.zip', entries), await open('therapy-links-to-food.zip', entries)];
      const source = combineSources(sources, IMPORT_SOURCES.dayone);
      const report = await commitImport(source, withRuns(entries, blobs, notebooks, runs));
      const connected = reconnectDayOneLinks(entries);
      const food = entries.get(entries.importIdFor('dayone:entry:709FB6A1622D5E23897416C00BE40988'))!;
      const therapy = entries.get(entries.importIdFor('dayone:entry:2D3749BD4248559880FC91C8493C6376'))!;
      const linked = { food: linksIn(food.bodyState), therapy: linksIn(therapy.bodyState), therapyNotebook: hex(therapy.notebookId!) };
      const notebookNames = notebooks.list().map((n) => n.title).sort();
      const undone = undoImport(unhexed(report.runId!), { entries, notebooks, blobs, runs });
      return {
        report,
        connected,
        linked,
        foodId: hex(food.docId),
        therapyId: hex(therapy.docId),
        runs: runs.list().length,
        notebookNames,
        undone,
        left: entries.list({ limit: 50, offset: 0, deleted: false }).length,
      };
    });
    expect(outcome.report).toMatchObject({ entriesWritten: 2 });
    expect(outcome.runs).toBe(1);
    expect(outcome.notebookNames).toEqual(expect.arrayContaining(['Food', 'Therapy']));
    expect(outcome.linked.therapy).toEqual([`entry:${outcome.foodId}`]);
    expect(outcome.linked.food).toEqual(
      expect.arrayContaining([`entry:${outcome.therapyId}`, `notebook:${outcome.linked.therapyNotebook}`]),
    );
    expect(outcome.connected).toBe(1);
    expect(outcome.undone).toEqual({ deleted: 2, restored: 0, untouched: 0, done: true });
    expect(outcome.left).toBe(0);
  }, 300_000);

  it('lists what is waiting, by Day One journal, and nothing once it has arrived', async () => {
    const outcome = await withRepos(15, async (entries, blobs, notebooks, runs) => {
      await commitImport(await open('food-links-to-therapy.zip', entries), withRuns(entries, blobs, notebooks, runs));
      reconnectDayOneLinks(entries);
      const waiting = waitingDayOneJournals(entries, notebooks);
      await commitImport(await open('therapy-links-to-food.zip', entries), withRuns(entries, blobs, notebooks, runs));
      reconnectDayOneLinks(entries);
      return { waiting, after: waitingDayOneJournals(entries, notebooks) };
    });
    expect(outcome.waiting).toEqual([
      { journal: '105459909551', address: 'https://dayone.me/journals/105459909551', links: 2, from: ['Food entry that has some links'] },
    ]);
    expect(outcome.after).toEqual([]);
  }, 300_000);

  it('never turns an address the person wrote into a link, and stops counting a link they deleted', async () => {
    const outcome = await withRepos(16, async (entries, blobs, notebooks, runs) => {
      await commitImport(await open('food-links-to-therapy.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const foodId = entries.importIdFor('dayone:entry:709FB6A1622D5E23897416C00BE40988');
      const food = entries.get(foodId)!;
      const waitingBefore = waitingDayOneJournals(entries, notebooks);

      const written = markdown.markdownToState('therapy journal full:\n\n<https://dayone.me/journals/105459909551>').state;
      const doc = documentFrom(written);
      doc.getMap(ENTRY_META_FIELD).set('imported', documentFrom(food.bodyState).getMap(ENTRY_META_FIELD).get('imported'));
      entries.update(foodId, { bodyState: encodeState(doc) });

      const waitingAfter = waitingDayOneJournals(entries, notebooks);
      await commitImport(await open('therapy-links-to-food.zip', entries), withRuns(entries, blobs, notebooks, runs));
      const count = reconnectDayOneLinks(entries);
      return { waitingBefore, waitingAfter, count, markdown: markdown.stateToMarkdown(entries.get(foodId)!.bodyState).markdown };
    });
    expect(outcome.waitingBefore[0]!.links).toBe(2);
    expect(outcome.waitingAfter).toEqual([]);
    expect(outcome.count).toBe(0);
    expect(outcome.markdown).toContain('<https://dayone.me/journals/105459909551>');
    expect(outcome.markdown).not.toContain('wrenmi:');
  }, 300_000);
});

describe.skipIf(!addonBuilt)('a Day One journal linked only as a whole, connected by the person', () => {
  const dayone = (zip: string): string => join(here, '..', '..', '..', 'fixtures', 'markdown', 'dayone', zip);
  const open = (zip: string, entries: EntryRepository) =>
    openImportSource(dayone(zip), { app: 'dayone', password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });
  const notebookLinks = (state: Uint8Array): string[] =>
    [...markdown.stateToMarkdown(state).markdown.matchAll(/<wrenmi:notebook\/([0-9a-f]{32})>/g)].map((m) => m[1]!);
  const FIRST = 'dayone:entry:2A8965AA197450578AE2E2C4062FD4C4';
  const SECOND = 'dayone:entry:61283E6C68E25A4B80193BF6B63995C3';

  it('points the waiting links at the notebook chosen, and a later import reconnects from them by itself', async () => {
    const outcome = await withRepos(42, async (entries, blobs, notebooks, runs) => {
      await commitImport(await open('whole-journal-with-media.zip', entries), { ...roomy(entries, blobs, notebooks), runs });
      const learnedAlone = reconnectDayOneLinks(entries, notebooks);
      const before = waitingDayOneJournals(entries, notebooks).map((w) => w.journal);
      const chosen = notebooks.create({ title: 'Imported earlier', parentId: null });

      const refused = connectDayOneJournal(entries, notebooks, '100876645452', new Uint8Array(16));
      const connected = connectDayOneJournal(entries, notebooks, '100876645452', chosen);
      const after = waitingDayOneJournals(entries, notebooks).map((w) => w.journal);
      const first = entries.get(entries.importIdFor(FIRST))!;

      const secondId = entries.importIdFor(SECOND);
      const placeholder = hex(journalPlaceholder((x) => entries.importIdFor(x), '100876645452'));
      const held = entries.get(secondId)!;
      const waitingAgain = documentFrom(repointLinks(held.bodyState, 'notebook', new Map([[hex(chosen), placeholder]]))!);
      const details = waitingAgain.getMap(ENTRY_META_FIELD).get('imported') as { links: Record<string, string> };
      const links = { ...details.links, [placeholder]: details.links[hex(chosen)]! };
      delete links[hex(chosen)];
      waitingAgain.getMap(ENTRY_META_FIELD).set('imported', { ...details, links });
      entries.update(secondId, { bodyState: encodeState(waitingAgain) });
      const replacedWaits = waitingDayOneJournals(entries, notebooks).map((w) => w.journal);
      const relearned = reconnectDayOneLinks(entries, notebooks);
      return {
        learnedAlone,
        before,
        refused,
        connected,
        after,
        chosen: hex(chosen),
        firstLinks: notebookLinks(first.bodyState),
        firstDates: [first.createdAt, first.updatedAt],
        versions: entries.versions(first.docId).length,
        replacedWaits,
        relearned,
        secondLinks: notebookLinks(entries.get(entries.importIdFor(SECOND))!.bodyState),
        waitingAtEnd: waitingDayOneJournals(entries, notebooks).map((w) => w.journal),
      };
    });
    expect(outcome.learnedAlone).toBe(0);
    expect(outcome.before).toContain('100876645452');
    expect(outcome.refused).toBeNull();
    expect(outcome.connected).toBe(2);
    expect(outcome.after).not.toContain('100876645452');
    expect(outcome.firstLinks).toContain(outcome.chosen);
    expect(outcome.versions).toBeGreaterThan(0);
    expect(outcome.firstDates).toEqual([Date.parse('2026-10-23T07:11:54Z'), Date.parse('2026-10-23T07:12:19Z')]);
    expect(outcome.replacedWaits).toContain('100876645452');
    expect(outcome.relearned).toBe(1);
    expect(outcome.secondLinks).toContain(outcome.chosen);
    expect(outcome.waitingAtEnd).not.toContain('100876645452');
  }, 300_000);
});

function unhexed(text: string): Uint8Array {
  return Uint8Array.from(text.match(/../g)!.map((b) => parseInt(b, 16)));
}

describe.skipIf(!addonBuilt)('a journal the importers made leaves whole', () => {
  const fixture = (...parts: string[]): string => join(here, '..', '..', '..', 'fixtures', 'markdown', ...parts);
  const SOURCES = [
    [fixture('dayone', 'selected-entries-with-media.zip'), 'dayone'],
    [fixture('obsidian', 'vault'), 'obsidian'],
    [fixture('joplin', 'e2ee-on', 'export.jex'), 'joplin'],
    [fixture('joplin', 'clips', 'clips.jex'), 'joplin'],
  ] as const;
  const MADE = 17;
  const roomFor = (entries: EntryRepository, blobs: BlobRepository, notebooks: NotebookRepository, runs?: ImportRunLog): ImportContext => ({
    ...roomy(entries, blobs, notebooks),
    capacity: (): VaultCapacity => ({ usedBytes: 0, regionBytes: 100_000_000, maxAttachmentBytes: 8_000_000, boundBy: 'wal' }),
    ...(runs === undefined ? {} : { runs }),
  });

  interface Seen {
    readonly title: string;
    readonly tags: readonly string[];
    readonly createdAt: number;
    readonly updatedAt: number;
    readonly trashed: boolean;
    readonly markdown: string;
    readonly blocks: readonly string[];
    readonly pictures: readonly string[];
  }
  const naming = (entries: EntryRepository, blobs: BlobRepository) => {
    const pictureOf = new Map(blobs.list().map((b) => [hex(b.blobId), Buffer.from(blobs.get(b.blobId)!.bytes).toString('base64').slice(0, 24) + `:${String(b.byteLength)}`]));
    const titleOf = new Map(
      [...entries.list({ limit: 500, offset: 0, deleted: false }), ...entries.list({ limit: 500, offset: 0, deleted: true })].map((e) => [hex(e.docId), e.title]),
    );
    return (text: string): string =>
      text
        .replace(/wrenmi:entry\/([0-9a-f]{32})/g, (_w, id: string) => `entry:${titleOf.get(id) ?? 'unknown'}`)
        .replace(/wrenmi:([0-9a-f]{32})/g, (_w, id: string) => `picture:${pictureOf.get(id) ?? 'missing'}`)
        .replace(/"([0-9a-f]{32})"/g, (_w, id: string) => `"${pictureOf.get(id) ?? titleOf.get(id) ?? id}"`);
  };
  function seenAll(entries: EntryRepository, blobs: BlobRepository): Map<string, Seen & { readonly body: string; readonly meta: unknown; readonly fields: unknown }> {
    const name = naming(entries, blobs);
    const all = [...entries.list({ limit: 500, offset: 0, deleted: false }), ...entries.list({ limit: 500, offset: 0, deleted: true })];
    return new Map(
      all.map((summary) => {
        const entry = entries.get(summary.docId)!;
        const doc = documentFrom(entry.bodyState);
        const md = name(markdown.stateToMarkdown(entry.bodyState).markdown);
        return [
          `${entry.title}@${String(entry.createdAt)}`,
          {
            title: entry.title,
            tags: [...entry.tags].sort(),
            createdAt: entry.createdAt,
            updatedAt: entry.updatedAt,
            trashed: entry.deletedAt !== null,
            markdown: md,
            blocks: markdown
              .readFragment(bodyFragment(doc))
              .doc.content.map((b) => (b.type === 'keptAsWritten' ? `kept:${b.attrs.reason}` : b.type)),
            pictures: [...md.matchAll(/picture:[^)\s"]+/g)].map((m) => m[0]),
            body: name(bodyFragment(doc).toJSON()),
            meta: JSON.parse(name(JSON.stringify(doc.getMap(ENTRY_META_FIELD).toJSON()))),
            fields: doc.getMap(FIELDS_MAP).toJSON(),
          },
        ];
      }),
    );
  }

  let made: ReturnType<typeof seenAll> = new Map();
  beforeAll(async () => {
    if (!addonBuilt) return;
    made = await withRepos(MADE, async (entries, blobs, notebooks, runs) => {
      for (const [path, app] of SOURCES) {
        const source = await openImportSource(path, { app, password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });
        await commitImport(source, roomFor(entries, blobs, notebooks, runs));
      }
      return seenAll(entries, blobs);
    });
  }, 600_000);

  it('is a journal worth the name: every importer’s entries, pictures, imported details and links', () => {
    expect(made.size).toBe(11);
    const seen = [...made.values()];
    expect(seen.flatMap((e) => e.pictures).length).toBeGreaterThanOrEqual(5);
    expect(seen.filter((e) => (e.meta as Record<string, unknown>)[IMPORTED_KEY] !== undefined).length).toBe(11);
    expect(seen.some((e) => e.markdown.includes('entry:'))).toBe(true);
    expect(seen.some((e) => e.markdown.includes('https://news.example/articles/harbour-ferry'))).toBe(true);
  });

  it('leaves whole: out as Wrenmi Journal’s JSON export and into a fresh journal, identical, imported details and all', async () => {
    const out = join(workspace, 'made-by-importers.json-export');
    await withRepos(MADE, async (entries, blobs, notebooks) =>
      writeExport(
        { destination: out, format: 'json', packaging: 'folder', encrypted: true },
        { entries, blobs, notebooks, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      ),
    );
    const back = await withRepos(MADE + 1, async (entries, blobs, notebooks) => {
      const opened = await openImportSource(out, { app: 'wrenmi', password: PASSWORD, argon2id });
      await commitImport(opened, roomFor(entries, blobs, notebooks));
      return { seen: seenAll(entries, blobs), tree: notebooks.list().map((n) => n.title).sort(), stored: blobs.list().length };
    });
    const tree = await withRepos(MADE, (_e, blobs, notebooks) => ({ titles: notebooks.list().map((n) => n.title), stored: blobs.list().length }));
    const added = [...back.tree];
    for (const title of tree.titles) added.splice(added.indexOf(title), 1);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatch(/^Imported /);
    expect(back.stored).toBe(tree.stored);
    expect([...back.seen.keys()].sort()).toEqual([...made.keys()].sort());
    for (const [key, before] of made) expect(back.seen.get(key), key).toEqual(before);
  }, 600_000);

  it('keeps the formatting through the Markdown export, read back by the folder importer, each picture in its place', async () => {
    const out = join(workspace, 'made-by-importers.markdown');
    await withRepos(MADE, async (entries, blobs, notebooks) =>
      writeExport(
        { destination: out, format: 'markdown', packaging: 'folder', encrypted: false },
        { entries, blobs, notebooks, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
      ),
    );
    const back = await withRepos(MADE + 2, async (entries, blobs, notebooks) => {
      const opened = await openImportSource(out, { app: 'obsidian', password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });
      const kept = [...(opened.reports?.values() ?? [])].reduce((n, r) => n + Object.values(r.kept).reduce((a, b) => a + (b ?? 0), 0), 0);
      await commitImport(opened, roomFor(entries, blobs, notebooks));
      return { seen: seenAll(entries, blobs), kept };
    });
    const before = [...made.values()].filter((e) => !e.trashed);
    expect([...back.seen.keys()].sort()).toEqual(before.map((e) => `${e.title}@${String(e.createdAt)}`).sort());
    for (const entry of before) {
      const after = back.seen.get(`${entry.title}@${String(entry.createdAt)}`)!;
      const visible = (e: Seen): Seen => ({
        title: e.title,
        tags: e.tags,
        createdAt: e.createdAt,
        updatedAt: e.updatedAt,
        trashed: e.trashed,
        markdown: e.markdown,
        blocks: e.blocks,
        pictures: e.pictures,
      });
      expect(visible(after), entry.title).toEqual(visible(entry));
    }
    const keptBefore = before.reduce((n, e) => n + e.blocks.filter((b) => b.startsWith('kept:')).length, 0);
    expect(keptBefore).toBeGreaterThan(0);
    expect(back.kept).toBe(keptBefore);
  }, 600_000);

  it('comes back whole enough under Markdown, from a folder, a zip and a locked zip: notebooks, fields and trash included', async () => {
    const LOCK = 'ritual-sponsor-mango-velvet-tribe-olive';
    const FROM = MADE + 3;
    const placed = (entries: EntryRepository, notebooks: NotebookRepository) => {
      const byId = new Map(notebooks.list().map((n) => [hex(n.docId), n]));
      const all = [...entries.list({ limit: 500, offset: 0, deleted: false }), ...entries.list({ limit: 500, offset: 0, deleted: true })];
      return new Map(
        all.map((summary) => {
          const parts: string[] = [];
          const entry = entries.get(summary.docId)!;
          for (let at = entry.notebookId === null ? undefined : byId.get(hex(entry.notebookId)); at !== undefined; at = at.parentId === null ? undefined : byId.get(hex(at.parentId))) {
            parts.unshift(at.title);
          }
          const values = Object.values(documentFrom(entry.bodyState).getMap(FIELDS_MAP).toJSON()).map((v) => JSON.stringify(v)).sort();
          return [`${entry.title}@${String(entry.createdAt)}`, { notebook: parts, values }];
        }),
      );
    };
    const before = await withRepos(FROM, async (entries, blobs, notebooks, runs) => {
      for (const [path, app] of SOURCES) {
        const source = await openImportSource(path, { app, password: new Uint8Array(0), argon2id, idFor: (s) => entries.importIdFor(s) });
        await commitImport(source, roomFor(entries, blobs, notebooks, runs));
      }
      const first = entries.list({ limit: 1, offset: 0, deleted: false })[0]!;
      entries.softDelete(first.docId);
      return { seen: seenAll(entries, blobs), placed: placed(entries, notebooks), trashed: `${first.title}@${String(first.createdAt)}` };
    });
    expect(before.seen.get(before.trashed)!.trashed).toBe(true);
    expect([...before.placed.values()].filter((p) => p.values.length > 0).length).toBeGreaterThan(0);

    const shapes = [
      { packaging: 'folder', lock: undefined, name: 'whole.markdown' },
      { packaging: 'zip', lock: undefined, name: 'whole-markdown.zip' },
      { packaging: 'zip', lock: LOCK, name: 'whole-markdown-locked.zip' },
    ] as const;
    let slot = FROM + 1;
    for (const shape of shapes) {
      const out = join(workspace, shape.name);
      await withRepos(FROM, async (entries, blobs, notebooks) =>
        writeExport(
          { destination: out, format: 'markdown', packaging: shape.packaging, encrypted: false, ...(shape.lock === undefined ? {} : { zipPassphrase: shape.lock }) },
          { entries, blobs, notebooks, password: PASSWORD, argon2id, randomBytes, nowMs: () => 1 },
        ),
      );
      const back = await withRepos(slot++, async (entries, blobs, notebooks) => {
        const opened = await openImportSource(out, { app: 'markdown', password: utf8(shape.lock ?? ''), argon2id, idFor: (s) => entries.importIdFor(s) });
        expect(opened.app).toBe('markdown');
        await commitImport(opened, roomFor(entries, blobs, notebooks));
        return { seen: seenAll(entries, blobs), placed: placed(entries, notebooks) };
      });
      expect([...back.seen.keys()].sort(), shape.name).toEqual([...before.seen.keys()].sort());
      for (const [key, entry] of before.seen) {
        const after = back.seen.get(key)!;
        const visible = (e: Seen): Seen => ({
          title: e.title,
          tags: e.tags,
          createdAt: e.createdAt,
          updatedAt: e.updatedAt,
          trashed: e.trashed,
          markdown: e.markdown,
          blocks: e.blocks,
          pictures: e.pictures,
        });
        expect(visible(after), `${shape.name}: ${key}`).toEqual(visible(entry));
        const was = before.placed.get(key)!;
        const now = back.placed.get(key)!;
        expect(now.notebook[0], key).toMatch(/^Imported from Markdown /);
        expect(now.notebook.slice(1), key).toEqual(was.notebook);
        expect(now.values, key).toEqual(was.values);
      }
    }
  }, 600_000);
});
