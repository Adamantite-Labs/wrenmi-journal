import { describe, expect, it } from 'vitest';

import type { RunResult, SqlDriver } from './driver.js';
import { META_KEYS } from './schema.js';
import {
  ATTACHMENT_METADATA_POLICIES,
  AUTO_LOCK_IDLE_MAX_MS,
  DEFAULT_ATTACHMENT_METADATA_POLICY,
  DEFAULT_AUTO_LOCK,
  SOFT_EXPIRY_MAX_MS,
  SOFT_EXPIRY_MIN_MS,
  DEFAULT_IMAGE_OPTIMISATION,
  DEFAULT_SECURITY_GUIDANCE,
  DEFAULT_VIEW,
  DEFAULT_WRITING,
  ENTRY_SORTS,
  readAttachmentMetadataPolicy,
  readAutoLock,
  readImageOptimisation,
  readSecurityGuidance,
  readShortcuts,
  readView,
  readWriting,
  writeAttachmentMetadataPolicy,
  writeAutoLock,
  writeImageOptimisation,
  writeSecurityGuidance,
  writeShortcuts,
  writeView,
  writeWriting,
} from './settings.js';

class MetaDriver implements SqlDriver {
  readonly rows = new Map<string, unknown>();
  readonly writes: string[] = [];

  exec(): void {}

  query(sql: string, params: readonly unknown[] = []): unknown[][] {
    if (!/FROM meta WHERE key = \?/.test(sql)) return [];
    const key = String(params[0]);
    return this.rows.has(key) ? [[this.rows.get(key)]] : [];
  }

  run(sql: string, params: readonly unknown[] = []): RunResult {
    this.writes.push(sql);
    this.rows.set(String(params[0]), params[1]);
    return { changes: 1, lastInsertRowid: 0 };
  }
}

const utf8 = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('the attachment metadata policy', () => {
  it('is remove when nothing is stored', () => {
    expect(readAttachmentMetadataPolicy(new MetaDriver())).toBe('remove');
    expect(DEFAULT_ATTACHMENT_METADATA_POLICY).toBe('remove');
  });

  it('round-trips every value it offers', () => {
    for (const policy of ATTACHMENT_METADATA_POLICIES) {
      const db = new MetaDriver();
      writeAttachmentMetadataPolicy(db, policy);
      expect(readAttachmentMetadataPolicy(db)).toBe(policy);
    }
  });

  it('stores keep explicitly rather than deleting the row', () => {
    const db = new MetaDriver();
    writeAttachmentMetadataPolicy(db, 'remove');
    writeAttachmentMetadataPolicy(db, 'keep');
    expect(db.rows.get(META_KEYS.attachmentMetadataPolicy)).toEqual(utf8('keep'));
    expect(readAttachmentMetadataPolicy(db)).toBe('keep');
  });

  it('upserts rather than inserting twice', () => {
    const db = new MetaDriver();
    writeAttachmentMetadataPolicy(db, 'remove');
    writeAttachmentMetadataPolicy(db, 'ask');
    expect(db.writes.every((sql) => /ON CONFLICT\(key\) DO UPDATE/.test(sql))).toBe(true);
    expect(readAttachmentMetadataPolicy(db)).toBe('ask');
  });

  it('reads an unparseable value as the default instead of throwing', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.attachmentMetadataPolicy, utf8('scrub-everything'));
    expect(readAttachmentMetadataPolicy(db)).toBe('remove');

    db.rows.set(META_KEYS.attachmentMetadataPolicy, new Uint8Array([0xff, 0xfe, 0x00]));
    expect(readAttachmentMetadataPolicy(db)).toBe('remove');
  });

  it('reads a non-blob value as the default', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.attachmentMetadataPolicy, 'keep');
    expect(readAttachmentMetadataPolicy(db)).toBe('remove');
  });
});

