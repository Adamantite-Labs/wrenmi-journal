import {
  KEY_BYTES,
  ascii,
  deriveKpw,
  hkdfSha512,
  keyRecordRpId,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';
import { randomBytes as nodeRandom } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { readContainerSnapshot } from './file.js';
import { fido2AddonPath } from './fido2.js';
import { fido2TestBuilt, loadVirtualKeys } from './fido2.testing.js';
import { FILE_SALT_BYTES, MAX_KEYS_PER_SLOT, QUANTUM_BYTES } from './geometry.js';
import { keyAnswerFor } from './key-answer.js';
import {
  KeyLimitError,
  addKey,
  keyWrapsOf,
  recoveryWrapOf,
  registeredKeys,
  removeKey,
  removeRecoveryKey,
  replacePasswordWithRecovery,
  setRecoveryKey,
  type JournalAccess,
} from './keys.js';
import { changePassword } from './password.js';
import { unlockContainer, type KeyAnswer } from './unlock.js';
import { createVault } from './vault.js';

const random: RandomBytesFn = (n) => new Uint8Array(nodeRandom(n));
const argon2id: Argon2idFn = async (password, _salt, params) =>
  hkdfSha512(password, ascii(`stub/${String(params.m)}`), params.dkLen);

const scratch = join(dirname(fileURLToPath(import.meta.url)), '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'keys-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

const PASSWORD = ascii('the journal password');
const RENEWED = ascii('a new journal password');
let n = 0;

async function journal(): Promise<string> {
  const path = join(workspace, `j${String(n++)}.wjc`);
  writeFileSync(path, createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 0 }).bytes);
  await createVault({ path, slot: 1, password: PASSWORD, argon2id, randomBytes: random });
  return path;
}

async function open(path: string, password: Uint8Array, keyAnswer?: KeyAnswer) {
  const snapshot = await readContainerSnapshot(path);
  return unlockContainer({
    read: snapshot.read,
    fileSize: snapshot.fileSize,
    password,
    argon2id,
    ...(keyAnswer === undefined ? {} : { keyAnswer }),
  });
}

const ready = existsSync(fido2AddonPath()) && fido2TestBuilt();

