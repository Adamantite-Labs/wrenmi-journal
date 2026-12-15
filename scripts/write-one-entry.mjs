import { VaultSessionManager } from '@wrenmi/api';
import { loadArgon2id } from '@wrenmi/container';
import { documentWithText, encodeState, utf8 } from '@wrenmi/core';

const [, , path, password, title, deviceIdPath] = process.argv;
if (path === undefined || password === undefined || title === undefined) {
  console.error('usage: write-one-entry.mjs <container> <password> <title> [device-id-file]');
  process.exit(2);
}

const sessions = new VaultSessionManager(await loadArgon2id(), {
  ...(deviceIdPath === undefined ? {} : { deviceIdPath }),
});
const handle = await sessions.unlock(path, utf8(password));
sessions.require(handle).create({
  title,
  bodyState: encodeState(documentWithText('written in one run')),
});
await sessions.lock();