describe('the image optimisation settings', () => {
  it('are the documented defaults when nothing is stored', () => {
    expect(readImageOptimisation(new MetaDriver())).toEqual(DEFAULT_IMAGE_OPTIMISATION);
  });

  it('round-trip', () => {
    const db = new MetaDriver();
    writeImageOptimisation(db, { policy: 'original', preset: 'custom', quality: 0.55, maxEdge: 900 });
    expect(readImageOptimisation(db)).toEqual({
      policy: 'original',
      preset: 'custom',
      quality: 0.55,
      maxEdge: 900,
    });
  });

  it('merge rather than replace, so one change cannot reset the others', () => {
    const db = new MetaDriver();
    writeImageOptimisation(db, { policy: 'ask' });
    writeImageOptimisation(db, { preset: 'maximum' });
    expect(readImageOptimisation(db)).toEqual({
      ...DEFAULT_IMAGE_OPTIMISATION,
      policy: 'ask',
      preset: 'maximum',
    });
  });

  it('take what applies while nothing is chosen from the caller, and store only what was chosen', () => {
    const db = new MetaDriver();
    const unset = { policy: 'optimise', preset: 'maximum', quality: 0.7, maxEdge: 1600 } as const;
    expect(readImageOptimisation(db, unset)).toEqual(unset);
    expect(readAttachmentMetadataPolicy(db, 'remove')).toBe('remove');
    expect(db.rows.size).toBe(0);

    expect(writeImageOptimisation(db, { policy: 'ask' }, unset)).toEqual({ ...unset, policy: 'ask' });
    const stored = JSON.parse(new TextDecoder().decode(db.rows.get(META_KEYS.imageOptimisation) as Uint8Array)) as unknown;
    expect(stored).toEqual({ policy: 'ask' });

    expect(readImageOptimisation(db, unset)).toEqual({ ...unset, policy: 'ask' });
    expect(readImageOptimisation(db)).toEqual({ ...DEFAULT_IMAGE_OPTIMISATION, policy: 'ask' });
  });

  it('drop an undefined rather than merging it, which would blank the field', () => {
    const db = new MetaDriver();
    writeImageOptimisation(db, { policy: 'ask' });
    writeImageOptimisation(db, { policy: undefined, preset: 'high' });
    expect(readImageOptimisation(db)).toMatchObject({ policy: 'ask', preset: 'high' });
  });

  it('read a malformed row field by field rather than throwing or guessing', () => {
    const db = new MetaDriver();
    db.rows.set(
      META_KEYS.imageOptimisation,
      utf8(JSON.stringify({ policy: 'shrink-hard', preset: 'maximum', quality: 'very high', maxEdge: -4 })),
    );
    expect(readImageOptimisation(db)).toEqual({
      ...DEFAULT_IMAGE_OPTIMISATION,
      preset: 'maximum',
    });
  });

  it('reads a row that is not JSON at all as the defaults', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.imageOptimisation, utf8('optimise'));
    expect(readImageOptimisation(db)).toEqual(DEFAULT_IMAGE_OPTIMISATION);
  });
});

