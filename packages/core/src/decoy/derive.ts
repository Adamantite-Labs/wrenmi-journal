import { ascii, concatBytes, u32le } from '../crypto/bytes.js';
import { hkdfSha512 } from '../crypto/hkdf.js';

export function deriveDeviceId(seed: Uint8Array): Uint8Array {
  return hkdfSha512(seed, ascii('wrenmi/decoy-device/v1')).slice(0, 16);
}

export function deriveSeed(seed: Uint8Array, label: string): Uint8Array {
  const name = ascii(label);
  return hkdfSha512(seed, concatBytes([ascii('wrenmi/decoy-schedule/v1'), u32le(name.length), name]));
}
