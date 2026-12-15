/** Must be cryptographically secure. */
export type RandomBytesFn = (length: number) => Uint8Array;

export function checkedRandomBytes(randomBytes: RandomBytesFn, length: number): Uint8Array {
  if (!Number.isInteger(length) || length <= 0) {
    throw new RangeError(`random length must be a positive integer, got ${String(length)}`);
  }
  const out = randomBytes(length);
  if (!(out instanceof Uint8Array) || out.length !== length) {
    throw new Error(
      `RandomBytesFn returned ${out instanceof Uint8Array ? `${String(out.length)} bytes` : 'a non-Uint8Array'}, expected ${String(length)}`,
    );
  }
  return out;
}
