import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const DEVICE_ID_BYTES = 16;

export type DeviceIdOrigin =
  | 'stored'
  | 'created'
  | 'ephemeral';

export interface DeviceIdentity {
  readonly bytes: Uint8Array;
  readonly origin: DeviceIdOrigin;
}

export function loadDeviceIdentity(path: string | undefined): DeviceIdentity {
  if (path === undefined || path === '') {
    return { bytes: new Uint8Array(nodeRandomBytes(DEVICE_ID_BYTES)), origin: 'ephemeral' };
  }

  try {
    const stored = readFileSync(path);
    if (stored.length === DEVICE_ID_BYTES) {
      return { bytes: new Uint8Array(stored), origin: 'stored' };
    }
  } catch { /* ignored */ }

  const minted = new Uint8Array(nodeRandomBytes(DEVICE_ID_BYTES));
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, minted, { mode: 0o600 });
    try {
      chmodSync(path, 0o600);
    } catch { /* ignored */ }
    return { bytes: minted, origin: 'created' };
  } catch {
    return { bytes: minted, origin: 'ephemeral' };
  }
}
