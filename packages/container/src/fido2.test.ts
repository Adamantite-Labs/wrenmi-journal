import { existsSync, readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import {
  FIDO2_MAX_CANDIDATES,
  Fido2Error,
  KEY_NOT_ANSWERING,
  answeringInTime,
  fido2AddonPath,
  loadFido2,
  type Fido2Addon,
  type Fido2Device,
} from './fido2.js';
import { fido2TestBuilt, loadVirtualKeys } from './fido2.testing.js';

const built = existsSync(fido2AddonPath());
const libfido2Version = (): string =>
  readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'native', 'fido', 'libfido2', '.version'), 'utf8').trim();

describe('loadFido2 without the addon', () => {
  it.skipIf(built)('answers null rather than throwing', () => {
    expect(loadFido2()).toBeNull();
  });
});

describe('a key that stops answering', () => {
  const notAnswering = (e: unknown): boolean => e instanceof Fido2Error && e.code === KEY_NOT_ANSWERING;

  it('holds one call however often it is asked, and nobody past the limit', async () => {
    let calls = 0;
    let answer: (found: Fido2Device[]) => void = () => undefined;
    const addon = answeringInTime(
      {
        list: () => {
          calls += 1;
          return new Promise<Fido2Device[]>((resolve) => (answer = resolve));
        },
      } as unknown as Fido2Addon,
      50,
    );
    const asked = await Promise.allSettled(Array.from({ length: 8 }, () => addon.list()));
    expect(asked.every((r) => r.status === 'rejected' && notAnswering(r.reason))).toBe(true);
    expect(await addon.list().catch(notAnswering)).toBe(true);
    expect(calls).toBe(1);

    answer([]);
    await new Promise((settle) => setTimeout(settle, 0));
    const again = addon.list();
    expect(calls, 'once it has answered, it is asked afresh').toBe(2);
    answer([]);
    await expect(again).resolves.toEqual([]);
  });

  it('asks each key on its own, and passes a failure on', async () => {
    const addon = answeringInTime(
      {
        info: (path: string) => (path === 'stuck' ? new Promise(() => undefined) : Promise.reject(new Error(path))),
      } as unknown as Fido2Addon,
      50,
    );
    const [stuck, other] = await Promise.allSettled([addon.info('stuck'), addon.info('other')]);
    expect(stuck.status === 'rejected' && notAnswering(stuck.reason)).toBe(true);
    expect(other).toMatchObject({ status: 'rejected', reason: { message: 'other' } });
  });
});

