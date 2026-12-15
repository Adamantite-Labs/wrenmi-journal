import { SHARED_BOUNDS } from '@wrenmi/api-contract';
import { fromUtf8 } from '@wrenmi/core';

import { ImportOutOfBoundsError, sizeOf } from './import-rules.js';
import type { ZipBounds, ZipTree } from './zip-read.js';

export class NotATarError extends Error {}

const BLOCK = 512;

function isUstar(header: Uint8Array): boolean {
  const magic = fromUtf8(header.subarray(257, 262));
  return magic === 'ustar';
}

function field(header: Uint8Array, at: number, length: number): string {
  const slice = header.subarray(at, at + length);
  const end = slice.indexOf(0);
  return fromUtf8(end === -1 ? slice : slice.subarray(0, end));
}

function octal(header: Uint8Array, at: number, length: number, what: string): number {
  if (((header[at] ?? 0) & 0x80) !== 0) throw new NotATarError(`this archive’s ${what} is larger than any export`);
  const text = field(header, at, length).trim();
  if (text === '') return 0;
  if (!/^[0-7]+$/.test(text)) throw new NotATarError(`this archive’s ${what} is damaged`);
  return parseInt(text, 8);
}

function checksumHolds(header: Uint8Array): boolean {
  const stored = octal(header, 148, 8, 'checksum');
  let sum = 0;
  for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : (header[i] as number);
  return sum === stored;
}

function paxRecords(bytes: Uint8Array): Map<string, string> {
  const out = new Map<string, string>();
  let at = 0;
  while (at < bytes.length) {
    const space = bytes.indexOf(0x20, at);
    if (space === -1) break;
    const length = Number(fromUtf8(bytes.subarray(at, space)));
    if (!Number.isInteger(length) || length <= space - at || at + length > bytes.length) break;
    const body = fromUtf8(bytes.subarray(space + 1, at + length)).replace(/\n$/, '');
    const equals = body.indexOf('=');
    if (equals > 0) out.set(body.slice(0, equals), body.slice(equals + 1));
    at += length;
  }
  return out;
}

export function readTarTree(bytes: Uint8Array, bounds: ZipBounds = SHARED_BOUNDS): ZipTree {
  const files: { path: string; bytes: Uint8Array; modifiedAt: number | null }[] = [];
  const folders: string[] = [];
  let left = bounds.maxUnpackedBytes;
  let longName: string | null = null;
  let at = 0;
  let headers = 0;

  while (at + BLOCK <= bytes.length) {
    const header = bytes.subarray(at, at + BLOCK);
    if (header.every((b) => b === 0)) break;
    if (!isUstar(header) && headers === 0) throw new NotATarError('that file is not a tar archive');
    if (!checksumHolds(header)) throw new NotATarError('this archive is damaged: a header does not add up');
    headers += 1;

    const size = octal(header, 124, 12, 'size');
    const type = String.fromCharCode(header[156] as number);
    const start = at + BLOCK;
    if (start + size > bytes.length) throw new NotATarError('this archive is damaged: a file runs past its end');
    const content = bytes.subarray(start, start + size);
    at = start + Math.ceil(size / BLOCK) * BLOCK;

    if (type === 'x' || type === 'L') {
      longName = type === 'L' ? field(content, 0, content.length) : (paxRecords(content).get('path') ?? null);
      continue;
    }
    if (type === 'g') continue;

    const prefix = isUstar(header) ? field(header, 345, 155) : '';
    const short = field(header, 0, 100);
    const path = (longName ?? (prefix === '' ? short : `${prefix}/${short}`)).replace(/^\.\//, '');
    longName = null;

    if (type === '5') {
      folders.push(path.replace(/\/+$/, ''));
      continue;
    }
    if (type !== '0' && type !== '\0' && type !== '7') continue;

    if (files.length + 1 > bounds.maxFiles) {
      throw new ImportOutOfBoundsError(`this archive holds more than ${String(bounds.maxFiles)} files, more than an import reads`);
    }
    left -= size;
    if (left < 0) {
      throw new ImportOutOfBoundsError(`this archive’s files come to more than ${sizeOf(bounds.maxUnpackedBytes)}`);
    }
    const mtime = octal(header, 136, 12, 'time') * 1000;
    files.push({ path, bytes: content, modifiedAt: mtime > 0 ? mtime : null });
  }
  if (headers === 0) throw new NotATarError('that file is not a tar archive');
  return { files, folders };
}

export function looksLikeTar(bytes: Uint8Array): boolean {
  if (bytes.length < BLOCK) return false;
  const header = bytes.subarray(0, BLOCK);
  try {
    return isUstar(header) && checksumHolds(header);
  } catch {
    return false;
  }
}
