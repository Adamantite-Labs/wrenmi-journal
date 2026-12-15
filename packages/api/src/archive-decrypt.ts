import {
  deriveKpw,
  readArchiveChunks,
  readArchiveHeader,
  readBundle,
  type Argon2idFn,
  type ExportFile,
} from '@wrenmi/core';
import { AN_APP_NAME } from '@wrenmi/api-contract';

export class NotAnArchiveError extends Error {}

export class ArchiveDidNotOpenError extends Error {}

export async function decryptArchive(
  bytes: Uint8Array,
  context: { readonly password: Uint8Array; readonly argon2id: Argon2idFn },
): Promise<readonly ExportFile[]> {
  let header;
  try {
    header = readArchiveHeader(bytes);
  } catch {
    throw new NotAnArchiveError(`that file is not ${AN_APP_NAME} export archive`);
  }

  const key = await deriveKpw(context.argon2id, context.password, header.salt);

  let payload: Uint8Array;
  try {
    payload = readArchiveChunks(key, bytes, header);
  } catch {
    throw new ArchiveDidNotOpenError(
      'that password did not open this archive, or the file is damaged',
    );
  }
  return readBundle(payload);
}
