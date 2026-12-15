import { createCipheriv, createHmac, pbkdf2Sync } from 'node:crypto';

export const AE_SALT_BYTES = 16;
export const AE_KEY_BYTES = 32;
export const AE_MAC_KEY_BYTES = 32;
export const AE_VERIFIER_BYTES = 2;
export const AE_AUTH_CODE_BYTES = 10;
export const AE_PBKDF2_ITERATIONS = 1000;
const AES_BLOCK_BYTES = 16;

export interface AeKeys {
  readonly encKey: Buffer;
  readonly macKey: Buffer;
  readonly verifier: Buffer;
}

export function deriveAeKeys(passphrase: string, salt: Buffer): AeKeys {
  const derived = pbkdf2Sync(
    Buffer.from(passphrase, 'utf8'),
    salt,
    AE_PBKDF2_ITERATIONS,
    AE_KEY_BYTES + AE_MAC_KEY_BYTES + AE_VERIFIER_BYTES,
    'sha1',
  );
  return {
    encKey: derived.subarray(0, AE_KEY_BYTES),
    macKey: derived.subarray(AE_KEY_BYTES, AE_KEY_BYTES + AE_MAC_KEY_BYTES),
    verifier: derived.subarray(AE_KEY_BYTES + AE_MAC_KEY_BYTES),
  };
}

export function aeKeystreamXor(key: Buffer, data: Uint8Array): Uint8Array {
  const GROUP_BLOCKS = 256;
  const out = new Uint8Array(data.length);
  if (data.length === 0) return out;

  const cipher = createCipheriv('aes-256-ecb', key, null);
  cipher.setAutoPadding(false);

  const counter = Buffer.alloc(AES_BLOCK_BYTES);
  const bump = (): void => {
    for (let i = 0; i < AES_BLOCK_BYTES; i++) {
      const next = (counter.readUInt8(i) + 1) & 0xff;
      counter.writeUInt8(next, i);
      if (next !== 0) break;
    }
  };
  const scratch = Buffer.alloc(GROUP_BLOCKS * AES_BLOCK_BYTES);
  const source = Buffer.from(data.buffer, data.byteOffset, data.byteLength);

  let at = 0;
  while (at < data.length) {
    const remaining = data.length - at;
    const blocks = Math.min(GROUP_BLOCKS, Math.ceil(remaining / AES_BLOCK_BYTES));
    for (let b = 0; b < blocks; b++) {
      bump();
      counter.copy(scratch, b * AES_BLOCK_BYTES);
    }
    const keystream = cipher.update(scratch.subarray(0, blocks * AES_BLOCK_BYTES));
    const take = Math.min(remaining, blocks * AES_BLOCK_BYTES);
    for (let i = 0; i < take; i++) {
      out[at + i] = source.readUInt8(at + i) ^ keystream.readUInt8(i);
    }
    at += take;
  }
  return out;
}

export function aeAuthCode(macKey: Buffer, ciphertext: Uint8Array): Buffer {
  return createHmac('sha1', macKey).update(ciphertext).digest().subarray(0, AE_AUTH_CODE_BYTES);
}
