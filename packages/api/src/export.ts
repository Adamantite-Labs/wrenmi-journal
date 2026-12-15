import { open, rm } from 'node:fs/promises';

import {
  ARCHIVE_SALT_BYTES,
  CHUNK_BYTES,
  SINKS,
  attachmentPath,
  bundleByteLength,
  bundlePieces,
  deriveKpw,
  onlyNotebook,
  sealArchiveChunk,
  writeArchiveHeader,
  type Argon2idFn,
  type ExportFile,
  type RandomBytesFn,
  type SinkName,
} from '@wrenmi/core';
import { collectPayload, streamAttachments } from '@wrenmi/db';

import type { BlobRepository } from '@wrenmi/db';
import type { EntryRepository } from '@wrenmi/db';
import type { FieldRepository, IconRepository, NotebookRepository, PinRepository } from '@wrenmi/db';


export interface ExportRequest {
  readonly destination: string;
  readonly format: SinkName;
  readonly encrypted: boolean;
  readonly packaging: 'zip' | 'folder';
  readonly zipPassphrase?: string | undefined;
  readonly notebookId?: Uint8Array | undefined;
}

export class NoSuchNotebookError extends Error {
  constructor() {
    super('there is no such notebook in this journal');
    this.name = 'NoSuchNotebookError';
  }
}

export interface ExportReport {
  readonly files: number;
  readonly bytes: number;
  readonly encrypted: boolean;
  readonly locked: boolean;
  readonly linksOut?: number;
}

type ExportContext = Parameters<typeof writeExport>[1];

export async function writeExport(
  request: ExportRequest,
  context: {
    readonly entries: EntryRepository;
    readonly blobs: BlobRepository;
    readonly notebooks: NotebookRepository | null;
    readonly fields?: FieldRepository | null;
    readonly pins?: PinRepository | null;
    readonly icons?: IconRepository | null;
    readonly password: Uint8Array;
    readonly argon2id: Argon2idFn;
    readonly randomBytes: RandomBytesFn;
    readonly nowMs: () => number;
  },
): Promise<ExportReport> {
  const whole = collectPayload(context.entries, context.blobs, context.nowMs, context.notebooks, context.fields ?? null, context.pins ?? null, context.icons ?? null);
  if (request.notebookId === undefined) return await writePayload(request, context, whole);
  const one = onlyNotebook(whole, request.notebookId);
  if (one === null) throw new NoSuchNotebookError();
  return { ...(await writePayload(request, context, one.payload)), linksOut: one.linksOut };
}

async function writePayload(request: ExportRequest, context: ExportContext, payload: ReturnType<typeof collectPayload>): Promise<ExportReport> {
  const documents = SINKS[request.format](payload);

  const members = [
    ...documents.map((file) => ({ path: file.path, byteLength: file.bytes.length })),
    ...payload.attachments.map((info) => ({
      path: attachmentPath(info),
      byteLength: info.byteLength,
    })),
  ];

  const contents = function* (): Generator<ExportFile> {
    yield* documents;
    for (const attachment of streamAttachments(context.blobs, payload.attachments)) {
      yield { path: attachmentPath(attachment), bytes: attachment.bytes };
    }
  };

  if (request.encrypted) {
    return writeArchive(request.destination, members, contents, context);
  }
  return request.packaging === 'zip'
      ? await writeReadableZip(
          request.destination,
          contents,
          members.length,
          request.zipPassphrase,
          context.randomBytes,
        )
      : await writePlaintext(request.destination, contents, members.length);
}

async function discard(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true }).catch(() => undefined);
}

async function writeReadableZip(
  destination: string,
  contents: () => Generator<ExportFile>,
  count: number,
  passphrase: string | undefined,
  randomBytes: RandomBytesFn,
): Promise<ExportReport> {
  const { writeZip } = await import('./zip.js');

  const zip = writeZip(
    [...contents()],
    passphrase === undefined ? undefined : { passphrase, randomBytes },
  );

  const handle = await open(destination, 'wx');
  let complete = false;
  try {
    await handle.write(zip);
    complete = true;
  } finally {
    await handle.close();
    if (!complete) await discard(destination);
  }
  return { files: count, bytes: zip.length, encrypted: false, locked: passphrase !== undefined };
}

async function writeArchive(
  destination: string,
  members: readonly { readonly path: string; readonly byteLength: number }[],
  contents: () => Generator<ExportFile>,
  context: {
    readonly password: Uint8Array;
    readonly argon2id: Argon2idFn;
    readonly randomBytes: RandomBytesFn;
  },
): Promise<ExportReport> {
  const payloadBytes = bundleByteLength(members);
  const chunkCount = Math.max(1, Math.ceil(payloadBytes / CHUNK_BYTES));

  const salt = context.randomBytes(ARCHIVE_SALT_BYTES);
  const header = writeArchiveHeader({ salt, chunkCount });
  const exportKey = await deriveKpw(context.argon2id, context.password, salt);

  const handle = await open(destination, 'wx');
  let written = header.length;
  let complete = false;
  try {
    await handle.write(header);

    let index = 0;
    for (const chunk of chunked(bundlePieces(members.length, contents()), CHUNK_BYTES)) {
      const sealed = sealArchiveChunk(
        exportKey,
        header,
        index,
        chunkCount,
        chunk,
        context.randomBytes,
      );
      await handle.write(sealed);
      written += sealed.length;
      index++;
    }
    if (index !== chunkCount) {
      throw new Error(`archive declared ${String(chunkCount)} chunks and wrote ${String(index)}`);
    }
    complete = true;
  } finally {
    await handle.close();
    if (!complete) await discard(destination);
  }

  return { files: members.length, bytes: written, encrypted: true, locked: false };
}

async function writePlaintext(
  destination: string,
  contents: () => Generator<ExportFile>,
  count: number,
): Promise<ExportReport> {
  const { mkdir, writeFile } = await import('node:fs/promises');
  const { dirname, join, sep, resolve } = await import('node:path');

  const root = resolve(destination);
  const created = await mkdir(root, { recursive: true });
  const madeRoot = created !== undefined;
  const written: string[] = [];

  let bytes = 0;
  try {
    for (const file of contents()) {
      const target = resolve(join(root, file.path));
      if (target !== root && !target.startsWith(root + sep)) {
        throw new Error('export file would land outside the chosen directory');
      }
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, file.bytes, { flag: 'wx' });
      written.push(target);
      bytes += file.bytes.length;
    }
  } catch (error) {
    if (madeRoot) await discard(root);
    else for (const path of written) await discard(path);
    throw error;
  }

  return { files: count, bytes, encrypted: false, locked: false };
}

function* chunked(pieces: Iterable<Uint8Array>, size: number): Generator<Uint8Array> {
  let buffer = new Uint8Array(size);
  let filled = 0;

  for (const piece of pieces) {
    let at = 0;
    while (at < piece.length) {
      const take = Math.min(size - filled, piece.length - at);
      buffer.set(piece.subarray(at, at + take), filled);
      filled += take;
      at += take;
      if (filled === size) {
        yield buffer;
        buffer = new Uint8Array(size);
        filled = 0;
      }
    }
  }
  if (filled > 0) yield buffer.subarray(0, filled);
}
