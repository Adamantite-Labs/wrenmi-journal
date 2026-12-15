import { request } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { randomFillSync } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  AUTO_LOCK_BLUR_MAX_MS,
  AUTO_LOCK_BLUR_MIN_MS,
  AUTO_LOCK_IDLE_MAX_MS,
  AUTO_LOCK_IDLE_MIN_MS,
  DEFAULT_AUTO_LOCK,
  SOFT_EXPIRY_MAX_MS,
  SOFT_EXPIRY_MIN_MS,
  DEFAULT_IMAGE_OPTIMISATION,
  ROOM_SAVING_DEFAULTS,
  DEFAULT_SECURITY_GUIDANCE,
  DEFAULT_SHORTCUTS,
  DEFAULT_VIEW,
  DEFAULT_WEB_PICTURES,
  DEFAULT_WRITING,
  DEFAULT_TRASH_SETTINGS,
  DEFAULT_DOCUMENT_EXPORT,
  DEFAULT_BACKUP_SETTINGS,
  BACKUP_REMINDER_DAYS_MAX,
  BACKUP_REMINDER_DAYS_MIN,
  TRASH_DAYS_MAX,
  TRASH_DAYS_MIN,
  WRITING_VIEWS,
  EntryLayout,
  ColourScheme,
  Tint,
  Accent,
  Typeface,
  DateFormat,
  TimeFormat,
  Theme,
  ShortcutAction,
  QUALITY_PRESETS,
  SIDEBAR_MAX_PX,
  SIDEBAR_MIN_PX,
} from '@wrenmi/api-contract';
import {
  AUTO_LOCK_BLUR_MAX_MS as DB_AUTO_LOCK_BLUR_MAX_MS,
  AUTO_LOCK_BLUR_MIN_MS as DB_AUTO_LOCK_BLUR_MIN_MS,
  AUTO_LOCK_IDLE_MAX_MS as DB_AUTO_LOCK_IDLE_MAX_MS,
  AUTO_LOCK_IDLE_MIN_MS as DB_AUTO_LOCK_IDLE_MIN_MS,
  DEFAULT_AUTO_LOCK as DB_DEFAULT_AUTO_LOCK,
  SOFT_EXPIRY_MAX_MS as DB_SOFT_EXPIRY_MAX_MS,
  SOFT_EXPIRY_MIN_MS as DB_SOFT_EXPIRY_MIN_MS,
  DEFAULT_IMAGE_OPTIMISATION as DB_DEFAULT_IMAGE_OPTIMISATION,
  DEFAULT_SECURITY_GUIDANCE as DB_DEFAULT_SECURITY_GUIDANCE,
  DEFAULT_VIEW as DB_DEFAULT_VIEW,
  DEFAULT_WEB_PICTURES as DB_DEFAULT_WEB_PICTURES,
  DEFAULT_WRITING as DB_DEFAULT_WRITING,
  DEFAULT_TRASH_SETTINGS as DB_DEFAULT_TRASH_SETTINGS,
  DEFAULT_DOCUMENT_EXPORT as DB_DEFAULT_DOCUMENT_EXPORT,
  DEFAULT_BACKUP_SETTINGS as DB_DEFAULT_BACKUP_SETTINGS,
  BACKUP_REMINDER_DAYS_MAX as DB_BACKUP_REMINDER_DAYS_MAX,
  BACKUP_REMINDER_DAYS_MIN as DB_BACKUP_REMINDER_DAYS_MIN,
  TRASH_DAYS_MAX as DB_TRASH_DAYS_MAX,
  TRASH_DAYS_MIN as DB_TRASH_DAYS_MIN,
  ENTRY_LAYOUTS,
  COLOUR_SCHEMES,
  TINTS,
  ACCENTS,
  TYPEFACES,
  DATE_FORMATS,
  TIME_FORMATS,
  THEMES,
  ENTRY_SORTS,
  IMAGE_OPTIMISATION_POLICIES,
  IMAGE_QUALITY_PRESETS,
  SECURITY_STANCES,
  SHORTCUT_ACTIONS,
  SIDEBAR_MAX_PX as DB_SIDEBAR_MAX_PX,
  SIDEBAR_MIN_PX as DB_SIDEBAR_MIN_PX,
  WEB_PICTURE_DOWNLOADS,
} from '@wrenmi/db';

import { SESSION_HEADER, buildRoutes } from './routes.js';
import { sendBody } from './send-body.js';
import { startApiServer, type ApiServer } from './server.js';
import { socketPathFor } from './socket.js';
import { VaultSessionManager } from './vault-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(
  join(here, '..', '..', 'container', 'build', 'Release', 'wrenmi_vfs.node'),
);

const PASSWORD = 'a sufficiently long test passphrase';
const PHOTOGRAPH = readFileSync(
  join(here, '..', '..', '..', 'fixtures', 'attachments', 'yellow-coupe.png'),
).toString('base64');
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Author (A Person) >>\n', 'utf8').toString('base64');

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
    readonly attachmentMetadataPolicy?: string;
    readonly imageOptimisation?: {
      readonly policy?: string;
      readonly preset?: string;
      readonly quality?: number;
      readonly maxEdge?: number;
    };
    readonly metadata?: {
      readonly policy?: string;
      readonly scrubbed?: boolean;
      readonly recognised?: boolean;
      readonly removedBytes?: number;
    };
    readonly byteLength?: number;
    readonly blobId?: string;
    readonly usedBytes?: number;
    readonly headroomBytes?: number;
    readonly maxAttachmentBytes?: number;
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
    sendBody(req, payload);
  });
}

