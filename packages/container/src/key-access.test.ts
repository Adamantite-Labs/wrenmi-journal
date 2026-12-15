import { randomBytes } from 'node:crypto';
import { connect, type Socket } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';

import { Fido2Error, fido2Over, loadFido2Addon, type Fido2Addon } from './fido2.js';
import { fido2TestAddonPath, fido2TestBuilt, loadVirtualKeys } from './fido2.testing.js';
import {
  KEY_ACCESS_OPERATIONS,
  KEY_ACCESS_REFUSED,
  keyAccessAddon,
  keyAccessPipe,
  parseKeyAccessArgs,
  serveKeyAccess,
  type KeyAccessLaunch,
} from './key-access.js';

const built = fido2TestBuilt();
const open: Socket[] = [];
afterEach(() => {
  for (const s of open.splice(0)) s.destroy();
});

function inProcess(raw: Fido2Addon, count: { launches: number }): KeyAccessLaunch {
  return ({ pipeId, fromHelper, fromApp }) => {
    count.launches += 1;
    const socket = connect(keyAccessPipe(pipeId));
    open.push(socket);
    void serveKeyAccess(socket, raw, { fromHelper, fromApp }).catch(() => undefined);
    return Promise.resolve();
  };
}

describe('the helper\'s command line', () => {
  const ok = ['a'.repeat(32), 'b'.repeat(64), 'c'.repeat(64), '4242'];
  it('takes a pipe id, two tokens and a process id', () => {
    expect(parseKeyAccessArgs(ok)).toEqual({ pipeId: ok[0], fromHelper: ok[1], fromApp: ok[2], pid: 4242 });
  });
  it.each([
    ['too few', ok.slice(0, 3)],
    ['too many', [...ok, 'x']],
    ['a short pipe id', ['a'.repeat(31), ok[1], ok[2], ok[3]]],
    ['capitals', ['A'.repeat(32), ok[1], ok[2], ok[3]]],
    ['a path for a pipe id', ['..\\..\\x'.padEnd(32, 'a'), ok[1], ok[2], ok[3]]],
    ['a token with a space', [ok[0], 'b'.repeat(63) + ' ', ok[2], ok[3]]],
    ['a process id that is not a number', [ok[0], ok[1], ok[2], '12a']],
  ])('refuses %s', (_name, argv) => {
    expect(parseKeyAccessArgs(argv as string[])).toBeNull();
  });
});