describe.skipIf(!ready)("a journal's security keys", () => {
  const keys = loadVirtualKeys();
  const answer = (path: string, pin: string | null = null) =>
    keyAnswerFor({ fido2: keys.fido2, path, pin: () => Promise.resolve(pin) });

  async function access(path: string, password: Uint8Array, keyAnswer?: KeyAnswer): Promise<JournalAccess> {
    const opened = await open(path, password, keyAnswer);
    if (opened === null) throw new Error('did not open');
    const snapshot = await readContainerSnapshot(path);
    const kPw = await deriveKpw(argon2id, password, snapshot.read(0, FILE_SALT_BYTES));
    return { path, slot: opened.slot, headerKey: opened.headerKey, header: opened.header, kPw, opener: opened.factors, randomBytes: random };
  }

  async function enrol(container: string, keyPath: string, pin: string | null = null) {
    const rpSeed = random(16);
    const rpId = keyRecordRpId(rpSeed);
    const credentialId = await keys.fido2.makeCredential({ path: keyPath, rpId, pin });
    const salt = (await readContainerSnapshot(container)).read(0, FILE_SALT_BYTES);
    const secret = await keys.fido2.hmacSecret({ path: keyPath, rpId, credentialId, salt, pin });
    return { record: { credentialId, rpSeed, pinUsed: pin !== null }, secret };
  }

  async function addTo(path: string, keyPath: string, opener?: KeyAnswer, pin: string | null = null) {
    return addKey(await access(path, PASSWORD, opener), await enrol(path, keyPath, pin));
  }

  it('makes the journal need the password and the key: the password alone opens it no more', async () => {
    const path = await journal();
    const key = keys.create('add');
    const { key: added } = await addTo(path, key);

    expect(await open(path, PASSWORD)).toBeNull();
    const opened = await open(path, PASSWORD, answer(key));
    expect(opened?.slot).toBe(1);
    expect(opened?.factors).toHaveLength(2);
    expect(opened?.wrap).toBe(added.wrap);
    expect(keyWrapsOf(opened!.header)).toEqual([added]);
    expect(Math.abs(added.addedAt - Date.now())).toBeLessThan(60_000);
    expect(await open(path, RENEWED, answer(key))).toBeNull();
  });

  it(`holds at most ${String(MAX_KEYS_PER_SLOT)} keys, each opening it with the password, each in a block of its own`, async () => {
    const path = await journal();
    const blocks = new Set<number>();
    for (let i = 0; i < MAX_KEYS_PER_SLOT; i++) {
      const opener = i === 0 ? undefined : answer('virtual:many0');
      blocks.add((await addTo(path, keys.create(`many${String(i)}`), opener)).key.block);
    }
    expect(blocks.size).toBe(MAX_KEYS_PER_SLOT);
    await expect(addTo(path, keys.create('one-too-many'), answer('virtual:many0'))).rejects.toBeInstanceOf(KeyLimitError);
    for (let i = 0; i < MAX_KEYS_PER_SLOT; i++) {
      expect((await open(path, PASSWORD, answer(`virtual:many${String(i)}`)))?.factors).toHaveLength(2);
    }
  });

  it('says when the key waits for a touch, and only for its own credential', async () => {
    const path = await journal();
    const key = keys.create('touching');
    await addTo(path, key);
    const seen: boolean[] = [];
    const watched = keyAnswerFor({ fido2: keys.fido2, path: key, pin: () => Promise.resolve(null), touching: (w) => seen.push(w) });
    expect((await open(path, PASSWORD, watched))?.factors).toHaveLength(2);
    expect(seen).toEqual([true, false]);

    const stranger = keys.create('stranger-touching');
    const unseen: boolean[] = [];
    await open(path, PASSWORD, keyAnswerFor({ fido2: keys.fido2, path: stranger, pin: () => Promise.resolve(null), touching: (w) => unseen.push(w) }));
    expect(unseen).toEqual([]);
  });

  it('removes one of two keys: it opens the journal no more, the other still does, and it is never asked to touch', async () => {
    const path = await journal();
    const kept = keys.create('kept');
    const gone = keys.create('gone');
    await addTo(path, kept);
    const { key: removed } = await addTo(path, gone, answer(kept));
    const { passwordAdded } = await removeKey(await access(path, PASSWORD, answer(kept)), removed.wrap);
    expect(passwordAdded).toBe(false);

    const touches = keys.state('gone').touches;
    expect(await open(path, PASSWORD, answer(gone))).toBeNull();
    expect(keys.state('gone').touches).toBe(touches);
    expect((await open(path, PASSWORD, answer(kept)))?.factors).toHaveLength(2);
  });

  it('never leaves a journal without a way in: removing its last key gives the password back its own', async () => {
    const path = await journal();
    const key = keys.create('last');
    await addTo(path, key);
    expect(await open(path, PASSWORD)).toBeNull();

    const withKey = await access(path, PASSWORD, answer(key));
    const { passwordAdded } = await removeKey(withKey, keyWrapsOf(withKey.header)[0]!.wrap);
    expect(passwordAdded).toBe(true);
    expect((await open(path, PASSWORD))?.slot).toBe(1);
  });

  it('moves every key it is given to a new password, and the old password opens nothing with them', async () => {
    const path = await journal();
    const a = keys.create('move-a');
    const b = keys.create('move-b', { pin: '112233' });
    await addTo(path, a);
    await addTo(path, b, answer(a), '112233');

    const before = await registeredKeys(await access(path, PASSWORD, answer(a)));
    const result = await changePassword({
      path,
      oldPassword: PASSWORD,
      newPassword: RENEWED,
      argon2id,
      randomBytes: random,
      keyAnswer: answer(a),
      keySecret: async (key) => {
        const salt = (await readContainerSnapshot(path)).read(0, FILE_SALT_BYTES);
        return keys.fido2.hmacSecret({
          path: b,
          rpId: keyRecordRpId(key.record.rpSeed),
          credentialId: key.record.credentialId,
          salt,
          pin: '112233',
        });
      },
    });
    expect(result?.keysMoved).toHaveLength(2);
    expect(result?.keysRemoved).toHaveLength(0);

    expect(await open(path, PASSWORD, answer(a))).toBeNull();
    expect(await open(path, RENEWED)).toBeNull();
    expect((await open(path, RENEWED, answer(a)))?.factors).toHaveLength(2);
    expect((await open(path, RENEWED, answer(b, '112233')))?.factors).toHaveLength(2);
    const after = await registeredKeys(await access(path, RENEWED, answer(a)));
    expect(after.map((k) => k.wrap).sort()).toEqual(before.map((k) => k.wrap).sort());
  });

  it('removes a key that was not given during a password change, rather than leave the old password working with it', async () => {
    const path = await journal();
    const here = keys.create('here');
    const absent = keys.create('absent');
    await addTo(path, here);
    await addTo(path, absent, answer(here));
    const result = await changePassword({
      path,
      oldPassword: PASSWORD,
      newPassword: RENEWED,
      argon2id,
      randomBytes: random,
      keyAnswer: answer(here),
      keySecret: () => Promise.resolve(null),
    });
    expect(result?.keysRemoved).toHaveLength(1);
    expect(await open(path, PASSWORD, answer(absent))).toBeNull();
    expect(await open(path, RENEWED, answer(absent))).toBeNull();
    expect((await open(path, RENEWED, answer(here)))?.factors).toHaveLength(2);
  });

  it('cannot change the password without a key, when the journal has keys', async () => {
    const path = await journal();
    const key = keys.create('needed');
    await addTo(path, key);
    expect(await changePassword({ path, oldPassword: PASSWORD, newPassword: RENEWED, argon2id, randomBytes: random })).toBeNull();
    expect((await open(path, PASSWORD, answer(key)))?.slot).toBe(1);
    expect(KEY_BYTES).toBe(32);
  });
});

