import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const PASSWORD = 'a sufficiently long test passphrase';
let server: ApiServer;
let socketPath = '';
let workspace = '';
let containerPath = '';
let session = '';
let sessions: VaultSessionManager | undefined;

interface Reply {
  readonly status: number;
  readonly json: {
    readonly error?: { readonly code: string; readonly message: string };
    readonly session?: string;
    readonly docId?: string;
    readonly notebooks?: {
      docId: string;
      title: string;
      parentId: string | null;
      role: 'uncategorised' | null;
    }[];
    readonly entries?: { docId: string; title: string; notebookId: string | null }[];
    readonly directEntries?: number;
    readonly totalEntries?: number;
    readonly descendants?: { docId: string; title: string; depth: number; entries: number }[];
    readonly fields?: { fieldId: string; name: string; type: string; options: string[]; position: number }[];
    readonly fieldId?: string;
    readonly bodyState?: string;
    readonly [key: string]: unknown;
  };
}

function call(method: string, path: string, body?: unknown, handle = session): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body), 'utf8');
    const headers: Record<string, string> = {};
    if (payload !== undefined) {
      headers['content-type'] = 'application/json';
      headers['content-length'] = String(payload.byteLength);
    }
    if (handle !== '') headers[SESSION_HEADER] = handle;

    const req = request({ socketPath, path: `/api/v1${path}`, method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({
          status: res.statusCode ?? 0,
          json: (text === '' ? {} : JSON.parse(text)) as Reply['json'],
        });
      });
    });
    req.on('error', reject);
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

const makeBook = async (title: string, parentId: string | null = null): Promise<string> => {
  const made = await call('POST', '/notebooks', { title, parentId });
  return made.json.docId ?? '';
};

const makeEntry = async (title: string, notebookId: string): Promise<string> => {
  const made = await call('POST', '/entries', { title, body: 'x', notebookId });
  return made.json.docId ?? '';
};

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'fields-api-'));
  containerPath = join(workspace, 'container');
  socketPath = socketPathFor(`wj-test-fields-${String(process.pid)}`);

  const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
  const created = createContainer(randomBytes, { regionBytes: 512 * 1024 });
  writeFileSync(containerPath, created.bytes);

  const argon2id = await loadArgon2id();
  await createVault({
    path: containerPath,
    slot: 2,
    password: new TextEncoder().encode(PASSWORD),
    argon2id,
    randomBytes,
  });

  sessions = new VaultSessionManager(argon2id);
  server = await startApiServer(buildRoutes(sessions), { socketPath });

  const unlocked = await call(
    'POST',
    '/vault/unlock',
    { path: containerPath, password: PASSWORD },
    '',
  );
  session = unlocked.json.session ?? '';
}, 300_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

const fieldsNow = async () => (await call('GET', '/fields')).json.fields ?? [];
const valuesOf = async (docId: string): Promise<Record<string, unknown>> => {
  const { fieldValuesOf } = await import('@wrenmi/core');
  const got = await call('GET', `/entries/${docId}`);
  return { ...fieldValuesOf(Uint8Array.from(Buffer.from(String(got.json.bodyState), 'base64'))) };
};