describe.skipIf(!built)('a key through the helper (option 2)', () => {
  it('makes, recognises and derives exactly as the add-on does directly', async () => {
    const keys = loadVirtualKeys();
    const raw = loadFido2Addon(fido2TestAddonPath())!;
    const count = { launches: 0 };
    const viaHelper = fido2Over(keyAccessAddon({ launch: inProcess(raw, count), version: raw.version() }));
    const path = keys.create('helper-round', { pin: '135790' });

    const rpId = 'helper.test';
    const credentialId = await viaHelper.makeCredential({ path, rpId, pin: '135790' });
    const others = [{ rpId: 'other.test', credentialId: new Uint8Array(randomBytes(64)) }];
    expect(await viaHelper.checkEach(path, [...others, { rpId, credentialId }])).toBe(1);
    const salt = new Uint8Array(randomBytes(32));
    const through = await viaHelper.hmacSecret({ path, rpId, credentialId, salt, pin: '135790' });
    const direct = await keys.fido2.hmacSecret({ path, rpId, credentialId, salt, pin: '135790' });
    expect(Buffer.from(through).equals(Buffer.from(direct))).toBe(true);
    expect((await viaHelper.info(path)).extensions).toContain('hmac-secret');
    expect(count.launches).toBe(1);
  });

  it("passes on the key's own errors, as the add-on gives them", async () => {
    const keys = loadVirtualKeys();
    const raw = loadFido2Addon(fido2TestAddonPath())!;
    const viaHelper = fido2Over(keyAccessAddon({ launch: inProcess(raw, { launches: 0 }), version: raw.version() }));
    const path = keys.create('helper-wrong-pin', { pin: '135790' });
    const credentialId = await viaHelper.makeCredential({ path, rpId: 'pin.test', pin: '135790' });
    const wrong = viaHelper.verifyPin({ path, rpId: 'pin.test', credentialId, pin: '000000' });
    await expect(wrong).rejects.toBeInstanceOf(Fido2Error);
    await expect(wrong).rejects.toMatchObject({ code: 'FIDO_ERR_PIN_INVALID' });
  });

  it('passes on that the key is waiting for a touch, so the screens can say so', async () => {
    const keys = loadVirtualKeys();
    const raw = loadFido2Addon(fido2TestAddonPath())!;
    const viaHelper = fido2Over(keyAccessAddon({ launch: inProcess(raw, { launches: 0 }), version: raw.version() }));
    const path = keys.create('helper-touch', { touchMs: 600 });
    const making = viaHelper.makeCredential({ path, rpId: 'touch.test', pin: null });
    let seen = false;
    const deadline = Date.now() + 3000;
    while (!seen && Date.now() < deadline) {
      seen = viaHelper.status().waitingForTouch;
      await new Promise((r) => setTimeout(r, 20));
    }
    await making;
    expect(seen).toBe(true);
    expect(viaHelper.status().waitingForTouch).toBe(false);
  });

  it('a declined prompt is remembered, so looking for a key does not raise it again until asked', async () => {
    const count = { launches: 0 };
    const refused: KeyAccessLaunch = () => {
      count.launches += 1;
      return Promise.reject(Object.assign(new Error("Windows' permission was not given"), { code: 'WJ_ELEVATION_REFUSED' }));
    };
    const viaHelper = fido2Over(keyAccessAddon({ launch: refused, version: 'test' }));
    await expect(viaHelper.list()).rejects.toMatchObject({ code: KEY_ACCESS_REFUSED });
    for (let i = 0; i < 5; i++) await expect(viaHelper.list()).rejects.toMatchObject({ code: KEY_ACCESS_REFUSED });
    expect(count.launches).toBe(1);
    viaHelper.askWindowsAgain?.();
    await expect(viaHelper.list()).rejects.toMatchObject({ code: KEY_ACCESS_REFUSED });
    expect(count.launches).toBe(2);
  });

  it('a helper that fails to start is not remembered as a refusal', async () => {
    const count = { launches: 0 };
    const failing: KeyAccessLaunch = () => {
      count.launches += 1;
      return Promise.reject(Object.assign(new Error('could not start'), { code: 'WJ_ELEVATION_FAILED' }));
    };
    const viaHelper = fido2Over(keyAccessAddon({ launch: failing, version: 'test' }));
    await expect(viaHelper.list()).rejects.toMatchObject({ code: 'WJ_KEY_ACCESS_FAILED' });
    await expect(viaHelper.list()).rejects.toMatchObject({ code: 'WJ_KEY_ACCESS_FAILED' });
    expect(count.launches).toBe(2);
  });

  it('closes a connection that does not open with the token, and still takes the helper', async () => {
    const keys = loadVirtualKeys();
    const raw = loadFido2Addon(fido2TestAddonPath())!;
    let impostorClosed = false;
    const launch: KeyAccessLaunch = async (request) => {
      const impostor = connect(keyAccessPipe(request.pipeId));
      open.push(impostor);
      await new Promise<void>((resolve) => impostor.once('connect', () => resolve()));
      impostor.write(`${JSON.stringify({ hello: 'f'.repeat(64) })}\n`);
      await new Promise<void>((resolve) => impostor.once('close', () => resolve()));
      impostorClosed = true;
      await inProcess(raw, { launches: 0 })(request);
    };
    const viaHelper = fido2Over(keyAccessAddon({ launch, version: raw.version() }));
    const path = keys.create('helper-impostor');
    expect((await viaHelper.list()).length).toBeGreaterThanOrEqual(0);
    expect((await viaHelper.info(path)).extensions).toContain('hmac-secret');
    expect(impostorClosed).toBe(true);
  });

  it('stops listening once the helper is in: nothing else can connect', async () => {
    const raw = loadFido2Addon(fido2TestAddonPath())!;
    let pipeId = '';
    const launch: KeyAccessLaunch = (request) => {
      pipeId = request.pipeId;
      return inProcess(raw, { launches: 0 })(request);
    };
    const viaHelper = fido2Over(keyAccessAddon({ launch, version: raw.version() }));
    await viaHelper.list();
    const late = connect(keyAccessPipe(pipeId));
    open.push(late);
    const outcome = await new Promise<string>((resolve) => {
      late.once('connect', () => resolve('connected'));
      late.once('error', () => resolve('refused'));
      setTimeout(() => resolve('still waiting'), 2000);
    });
    expect(outcome).not.toBe('connected');
    expect(await viaHelper.list()).toBeInstanceOf(Array);
  });
});

