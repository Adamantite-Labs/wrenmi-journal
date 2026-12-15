import { crc32, deflateRawSync } from 'node:zlib';

import type { ExportFile, RandomBytesFn } from '@wrenmi/core';

import {
  AE_SALT_BYTES,
  aeAuthCode,
  aeKeystreamXor,
  deriveAeKeys,
} from './zip-ae.js';

const DOS_EPOCH_TIME = 0;
const DOS_EPOCH_DATE = 0x21;

const UT_EXTRA_ID = 0x5455;

function dosStamp(ms: number): { readonly time: number; readonly date: number } {
  const at = new Date(ms);
  const year = Math.min(Math.max(at.getFullYear(), 1980), 2107);
  if (year !== at.getFullYear()) return year === 1980 ? { time: DOS_EPOCH_TIME, date: DOS_EPOCH_DATE } : { time: 0xbf7d, date: 0xff9f };
  return {
    time: (at.getHours() << 11) | (at.getMinutes() << 5) | Math.floor(at.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate(),
  };
}

function utExtraField(ms: number): Buffer {
  const extra = Buffer.alloc(9);
  extra.writeUInt16LE(UT_EXTRA_ID, 0);
  extra.writeUInt16LE(5, 2);
  extra.writeUInt8(1, 4);
  extra.writeUInt32LE(Math.min(Math.max(Math.floor(ms / 1000), 0), 0xffffffff), 5);
  return extra;
}

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;

const AE_EXTRA_ID = 0x9901;
const AE_VERSION_2 = 2;
const AE_VENDOR = 0x4541;
const AE_STRENGTH_256 = 3;
const AE_METHOD = 99;
const AE_VERSION_NEEDED = 51;

export interface ZipLock {
  readonly passphrase: string;
  readonly randomBytes: RandomBytesFn;
}

function pack(bytes: Uint8Array): { readonly method: number; readonly body: Uint8Array } {
  if (bytes.length === 0) return { method: 0, body: bytes };
  const deflated = new Uint8Array(deflateRawSync(bytes));
  return deflated.length < bytes.length ? { method: 8, body: deflated } : { method: 0, body: bytes };
}

function sealMember(body: Uint8Array, lock: ZipLock): Uint8Array {
  const salt = Buffer.from(lock.randomBytes(AE_SALT_BYTES));
  const { encKey, macKey, verifier } = deriveAeKeys(lock.passphrase, salt);

  const ciphertext = aeKeystreamXor(encKey, body);
  const mac = aeAuthCode(macKey, ciphertext);

  return Buffer.concat([salt, verifier, Buffer.from(ciphertext), mac]);
}

function aeExtraField(method: number): Buffer {
  const extra = Buffer.alloc(11);
  extra.writeUInt16LE(AE_EXTRA_ID, 0);
  extra.writeUInt16LE(7, 2);
  extra.writeUInt16LE(AE_VERSION_2, 4);
  extra.writeUInt16LE(AE_VENDOR, 6);
  extra.writeUInt8(AE_STRENGTH_256, 8);
  extra.writeUInt16LE(method, 9);
  return extra;
}

export function writeZip(files: readonly ExportFile[], lock?: ZipLock): Uint8Array {
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = Buffer.from(file.path, 'utf8');
    const { method, body: packed } = file.store === true ? { method: 0, body: file.bytes } : pack(file.bytes);

    const body = lock === undefined ? packed : sealMember(packed, lock);
    const dated = file.entryTime !== undefined && Number.isFinite(file.entryTime);
    const stamp = dated ? dosStamp(file.entryTime as number) : { time: DOS_EPOCH_TIME, date: DOS_EPOCH_DATE };
    const extra = Buffer.concat([
      lock === undefined ? Buffer.alloc(0) : aeExtraField(method),
      dated ? utExtraField(file.entryTime as number) : Buffer.alloc(0),
    ]);
    const storedMethod = lock === undefined ? method : AE_METHOD;
    const versionNeeded = lock === undefined ? 20 : AE_VERSION_NEEDED;
    const flags = lock === undefined ? 0 : 1;
    const sum = lock === undefined ? crc32(file.bytes) : 0;

    const local = Buffer.alloc(30 + name.length + extra.length);
    local.writeUInt32LE(LOCAL_SIG, 0);
    local.writeUInt16LE(versionNeeded, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(storedMethod, 8);
    local.writeUInt16LE(stamp.time, 10);
    local.writeUInt16LE(stamp.date, 12);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(file.bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(extra.length, 28);
    name.copy(local, 30);
    extra.copy(local, 30 + name.length);

    const central = Buffer.alloc(46 + name.length + extra.length);
    central.writeUInt32LE(CENTRAL_SIG, 0);
    central.writeUInt16LE(versionNeeded, 4);
    central.writeUInt16LE(versionNeeded, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(storedMethod, 10);
    central.writeUInt16LE(stamp.time, 12);
    central.writeUInt16LE(stamp.date, 14);
    central.writeUInt32LE(sum, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(file.bytes.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    name.copy(central, 46);
    extra.copy(central, 46 + name.length);

    locals.push(new Uint8Array(local), body);
    centrals.push(new Uint8Array(central));
    offset += local.length + body.length;
  }

  const centralBytes = centrals.reduce((n, part) => n + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(EOCD_SIG, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralBytes, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);

  const parts = [...locals, ...centrals, new Uint8Array(end)];
  const total = parts.reduce((n, part) => n + part.length, 0);
  const out = new Uint8Array(total);
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