describe.skipIf(!addonBuilt)('custom fields over the API', () => {
  it('makes, lists, renames, reorders and refuses', async () => {
    const mood = await call('POST', '/fields', { name: 'Mood', type: 'choice', options: ['calm', 'tired'] });
    expect(mood.status).toBe(201);
    expect(mood.json.name).toBe('Mood');
    const place = await call('POST', '/fields', { name: 'Place', type: 'place' });
    expect((await fieldsNow()).map((f) => f.name)).toEqual(['Mood', 'Place']);

    const clash = await call('POST', '/fields', { name: 'mood', type: 'text' });
    expect(clash.status).toBe(409);
    expect(clash.json.error).toEqual({ code: 'FIELD_REFUSED', message: 'name-taken' });
    const empty = await call('POST', '/fields', { name: 'Energy', type: 'choice' });
    expect(empty.json.error?.message).toBe('no-options');

    const renamed = await call('PATCH', `/fields/${String(mood.json.fieldId)}`, { name: 'Feeling' });
    expect(renamed.json.name).toBe('Feeling');
    const ordered = await call('PUT', '/fields/order', { fieldIds: [place.json.fieldId, mood.json.fieldId] });
    expect(ordered.status).toBe(204);
    expect((await fieldsNow()).map((f) => f.name)).toEqual(['Place', 'Feeling']);
    const short = await call('PUT', '/fields/order', { fieldIds: [place.json.fieldId] });
    expect(short.json.error?.message).toBe('bad-order');

    for (const f of await fieldsNow()) await call('DELETE', `/fields/${f.fieldId}`);
  });

  it('writes values with an entry in the normal view, and only the fields named', async () => {
    const book = await makeBook('Fields');
    const entry = await makeEntry('A day', book);
    const mood = (await call('POST', '/fields', { name: 'Mood', type: 'choice', options: ['calm'] })).json.fieldId!;
    const score = (await call('POST', '/fields', { name: 'Score', type: 'rating' })).json.fieldId!;

    const first = await call('PATCH', `/entries/${entry}`, { fields: { [mood]: 'calm', [score]: 4 } });
    expect(first.status).toBe(200);
    await call('PATCH', `/entries/${entry}`, { fields: { [score]: 5 } });
    expect(await valuesOf(entry)).toEqual({ [mood]: 'calm', [score]: 5 });
    await call('PATCH', `/entries/${entry}`, { fields: { [mood]: null } });
    expect(await valuesOf(entry)).toEqual({ [score]: 5 });

    const word = await call('PATCH', `/entries/${entry}`, { fields: { [score]: 'five' } });
    expect(word.status).toBe(400);
    const nobody = await call('PATCH', `/entries/${entry}`, { fields: { ['0'.repeat(32)]: 'x' } });
    expect(nobody.json.error).toEqual({ code: 'FIELD_REFUSED', message: 'no-such-field' });

    for (const f of await fieldsNow()) await call('DELETE', `/fields/${f.fieldId}`);
  });

  it('writes values with an edit in the Markdown view', async () => {
    const book = await makeBook('Fields in Markdown');
    const entry = await makeEntry('Written as Markdown', book);
    const place = (await call('POST', '/fields', { name: 'Where', type: 'place' })).json.fieldId!;
    const unchanged = (await call('GET', `/entries/${entry}/markdown`)).json.markdown;
    const put = await call('PUT', `/entries/${entry}/markdown`, {
      markdown: unchanged,
      fields: { [place]: { name: 'Belém', locality: 'Lisbon', latitude: 38.7 } },
    });
    expect(put.status).toBe(200);
    expect(await valuesOf(entry)).toEqual({ [place]: { name: 'Belém', locality: 'Lisbon', latitude: 38.7 } });
    const found = await call('GET', `/entries/search?q=Lisbon`);
    expect(JSON.stringify(found.json)).toContain('Written as Markdown');

    for (const f of await fieldsNow()) await call('DELETE', `/fields/${f.fieldId}`);
  });

  it('counts the entries a delete would change, then takes the value from each', async () => {
    const book = await makeBook('Counted');
    const one = await makeEntry('One', book);
    const two = await makeEntry('Two', book);
    await makeEntry('Three', book);
    const note = (await call('POST', '/fields', { name: 'Note', type: 'text' })).json.fieldId!;
    await call('PATCH', `/entries/${one}`, { fields: { [note]: 'a' } });
    await call('PATCH', `/entries/${two}`, { fields: { [note]: 'b' } });
    await call('DELETE', `/entries/${two}`);

    const usage = await call('GET', `/fields/${note}/usage`);
    expect(usage.json).toEqual({ entries: 2 });
    expect((await call('DELETE', `/fields/${note}`)).status).toBe(204);
    expect(await valuesOf(one)).toEqual({});
    expect(await fieldsNow()).toEqual([]);
    const again = await call('DELETE', `/fields/${note}`);
    expect(again.json.error?.message).toBe('no-such-field');
  });

  it('changes a type only while no entry holds a value', async () => {
    const book = await makeBook('Typed');
    const entry = await makeEntry('Numbered', book);
    const n = (await call('POST', '/fields', { name: 'Count', type: 'number' })).json.fieldId!;
    expect((await call('PATCH', `/fields/${n}`, { type: 'rating' })).status).toBe(200);
    await call('PATCH', `/entries/${entry}`, { fields: { [n]: 3 } });
    const refused = await call('PATCH', `/fields/${n}`, { type: 'text' });
    expect(refused.json.error).toEqual({ code: 'FIELD_REFUSED', message: 'in-use' });

    for (const f of await fieldsNow()) await call('DELETE', `/fields/${f.fieldId}`);
  });

  it('filters a search by a field, any value or one, with a number as JavaScript writes it', async () => {
    const book = await makeBook('Filtered');
    const rated = await makeEntry('Rated four', book);
    await makeEntry('Unrated', book);
    const score = (await call('POST', '/fields', { name: 'Stars', type: 'rating' })).json.fieldId!;
    await call('PATCH', `/entries/${rated}`, { fields: { [score]: 4 } });

    const titles = async (query: string): Promise<string[]> =>
      ((await call('GET', `/entries/search?${query}`)).json.hits as { title: string }[]).map((h) => h.title);
    expect(await titles(`field=${score}`)).toEqual(['Rated four']);
    expect(await titles(`field=${score}%3A4.0`)).toEqual(['Rated four']);
    expect(await titles(`field=${score}%3A3`)).toEqual([]);
    expect((await call('GET', '/entries/search?field=nope')).status).toBe(400);

    for (const f of await fieldsNow()) await call('DELETE', `/fields/${f.fieldId}`);
  });

  it('names the same values for the shared constants as the contract', async () => {
    const contract = await import('@wrenmi/api-contract');
    const core = await import('@wrenmi/core');
    const db = await import('@wrenmi/db');
    expect(core.FIELDS_MAP).toBe(contract.FIELDS_MAP);
    expect([...db.FIELD_TYPES]).toEqual(contract.FieldType.options);
    expect(db.MAX_FIELDS).toBe(contract.MAX_FIELDS);
  });
});