describe('the security page’s own state', () => {
  it('is unsaid, keeps nothing, and covers the window, before anybody visits the page', () => {
    const before = { stance: 'unsaid', keepPreviousContainer: false, coverOnBlur: false, askBeforeOpeningLinks: true, recoveryWordsOffered: false };
    expect(readSecurityGuidance(new MetaDriver())).toEqual(before);
    expect(DEFAULT_SECURITY_GUIDANCE).toEqual(before);
  });

  it('round-trips, and merges rather than replacing', () => {
    const db = new MetaDriver();
    expect(writeSecurityGuidance(db, { stance: 'at-risk' })).toEqual({
      stance: 'at-risk',
      keepPreviousContainer: false,
      coverOnBlur: false,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
    expect(writeSecurityGuidance(db, { keepPreviousContainer: true })).toEqual({
      stance: 'at-risk',
      keepPreviousContainer: true,
      coverOnBlur: false,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
    expect(writeSecurityGuidance(db, { coverOnBlur: true })).toEqual({
      stance: 'at-risk',
      keepPreviousContainer: true,
      coverOnBlur: true,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
    expect(readSecurityGuidance(db)).toEqual({
      stance: 'at-risk',
      keepPreviousContainer: true,
      coverOnBlur: true,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
    expect(writeSecurityGuidance(db, { askBeforeOpeningLinks: false })).toEqual({
      stance: 'at-risk',
      keepPreviousContainer: true,
      coverOnBlur: true,
      askBeforeOpeningLinks: false,
      recoveryWordsOffered: false,
    });
  });

  it('drops an undefined rather than merging it', () => {
    const db = new MetaDriver();
    writeSecurityGuidance(db, {
      stance: 'careful',
      keepPreviousContainer: true,
      coverOnBlur: false,
    });
    writeSecurityGuidance(db, {
      stance: undefined,
      keepPreviousContainer: undefined,
      coverOnBlur: undefined,
    });
    expect(readSecurityGuidance(db)).toEqual({
      stance: 'careful',
      keepPreviousContainer: true,
      coverOnBlur: false,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
  });

  it('reads a malformed row field by field, and falls back to the default', () => {
    const db = new MetaDriver();
    db.rows.set(
      META_KEYS.securityGuidance,
      new TextEncoder().encode(
        '{"stance":"paranoid","keepPreviousContainer":"yes","coverOnBlur":"no","askBeforeOpeningLinks":"no"}',
      ),
    );
    expect(readSecurityGuidance(db)).toEqual({
      stance: 'unsaid',
      keepPreviousContainer: false,
      coverOnBlur: false,
      askBeforeOpeningLinks: true,
      recoveryWordsOffered: false,
    });
  });

  it('reads a row that is not JSON at all as the defaults', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.securityGuidance, new TextEncoder().encode('at-risk'));
    expect(readSecurityGuidance(db)).toEqual(DEFAULT_SECURITY_GUIDANCE);
  });
});

describe('the auto-lock deadlines', () => {
  it('reads the defaults when nothing is stored', () => {
    expect(readAutoLock(new MetaDriver())).toEqual(DEFAULT_AUTO_LOCK);
    expect(DEFAULT_AUTO_LOCK).toEqual({
      idleMs: 5 * 60 * 1000,
      blurGraceMs: 5 * 60 * 1000,
      mode: 'soft',
      softExpiry: 'stay',
      softExpiryMs: 30 * 60 * 1000,
      quitWhenLocked: false,
      quitAfterMs: 30 * 60 * 1000,
    });
  });

  it('round-trips what was written', () => {
    const db = new MetaDriver();
    expect(writeAutoLock(db, { idleMs: 1_800_000 })).toEqual({
      ...DEFAULT_AUTO_LOCK,
      idleMs: 1_800_000,
    });
    expect(readAutoLock(db)).toEqual({
      ...DEFAULT_AUTO_LOCK,
      idleMs: 1_800_000,
    });
    expect(writeAutoLock(db, { mode: 'hard' }).mode).toBe('hard');
    expect(writeAutoLock(db, { idleMs: 120_000 })).toEqual({
      ...DEFAULT_AUTO_LOCK,
      idleMs: 120_000,
      mode: 'hard',
    });
  });

  it('drops a patch\u2019s undefined rather than blanking what is stored', () => {
    const db = new MetaDriver();
    writeAutoLock(db, { idleMs: 120_000, blurGraceMs: 30_000, mode: 'hard' });
    writeAutoLock(db, { idleMs: undefined, blurGraceMs: 45_000, mode: undefined });
    expect(readAutoLock(db)).toEqual({
      ...DEFAULT_AUTO_LOCK,
      idleMs: 120_000,
      blurGraceMs: 45_000,
      mode: 'hard',
    });
  });

  it('reads a value out of bounds as the default, not as the nearest legal one', () => {
    const db = new MetaDriver();
    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(JSON.stringify({ idleMs: 86_400_000, blurGraceMs: 1 })),
    );
    expect(readAutoLock(db).idleMs).not.toBe(AUTO_LOCK_IDLE_MAX_MS);
    expect(readAutoLock(db)).toEqual(DEFAULT_AUTO_LOCK);
  });

  it('reads unparseable JSON, and a non-integer, as the defaults', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.autoLock, new TextEncoder().encode('not json at all'));
    expect(readAutoLock(db)).toEqual(DEFAULT_AUTO_LOCK);

    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(JSON.stringify({ idleMs: 60_000.5, blurGraceMs: '30s' })),
    );
    expect(readAutoLock(db)).toEqual(DEFAULT_AUTO_LOCK);
  });

  it('falls back field by field, keeping the half it can read', () => {
    const db = new MetaDriver();
    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(JSON.stringify({ idleMs: 120_000, blurGraceMs: null })),
    );
    expect(readAutoLock(db)).toEqual({ ...DEFAULT_AUTO_LOCK, idleMs: 120_000 });
  });

  it('reads a mode that is not one of the two words as the default', () => {
    const db = new MetaDriver();
    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(JSON.stringify({ idleMs: 120_000, mode: 'paranoid' })),
    );
    expect(readAutoLock(db).mode).toBe(DEFAULT_AUTO_LOCK.mode);
    for (const mode of ['soft', 'hard'] as const) {
      expect(writeAutoLock(db, { mode }).mode).toBe(mode);
    }
  });

  it('keeps what a soft lock gives way to, and reads nonsense as waiting', () => {
    const db = new MetaDriver();
    expect(writeAutoLock(db, { softExpiry: 'hard', softExpiryMs: 600_000 })).toEqual({
      ...DEFAULT_AUTO_LOCK,
      softExpiry: 'hard',
      softExpiryMs: 600_000,
    });
    expect(writeAutoLock(db, { idleMs: 120_000 }).softExpiry).toBe('hard');

    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(
        JSON.stringify({ softExpiry: 'explode', softExpiryMs: SOFT_EXPIRY_MAX_MS + 1 }),
      ),
    );
    expect(readAutoLock(db).softExpiry).toBe('stay');
    expect(readAutoLock(db).softExpiryMs).toBe(DEFAULT_AUTO_LOCK.softExpiryMs);
    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(JSON.stringify({ softExpiryMs: SOFT_EXPIRY_MIN_MS })),
    );
    expect(readAutoLock(db).softExpiryMs).toBe(SOFT_EXPIRY_MIN_MS);
  });

  it('keeps quitting when locked, and reads an older `quit` as that switch', () => {
    const db = new MetaDriver();
    expect(writeAutoLock(db, { quitWhenLocked: true, quitAfterMs: 120_000 })).toEqual({
      ...DEFAULT_AUTO_LOCK,
      quitWhenLocked: true,
      quitAfterMs: 120_000,
    });

    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(JSON.stringify({ softExpiry: 'quit', softExpiryMs: 600_000 })),
    );
    expect(readAutoLock(db)).toMatchObject({
      softExpiry: 'stay',
      quitWhenLocked: true,
      quitAfterMs: 600_000,
    });

    db.rows.set(
      META_KEYS.autoLock,
      new TextEncoder().encode(
        JSON.stringify({ quitWhenLocked: 'yes', quitAfterMs: SOFT_EXPIRY_MAX_MS + 1 }),
      ),
    );
    expect(readAutoLock(db).quitWhenLocked).toBe(false);
    expect(readAutoLock(db).quitAfterMs).toBe(DEFAULT_AUTO_LOCK.quitAfterMs);
  });
});

