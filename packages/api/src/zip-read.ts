import { inflateRawSync } from 'node:zlib';

import { SHARED_BOUNDS, type ImportSourceRules } from '@wrenmi/api-contract';
import { fromUtf8, type ExportFile } from '@wrenmi/core';

import { ImportOutOfBoundsError, sizeOf } from './import-rules.js';

import {
  AE_AUTH_CODE_BYTES,
  AE_SALT_BYTES,
  AE_VERIFIER_BYTES,
  aeAuthCode,
  aeKeystreamXor,
  deriveAeKeys,
} from './zip-ae.js';

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const AE_METHOD = 99;

export class NotAZipError extends Error {}

export class LockedZipError extends Error {}

export class WrongZipPassphraseError extends Error {}

export type ZipBounds = Pick<ImportSourceRules, 'maxFiles' | 'maxUnpackedBytes'>;

export interface ZipMember extends ExportFile {
  readonly modifiedAt: number | null;
}

export interface ZipTree {
  readonly files: readonly ZipMember[];
  readonly folders: readonly string[];
}

export function readZip(bytes: Uint8Array, passphrase?: string, bounds: ZipBounds = SHARED_BOUNDS): ZipMember[] {
  return [...readZipTree(bytes, passphrase, bounds).files];
}

export function readZipTree(bytes: Uint8Array, passphrase?: string, bounds: ZipBounds = SHARED_BOUNDS): ZipTree {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEocd(view, bytes.length);

  const count = view.getUint16(eocd + 10, true);
  if (count > bounds.maxFiles) {
    throw new ImportOutOfBoundsError(
      `this zip holds ${String(count)} files; an import reads at most ${String(bounds.maxFiles)}`,
    );
  }
  let left = bounds.maxUnpackedBytes;
  const directoryAt = view.getUint32(eocd + 16, true);
  if (directoryAt >= bytes.length) throw new NotAZipError('this zip’s directory is out of range');

  const out: ZipMember[] = [];
  const folders: string[] = [];
  let at = directoryAt;

  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || view.getUint32(at, true) !== CENTRAL_SIG) {
      throw new NotAZipError('this zip’s directory is damaged');
    }
    const flags = view.getUint16(at + 8, true);
    const method = view.getUint16(at + 10, true);
    const dosTime = view.getUint16(at + 12, true);
    const dosDate = view.getUint16(at + 14, true);
    const compressedSize = view.getUint32(at + 20, true);
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    const localAt = view.getUint32(at + 42, true);
    const name = fromUtf8(bytes.subarray(at + 46, at + 46 + nameLength));

    if (method === AE_METHOD && (passphrase === undefined || passphrase === '')) {
      throw new LockedZipError(
        'this zip is locked with a passphrase',
      );
    }
    if (method !== AE_METHOD && (flags & 1) !== 0) {
      throw new LockedZipError('this zip uses a password this application will not open');
    }

    if (!name.endsWith('/')) {
      const actual =
        method === AE_METHOD
          ? aeMethodFrom(bytes, view, at + 46 + nameLength, extraLength)
          : method;
      const member = memberAt(bytes, view, localAt, method, actual, compressedSize, passphrase, left, bounds);
      left -= member.length;
      const times = [dosTimeOf(dosDate, dosTime), unixTimeFrom(view, at + 46 + nameLength, extraLength)];
      const real = times.filter((t): t is number => t !== null);
      out.push({ path: name, bytes: member, modifiedAt: real.length === 0 ? null : Math.min(...real) });
    } else {
      folders.push(name.slice(0, -1));
    }
    at += 46 + nameLength + extraLength + commentLength;
  }

  return { files: out, folders };
}

function dosTimeOf(date: number, time: number): number | null {
  const year = 1980 + (date >> 9);
  const month = (date >> 5) & 0x0f;
  const day = date & 0x1f;
  const hour = time >> 11;
  const minute = (time >> 5) & 0x3f;
  const second = (time & 0x1f) * 2;
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return null;
  const ms = new Date(year, month - 1, day, hour, minute, second).getTime();
  return Number.isFinite(ms) ? ms : null;
}

function unixTimeFrom(view: DataView, extraAt: number, extraLength: number): number | null {
  let at = extraAt;
  const end = Math.min(extraAt + extraLength, view.byteLength);
  while (at + 4 <= end) {
    const id = view.getUint16(at, true);
    const size = view.getUint16(at + 2, true);
    if (id === 0x5455 && size >= 5 && at + 9 <= end && (view.getUint8(at + 4) & 1) !== 0) {
      const seconds = view.getUint32(at + 5, true);
      return seconds === 0 ? null : seconds * 1000;
    }
    at += 4 + size;
  }
  return null;
}

