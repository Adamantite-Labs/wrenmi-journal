import { chmodSync, existsSync, mkdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export const isWindows = process.platform === 'win32';

export const MAX_SOCKET_PATH_BYTES = 104;

export function runtimeDirectory(): string {
  const xdg = process.env.XDG_RUNTIME_DIR;
  const base = xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.wrenmi');
  const directory = join(base, 'run');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  chmodSync(directory, 0o700);
  return directory;
}

export function socketPathFor(name: string): string {
  if (isWindows) return `\\\\.\\pipe\\${name}`;
  return join(runtimeDirectory(), `${name}.sock`);
}

export function apiSocketPath(pid: number = process.pid): string {
  return socketPathFor(`wrenmi-${String(pid)}`);
}

export function assertUsableSocketPath(path: string): void {
  if (isWindows) return;
  const bytes = Buffer.byteLength(path, 'utf8');
  if (bytes > MAX_SOCKET_PATH_BYTES) {
    throw new Error(
      `socket path is ${String(bytes)} bytes, over the ${String(MAX_SOCKET_PATH_BYTES)}-byte ` +
        `limit the kernel allows: ${path}`,
    );
  }
}

export function clearStaleSocket(path: string): void {
  if (isWindows) return;
  if (!existsSync(path)) return;
  if (!statSync(path).isSocket()) {
    throw new Error(`refusing to remove ${path}: it exists and is not a socket`);
  }
  rmSync(path, { force: true });
}

export function restrictSocket(path: string): void {
  if (isWindows) return;
  chmodSync(path, 0o600);
}