describe('the editor’s own preference', () => {
  it('autosaves before anybody has answered, and checks no spelling until asked', () => {
    expect(readWriting(new MetaDriver())).toEqual({ autosave: true, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
    expect(DEFAULT_WRITING).toEqual({ autosave: true, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
  });

  it('keeps what it is told, either way', () => {
    const db = new MetaDriver();
    expect(writeWriting(db, { autosave: false })).toEqual({ autosave: false, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
    expect(readWriting(db)).toEqual({ autosave: false, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
    expect(writeWriting(db, { autosave: true })).toEqual({ autosave: true, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
    expect(writeWriting(db, { keepVersions: false })).toEqual({ autosave: true, keepVersions: false, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
    expect(readWriting(db)).toEqual({ autosave: true, keepVersions: false, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
  });

  it('keeps versions in a vault whose preference is older', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.writing, utf8('{"autosave":false}'));
    expect(readWriting(db)).toEqual({ autosave: false, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
  });

  it('keeps the view an entry opens in, and reads anything else as the normal one', () => {
    const db = new MetaDriver();
    expect(writeWriting(db, { view: 'markdown' })).toEqual({ autosave: true, keepVersions: true, view: 'markdown', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
    expect(readWriting(db)).toEqual({ autosave: true, keepVersions: true, view: 'markdown', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
    db.rows.set(META_KEYS.writing, utf8('{"view":"wysiwyg"}'));
    expect(readWriting(db).view).toBe('normal');
  });

  it('drops an undefined rather than blanking what is stored', () => {
    const db = new MetaDriver();
    writeWriting(db, { autosave: false });
    expect(writeWriting(db, { autosave: undefined })).toEqual({ autosave: false, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
  });

  it('reads an unreadable row as autosaving, which is the safe direction', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.writing, utf8('{"autosave":'));
    expect(readWriting(db)).toEqual({ autosave: true, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });

    db.rows.set(META_KEYS.writing, utf8('{"autosave":"yes please"}'));
    expect(readWriting(db)).toEqual({ autosave: true, keepVersions: true, view: 'normal', autoplayMainAudio: false, spellcheck: false, spellingLanguage: 'en-GB' });
  });

  it('plays nothing by itself unless the row says so in exactly one way', () => {
    const db = new MetaDriver();
    for (const stored of ['{"autoplayMainAudio":"true"}', '{"autoplayMainAudio":1}', '{"autoplayMainAudio":null}', '{']) {
      db.rows.set(META_KEYS.writing, utf8(stored));
      expect(readWriting(db).autoplayMainAudio, stored).toBe(false);
    }
    expect(writeWriting(db, { autoplayMainAudio: true }).autoplayMainAudio).toBe(true);
    expect(readWriting(db).autoplayMainAudio).toBe(true);
    expect(readWriting(db)).toMatchObject({ autosave: true, keepVersions: true, view: 'normal' });
  });
});

describe('the sidebar’s order', () => {
  it('is created, newest first, before anybody has answered', () => {
    expect(readView(new MetaDriver())).toEqual(DEFAULT_VIEW);
    expect(DEFAULT_VIEW.entrySort).toBe('created-desc');
  });

  it('round-trips every order it offers', () => {
    for (const sort of ENTRY_SORTS) {
      const db = new MetaDriver();
      expect(writeView(db, { entrySort: sort }).entrySort).toBe(sort);
      expect(readView(db).entrySort).toBe(sort);
      expect(readView(db).sidebarWidth).toBe(DEFAULT_VIEW.sidebarWidth);
    }
  });

  it('offers six, and they are the three facts in both directions', () => {
    expect([...ENTRY_SORTS]).toEqual([
      'created-desc',
      'created-asc',
      'edited-desc',
      'edited-asc',
      'name-asc',
      'name-desc',
    ]);
  });

  it('reads an order it does not recognise as the default', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.view, utf8('{"entrySort":"by-vibes"}'));
    expect(readView(db)).toEqual(DEFAULT_VIEW);

    db.rows.set(META_KEYS.view, utf8('not json'));
    expect(readView(db)).toEqual(DEFAULT_VIEW);
  });

  it('holds the sidebar width between its bounds, and reads a bad one as the default', () => {
    const db = new MetaDriver();
    expect(writeView(db, { sidebarWidth: 420 }).sidebarWidth).toBe(420);
    expect(readView(db).sidebarWidth).toBe(420);

    db.rows.set(META_KEYS.view, utf8('{"sidebarWidth":4000}'));
    expect(readView(db).sidebarWidth).toBe(DEFAULT_VIEW.sidebarWidth);
    db.rows.set(META_KEYS.view, utf8('{"sidebarWidth":310.5}'));
    expect(readView(db).sidebarWidth).toBe(DEFAULT_VIEW.sidebarWidth);
  });

  it('keeps the journal’s own window size, none until it has one, and reads a bad one as none', () => {
    const db = new MetaDriver();
    expect(readView(db).window).toBeNull();
    expect(writeView(db, { window: { width: 1320, height: 900 } }).window).toEqual({ width: 1320, height: 900 });
    expect(readView(db).window).toEqual({ width: 1320, height: 900 });
    expect(readView(db).sidebarWidth).toBe(DEFAULT_VIEW.sidebarWidth);
    for (const bad of ['{"window":{"width":120,"height":900}}', '{"window":{"width":1320.5,"height":900}}', '{"window":"big"}', '{"window":{"width":1320}}']) {
      db.rows.set(META_KEYS.view, utf8(bad));
      expect(readView(db).window, bad).toBeNull();
    }
  });
});

describe('keyboard shortcuts', () => {
  it('stores nothing until a key is changed, so a new default reaches the vault', () => {
    const db = new MetaDriver();
    expect(readShortcuts(db)).toEqual({});
    expect(db.rows.has(META_KEYS.shortcuts)).toBe(false);
  });

  it('merges a change, and removes a binding on null so the default applies again', () => {
    const db = new MetaDriver();
    writeShortcuts(db, { lock: 'Mod+Shift+L' });
    writeShortcuts(db, { search: 'F3' });
    expect(readShortcuts(db)).toEqual({ lock: 'Mod+Shift+L', search: 'F3' });
    writeShortcuts(db, { lock: null });
    expect(readShortcuts(db)).toEqual({ search: 'F3' });
  });

  it('keeps an action left with no key as an empty binding, not as the default', () => {
    const db = new MetaDriver();
    writeShortcuts(db, { newNotebook: '' });
    expect(readShortcuts(db)).toEqual({ newNotebook: '' });
  });

  it('drops what it cannot read rather than refusing the vault', () => {
    const db = new MetaDriver();
    db.rows.set(META_KEYS.shortcuts, utf8('not json'));
    expect(readShortcuts(db)).toEqual({});
    db.rows.set(META_KEYS.shortcuts, utf8('["Mod+L"]'));
    expect(readShortcuts(db)).toEqual({});
    db.rows.set(META_KEYS.shortcuts, utf8('{"panic":"Mod+K","lock":7,"quit":"F4"}'));
    expect(readShortcuts(db)).toEqual({ quit: 'F4' });
  });
});