function memberAt(
  bytes: Uint8Array,
  view: DataView,
  localAt: number,
  storedMethod: number,
  method: number,
  compressedSize: number,
  passphrase: string | undefined,
  left: number,
  bounds: ZipBounds,
): Uint8Array {
  const tooMuch = (): never => {
    throw new ImportOutOfBoundsError(
      `this zip comes to more than ${sizeOf(bounds.maxUnpackedBytes)} once unpacked, which no export does`,
    );
  };
  if (localAt + 30 > bytes.length || view.getUint32(localAt, true) !== LOCAL_SIG) {
    throw new NotAZipError('this zip has a damaged member header');
  }
  const nameLength = view.getUint16(localAt + 26, true);
  const extraLength = view.getUint16(localAt + 28, true);
  const from = localAt + 30 + nameLength + extraLength;
  const to = from + compressedSize;
  if (to > bytes.length) throw new NotAZipError('this zip is truncated');

  let payload = bytes.subarray(from, to);
  if (storedMethod === AE_METHOD) payload = aeOpen(payload, passphrase ?? '');
  if (method === 0) return payload.length > left ? tooMuch() : new Uint8Array(payload);
  if (method === 8) {
    try {
      const out = new Uint8Array(inflateRawSync(payload, { maxOutputLength: Math.max(1, left) }));
      return out.length > left ? tooMuch() : out;
    } catch (error) {
      if (error instanceof ImportOutOfBoundsError) throw error;
      if (error instanceof RangeError) tooMuch();
      throw new NotAZipError('a member of this zip could not be decompressed');
    }
  }
  throw new NotAZipError(`this zip uses compression method ${String(method)}, which is not supported`);
}

function findEocd(view: DataView, length: number): number {
  const smallest = 22;
  if (length < smallest) throw new NotAZipError('this file is too short to be a zip');
  const earliest = Math.max(0, length - smallest - 0xffff);
  for (let at = length - smallest; at >= earliest; at--) {
    if (view.getUint32(at, true) === EOCD_SIG) return at;
  }
  throw new NotAZipError('this file is not a zip');
}

function aeMethodFrom(
  bytes: Uint8Array,
  view: DataView,
  extraAt: number,
  extraLength: number,
): number {
  let at = extraAt;
  const end = extraAt + extraLength;
  while (at + 4 <= end && at + 4 <= bytes.length) {
    const id = view.getUint16(at, true);
    const size = view.getUint16(at + 2, true);
    if (id === 0x9901 && at + 4 + size <= end && size >= 7) {
      return view.getUint16(at + 4 + 5, true);
    }
    at += 4 + size;
  }
  throw new NotAZipError('this zip claims AES encryption and does not say how it was compressed');
}

function aeOpen(payload: Uint8Array, passphrase: string): Uint8Array {
  const overhead = AE_SALT_BYTES + AE_VERIFIER_BYTES + AE_AUTH_CODE_BYTES;
  if (payload.length < overhead) throw new NotAZipError('an encrypted member of this zip is truncated');

  const salt = Buffer.from(payload.subarray(0, AE_SALT_BYTES));
  const given = payload.subarray(AE_SALT_BYTES, AE_SALT_BYTES + AE_VERIFIER_BYTES);
  const ciphertext = payload.subarray(AE_SALT_BYTES + AE_VERIFIER_BYTES, payload.length - AE_AUTH_CODE_BYTES);
  const mac = payload.subarray(payload.length - AE_AUTH_CODE_BYTES);

  const { encKey, macKey, verifier } = deriveAeKeys(passphrase, salt);
  if (verifier[0] !== given[0] || verifier[1] !== given[1]) {
    throw new WrongZipPassphraseError('that passphrase did not open this zip');
  }

  const expected = aeAuthCode(macKey, ciphertext);
  let same = 0;
  for (let i = 0; i < AE_AUTH_CODE_BYTES; i++) same |= (expected[i] ?? 0) ^ (mac[i] ?? 0);
  if (same !== 0) throw new WrongZipPassphraseError('that passphrase did not open this zip');

  return aeKeystreamXor(encKey, ciphertext);
}
