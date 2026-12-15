import { readFileSync, writeFileSync } from 'node:fs';

export const WINDOW_BOUNDS_FILE = 'window.json';

export interface WindowBounds {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export function readWindowBounds(path: string): WindowBounds | undefined {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return isWindowBounds(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function writeWindowBounds(path: string, bounds: WindowBounds): void {
  try {
    writeFileSync(path, JSON.stringify(bounds), { mode: 0o600 });
  } catch { /* ignored */ }
}

export const FIRST_RUN_SIZE = { width: 1600, height: 1000 } as const;

export function fitWindowBounds(
  saved: WindowBounds | undefined,
  workArea: WindowBounds,
): { width: number; height: number; x?: number; y?: number } {
  const width = Math.min(saved?.width ?? FIRST_RUN_SIZE.width, workArea.width);
  const height = Math.min(saved?.height ?? FIRST_RUN_SIZE.height, workArea.height);
  if (saved === undefined) return { width, height };
  const clamp = (at: number, start: number, room: number, size: number): number =>
    Math.max(start, Math.min(at, start + room - size));
  return {
    width,
    height,
    x: clamp(saved.x, workArea.x, workArea.width, width),
    y: clamp(saved.y, workArea.y, workArea.height, height),
  };
}

function isWindowBounds(value: unknown): value is WindowBounds {
  if (typeof value !== 'object' || value === null) return false;
  const bounds = value as Partial<WindowBounds>;
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
  if (!finite(bounds.x) || !finite(bounds.y)) return false;
  return finite(bounds.width) && finite(bounds.height) && bounds.width > 0 && bounds.height > 0;
}
