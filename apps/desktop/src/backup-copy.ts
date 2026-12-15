import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { open, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import { pipeline } from 'node:stream/promises';

const CHUNK = 1024 * 1024;

export type BackupProgress = (phase: 'copying' | 'checking', done: number, total: number) => void;

async function flush(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.sync();
  } finally {
    await file.close();
  }
  try {
    const folder = await open(dirname(path), 'r');
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  } catch { /* ignored */ }
}

export async function sameBytes(a: string, b: string, signal?: AbortSignal, progress?: BackupProgress): Promise<string | null> {
  const [left, right] = [await open(a, 'r'), await open(b, 'r')];
  try {
    const [sa, sb] = [await left.stat(), await right.stat()];
    if (sa.size !== sb.size) return null;
    const x = Buffer.alloc(CHUNK);
    const y = Buffer.alloc(CHUNK);
    const digest = createHash('sha256');
    for (let at = 0; at < sa.size; at += CHUNK) {
      if (signal?.aborted === true) return null;
      const length = Math.min(CHUNK, sa.size - at);
      const [rx, ry] = [await left.read(x, 0, length, at), await right.read(y, 0, length, at)];
      if (rx.bytesRead !== length || ry.bytesRead !== length) return null;
      if (!x.subarray(0, length).equals(y.subarray(0, length))) return null;
      digest.update(y.subarray(0, length));
      progress?.('checking', at + length, sa.size);
    }
    return digest.digest('hex');
  } finally {
    await left.close();
    await right.close();
  }
}

export async function copyAndCheck(
  source: string,
  destination: string,
  signal?: AbortSignal,
  progress?: BackupProgress,
): Promise<string | null> {
  let written;
  try {
    written = createWriteStream(destination, { flags: 'wx', mode: 0o600 });
    await new Promise<void>((resolve, reject) => {
      written!.once('open', () => resolve());
      written!.once('error', reject);
    });
  } catch {
    return null;
  }
  try {
    const total = (await stat(source)).size;
    const reading = createReadStream(source);
    let done = 0;
    reading.on('data', (chunk: Buffer | string) => {
      done += chunk.length;
      progress?.('copying', done, total);
    });
    await pipeline(reading, written, signal === undefined ? {} : { signal });
    await flush(destination);
    const fingerprint = signal?.aborted === true ? null : await sameBytes(source, destination, signal, progress);
    if (fingerprint !== null) return fingerprint;
  } catch { /* ignored */ }
  await rm(destination, { force: true }).catch(() => undefined);
  return null;
}
