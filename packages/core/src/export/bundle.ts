import { concatBytes, fromUtf8, utf8 } from '../crypto/bytes.js';

import type { ExportFile } from './model.js';

export const BUNDLE_MAGIC = utf8('WJBUNDLE');

export const BUNDLE_VERSION = 1;

const MAX_FILE_BYTES = 2 ** 33;

export function writeBundle(files: readonly ExportFile[]): Uint8Array {
  const head = new Uint8Array(14);
  const view = new DataView(head.buffer);
  head.set(BUNDLE_MAGIC, 0);
  view.setUint16(8, BUNDLE_VERSION, false);
  view.setUint32(10, files.length, false);

  const parts: Uint8Array[] = [head];
  for (const file of files) {
    assertSafePath(file.path);
    const path = utf8(file.path);
    const meta = new Uint8Array(10);
    const metaView = new DataView(meta.buffer);
    metaView.setUint16(0, path.length, false);
    metaView.setBigUint64(2, BigInt(file.bytes.length), false);
    parts.push(meta, path, file.bytes);
  }
  return concatBytes(parts);
}

export function readBundle(bytes: Uint8Array): ExportFile[] {
  if (bytes.length < 14) throw new Error('bundle is too short');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < BUNDLE_MAGIC.length; i++) {
    if (bytes[i] !== BUNDLE_MAGIC[i]) throw new Error('payload is not an export bundle');
  }
  const version = view.getUint16(8, false);
  if (version !== BUNDLE_VERSION) {
    throw new Error(`export bundle version ${String(version)} is not supported`);
  }

  const count = view.getUint32(10, false);
  const files: ExportFile[] = [];
  let at = 14;
  for (let i = 0; i < count; i++) {
    if (at + 10 > bytes.length) throw new Error('bundle ends inside a file header');
    const pathLength = view.getUint16(at, false);
    const byteLength = Number(view.getBigUint64(at + 2, false));
    at += 10;
    if (!Number.isSafeInteger(byteLength) || byteLength < 0 || byteLength > MAX_FILE_BYTES) {
      throw new Error('bundle declares an impossible file length');
    }
    if (at + pathLength + byteLength > bytes.length) throw new Error('bundle ends inside a file');

    const path = fromUtf8(bytes.subarray(at, at + pathLength));
    assertSafePath(path);
    at += pathLength;
    files.push({ path, bytes: bytes.slice(at, at + byteLength) });
    at += byteLength;
  }
  return files;
}

export function assertSafePath(path: string): void {
  if (path === '') throw new Error('bundle path is empty');
  if (path.length > 1024) throw new Error('bundle path is unreasonably long');
  if (path.includes('\0')) throw new Error('bundle path contains a NUL');
  if (path.includes('\\')) throw new Error('bundle path contains a backslash');
  if (path.startsWith('/')) throw new Error('bundle path is absolute');
  if (/^[A-Za-z]:/.test(path)) throw new Error('bundle path names a drive');
  for (const segment of path.split('/')) {
    if (segment === '') throw new Error('bundle path has an empty segment');
    if (segment === '.' || segment === '..') throw new Error('bundle path escapes the root');
  }
}

export interface BundleMember {
  readonly path: string;
  readonly byteLength: number;
}

const BUNDLE_HEAD_BYTES = 14;
const MEMBER_FRAME_BYTES = 10;

export function bundleByteLength(members: readonly BundleMember[]): number {
  let total = BUNDLE_HEAD_BYTES;
  for (const member of members) {
    assertSafePath(member.path);
    total += MEMBER_FRAME_BYTES + utf8(member.path).length + member.byteLength;
  }
  return total;
}

export function* bundlePieces(
  count: number,
  members: Iterable<ExportFile>,
): Generator<Uint8Array> {
  const head = new Uint8Array(BUNDLE_HEAD_BYTES);
  const view = new DataView(head.buffer);
  head.set(BUNDLE_MAGIC, 0);
  view.setUint16(8, BUNDLE_VERSION, false);
  view.setUint32(10, count, false);
  yield head;

  let seen = 0;
  for (const file of members) {
    assertSafePath(file.path);
    const path = utf8(file.path);
    const meta = new Uint8Array(MEMBER_FRAME_BYTES);
    const metaView = new DataView(meta.buffer);
    metaView.setUint16(0, path.length, false);
    metaView.setBigUint64(2, BigInt(file.bytes.length), false);
    yield meta;
    yield path;
    yield file.bytes;
    seen++;
  }

  if (seen !== count) {
    throw new Error(`bundle declared ${String(count)} members and received ${String(seen)}`);
  }
}