describe.skipIf(!built)('the key addon', () => {
  const fido2 = loadFido2();

  it('loads, and is the libfido2 that was fetched', () => {
    expect(fido2).not.toBeNull();
    expect(fido2?.libraryVersion).toBe(libfido2Version());
  });

  it('lists keys without asking anything of them', async () => {
    const devices = await fido2!.list();
    expect(Array.isArray(devices)).toBe(true);
    for (const d of devices) expect(typeof d.path).toBe('string');
  });

  it('names a failure by its libfido2 error', async () => {
    const failure = await fido2!.info('/nonexistent/key').catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Fido2Error);
    expect((failure as Fido2Error).code).toMatch(/^FIDO_ERR_/);
  });

  it('checks nothing when given nothing', async () => {
    await expect(fido2!.checkEach('/nonexistent/key', [])).resolves.toBe(-1);
  });

  it('refuses more candidates than the addon holds', async () => {
    const many = Array.from({ length: FIDO2_MAX_CANDIDATES + 1 }, () => ({
      rpId: 'a.invalid',
      credentialId: new Uint8Array(32),
    }));
    await expect(fido2!.checkEach('/nonexistent/key', many)).rejects.toBeInstanceOf(RangeError);
  });

  it('refuses a salt that is not 32 bytes', async () => {
    await expect(
      fido2!.hmacSecret({
        path: '/nonexistent/key',
        rpId: 'a.invalid',
        credentialId: new Uint8Array(32),
        salt: new Uint8Array(16),
        pin: null,
      }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it.runIf(process.platform === 'linux')('exports and imports nothing of its libraries', () => {
    const symbols = (flag: string): string[] =>
      execFileSync('nm', ['-D', flag, fido2AddonPath()], { encoding: 'utf8' })
        .split('\n')
        .map((l) => l.trim().split(/\s+/).pop() ?? '')
        .filter((s) => s.length > 0);
    const foreign = /^(fido_|cbor_|EVP_|SSL|CRYPTO_|OPENSSL_|BN_|EC_|HMAC|SHA\d|AES_|deflate|inflate|crc32)/;
    expect(symbols('--defined-only').filter((s) => foreign.test(s))).toEqual([]);
    expect(symbols('--undefined-only').filter((s) => foreign.test(s))).toEqual([]);
  });
});

describe.skipIf(!built || !fido2TestBuilt())('against a software key', () => {
  const keys = loadVirtualKeys();
  const kinds = [
    { name: 'no PIN', options: {}, pin: null },
    { name: 'a PIN', options: { pin: '135790' }, pin: '135790' },
    { name: 'a PIN it always asks for', options: { pin: '135790', alwaysUv: true }, pin: '135790' },
  ] as const;

  it('sees a stored credential when one is made, so its zero below means something', async () => {
    const path = keys.create('stored', { pin: '135790' });
    await keys.makeStored(path, 'planted.invalid', '135790');
    expect(keys.state('stored').residentCredentials).toBe(1);
  });

  it.each(kinds)('never stores a credential on a key with $name', async ({ options, pin }) => {
    const path = keys.create('stored', options);
    await keys.fido2.makeCredential({ path, rpId: 'never-stored.invalid', pin });
    expect(keys.state('stored')).toMatchObject({ credentialsMade: 1, residentCredentials: 0 });
  });

  it("checks the key's PIN with no touch, and refuses a wrong one", async () => {
    const path = keys.create('verify', { pin: '135790' });
    const rpId = 'verify.invalid';
    const credentialId = await keys.fido2.makeCredential({ path, rpId, pin: '135790' });
    const touches = keys.state('verify').touches;
    await expect(keys.fido2.verifyPin({ path, rpId, credentialId, pin: '135790' })).resolves.toBeUndefined();
    expect(keys.fido2.status().pin).toBe('accepted');
    const wrong = await keys.fido2.verifyPin({ path, rpId, credentialId, pin: '000000' }).catch((e: unknown) => e);
    expect((wrong as Fido2Error).code).toBe('FIDO_ERR_PIN_INVALID');
    expect(keys.fido2.status().pin).toBe('refused');
    expect(keys.state('verify').touches).toBe(touches);
  });

  it('says the key waits for its touch while it does, and only then', async () => {
    const path = keys.create('live', { touchMs: 600 });
    expect(keys.fido2.status().waitingForTouch).toBe(false);
    const making = keys.fido2.makeCredential({ path, rpId: 'live.invalid', pin: null });
    await expect.poll(() => keys.fido2.status().waitingForTouch, { timeout: 2000, interval: 20 }).toBe(true);
    await making;
    expect(keys.fido2.status().waitingForTouch).toBe(false);
  });

  it('reports what the key says about touch-only use', async () => {
    const path = keys.create('options', { pin: '135790', makeCredUvNotRqd: true });
    expect((await keys.fido2.info(path)).options).toMatchObject({ clientPin: true, alwaysUv: false, makeCredUvNotRqd: true });
  });

  it.each(kinds)('finds its own credential silently, and gives one secret per salt, on a key with $name', async ({ options, pin }) => {
    const path = keys.create('round', options);
    const rpId = 'round-trip.invalid';
    const credentialId = await keys.fido2.makeCredential({ path, rpId, pin });
    const touchesBefore = keys.state('round').touches;
    const made = new Uint8Array(credentialId.length).fill(7);

    await expect(
      keys.fido2.checkEach(path, [
        { rpId, credentialId: made },
        { rpId, credentialId },
      ]),
    ).resolves.toBe(1);
    await expect(keys.fido2.checkEach(path, [{ rpId: 'another.invalid', credentialId }])).resolves.toBe(-1);
    expect(keys.state('round').touches).toBe(touchesBefore);

    const salt = new Uint8Array(32).fill(1);
    const first = await keys.fido2.hmacSecret({ path, rpId, credentialId, salt, pin });
    const second = await keys.fido2.hmacSecret({ path, rpId, credentialId, salt, pin });
    const other = await keys.fido2.hmacSecret({ path, rpId, credentialId, salt: new Uint8Array(32).fill(2), pin });
    expect(first).toHaveLength(32);
    expect(Buffer.from(second).equals(Buffer.from(first))).toBe(true);
    expect(Buffer.from(other).equals(Buffer.from(first))).toBe(false);
  });

  it('gives a different secret without the PIN, which is why a record says which way it was asked', async () => {
    const path = keys.create('modes', { pin: '135790' });
    const rpId = 'modes.invalid';
    const credentialId = await keys.fido2.makeCredential({ path, rpId, pin: '135790' });
    const salt = new Uint8Array(32).fill(3);
    const withPin = await keys.fido2.hmacSecret({ path, rpId, credentialId, salt, pin: '135790' });
    const withoutPin = await keys.fido2.hmacSecret({ path, rpId, credentialId, salt, pin: null });
    expect(Buffer.from(withoutPin).equals(Buffer.from(withPin))).toBe(false);
  });

  it('refuses the secret without the PIN once the key always asks for it', async () => {
    const path = keys.create('always', { pin: '135790' });
    const rpId = 'always.invalid';
    const credentialId = await keys.fido2.makeCredential({ path, rpId, pin: '135790' });
    keys.set('always', { alwaysUv: true });
    const failure = await keys.fido2
      .hmacSecret({ path, rpId, credentialId, salt: new Uint8Array(32), pin: null })
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Fido2Error);
    expect((failure as Fido2Error).code).toBe('FIDO_ERR_PIN_REQUIRED');
  });

  it('names a wrong PIN, and the key counts it', async () => {
    const path = keys.create('wrong', { pin: '135790' });
    const failure = await keys.fido2
      .makeCredential({ path, rpId: 'wrong.invalid', pin: '000000' })
      .catch((e: unknown) => e);
    expect((failure as Fido2Error).code).toBe('FIDO_ERR_PIN_INVALID');
    expect(keys.state('wrong').pinRetries).toBe(7);
  });

  it('names a refused touch', async () => {
    const path = keys.create('denied', { denyTouch: true });
    const failure = await keys.fido2
      .makeCredential({ path, rpId: 'denied.invalid', pin: null })
      .catch((e: unknown) => e);
    expect((failure as Fido2Error).code).toBe('FIDO_ERR_OPERATION_DENIED');
  });

  it('is not in the addon that ships', () => {
    const shipped = createRequire(import.meta.url)(fido2AddonPath()) as Record<string, unknown>;
    expect(shipped['virtualKey']).toBeUndefined();
    expect(shipped['virtualKeyState']).toBeUndefined();
    expect(shipped['makeResidentCredential']).toBeUndefined();
  });
});
