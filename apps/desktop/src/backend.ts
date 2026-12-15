import { existsSync, readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  answeringInTime,
  fido2AddonPath,
  fido2Over,
  keyAccessAddon,
  loadArgon2id,
  loadFido2,
  loadFido2Addon,
  type Fido2,
  type KeyAccessLaunch,
} from '@wrenmi/container';
import { VaultSessionManager, buildRoutes, keyService, startApiServer, type KeyService } from '@wrenmi/api';

async function securityKeys(): Promise<KeyService | undefined> {
  // A pipe nobody writes to holds a worker thread, as a key that stops answering does.
  const stuck = process.env['WRENMI_TEST_STUCK_KEY'];
  const addon = stuck === undefined ? null : loadFido2Addon();
  if (stuck !== undefined && addon !== null) {
    const list = (): Promise<never> => readFile(stuck).then(() => Promise.reject(new Error('the pipe was written to')));
    return keyService(fido2Over(answeringInTime(Object.create(addon, { list: { value: list } }) as typeof addon)));
  }
  const virtual = process.env['WRENMI_TEST_SECURITY_KEY'];
  if (virtual !== undefined) {
    try {
      const { loadVirtualKeys } = await import('@wrenmi/container/testing');
      const keys = loadVirtualKeys();
      const [first = '', ...rest] = virtual.split(',');
      const pin = first.startsWith('pin=') ? first.slice(4) : undefined;
      const optional = rest.includes('optional');
      const touchMs = Number(rest.find((r) => r.startsWith('touch='))?.slice(6) ?? 0);
      const swap = rest.find((r) => r.startsWith('swap='))?.slice(5);
      const made = {
        ...(pin === undefined ? {} : optional ? { pin, makeCredUvNotRqd: true } : { pin, alwaysUv: true }),
        ...(touchMs > 0 ? { touchMs } : {}),
      };
      const path = keys.create('e2e', made);
      if (swap === undefined) return keyService(keys.fido2, path);
      const second = keys.create('e2e-second', made);
      const plugged = (): string => {
        try {
          return readFileSync(swap, 'utf8').trim() === 'second' ? second : path;
        } catch {
          return path;
        }
      };
      return {
        fido2: keys.fido2,
        presentAll: () => keyService(keys.fido2, plugged()).presentAll(),
        present: () => keyService(keys.fido2, plugged()).present(),
        several: async () => false,
      };
    } catch {
      return undefined;
    }
  }
  const fido2 = process.platform === 'win32' ? windowsFido2() : loadFido2();
  return fido2 === null ? undefined : keyService(fido2);
}

function windowsFido2(): Fido2 | null {
  const local = loadFido2Addon();
  if (local === null) return null;
  const launchElevated = local.launchElevated?.bind(local);
  if (local.elevated?.() !== false || launchElevated === undefined) return fido2Over(local);
  const launch: KeyAccessLaunch = async ({ pipeId, fromHelper, fromApp, pid }) => {
    if (process.env['WRENMI_TEST_NO_ELEVATION'] === '1') {
      throw Object.assign(new Error('a test run does not ask Windows for permission'), { code: 'WJ_ELEVATION_REFUSED' });
    }
    const request = `${pipeId} ${fromHelper} ${fromApp} ${String(pid)}`;
    const packaged = join(dirname(process.execPath), `${basename(process.execPath, '.exe')} Security Key.exe`);
    if (existsSync(packaged)) {
      await launchElevated(packaged, request);
      return;
    }
    const helper = join(dirname(fileURLToPath(import.meta.url)), 'key-helper.js');
    const developer = join(dirname(fido2AddonPath()), 'wrenmi-key-access-dev.exe');
    await launchElevated(developer, `${request} "${process.execPath}" "${helper}"`);
  };
  return fido2Over(
    keyAccessAddon({
      launch,
      version: local.version(),
      ...(local.sourceHash === undefined ? {} : { sourceHash: local.sourceHash }),
    }),
  );
}

async function main(): Promise<void> {
  const argon2id = await loadArgon2id();
  const deviceIdPath = process.argv[2];
  const sessions = new VaultSessionManager(argon2id, {
    ...(deviceIdPath === undefined ? {} : { deviceIdPath }),
    ...(process.env['WRENMI_VERSION'] === undefined ? {} : { appVersion: process.env['WRENMI_VERSION'] }),
    ...(await securityKeys().then((keys) => (keys === undefined ? {} : { keys }))),
  });
  const server = await startApiServer(buildRoutes(sessions));

  const shutdown = (): void => {
    void sessions
      .lock()
      .then(() => server.close())
      .finally(() => process.exit(0));
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  process.parentPort?.postMessage({ socketPath: server.address });
}

void main().catch(() => {
  process.exit(1);
});
