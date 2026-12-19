import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { HybridLogicalClock, documentWithText, encodeState, fieldValuesOf, withFieldValues } from '@wrenmi/core';
import type { ContainerGeometry, SlotHeader, SlotSizes } from '@wrenmi/container';

import { EntryRepository } from './entries.js';
import { FieldError, FieldRepository, MAX_FIELDS } from './fields.js';
import { ensureVaultId } from './vault-meta.js';
import { migrate } from './migrations.js';
import { reencryptUnderNewMasterKey } from './rekey.js';
import { verifyRecords } from './verify.js';
import type { SqlDriver } from './driver.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'));

const body = (text: string): Uint8Array => encodeState(documentWithText(text));
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
const MASTER_KEY = new Uint8Array(32).fill(0x71);

let workspace = '';
let header: SlotHeader;
const containers: { path: string; geometry: ContainerGeometry; release: () => void }[] = [];
const sizesBySlot = new Map<number, SlotSizes>();

async function placeFor(index: number): Promise<{ path: string; slot: ContainerGeometry['slots'][number] }> {
  const { createContainer, acquireContainerLock } = await import('@wrenmi/container');
  const make = (): void => {
    const path = join(workspace, `container-${String(containers.length)}`);
    const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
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

beforeAll(async () => {
  if (!addonBuilt) return;
  const { newSlotHeader } = await import('@wrenmi/container');
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'fields-'));
  header = newSlotHeader(randomBytes, MASTER_KEY, Date.now());
});

