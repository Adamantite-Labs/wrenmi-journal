import { createDecipheriv, pbkdf2 } from 'node:crypto';
import { promisify } from 'node:util';

import { IMPORT_FORMATS } from './import-formats.js';

const derive = promisify(pbkdf2);

export class WrongJoplinPasswordError extends Error {}

export class UnsupportedJoplinEncryptionError extends Error {}

export class DamagedJoplinDataError extends Error {}

const KEY_V1 = 8;
const FILE_V1 = 9;
const STRING_V1 = 10;
const ROUNDS: Readonly<Record<number, number>> = { [KEY_V1]: 220_000, [FILE_V1]: 3, [STRING_V1]: 3 };
const TAG_BYTES = 16;

export interface JoplinMasterKey {
  readonly id: string;
  readonly encryption_method: number;
  readonly content: string;
}

async function openChunk(password: string, chunk: string, rounds: number): Promise<Buffer> {
  let parsed: { salt?: unknown; iv?: unknown; ct?: unknown };
  try {
    parsed = JSON.parse(chunk) as typeof parsed;
  } catch {
    throw new DamagedJoplinDataError('a piece of Joplin’s encrypted data is damaged');
  }
  const { salt, iv, ct } = parsed;
  if (typeof salt !== 'string' || typeof iv !== 'string' || typeof ct !== 'string') {
    throw new DamagedJoplinDataError('a piece of Joplin’s encrypted data is damaged');
  }
  const sealed = Buffer.from(ct, 'base64');
  const nonce = Buffer.from(iv, 'base64');
  if (sealed.length < TAG_BYTES || nonce.length !== 12) throw new DamagedJoplinDataError('a piece of Joplin’s encrypted data is damaged');
  const key = await derive(Buffer.from(password, 'utf8'), Buffer.from(salt, 'base64'), rounds, 32, 'sha512');
  const decipher = createDecipheriv('aes-256-gcm', key, nonce);
  decipher.setAuthTag(sealed.subarray(sealed.length - TAG_BYTES));
  return Buffer.concat([decipher.update(sealed.subarray(0, sealed.length - TAG_BYTES)), decipher.final()]);
}

export async function unlockMasterKeys(keys: readonly JoplinMasterKey[], password: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const known = IMPORT_FORMATS['joplin-cipher'].known;
  const readable = keys.filter((k) => known.includes(k.encryption_method));
  if (keys.length > 0 && readable.length === 0) {
    if (keys.some((k) => k.encryption_method > KEY_V1)) {
      throw new UnsupportedJoplinEncryptionError(
        'this Joplin data was encrypted by a newer Joplin than this build has been checked against. Export a JEX file from Joplin instead',
      );
    }
    throw new UnsupportedJoplinEncryptionError(
      'this Joplin data was encrypted by an older Joplin, which this build does not read yet. Export a JEX file from Joplin instead',
    );
  }
  for (const key of readable) {
    try {
      out.set(key.id, (await openChunk(password, key.content, ROUNDS[KEY_V1]!)).toString('hex'));
    } catch { /* ignored */ }
  }
  if (readable.length > 0 && out.size === 0) throw new WrongJoplinPasswordError('that is not the password for this Joplin data');
  return out;
}

function parseJed(text: string): { method: number; keyId: string; chunks: string[] } {
  if (!text.startsWith('JED01')) throw new DamagedJoplinDataError('that is not Joplin’s encrypted data');
  const size = parseInt(text.slice(5, 11), 16);
  if (!Number.isInteger(size) || size < 34) throw new DamagedJoplinDataError('Joplin’s encrypted data has a damaged header');
  const method = parseInt(text.slice(11, 13), 16);
  const keyId = text.slice(13, 45);
  const chunks: string[] = [];
  for (let at = 11 + size; at < text.length; ) {
    const length = parseInt(text.slice(at, at + 6), 16);
    if (!Number.isInteger(length) || length < 0 || at + 6 + length > text.length) {
      throw new DamagedJoplinDataError('Joplin’s encrypted data is cut short');
    }
    if (length > 0) chunks.push(text.slice(at + 6, at + 6 + length));
    at += 6 + length;
  }
  return { method, keyId, chunks };
}

export const isJed = (data: string | Uint8Array): boolean =>
  typeof data === 'string' ? data.startsWith('JED01') : data.length >= 5 && Buffer.from(data.subarray(0, 5)).toString('ascii') === 'JED01';

export async function openJed(data: string, keys: ReadonlyMap<string, string>, expect: 'text' | 'file'): Promise<string | Uint8Array | null> {
  const { method, keyId, chunks } = parseJed(data);
  if (method !== (expect === 'text' ? STRING_V1 : FILE_V1)) {
    throw new UnsupportedJoplinEncryptionError('some of this Joplin data was encrypted by an older Joplin, which this build does not read yet');
  }
  const key = keys.get(keyId);
  if (key === undefined) return null;
  const parts: Buffer[] = [];
  try {
    for (const chunk of chunks) parts.push(await openChunk(key, chunk, ROUNDS[method]!));
  } catch (error) {
    if (error instanceof DamagedJoplinDataError) throw error;
    throw new DamagedJoplinDataError('a piece of Joplin’s encrypted data does not decrypt: it is damaged');
  }
  return expect === 'text' ? parts.map((p) => p.toString('utf16le')).join('') : new Uint8Array(Buffer.concat(parts));
}