describe("a journal's recovery words", () => {
  const recoveryOf = () => random(32);
  const keysReady = ready;

  async function openWithWords(path: string, recoveryKey: Uint8Array) {
    const snapshot = await readContainerSnapshot(path);
    return unlockContainer({
      read: snapshot.read,
      fileSize: snapshot.fileSize,
      password: new Uint8Array(0),
      argon2id,
      factors: { recoveryKey },
    });
  }

  async function passwordAccess(path: string, password: Uint8Array): Promise<JournalAccess> {
    const opened = await open(path, password);
    if (opened === null) throw new Error('did not open');
    const snapshot = await readContainerSnapshot(path);
    const kPw = await deriveKpw(argon2id, password, snapshot.read(0, FILE_SALT_BYTES));
    return { path, slot: opened.slot, headerKey: opened.headerKey, header: opened.header, kPw, opener: opened.factors, randomBytes: random };
  }

  it('open the journal on their own, beside the password, and are replaced and removed', async () => {
    const path = await journal();
    const first = recoveryOf();
    await setRecoveryKey(await passwordAccess(path, PASSWORD), first);
    expect((await openWithWords(path, first))?.slot).toBe(1);
    expect(recoveryWrapOf((await open(path, PASSWORD))!.header)).not.toBeNull();

    const second = recoveryOf();
    await setRecoveryKey(await passwordAccess(path, PASSWORD), second);
    expect(await openWithWords(path, first)).toBeNull();
    expect((await openWithWords(path, second))?.slot).toBe(1);

    await removeRecoveryKey(await passwordAccess(path, PASSWORD));
    expect(await openWithWords(path, second)).toBeNull();
    expect((await open(path, PASSWORD))?.slot).toBe(1);
  });

  it('survive a password change', async () => {
    const path = await journal();
    const words = recoveryOf();
    await setRecoveryKey(await passwordAccess(path, PASSWORD), words);
    await changePassword({ path, oldPassword: PASSWORD, newPassword: RENEWED, argon2id, randomBytes: random });
    expect((await openWithWords(path, words))?.slot).toBe(1);
  });

  it.skipIf(!keysReady)('are not overwritten when a key is added', async () => {
    const path = await journal();
    const words = recoveryOf();
    await setRecoveryKey(await passwordAccess(path, PASSWORD), words);
    const keys = loadVirtualKeys();
    const key = keys.create('beside-words');
    const rpSeed = random(16);
    const rpId = keyRecordRpId(rpSeed);
    const credentialId = await keys.fido2.makeCredential({ path: key, rpId, pin: null });
    const salt = (await readContainerSnapshot(path)).read(0, FILE_SALT_BYTES);
    const secret = await keys.fido2.hmacSecret({ path: key, rpId, credentialId, salt, pin: null });
    await addKey(await passwordAccess(path, PASSWORD), { record: { credentialId, rpSeed, pinUsed: false }, secret });
    expect((await openWithWords(path, words))?.slot).toBe(1);
  });

  it('give a journal a new password that alone, with the words, opens it: the forgotten one no longer does', async () => {
    const path = await journal();
    const words = recoveryOf();
    await setRecoveryKey(await passwordAccess(path, PASSWORD), words);
    const opened = (await openWithWords(path, words))!;
    const salt = (await readContainerSnapshot(path)).read(0, FILE_SALT_BYTES);
    const newKpw = await deriveKpw(argon2id, RENEWED, salt);
    const header = await replacePasswordWithRecovery({
      path,
      slot: opened.slot,
      headerKey: opened.headerKey,
      header: opened.header,
      recoveryKey: words,
      newKpw,
      randomBytes: random,
    });
    expect(await open(path, PASSWORD)).toBeNull();
    expect((await open(path, RENEWED))?.slot).toBe(1);
    expect((await openWithWords(path, words))?.slot).toBe(1);
    expect(keyWrapsOf(header)).toEqual([]);
    expect(recoveryWrapOf(header)).not.toBeNull();
  });
});
