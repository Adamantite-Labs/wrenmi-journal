import {
  ARGON2ID_PARAMS,
  KEY_BYTES,
  ascii,
  deriveKek,
  deriveKeyRecordKey,
  generateSlotKeys,
  hkdfSha512,
  keyRecordRpId,
  sealAuthWrap,
  sealKeyRecord,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';
import { randomBytes as nodeRandom } from 'node:crypto';
import { describe, expect, it } from 'vitest';

import { createContainer } from './create.js';
import { fido2AddonPath } from './fido2.js';
import { fido2TestBuilt, loadVirtualKeys, type VirtualKeys } from './fido2.testing.js';
import { keyAnswerFor } from './key-answer.js';
import { QUANTUM_BYTES, keyRecordOffset } from './geometry.js';
import { existsSync } from 'node:fs';
import { newSlotHeader, sealSlotHeader, SLOT_HEADER_NONCE_OFFSET } from './slot-header.js';
import { KEY_CANDIDATES, readerFor, unlockContainer, type KeyAnswer, type KeyCandidate } from './unlock.js';

const random: RandomBytesFn = (n) => new Uint8Array(nodeRandom(n));

const argon2id: Argon2idFn = async (password, _salt, params) =>
  hkdfSha512(password, ascii(`stub/${String(params.m)}/${String(params.t)}`), params.dkLen);

const SHARED = ascii('one password for both');
const OTHER = ascii('a different password');

interface Container {
  readonly bytes: Uint8Array;
  readonly fileSalt: Uint8Array;
  readonly offsets: readonly number[];
}

function emptyContainer(): Container {
  const c = createContainer(random, { regionBytes: QUANTUM_BYTES, tailBytes: 0 });
  return { bytes: new Uint8Array(c.bytes), fileSalt: c.fileSalt, offsets: c.geometry.slots.map((s) => s.offset) };
}

interface JournalOptions {
  readonly slot: number;
  readonly password: Uint8Array;
  readonly key?: { readonly keys: VirtualKeys; readonly path: string; readonly pin: string | null; readonly block?: number };
}

async function addJournal(c: Container, options: JournalOptions): Promise<{ credentialId?: Uint8Array }> {
  const { slot, password, key } = options;
  const kPw = await argon2id(password, c.fileSalt, { ...ARGON2ID_PARAMS, dkLen: KEY_BYTES });
  const factors = [kPw];
  let credentialId: Uint8Array | undefined;
  if (key !== undefined) {
    const rpSeed = random(16);
    const rpId = keyRecordRpId(rpSeed);
    credentialId = await key.keys.fido2.makeCredential({ path: key.path, rpId, pin: key.pin });
    const secret = await key.keys.fido2.hmacSecret({ path: key.path, rpId, credentialId, salt: c.fileSalt, pin: key.pin });
    factors.push(secret);
    const block = key.block ?? 0;
    const record = sealKeyRecord(
      { credentialId, rpSeed, pinUsed: key.pin !== null },
      deriveKeyRecordKey(kPw, slot, block),
      random,
    );
    c.bytes.set(record, keyRecordOffset(slot, block));
  }
  const { masterKey, headerKey } = generateSlotKeys(random);
  const offset = c.offsets[slot]!;
  c.bytes.set(sealAuthWrap(deriveKek(factors), slot, 0, headerKey, random), offset);
  c.bytes.set(sealSlotHeader(headerKey, newSlotHeader(random, masterKey, 1_700_000_000_000), random), offset + SLOT_HEADER_NONCE_OFFSET);
  return credentialId === undefined ? {} : { credentialId };
}

function unlock(c: Container, password: Uint8Array, keyAnswer?: KeyAnswer) {
  return unlockContainer({
    read: readerFor(c.bytes),
    fileSize: c.bytes.length,
    password,
    argon2id,
    ...(keyAnswer === undefined ? {} : { keyAnswer }),
  });
}

function recording(inner: KeyAnswer): KeyAnswer & { asked: KeyCandidate[][] } {
  const asked: KeyCandidate[][] = [];
  const fn = (async (candidates, salt) => {
    asked.push([...candidates]);
    return inner(candidates, salt);
  }) as KeyAnswer & { asked: KeyCandidate[][] };
  fn.asked = asked;
  return fn;
}

const ready = existsSync(fido2AddonPath()) && fido2TestBuilt();

describe.skipIf(!ready)('unlock with a security key', () => {
  const keys = loadVirtualKeys();
  const answerFrom = (path: string, pin: string | null = null, prompts: KeyCandidate[] = []) =>
    keyAnswerFor({
      fido2: keys.fido2,
      path,
      pin: (candidate) => {
        prompts.push(candidate);
        return Promise.resolve(pin);
      },
    });

  it('opens a journal behind a password and a key only with the key', async () => {
    const path = keys.create('only');
    const c = emptyContainer();
    await addJournal(c, { slot: 1, password: OTHER, key: { keys, path, pin: null, block: 2 } });

    expect(await unlock(c, OTHER)).toBeNull();
    const opened = await unlock(c, OTHER, answerFrom(path));
    expect(opened?.slot).toBe(1);
    expect(opened?.factors).toHaveLength(2);
    expect(opened?.keyRecord?.block).toBe(2);
  });

  it('opens the key journal when one password opens two and the key is present', async () => {
    const path = keys.create('shared');
    const c = emptyContainer();
    await addJournal(c, { slot: 0, password: SHARED });
    await addJournal(c, { slot: 2, password: SHARED, key: { keys, path, pin: null } });

    expect((await unlock(c, SHARED))?.slot).toBe(0);
    expect((await unlock(c, SHARED, answerFrom(path)))?.slot).toBe(2);
  });

  it('opens the password journal when the key present is another one, and never touches it', async () => {
    const mine = keys.create('mine');
    const theirs = keys.create('theirs');
    const c = emptyContainer();
    await addJournal(c, { slot: 0, password: SHARED });
    await addJournal(c, { slot: 1, password: SHARED, key: { keys, path: mine, pin: null } });

    expect((await unlock(c, SHARED, answerFrom(theirs)))?.slot).toBe(0);
    expect(keys.state('theirs').touches).toBe(0);
  });

  it("asks for the key's PIN only once the key has recognised its credential", async () => {
    const path = keys.create('pin', { pin: '246810', alwaysUv: true });
    const stranger = keys.create('stranger', { pin: '246810', alwaysUv: true });
    const c = emptyContainer();
    await addJournal(c, { slot: 0, password: SHARED });
    await addJournal(c, { slot: 1, password: SHARED, key: { keys, path, pin: '246810' } });

    const notAsked: KeyCandidate[] = [];
    expect((await unlock(c, SHARED, answerFrom(stranger, '246810', notAsked)))?.slot).toBe(0);
    expect(notAsked).toHaveLength(0);

    const asked: KeyCandidate[] = [];
    expect((await unlock(c, SHARED, answerFrom(path, '246810', asked)))?.slot).toBe(1);
    expect(asked).toHaveLength(1);
  });

  it('opens the password journal when the person declines to give the PIN', async () => {
    const path = keys.create('declined', { pin: '246810' });
    const c = emptyContainer();
    await addJournal(c, { slot: 0, password: SHARED });
    await addJournal(c, { slot: 1, password: SHARED, key: { keys, path, pin: '246810' } });
    expect((await unlock(c, SHARED, answerFrom(path, null)))?.slot).toBe(0);
  });

  it('asks a present key the same number of questions whatever the container holds', async () => {
    const path = keys.create('count');
    const empty = emptyContainer();
    const decoyOnly = emptyContainer();
    await addJournal(decoyOnly, { slot: 0, password: SHARED });
    const both = emptyContainer();
    await addJournal(both, { slot: 0, password: SHARED });
    await addJournal(both, { slot: 1, password: SHARED, key: { keys, path, pin: null } });

    for (const c of [empty, decoyOnly, both]) {
      for (const password of [SHARED, OTHER]) {
        const answer = recording(answerFrom(path));
        await unlock(c, password, answer);
        expect(answer.asked).toHaveLength(1);
        expect(answer.asked[0]).toHaveLength(KEY_CANDIDATES);
      }
    }
    expect(KEY_CANDIDATES).toBe(12);
  });

  it("gives the decoy's password nothing of the key journal's record, and the key nothing to recognise", async () => {
    const path = keys.create('deny');
    const c = emptyContainer();
    await addJournal(c, { slot: 0, password: SHARED });
    const { credentialId } = await addJournal(c, { slot: 1, password: OTHER, key: { keys, path, pin: null } });
    const touchesBefore = keys.state('deny').touches;

    const answer = recording(answerFrom(path));
    expect((await unlock(c, SHARED, answer))?.slot).toBe(0);
    const decoded = answer.asked[0]!.map((candidate) => Buffer.from(candidate.credentialId).toString('hex'));
    expect(decoded).not.toContain(Buffer.from(credentialId!).toString('hex'));
    expect(keys.state('deny').touches).toBe(touchesBefore);
  });

  it('treats a key that fails to answer as no key', async () => {
    const c = emptyContainer();
    await addJournal(c, { slot: 0, password: SHARED });
    const gone = answerFrom('virtual:nothing-plugged-in');
    expect((await unlock(c, SHARED, gone))?.slot).toBe(0);
  });
});