describe.skipIf(!built)("the helper's end", () => {
  const tokens = { fromHelper: '1'.repeat(64), fromApp: '2'.repeat(64) };

  async function pair(): Promise<{ app: Socket; served: Promise<void>; replies: () => Promise<Record<string, unknown>> }> {
    const raw = loadFido2Addon(fido2TestAddonPath())!;
    const { createServer } = await import('node:net');
    const id = randomBytes(16).toString('hex');
    const server = createServer();
    const accepted = new Promise<Socket>((resolve) => server.once('connection', resolve));
    await new Promise<void>((resolve) => server.listen(keyAccessPipe(id), resolve));
    const helper = connect(keyAccessPipe(id));
    open.push(helper);
    const served = serveKeyAccess(helper, raw, tokens);
    const app = await accepted;
    open.push(app);
    server.close();
    const queue: Record<string, unknown>[] = [];
    const wakers: ((m: Record<string, unknown>) => void)[] = [];
    let pending = '';
    app.setEncoding('utf8');
    app.on('data', (chunk: string) => {
      pending += chunk;
      let at: number;
      while ((at = pending.indexOf('\n')) >= 0) {
        const m = JSON.parse(pending.slice(0, at)) as Record<string, unknown>;
        pending = pending.slice(at + 1);
        const w = wakers.shift();
        if (w === undefined) queue.push(m);
        else w(m);
      }
    });
    const replies = (): Promise<Record<string, unknown>> => {
      const m = queue.shift();
      return m === undefined ? new Promise((resolve) => wakers.push(resolve)) : Promise.resolve(m);
    };
    return { app, served, replies };
  }

  it('speaks first with its token, and leaves an end that answers with the wrong one', async () => {
    const { app, served, replies } = await pair();
    expect(await replies()).toEqual({ hello: tokens.fromHelper });
    app.write(`${JSON.stringify({ hello: 'not the application' })}\n`);
    await expect(served).rejects.toThrow(/not the application/);
  });

  it('serves the key operations and nothing else', async () => {
    expect([...KEY_ACCESS_OPERATIONS].sort()).toEqual(['checkEach', 'hmacSecret', 'info', 'list', 'makeCredential', 'verifyPin']);
    const { app, replies } = await pair();
    await replies();
    app.write(`${JSON.stringify({ hello: tokens.fromApp })}\n`);
    for (const op of ['status', 'version', 'launchElevated', 'constructor', '__proto__', 'toString', 'require']) {
      app.write(`${JSON.stringify({ id: 1, op, args: [] })}\n`);
      expect(await replies()).toEqual({ id: 1, error: { message: 'refused', code: 'WJ_KEY_ACCESS_REFUSED_REQUEST' } });
    }
  });

  it('refuses arguments of the wrong shape before the add-on sees them', async () => {
    const { app, replies } = await pair();
    await replies();
    app.write(`${JSON.stringify({ hello: tokens.fromApp })}\n`);
    const bytes = (n: number): { $b: string } => ({ $b: Buffer.alloc(n).toString('base64') });
    const bad: unknown[][] = [
      ['info', [42]],
      ['info', ['x'.repeat(513)]],
      ['hmacSecret', ['p', 'rp', bytes(32), bytes(64), bytes(32)]],
      ['hmacSecret', ['p', 'rp', bytes(32), bytes(2048), bytes(32), null]],
      ['checkEach', ['p', ['a', 'b'], bytes(32), [bytes(64)]]],
      ['checkEach', ['p', Array(65).fill('a'), bytes(32), Array(65).fill(bytes(1))]],
      ['makeCredential', ['p', 'rp', bytes(16), bytes(32), 12345]],
    ];
    let id = 10;
    for (const [op, args] of bad) {
      id += 1;
      app.write(`${JSON.stringify({ id, op, args })}\n`);
      expect(await replies(), `${String(op)} ${JSON.stringify(args).slice(0, 60)}`).toEqual({
        id,
        error: { message: 'refused', code: 'WJ_KEY_ACCESS_REFUSED_REQUEST' },
      });
    }
  });

  it('ends on a message too long to be real', async () => {
    const { app, served, replies } = await pair();
    await replies();
    app.write(`${JSON.stringify({ hello: tokens.fromApp })}\n`);
    app.write('x'.repeat(70 * 1024));
    await expect(served).rejects.toThrow();
  });
});
