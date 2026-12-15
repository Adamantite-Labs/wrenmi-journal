/** `m` is in KiB. */
export interface Argon2idParams {
  readonly m: number;
  readonly t: number;
  readonly p: number;
}

/** Part of the container format, and not stored in a container. Do not change. */
export const ARGON2ID_PARAMS: Argon2idParams = Object.freeze({ m: 1024 * 1024, t: 5, p: 4 });

export const KEY_BYTES = 32;

export type Argon2idFn = (
  password: Uint8Array,
  salt: Uint8Array,
  params: Argon2idParams & { readonly dkLen: number },
) => Promise<Uint8Array>;

export async function deriveKpw(
  argon2id: Argon2idFn,
  password: Uint8Array,
  fileSalt: Uint8Array,
): Promise<Uint8Array> {
  const key = await argon2id(password, fileSalt, { ...ARGON2ID_PARAMS, dkLen: KEY_BYTES });
  if (key.length !== KEY_BYTES) {
    throw new Error(
      `injected Argon2id returned ${String(key.length)} bytes, expected ${String(KEY_BYTES)}`,
    );
  }
  return key;
}