describe.skipIf(!addonBuilt)('to-dos over the API', () => {
  it('makes the to-do fields on asking, and the list says which entries are to-dos, done and due', async () => {
    const roles = await call('POST', '/fields/roles');
    expect(roles.status).toBe(200);
    const { todo, done, due } = roles.json as unknown as { todo: string; done: string; due: string };
    const listed = await fieldsNow();
    expect(listed.filter((f) => [todo, done, due].includes(f.fieldId)).map((f) => (f as { role?: string }).role)).toEqual(['todo', 'done', 'due']);
    expect((await call('POST', '/fields/roles')).json).toEqual(roles.json);

    const book = await makeBook('Errands');
    const eggs = await makeEntry('Buy eggs', book);
    const tax = await makeEntry('File the tax return', book);
    const plain = await makeEntry('A walk', book);
    expect((await call('PATCH', `/entries/${eggs}`, { fields: { [todo]: true, [due]: '2026-11-02' } })).status).toBe(200);
    expect((await call('PATCH', `/entries/${tax}`, { fields: { [todo]: true, [done]: true } })).status).toBe(200);

    const entries = ((await call('GET', '/entries')).json.entries ?? []) as unknown as { docId: string; todo?: unknown }[];
    const stateOf = (id: string) => entries.find((e) => e.docId === id)?.todo;
    expect(stateOf(eggs)).toEqual({ done: false, due: '2026-11-02' });
    expect(stateOf(tax)).toEqual({ done: true, due: null });
    expect(stateOf(plain)).toBeNull();

    expect((await call('PATCH', `/entries/${eggs}`, { fields: { [done]: true } })).status).toBe(200);
    const after = ((await call('GET', '/entries')).json.entries ?? []) as unknown as { docId: string; title: string; todo?: unknown }[];
    expect(after.find((e) => e.docId === eggs)).toMatchObject({ title: 'Buy eggs', todo: { done: true, due: '2026-11-02' } });
  });
});