afterAll(() => {
  for (const container of containers) container.release();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

interface World {
  readonly db: SqlDriver;
  readonly entries: EntryRepository;
  readonly fields: FieldRepository;
  readonly vaultId: Uint8Array;
  readonly clock: { now: number };
}

async function inVault<T>(slotIndex: number, run: (world: World) => T): Promise<T> {
  const { withMountedSlot } = await import('@wrenmi/container');
  const place = await placeFor(slotIndex);
  const { result, sizes } = await withMountedSlot(
    { path: place.path, slot: place.slot, header, sizes: sizesBySlot.get(slotIndex) ?? { dbSize: 0, walSize: 0, journalSize: 0 } },
    (slot) => {
      const db = slot as unknown as SqlDriver;
      migrate(db);
      const vaultId = ensureVaultId(db, randomBytes);
      const clock = { now: 1_760_000_000_000 };
      const shared = {
        db,
        masterKey: MASTER_KEY,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => clock.now),
        randomBytes,
        nowMs: () => clock.now,
      };
      const entries = new EntryRepository(shared);
      return run({ db, entries, fields: new FieldRepository({ ...shared, entries }), vaultId, clock });
    },
  );
  sizesBySlot.set(slotIndex, sizes);
  return result as T;
}

const all = { kind: 'all' } as const;

describe.skipIf(!addonBuilt)('custom fields', () => {
  it('makes fields at the end of the list and reads them back in order', async () => {
    const listed = await inVault(0, ({ fields }) => {
      fields.create({ name: 'Mood', type: 'choice', options: ['calm', 'tired'], scope: all });
      fields.create({ name: '  Place ', type: 'place', options: ['ignored'], scope: all });
      return fields.list();
    });
    expect(listed.map((f) => [f.name, f.type, f.options, f.position])).toEqual([
      ['Mood', 'choice', ['calm', 'tired'], 0],
      ['Place', 'place', [], 1],
    ]);
  });

  it('keeps how a field is shown: its name before the value, and an icon, changed and taken away', async () => {
    const seen = await inVault(0, ({ fields }) => {
      const mood = fields.create({ name: 'Feeling', type: 'text', options: [], scope: all, showName: true, icon: 'emoji:🙂' });
      const made = fields.get(mood)!;
      fields.update(mood, { icon: 'lucide:cloud-sun' });
      const changed = fields.get(mood)!;
      fields.update(mood, { icon: null, showName: false });
      const cleared = fields.get(mood)!;
      const energy = fields.create({ name: 'Energy', type: 'number', options: [], scope: all, showName: true, icon: 'lucide:zap' });
      fields.update(energy, { name: 'Energy level' });
      const odd = fields.create({ name: 'Odd', type: 'text', options: [], scope: all, icon: 'javascript:alert(1)' });
      return { made, changed, cleared, renamed: fields.get(energy)!, odd: fields.get(odd)! };
    });
    expect([seen.made.showName, seen.made.icon]).toEqual([true, 'emoji:🙂']);
    expect([seen.changed.showName, seen.changed.icon]).toEqual([true, 'lucide:cloud-sun']);
    expect([seen.cleared.showName, seen.cleared.icon]).toEqual([undefined, undefined]);
    expect([seen.renamed.name, seen.renamed.showName, seen.renamed.icon]).toEqual(['Energy level', true, 'lucide:zap']);
    expect(seen.odd.icon).toBeUndefined();
  });

  it('refuses a name another field has, ignoring case, and a choice field with no choice', async () => {
    const reasons = await inVault(1, ({ fields }) => {
      const out: string[] = [];
      const id = fields.create({ name: 'Mood', type: 'text', options: [], scope: all });
      const tryIt = (f: () => unknown): void => {
        try {
          f();
          out.push('ok');
        } catch (error) {
          out.push(error instanceof FieldError ? error.reason : String(error));
        }
      };
      tryIt(() => fields.create({ name: 'mood', type: 'text', options: [], scope: all }));
      tryIt(() => fields.create({ name: 'Energy', type: 'choice', options: [], scope: all }));
      tryIt(() => fields.update(id, { name: 'MOOD' }));
      return { out, name: fields.get(id)?.name };
    });
    expect(reasons.out).toEqual(['name-taken', 'no-options', 'ok']);
    expect(reasons.name).toBe('MOOD');
  });

  it('changes a type only while no entry holds a value', async () => {
    const outcome = await inVault(2, ({ fields, entries }) => {
      const id = fields.create({ name: 'Score', type: 'number', options: [], scope: all });
      fields.update(id, { type: 'rating' });
      const before = fields.get(id)?.type;
      const docId = entries.create({ title: 'Rated', bodyState: body('x') });
      entries.update(docId, { bodyState: withFieldValues(entries.get(docId)!.bodyState, { [hex(id)]: 4 })! });
      let refused = '';
      try {
        fields.update(id, { type: 'text' });
      } catch (error) {
        refused = (error as FieldError).reason;
      }
      return { before, refused, after: fields.get(id)?.type };
    });
    expect(outcome).toEqual({ before: 'rating', refused: 'in-use', after: 'rating' });
  });

  it('reorders as a whole, and refuses an order that leaves one out', async () => {
    const outcome = await inVault(3, ({ fields }) => {
      const a = fields.create({ name: 'A', type: 'text', options: [], scope: all });
      const b = fields.create({ name: 'B', type: 'text', options: [], scope: all });
      const c = fields.create({ name: 'C', type: 'text', options: [], scope: all });
      fields.order([c, a, b]);
      let refused = '';
      try {
        fields.order([a, b]);
      } catch (error) {
        refused = (error as FieldError).reason;
      }
      return { names: fields.list().map((f) => f.name), refused };
    });
    expect(outcome).toEqual({ names: ['C', 'A', 'B'], refused: 'bad-order' });
  });

  it('a delete takes the value out of every entry, trashed ones too, leaves their dates, and keeps no row', async () => {
    const outcome = await inVault(4, ({ fields, entries, clock }) => {
      const mood = fields.create({ name: 'Mood', type: 'text', options: [], scope: all });
      const kept = fields.create({ name: 'Kept', type: 'text', options: [], scope: all });
      const put = (title: string): Uint8Array => {
        const docId = entries.create({ title, bodyState: body(title) });
        entries.update(docId, {
          bodyState: withFieldValues(entries.get(docId)!.bodyState, { [hex(mood)]: 'zanzibar', [hex(kept)]: 'stays' })!,
        });
        return docId;
      };
      const live = put('Live');
      const trashed = put('Trashed');
      entries.softDelete(trashed);
      const untouched = entries.create({ title: 'None', bodyState: body('none') });
      const stamped = entries.get(live)!.updatedAt;

      const usage = entries.fieldUsage(hex(mood));
      clock.now += 60_000;
      const changed = fields.remove(mood);
      return {
        usage,
        changed,
        live: fieldValuesOf(entries.get(live)!.bodyState),
        trashed: fieldValuesOf(entries.get(trashed)!.bodyState),
        untouched: fieldValuesOf(entries.get(untouched)!.bodyState),
        updatedAt: entries.get(live)!.updatedAt,
        stamped,
        found: entries.search('zanzibar').length,
        stillFound: entries.search('stays').map((hit) => hit.title),
        listed: fields.list().map((f) => f.name),
        known: fields.known(mood),
      };
    });
    expect(outcome.usage).toBe(2);
    expect(outcome.changed).toBe(2);
    expect(outcome.live).toEqual({ [Object.keys(outcome.live)[0]!]: 'stays' });
    expect(Object.values(outcome.trashed)).toEqual(['stays']);
    expect(outcome.untouched).toEqual({});
    expect(outcome.updatedAt).toBe(outcome.stamped);
    expect(outcome.found).toBe(0);
    expect(outcome.stillFound).toEqual(['Live']);
    expect(outcome.listed).toEqual(['Kept']);
    expect(outcome.known).toBe(false);
  });

  it('finds an entry by a field value', async () => {
    const hits = await inVault(5, ({ fields, entries }) => {
      const place = fields.create({ name: 'Place', type: 'place', options: [], scope: all });
      const docId = entries.create({ title: 'Trip', bodyState: body('a day out') });
      entries.update(docId, {
        bodyState: withFieldValues(entries.get(docId)!.bodyState, { [hex(place)]: { name: 'Belém', locality: 'Lisbon' } })!,
      });
      return entries.search('Lisbon').map((hit) => hit.title);
    });
    expect(hits).toEqual(['Trip']);
  });

  it('a rotation moves the definitions, and verify opens them', async () => {
    const outcome = await inVault(6, ({ db, fields, vaultId }) => {
      fields.create({ name: 'Weather', type: 'weather', options: [], scope: all });
      const gone = fields.create({ name: 'Gone', type: 'text', options: [], scope: all });
      fields.remove(gone);
      const next = new Uint8Array(32).fill(0x72);
      const report = reencryptUnderNewMasterKey({ db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId, keyEpoch: 1, randomBytes });
      const verified = verifyRecords({ db, masterKey: next, vaultId });
      return { moved: report.fields, checked: verified.fields, problems: verified.problems };
    });
    expect(outcome.moved).toBe(1);
    expect(outcome.checked).toBe(1);
    expect(outcome.problems).toEqual([]);
  });

  it('refuses a field past the most a journal defines', async () => {
    const reason = await inVault(7, ({ fields }) => {
      for (let i = 0; i < MAX_FIELDS; i += 1) fields.create({ name: `F${String(i)}`, type: 'text', options: [], scope: all });
      try {
        fields.create({ name: 'One more', type: 'text', options: [], scope: all });
        return 'ok';
      } catch (error) {
        return (error as FieldError).reason;
      }
    });
    expect(reason).toBe('too-many');
  });

  it('filters a search by a field: any value, one value folded, a place by any part — and nothing trashed', async () => {
    const outcome = await inVault(8, ({ fields, entries }) => {
      const mood = fields.create({ name: 'Mood', type: 'choice', options: ['calm', 'tired'], scope: all });
      const place = fields.create({ name: 'Place', type: 'place', options: [], scope: all });
      const put = (title: string, values: Record<string, unknown>): Uint8Array => {
        const docId = entries.create({ title, bodyState: body(title) });
        const current = entries.get(docId)!.bodyState;
        entries.update(docId, { bodyState: withFieldValues(current, values as never) ?? current });
        return docId;
      };
      put('Calm in Lisbon', { [hex(mood)]: 'calm', [hex(place)]: { name: 'Belém', locality: 'Lisbon' } });
      put('Tired', { [hex(mood)]: 'tired' });
      put('Nothing', {});
      const binned = put('Binned', { [hex(mood)]: 'calm' });
      entries.softDelete(binned);
      const titles = (f: { fieldId: string; value?: string }[]): string[] =>
        entries.find({ fields: f }).hits.map((h) => h.title).sort();
      return {
        anyMood: titles([{ fieldId: hex(mood) }]),
        calm: titles([{ fieldId: hex(mood), value: '  CALM ' }]),
        lisbon: titles([{ fieldId: hex(place), value: 'lisbon' }]),
        both: titles([{ fieldId: hex(mood), value: 'tired' }, { fieldId: hex(place) }]),
        crossed: titles([{ fieldId: hex(place), value: 'calm' }]),
      };
    });
    expect(outcome).toEqual({
      anyMood: ['Calm in Lisbon', 'Tired'],
      calm: ['Calm in Lisbon'],
      lisbon: ['Calm in Lisbon'],
      both: [],
      crossed: [],
    });
  });

  it('stops finding a value once its field is deleted, and finds it again after a rotation', async () => {
    const outcome = await inVault(9, ({ db, fields, entries, vaultId }) => {
      const mood = fields.create({ name: 'Mood', type: 'text', options: [], scope: all });
      const gone = fields.create({ name: 'Gone', type: 'text', options: [], scope: all });
      const docId = entries.create({ title: 'Kept', bodyState: body('x') });
      entries.update(docId, { bodyState: withFieldValues(entries.get(docId)!.bodyState, { [hex(mood)]: 'calm', [hex(gone)]: 'x' })! });
      fields.remove(gone);
      const afterDelete = entries.find({ fields: [{ fieldId: hex(gone) }] }).total;
      const next = new Uint8Array(32).fill(0x73);
      reencryptUnderNewMasterKey({ db, oldMasterKey: MASTER_KEY, newMasterKey: next, vaultId, keyEpoch: 1, randomBytes });
      const rotated = new EntryRepository({
        db,
        masterKey: next,
        vaultId,
        clock: new HybridLogicalClock(new Uint8Array(16).fill(7), () => 1),
        randomBytes,
        nowMs: () => 1,
      });
      return { afterDelete, afterRotation: rotated.find({ fields: [{ fieldId: hex(mood), value: 'calm' }] }).total };
    });
    expect(outcome).toEqual({ afterDelete: 0, afterRotation: 1 });
  });

  it('fills the field lookup on open in a vault that reached version 15 without it', async () => {
    const outcome = await inVault(10, ({ db, fields, entries }) => {
      const mood = fields.create({ name: 'Mood', type: 'text', options: [], scope: all });
      const docId = entries.create({ title: 'Before', bodyState: body('x') });
      entries.update(docId, { bodyState: withFieldValues(entries.get(docId)!.bodyState, { [hex(mood)]: 'calm' })! });
      db.exec('DROP TABLE entry_fields');
      db.exec('PRAGMA user_version = 15');
      const migrated = migrate(db);
      const filled = entries.reindexFieldsIfEmpty();
      return {
        applied: migrated.applied,
        filled,
        found: entries.find({ fields: [{ fieldId: hex(mood), value: 'calm' }] }).total,
        again: entries.reindexFieldsIfEmpty(),
      };
    });
    expect(outcome.applied[0]).toBe('searching by a custom field');
    expect(outcome.filled).toBe(1);
    expect(outcome.found).toBe(1);
    expect(outcome.again).toBe(0);
  });
});

describe.skipIf(!addonBuilt)('the fields a to-do is made of', () => {
  it('makes the three where none is, each doing its job, and finds the same three again', async () => {
    const outcome = await inVault(11, ({ fields }) => {
      const first = fields.ensureRoles();
      const again = fields.ensureRoles();
      return { first: Object.values(first).map(hex), again: Object.values(again).map(hex), listed: fields.list() };
    });
    expect(outcome.again).toEqual(outcome.first);
    expect(outcome.listed.map((f) => [f.name, f.type, f.role])).toEqual([
      ['To-do', 'yesno', 'todo'],
      ['Done', 'yesno', 'done'],
      ['Due', 'date', 'due'],
    ]);
  });

  it('adopts the fields an earlier import made by name, keeping their values, and names around a field of another kind', async () => {
    const outcome = await inVault(12, ({ fields, entries }) => {
      const todo = fields.create({ name: 'To-do', type: 'yesno', options: [], scope: all });
      fields.create({ name: 'due', type: 'text', options: [], scope: all });
      const docId = entries.create({ title: 'Buy eggs', bodyState: body('x') });
      entries.update(docId, { bodyState: withFieldValues(entries.get(docId)!.bodyState, { [hex(todo)]: true })! });
      const roles = fields.ensureRoles();
      return { roles, todo, listed: fields.list(), usage: entries.fieldUsage(hex(todo)) };
    });
    expect(hex(outcome.roles.todo)).toBe(hex(outcome.todo));
    expect(outcome.usage).toBe(1);
    expect(outcome.listed.map((f) => [f.name, f.role ?? null])).toEqual([
      ['To-do', 'todo'],
      ['due', null],
      ['Done', 'done'],
      ['Due (2)', 'due'],
    ]);
  });

  it('keeps a to-do field to its type and its job through a rename, and lets it go with a delete', async () => {
    const outcome = await inVault(13, ({ fields }) => {
      const roles = fields.ensureRoles();
      fields.update(roles.due, { name: 'Deadline' });
      let refused = '';
      try {
        fields.update(roles.due, { type: 'text' });
      } catch (error) {
        refused = (error as FieldError).reason;
      }
      const renamed = fields.get(roles.due);
      fields.remove(roles.done);
      const made = fields.ensureRoles();
      return { refused, renamed: [renamed?.name, renamed?.role], again: hex(made.due) === hex(roles.due), newDone: hex(made.done) !== hex(roles.done) };
    });
    expect(outcome).toEqual({ refused: 'in-use', renamed: ['Deadline', 'due'], again: true, newDone: true });
  });

  it('gives a job only to one field, and only one of its type, whatever a caller asks', async () => {
    const listed = await inVault(14, ({ fields }) => {
      fields.create({ name: 'Finished', type: 'yesno', options: [], scope: all, role: 'done' });
      fields.create({ name: 'Also finished', type: 'yesno', options: [], scope: all, role: 'done' });
      fields.create({ name: 'When', type: 'text', options: [], scope: all, role: 'due' });
      return fields.list().map((f) => [f.name, f.role ?? null]);
    });
    expect(listed).toEqual([
      ['Finished', 'done'],
      ['Also finished', null],
      ['When', null],
    ]);
  });
});