async function unlock(): Promise<string> {
  const res = await call('POST', '/vault/unlock', { path: containerPath, password: PASSWORD }, '');
  expect(res.status).toBe(200);
  return res.json.session ?? '';
}

beforeAll(async () => {
  if (!addonBuilt) return;
  const { createContainer, createVault, loadArgon2id } = await import('@wrenmi/container');

  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'settings-api-'));
  containerPath = join(workspace, 'container');
  socketPath = socketPathFor(`wj-test-settings-${String(process.pid)}`);

  const randomBytes = (n: number) => randomFillSync(new Uint8Array(n));
  const created = createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 });
  writeFileSync(containerPath, created.bytes);

  const argon2id = await loadArgon2id();
  await createVault({
    path: containerPath,
    slot: 1,
    password: new TextEncoder().encode(PASSWORD),
    argon2id,
    randomBytes,
  });

  sessions = new VaultSessionManager(argon2id);
  server = await startApiServer(buildRoutes(sessions), { socketPath });
  session = await unlock();
}, 300_000);

afterAll(async () => {
  if (server !== undefined) await server.close();
  if (sessions !== undefined) await sessions.lock();
  if (addonBuilt && containerPath !== '') {
    const { acquireContainerLock } = await import('@wrenmi/container');
    const held = acquireContainerLock(containerPath);
    if (held === null) {
      throw new Error(
        'teardown leaked a container handle: the container lock is still held after sessions.lock()',
      );
    }
    held.release();
  }
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!addonBuilt)('recent imports are the session’s, not the journal’s', () => {
  const dayone = join(here, '..', '..', '..', 'fixtures', 'markdown', 'dayone', 'selected-entries-without-media.zip');

  async function importOnce(): Promise<void> {
    const preview = await call('POST', '/vault/import/preview', { app: 'dayone', source: dayone });
    expect(preview.status).toBe(200);
    const entries = (preview.json['entries'] as { id: string }[]).map((e) => e.id);
    const notebooks = (preview.json['notebooks'] as { id: string }[]).map((n) => n.id);
    const done = await call('POST', '/vault/import', {
      reviewId: preview.json['reviewId'],
      entries,
      notebooks,
      attachments: [],
      replace: [],
      copy: [],
    });
    expect(done.status).toBe(200);
  }

  const runs = async (): Promise<unknown[]> => (await call('GET', '/vault/import/runs')).json['runs'] as unknown[];

  it('forgets every run at the lock, and keeps none in the journal', async () => {
    await importOnce();
    expect(await runs()).toHaveLength(1);
    await call('POST', '/vault/lock');
    session = await unlock();
    expect(await runs()).toEqual([]);
  });

  it('clears the list on request, leaving the journal as it is', async () => {
    const here = (await call('GET', '/entries')).json['entries'] as { docId: string }[];
    expect(here).toHaveLength(2);
    for (const entry of here) expect((await call('DELETE', `/entries/${entry.docId}?permanent=true`)).status).toBe(204);
    await importOnce();
    expect(await runs()).toHaveLength(1);
    const before = (await call('GET', '/entries')).json;
    expect(before['entries']).toHaveLength(here.length);

    expect((await call('DELETE', '/vault/import/runs')).status).toBe(204);
    expect(await runs()).toEqual([]);
    expect((await call('GET', '/entries')).json).toEqual(before);
  });

  it('counts what an undo would still reach, so a run deleted by hand offers none', async () => {
    const left = async (): Promise<number> => ((await runs())[0] as { left: number }).left;
    const here = (await call('GET', '/entries')).json['entries'] as { docId: string }[];
    for (const entry of here) expect((await call('DELETE', `/entries/${entry.docId}?permanent=true`)).status).toBe(204);
    expect((await call('DELETE', '/vault/import/runs')).status).toBe(204);
    await importOnce();
    expect(await left()).toBe(2);
    const [first, second] = (await call('GET', '/entries')).json['entries'] as { docId: string }[];
    expect((await call('DELETE', `/entries/${first!.docId}`)).status).toBe(204);
    expect(await left()).toBe(2);
    expect((await call('DELETE', `/entries/${first!.docId}?permanent=true`)).status).toBe(204);
    expect((await call('DELETE', `/entries/${second!.docId}?permanent=true`)).status).toBe(204);
    expect(await left()).toBe(0);
  });
});

describe.skipIf(!addonBuilt)('vault settings over the API', () => {
  it('answers, before anything has been set, with what a container of this size starts at', async () => {
    const res = await call('GET', '/settings');
    expect(res.status).toBe(200);
    expect(res.json).toEqual({
      attachmentMetadataPolicy: ROOM_SAVING_DEFAULTS.attachmentMetadataPolicy,
      imageOptimisation: ROOM_SAVING_DEFAULTS.imageOptimisation,
      webPictures: DEFAULT_WEB_PICTURES,
      guidance: DEFAULT_SECURITY_GUIDANCE,
      autoLock: DEFAULT_AUTO_LOCK,
      writing: DEFAULT_WRITING,
      view: DEFAULT_VIEW,
      shortcuts: DEFAULT_SHORTCUTS,
      trash: DEFAULT_TRASH_SETTINGS,
      documentExport: DEFAULT_DOCUMENT_EXPORT,
      backup: expect.objectContaining(DEFAULT_BACKUP_SETTINGS),
      recoveryWordsDue: true,
    });
  });

  it('stops the offer of recovery words being due once it has been answered, across a lock', async () => {
    expect(((await call('GET', '/settings')).json as { recoveryWordsDue: unknown }).recoveryWordsDue).toBe(true);
    const answered = await call('PATCH', '/settings', { guidance: { recoveryWordsOffered: true } });
    expect((answered.json as { recoveryWordsDue: unknown }).recoveryWordsDue).toBe(false);
    await call('POST', '/vault/lock');
    session = await unlock();
    expect(((await call('GET', '/settings')).json as { recoveryWordsDue: unknown }).recoveryWordsDue).toBe(false);
    await call('PATCH', '/settings', { guidance: { recoveryWordsOffered: false } });
  });

  it('keeps the reminder, counts from the oldest entry until a backup, and never takes a backup date from a request', async () => {
    const notebookId = ((await call('POST', '/notebooks', { title: 'Backups', parentId: null })).json as { docId: string }).docId;
    expect((await call('POST', '/entries', { title: 'Counted from', body: 'x', notebookId })).status).toBe(201);
    const before = ((await call('GET', '/settings')).json as { backup: { lastAt: unknown; since: number; recent: unknown } }).backup;
    expect(before.lastAt).toBeNull();
    expect(before.recent).toEqual([]);
    expect(before.since).toBeLessThanOrEqual(Date.now());
    await call('PATCH', '/settings', { backup: { lastAt: 5 } });
    expect(((await call('GET', '/settings')).json as { backup: { lastAt: unknown; recent: unknown } }).backup).toMatchObject({ lastAt: null, recent: [] });
    expect(before).toMatchObject({ reminderDays: null });
    const on = await call('PATCH', '/settings', { backup: { reminderDays: 30 } });
    expect((on.json as { backup: { reminderDays: unknown } }).backup.reminderDays).toBe(30);
    expect((await call('PATCH', '/settings', { backup: { reminderDays: 0 } })).status).toBe(400);
    const off = await call('PATCH', '/settings', { backup: { reminderDays: null } });
    expect((off.json as { backup: { reminderDays: unknown } }).backup.reminderDays).toBeNull();
  });

  it('keeps whether exporting one entry asks first, and reads it back', async () => {
    const off = await call('PATCH', '/settings', { documentExport: { ask: false } });
    expect(off.status).toBe(200);
    expect((off.json as { documentExport: unknown }).documentExport).toEqual({ ask: false });
    expect(((await call('GET', '/settings')).json as { documentExport: unknown }).documentExport).toEqual({ ask: false });
    const on = await call('PATCH', '/settings', { documentExport: { ask: true } });
    expect((on.json as { documentExport: unknown }).documentExport).toEqual({ ask: true });
  });

  it('states one set of defaults, in two packages that cannot import one another', () => {
    expect(DEFAULT_IMAGE_OPTIMISATION).toEqual(DB_DEFAULT_IMAGE_OPTIMISATION);
    expect([...IMAGE_OPTIMISATION_POLICIES]).toEqual(['optimise', 'original', 'ask']);
    expect([...IMAGE_QUALITY_PRESETS]).toEqual(['high', 'balanced', 'maximum', 'custom']);
    expect(DEFAULT_IMAGE_OPTIMISATION.quality).toBe(QUALITY_PRESETS.balanced.quality);
    expect(DEFAULT_IMAGE_OPTIMISATION.maxEdge).toBe(QUALITY_PRESETS.balanced.maxEdge);
    expect(DEFAULT_WEB_PICTURES).toEqual(DB_DEFAULT_WEB_PICTURES);
    expect([...WEB_PICTURE_DOWNLOADS]).toEqual(['ask', 'always', 'never']);
    expect(DEFAULT_WEB_PICTURES.download).toBe('ask');
    expect(DEFAULT_WEB_PICTURES.quality).toBe(QUALITY_PRESETS.maximum.quality);
    expect(DEFAULT_WEB_PICTURES.maxEdge).toBe(QUALITY_PRESETS.maximum.maxEdge);
    expect(DEFAULT_SECURITY_GUIDANCE).toEqual(DB_DEFAULT_SECURITY_GUIDANCE);
    expect([...SECURITY_STANCES]).toEqual(['unsaid', 'everyday', 'careful', 'at-risk']);
    expect(DEFAULT_AUTO_LOCK).toEqual(DB_DEFAULT_AUTO_LOCK);
    expect(AUTO_LOCK_IDLE_MIN_MS).toBe(DB_AUTO_LOCK_IDLE_MIN_MS);
    expect(AUTO_LOCK_IDLE_MAX_MS).toBe(DB_AUTO_LOCK_IDLE_MAX_MS);
    expect(AUTO_LOCK_BLUR_MIN_MS).toBe(DB_AUTO_LOCK_BLUR_MIN_MS);
    expect(AUTO_LOCK_BLUR_MAX_MS).toBe(DB_AUTO_LOCK_BLUR_MAX_MS);
    expect(SOFT_EXPIRY_MIN_MS).toBe(DB_SOFT_EXPIRY_MIN_MS);
    expect(SOFT_EXPIRY_MAX_MS).toBe(DB_SOFT_EXPIRY_MAX_MS);
    expect(DEFAULT_AUTO_LOCK).toEqual({
      idleMs: 5 * 60 * 1000,
      blurGraceMs: 5 * 60 * 1000,
      mode: 'soft',
      softExpiry: 'stay',
      softExpiryMs: 30 * 60 * 1000,
      quitWhenLocked: false,
      quitAfterMs: 30 * 60 * 1000,
    });
    expect(DEFAULT_WRITING).toEqual(DB_DEFAULT_WRITING);
    expect(DEFAULT_WRITING).toEqual({
      autosave: true,
      keepVersions: true,
      view: 'normal',
      autoplayMainAudio: false,
      spellcheck: false,
      spellingLanguage: 'en-GB',
    });
    expect([...WRITING_VIEWS]).toEqual(['normal', 'markdown']);
    expect(DEFAULT_VIEW).toEqual(DB_DEFAULT_VIEW);
    expect(DEFAULT_VIEW.entrySort).toBe('created-desc');
    expect(DEFAULT_VIEW.sidebarWidth).toBe(310);
    expect([SIDEBAR_MIN_PX, SIDEBAR_MAX_PX]).toEqual([DB_SIDEBAR_MIN_PX, DB_SIDEBAR_MAX_PX]);
    expect(DEFAULT_VIEW.entryLayout).toBe('detailed');
    expect([...ENTRY_LAYOUTS]).toEqual([...EntryLayout.options]);
    expect(DEFAULT_VIEW.colourScheme).toBe('system');
    expect([...COLOUR_SCHEMES]).toEqual([...ColourScheme.options]);
    expect(DEFAULT_VIEW.tint).toBe('graphite');
    expect([...TINTS]).toEqual([...Tint.options]);
    expect(DEFAULT_VIEW.theme).toBe('dusk');
    expect([...THEMES]).toEqual([...Theme.options]);
    expect(DEFAULT_VIEW.accent).toBe('none');
    expect([...ACCENTS]).toEqual([...Accent.options]);
    expect(DEFAULT_VIEW.typeface).toBe('none');
    expect([...TYPEFACES]).toEqual([...Typeface.options]);
    expect(DEFAULT_VIEW.dateFormat).toBe('auto');
    expect([...DATE_FORMATS]).toEqual([...DateFormat.options]);
    expect(DEFAULT_VIEW.timeFormat).toBe('auto');
    expect([...TIME_FORMATS]).toEqual([...TimeFormat.options]);
    expect(DEFAULT_TRASH_SETTINGS).toEqual(DB_DEFAULT_TRASH_SETTINGS);
    expect(DEFAULT_TRASH_SETTINGS).toEqual({ autoEmpty: true, days: 30 });
    expect(DEFAULT_DOCUMENT_EXPORT).toEqual(DB_DEFAULT_DOCUMENT_EXPORT);
    expect(DEFAULT_DOCUMENT_EXPORT).toEqual({ ask: true });
    expect({ ...DEFAULT_BACKUP_SETTINGS, recent: [] }).toEqual(DB_DEFAULT_BACKUP_SETTINGS);
    expect([BACKUP_REMINDER_DAYS_MIN, BACKUP_REMINDER_DAYS_MAX]).toEqual([DB_BACKUP_REMINDER_DAYS_MIN, DB_BACKUP_REMINDER_DAYS_MAX]);
    expect([TRASH_DAYS_MIN, TRASH_DAYS_MAX]).toEqual([DB_TRASH_DAYS_MIN, DB_TRASH_DAYS_MAX]);
    expect([TRASH_DAYS_MIN, TRASH_DAYS_MAX]).toEqual([1, 365]);
    expect([...SHORTCUT_ACTIONS]).toEqual([...ShortcutAction.options]);
    expect([...ENTRY_SORTS]).toEqual([
      'created-desc',
      'created-asc',
      'edited-desc',
      'edited-asc',
      'name-asc',
      'name-desc',
    ]);
  });

  it('keeps a rebound key in the vault, across a lock, and puts the default back on null', async () => {
    const bound = await call('PATCH', '/settings', { shortcuts: { lock: 'Mod+Shift+L' } });
    expect(bound.status).toBe(200);
    expect(bound.json['shortcuts']).toEqual({ ...DEFAULT_SHORTCUTS, lock: 'Mod+Shift+L' });

    await call('POST', '/vault/lock');
    session = await unlock();
    expect((await call('GET', '/settings')).json['shortcuts']).toEqual({
      ...DEFAULT_SHORTCUTS,
      lock: 'Mod+Shift+L',
    });

    const back = await call('PATCH', '/settings', { shortcuts: { lock: null } });
    expect(back.json['shortcuts']).toEqual(DEFAULT_SHORTCUTS);
  });

  it('leaves an action with no key when asked, except the list of shortcuts', async () => {
    const none = await call('PATCH', '/settings', { shortcuts: { newNotebook: '' } });
    expect(none.status).toBe(200);
    expect((none.json['shortcuts'] as Record<string, string>)['newNotebook']).toBe('');

    const refused = await call('PATCH', '/settings', { shortcuts: { shortcuts: '' } });
    expect(refused.status).toBe(400);
    await call('PATCH', '/settings', { shortcuts: { newNotebook: null } });
  });

  it('refuses a key another action holds, rather than moving it', async () => {
    const res = await call('PATCH', '/settings', { shortcuts: { search: DEFAULT_SHORTCUTS.lock } });
    expect(res.status).toBe(400);
    expect(res.json.error?.message).toContain('lock');
    expect((await call('GET', '/settings')).json['shortcuts']).toEqual(DEFAULT_SHORTCUTS);
  });

  it('takes two keys swapped in one request, because the result has no conflict', async () => {
    const res = await call('PATCH', '/settings', {
      shortcuts: { newEntry: DEFAULT_SHORTCUTS.newNotebook, newNotebook: DEFAULT_SHORTCUTS.newEntry },
    });
    expect(res.status).toBe(200);
    await call('PATCH', '/settings', { shortcuts: { newEntry: null, newNotebook: null } });
  });

  it('refuses print, the clipboard and the editor’s own keys', async () => {
    for (const key of ['Mod+P', 'Mod+C', 'Mod+V', 'Mod+Z', 'Mod+B', 'Mod+Alt+1']) {
      const res = await call('PATCH', '/settings', { shortcuts: { search: key } });
      expect(res.status, key).toBe(400);
    }
  });

  it('refuses a key that is not one, or needs no modifier', async () => {
    for (const key of ['L', 'Shift+L', 'Mod+Space', 'Ctrl+L', 'Mod+L+K', 'Mod+ß']) {
      const res = await call('PATCH', '/settings', { shortcuts: { search: key } });
      expect(res.status, key).toBe(400);
    }
    const fn = await call('PATCH', '/settings', { shortcuts: { search: 'F3' } });
    expect(fn.status).toBe(200);
    await call('PATCH', '/settings', { shortcuts: { search: null } });
  });

  it('writes nothing else when the shortcuts in a request are refused', async () => {
    const before = (await call('GET', '/settings')).json;
    const res = await call('PATCH', '/settings', {
      writing: { autosave: false },
      shortcuts: { search: 'Mod+P' },
    });
    expect(res.status).toBe(400);
    expect((await call('GET', '/settings')).json).toEqual(before);
  });

  it('keeps the auto-lock deadlines in the vault, across a lock', async () => {
    await call('PATCH', '/settings', { autoLock: { idleMs: 1_800_000 } });
    await call('POST', '/vault/lock');
    session = await unlock();

    expect((await call('GET', '/settings')).json.autoLock).toEqual({
      ...DEFAULT_AUTO_LOCK,
      idleMs: 1_800_000,
    });
    await call('PATCH', '/settings', { autoLock: DEFAULT_AUTO_LOCK });
  });

  it('merges an auto-lock change field by field', async () => {
    await call('PATCH', '/settings', { autoLock: { idleMs: 120_000 } });
    const res = await call('PATCH', '/settings', { autoLock: { blurGraceMs: 30_000 } });
    expect(res.json.autoLock).toEqual({
      ...DEFAULT_AUTO_LOCK,
      idleMs: 120_000,
      blurGraceMs: 30_000,
    });
    await call('PATCH', '/settings', { autoLock: DEFAULT_AUTO_LOCK });
  });

  it('refuses a deadline outside the range rather than clamping it', async () => {
    expect((await call('PATCH', '/settings', { autoLock: { idleMs: 8 * 3_600_000 } })).status).toBe(
      400,
    );
    expect((await call('PATCH', '/settings', { autoLock: { idleMs: 1000 } })).status).toBe(400);
    expect((await call('PATCH', '/settings', { autoLock: { blurGraceMs: 1000 } })).status).toBe(400);
    expect((await call('GET', '/settings')).json.autoLock).toEqual(DEFAULT_AUTO_LOCK);
  });

  it('keeps what the unlock screen may hold in the vault, across a lock', async () => {
    expect((await call('GET', '/settings')).json.autoLock).toEqual(DEFAULT_AUTO_LOCK);
    await call('PATCH', '/settings', { autoLock: { mode: 'hard' } });
    await call('POST', '/vault/lock');
    session = await unlock();
    expect((await call('GET', '/settings')).json.autoLock).toEqual({
      ...DEFAULT_AUTO_LOCK,
      mode: 'hard',
    });
    const res = await call('PATCH', '/settings', { autoLock: { idleMs: 120_000 } });
    expect(res.json.autoLock).toEqual({
      ...DEFAULT_AUTO_LOCK,
      idleMs: 120_000,
      mode: 'hard',
    });
    await call('PATCH', '/settings', { autoLock: DEFAULT_AUTO_LOCK });
  });

  it('refuses a lock mode that is neither word rather than guessing', async () => {
    expect((await call('PATCH', '/settings', { autoLock: { mode: 'softish' } })).status).toBe(400);
    expect((await call('PATCH', '/settings', { autoLock: { mode: true } })).status).toBe(400);
    expect((await call('GET', '/settings')).json.autoLock).toEqual(DEFAULT_AUTO_LOCK);
  });

  it('keeps what a soft lock gives way to, across a lock, and refuses anything else', async () => {
    await call('PATCH', '/settings', {
      autoLock: { softExpiry: 'hard', softExpiryMs: 600_000, quitWhenLocked: true, quitAfterMs: 120_000 },
    });
    await call('POST', '/vault/lock');
    session = await unlock();
    expect((await call('GET', '/settings')).json.autoLock).toEqual({
      ...DEFAULT_AUTO_LOCK,
      softExpiry: 'hard',
      softExpiryMs: 600_000,
      quitWhenLocked: true,
      quitAfterMs: 120_000,
    });
    for (const softExpiry of ['never', 'quit']) {
      expect((await call('PATCH', '/settings', { autoLock: { softExpiry } })).status).toBe(400);
    }
    expect((await call('PATCH', '/settings', { autoLock: { quitWhenLocked: 'yes' } })).status).toBe(
      400,
    );
    for (const quitAfterMs of [0, SOFT_EXPIRY_MIN_MS - 1, SOFT_EXPIRY_MAX_MS + 1]) {
      expect((await call('PATCH', '/settings', { autoLock: { quitAfterMs } })).status).toBe(400);
    }
    for (const softExpiryMs of [0, SOFT_EXPIRY_MIN_MS - 1, SOFT_EXPIRY_MAX_MS + 1, 90_000.5]) {
      expect((await call('PATCH', '/settings', { autoLock: { softExpiryMs } })).status).toBe(400);
    }
    await call('PATCH', '/settings', { autoLock: DEFAULT_AUTO_LOCK });
    expect((await call('GET', '/settings')).json.autoLock).toEqual(DEFAULT_AUTO_LOCK);
  });

  it('offers no unbounded idle timeout under any name', async () => {
    for (const idleMs of [0, Number.MAX_SAFE_INTEGER, 24 * 3_600_000, 4 * 3_600_000 + 1]) {
      expect((await call('PATCH', '/settings', { autoLock: { idleMs } })).status).toBe(400);
    }
    expect(AUTO_LOCK_IDLE_MAX_MS).toBe(4 * 60 * 60 * 1000);
  });

  it('keeps the security page’s state in the vault, across a lock', async () => {
    await call('PATCH', '/settings', {
      guidance: { stance: 'at-risk', keepPreviousContainer: true, coverOnBlur: false },
    });
    await call('POST', '/vault/lock');
    session = await unlock();

    expect((await call('GET', '/settings')).json.guidance).toEqual({
      stance: 'at-risk',
      keepPreviousContainer: true,
      coverOnBlur: false,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
    await call('PATCH', '/settings', { guidance: DEFAULT_SECURITY_GUIDANCE });
  });

  it('merges a guidance change field by field', async () => {
    await call('PATCH', '/settings', { guidance: { keepPreviousContainer: true } });
    await call('PATCH', '/settings', { guidance: { coverOnBlur: true } });
    const res = await call('PATCH', '/settings', { guidance: { stance: 'careful' } });
    expect(res.json.guidance).toEqual({
      stance: 'careful',
      keepPreviousContainer: true,
      coverOnBlur: true,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
    await call('PATCH', '/settings', { guidance: DEFAULT_SECURITY_GUIDANCE });
  });

  it('refuses a stance that is not one of the four', async () => {
    const res = await call('PATCH', '/settings', { guidance: { stance: 'paranoid' } });
    expect(res.status).toBe(400);
  });

  it('merges an optimisation change field by field', async () => {
    await call('PATCH', '/settings', { imageOptimisation: { policy: 'ask' } });
    const res = await call('PATCH', '/settings', { imageOptimisation: { preset: 'maximum' } });

    expect(res.json.imageOptimisation).toEqual({
      ...ROOM_SAVING_DEFAULTS.imageOptimisation,
      policy: 'ask',
      preset: 'maximum',
    });
    await call('PATCH', '/settings', { imageOptimisation: DEFAULT_IMAGE_OPTIMISATION });
  });

  it('merges a web-picture change field by field, and keeps it in the vault', async () => {
    await call('PATCH', '/settings', { webPictures: { download: 'never' } });
    const res = await call('PATCH', '/settings', { webPictures: { preset: 'custom', quality: 0.5 } });
    expect(res.json.webPictures).toEqual({
      ...DEFAULT_WEB_PICTURES,
      download: 'never',
      preset: 'custom',
      quality: 0.5,
    });
    await call('POST', '/vault/lock');
    session = await unlock();
    expect((await call('GET', '/settings')).json.webPictures).toMatchObject({ download: 'never', quality: 0.5 });
    expect((await call('PATCH', '/settings', { webPictures: { download: 'sometimes' } })).status).toBe(400);
    await call('PATCH', '/settings', { webPictures: DEFAULT_WEB_PICTURES });
  });

  it('refuses a quality outside the range rather than clamping it', async () => {
    const res = await call('PATCH', '/settings', { imageOptimisation: { quality: 4 } });
    expect(res.status).toBe(400);
  });

  it('keeps the optimisation settings in the vault too', async () => {
    await call('PATCH', '/settings', {
      imageOptimisation: { policy: 'original', preset: 'high' },
    });
    await call('POST', '/vault/lock');
    session = await unlock();

    expect((await call('GET', '/settings')).json.imageOptimisation).toMatchObject({
      policy: 'original',
      preset: 'high',
    });
    await call('PATCH', '/settings', { imageOptimisation: DEFAULT_IMAGE_OPTIMISATION });
  });

  it('refuses to say anything while locked', async () => {
    const res = await call('GET', '/settings', undefined, '');
    expect(res.status).toBe(401);
    expect(res.json.error?.code).toBe('VAULT_LOCKED');
    expect(res.json.error?.message).toBe('the vault is locked');
  });

  it('refuses a change while locked', async () => {
    const res = await call('PATCH', '/settings', { attachmentMetadataPolicy: 'remove' }, '');
    expect(res.status).toBe(401);
  });

  it('refuses a body that changes nothing rather than answering 200', async () => {
    const res = await call('PATCH', '/settings', {});
    expect(res.status).toBe(400);
  });

  it('refuses "ask" as an upload policy — it is a state of the interface', async () => {
    const res = await call('POST', '/attachments', {
      mediaType: 'image/png',
      data: PDF,
      metadataPolicy: 'ask',
    });
    expect(res.status).toBe(400);
  });

  it('keeps the choice in the vault, so it survives a lock and unlock', async () => {
    expect(
      (await call('PATCH', '/settings', { attachmentMetadataPolicy: 'remove' })).json
        .attachmentMetadataPolicy,
    ).toBe('remove');

    await call('POST', '/vault/lock');
    session = await unlock();

    expect((await call('GET', '/settings')).json.attachmentMetadataPolicy).toBe('remove');
  });

  it('scrubs an upload because the vault says so, with no per-file policy sent', async () => {
    await call('PATCH', '/settings', { attachmentMetadataPolicy: 'remove' });
    const res = await call('POST', '/attachments', { mediaType: 'image/png', data: PHOTOGRAPH });
    expect(res.status).toBe(201);
    expect(res.json.metadata).toEqual({
      policy: 'remove',
      scrubbed: true,
      recognised: true,
      removedBytes: expect.any(Number) as number,
    });
    expect(res.json.metadata?.removedBytes ?? 0).toBeGreaterThan(23_000);
  });

  it('lets one upload keep its metadata in a vault set to remove', async () => {
    await call('PATCH', '/settings', { attachmentMetadataPolicy: 'remove' });
    const res = await call('POST', '/attachments', {
      mediaType: 'image/png',
      data: PHOTOGRAPH,
      metadataPolicy: 'keep',
    });
    expect(res.status).toBe(201);
    expect(res.json.metadata).toEqual({
      policy: 'keep',
      scrubbed: false,
      recognised: true,
      removedBytes: 0,
    });
    expect(res.json.byteLength).toBe(Buffer.from(PHOTOGRAPH, 'base64').byteLength);
  });

  it('refuses a file larger than one write can carry, before writing anything', async () => {
    const usage = await call('GET', '/vault/usage');
    const max = usage.json.maxAttachmentBytes ?? 0;
    expect(max).toBeGreaterThan(0);
    expect(max).toBeLessThan(usage.json.headroomBytes ?? 0);

    const tooBig = Buffer.alloc(max + 1024, 7).toString('base64');
    const res = await call('POST', '/attachments', { mediaType: 'image/png', data: tooBig });

    expect(res.status).toBe(413);
    expect(res.json.error?.code).toBe('ATTACHMENT_TOO_LARGE');
    expect(res.json.error?.message).toMatch(/more room/);

    const after = await call('GET', '/vault/usage');
    expect(after.json.usedBytes).toBe(usage.json.usedBytes);
  });

  it('takes a file it already holds, however large, because that writes nothing', async () => {
    const usage = await call('GET', '/vault/usage');
    const max = usage.json.maxAttachmentBytes ?? 0;
    const data = Buffer.alloc(Math.floor(max * 0.9), 3).toString('base64');
    const first = await call('POST', '/attachments', { mediaType: 'image/png', data });
    expect(first.status).toBe(201);

    const again = await call('POST', '/attachments', { mediaType: 'image/png', data });
    expect(again.status).toBe(201);
    expect(again.json.blobId).toBe(first.json.blobId);
  });

  it('distinguishes a kept file from one it cannot parse', async () => {
    await call('PATCH', '/settings', { attachmentMetadataPolicy: 'keep' });
    const kept = await call('POST', '/attachments', { mediaType: 'image/png', data: PHOTOGRAPH });
    const unreadable = await call('POST', '/attachments', {
      mediaType: 'application/pdf',
      data: PDF,
    });

    expect(kept.json.metadata?.recognised).toBe(true);
    expect(unreadable.json.metadata?.recognised).toBe(false);
    expect(kept.json.metadata?.policy).toBe('keep');
    expect(unreadable.json.metadata?.policy).toBe('keep');
  });
});

describe.skipIf(!addonBuilt)('audio over the API', () => {
  const audio = (name: string): Buffer =>
    readFileSync(join(here, '..', '..', '..', 'fixtures', 'audio', name));
  const CANARIES = ['CANARY-TITLE-F682', 'CANARY-ARTIST', 'CANARY-COMMENT', '51.4779'];

  it('stores an audio file as what its bytes are, whatever the upload called it', async () => {
    const opus = await call('POST', '/attachments', {
      mediaType: 'application/octet-stream',
      data: audio('tone.opus').toString('base64'),
      metadataPolicy: 'keep',
    });
    expect(opus.status).toBe(201);
    expect(opus.json.mediaType).toBe('audio/ogg');

    const m4a = await call('POST', '/attachments', {
      mediaType: 'audio/x-m4a',
      data: audio('tone.m4a').toString('base64'),
      metadataPolicy: 'keep',
    });
    expect(m4a.json.mediaType).toBe('audio/mp4');
    const back = await call('GET', `/attachments/${String(m4a.json.blobId)}`);
    expect(back.json['mediaType']).toBe('audio/mp4');
  });

  it('removes a recording’s tags when asked, and the bytes read back show it', async () => {
    for (const name of ['tone.mp3', 'tone.m4a', 'tone.wav', 'tone.flac']) {
      const res = await call('POST', '/attachments', {
        mediaType: 'audio/mpeg',
        data: audio(name).toString('base64'),
        metadataPolicy: 'remove',
      });
      expect(res.status, name).toBe(201);
      expect(res.json.metadata, name).toMatchObject({ policy: 'remove', scrubbed: true, recognised: true });
      const back = await call('GET', `/attachments/${String(res.json.blobId)}`);
      const stored = Buffer.from(String(back.json['data']), 'base64').toString('latin1');
      for (const canary of CANARIES) expect(stored, `${name}: ${canary}`).not.toContain(canary);
    }
  });

  it('never says an Opus file was cleaned: it is stored as it came, and said to be', async () => {
    const res = await call('POST', '/attachments', {
      mediaType: 'audio/ogg',
      data: audio('tone.opus').toString('base64'),
      metadataPolicy: 'remove',
    });
    expect(res.json.metadata).toEqual({ policy: 'remove', scrubbed: false, recognised: false, removedBytes: 0 });
  });

  it('takes a file larger than the other routes’ body limit, and refuses it for want of room, not size', async () => {
    const big = Buffer.alloc(9 * 1024 * 1024, 7).toString('base64');
    const res = await call('POST', '/attachments', { mediaType: 'audio/mpeg', data: big });
    expect(res.status).toBe(413);
    expect(res.json.error?.code).toBe('ATTACHMENT_TOO_LARGE');

    const settings = await call('PATCH', '/settings', { padding: big });
    expect(settings.status).toBe(413);
    expect(settings.json.error?.code).toBe('INVALID_REQUEST');
  });
});

describe.skipIf(!addonBuilt)('files kept on an entry, over the API', () => {
  const pdf = Buffer.from('%PDF-1.7\n1 0 obj << /Author (A Person) >> endobj\n%%EOF\n', 'latin1').toString('base64');

  it('stores a PDF as one only when its bytes are one', async () => {
    const real = await call('POST', '/attachments', { mediaType: 'application/octet-stream', data: pdf, metadataPolicy: 'keep' });
    expect(real.status).toBe(201);
    expect(real.json.mediaType).toBe('application/pdf');

    const pretending = await call('POST', '/attachments', {
      mediaType: 'application/pdf',
      data: Buffer.from('<html><script>steal()</script></html>').toString('base64'),
      metadataPolicy: 'keep',
    });
    expect(pretending.json.mediaType).toBe('application/octet-stream');
  });

  it('never says a PDF’s details were removed', async () => {
    const res = await call('POST', '/attachments', { mediaType: 'application/pdf', data: pdf, metadataPolicy: 'remove' });
    expect(res.json.metadata).toEqual({ policy: 'remove', scrubbed: false, recognised: false, removedBytes: 0 });
  });

  it('says what a stored file is without sending its bytes', async () => {
    const stored = await call('POST', '/attachments', { mediaType: 'text/csv', data: Buffer.from('a,b\n1,2\n').toString('base64'), metadataPolicy: 'keep' });
    const about = await call('GET', `/attachments/${String(stored.json.blobId)}/about`);
    expect(about.status).toBe(200);
    expect(about.json).toEqual({
      blobId: stored.json.blobId,
      mediaType: 'text/csv',
      byteLength: 8,
      createdAt: expect.any(Number),
      name: null,
      details: { description: null, tags: [], source: null },
    });
    const listed = (await call('GET', '/attachments')).json.attachments as { blobId: string; createdAt: number }[];
    expect(about.json.createdAt).toBe(listed.find((one) => one.blobId === stored.json.blobId)?.createdAt);
    expect(about.json).not.toHaveProperty('data');
    expect((await call('GET', `/attachments/${'0'.repeat(32)}/about`)).status).toBe(404);
  });
});

describe.skipIf(!addonBuilt)('the words added to spellcheck, over the API', () => {
  it('adds, lists and removes words, in lower case and once each, and refuses what is not a word', async () => {
    expect((await call('GET', '/spelling')).json).toEqual({ words: [] });
    expect((await call('PATCH', '/spelling', { add: ['Ottoline', 'ottoline', 'Greenwich-on-Sea'] })).json).toEqual({
      words: ['greenwich-on-sea', 'ottoline'],
    });
    expect((await call('PATCH', '/spelling', { add: ['two words'] })).status).toBe(400);
    expect((await call('PATCH', '/spelling', { remove: ['OTTOLINE'] })).json).toEqual({ words: ['greenwich-on-sea'] });
    expect((await call('GET', '/spelling')).json).toEqual({ words: ['greenwich-on-sea'] });
    await call('PATCH', '/settings', { writing: { spellingLanguage: 'en-US' } });
    expect((await call('GET', '/settings')).json.writing).toMatchObject({ spellcheck: false, spellingLanguage: 'en-US' });
  });
});
