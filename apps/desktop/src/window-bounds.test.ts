import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  FIRST_RUN_SIZE,
  WINDOW_BOUNDS_FILE,
  fitWindowBounds,
  readWindowBounds,
  writeWindowBounds,
} from './window-bounds.js';

const here = dirname(fileURLToPath(import.meta.url));

let workspace = '';
let file = '';

beforeEach(() => {
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'window-bounds-'));
  file = join(workspace, WINDOW_BOUNDS_FILE);
});

afterEach(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe('remembering where the window was', () => {
  it('survives the gap between two runs, with no keystore in the picture', () => {
    writeWindowBounds(file, { x: 10, y: 20, width: 1200, height: 800 });
    expect(readWindowBounds(file)).toEqual({ x: 10, y: 20, width: 1200, height: 800 });
  });

  it('holds four numbers and nothing else', () => {
    writeWindowBounds(file, { x: 1, y: 2, width: 3, height: 4 });
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    expect(Object.keys(parsed as object).sort()).toEqual(['height', 'width', 'x', 'y']);
  });

  it.skipIf(process.platform === 'win32')('is written 0600, like everything else this application writes', () => {
    writeWindowBounds(file, { x: 0, y: 0, width: 900, height: 700 });
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('replaces the previous position rather than accumulating', () => {
    writeWindowBounds(file, { x: 1, y: 1, width: 100, height: 100 });
    writeWindowBounds(file, { x: 2, y: 2, width: 200, height: 200 });
    expect(readWindowBounds(file)).toEqual({ x: 2, y: 2, width: 200, height: 200 });
  });
});

describe('when the file cannot be trusted', () => {
  it('opens at the default size on a first run', () => {
    expect(existsSync(file)).toBe(false);
    expect(readWindowBounds(file)).toBe(undefined);
  });

  it('opens at the default size for a truncated or non-JSON file', () => {
    writeFileSync(file, '{"x":10,"y":2');
    expect(readWindowBounds(file)).toBe(undefined);
  });

  it('opens at the default size for JSON of the wrong shape', () => {
    for (const content of [
      'null',
      '"1100x760"',
      '[1100, 760]',
      '{"x":0,"y":0,"width":"1100","height":760}',
      '{"x":0,"y":0,"width":1100}',
    ]) {
      writeFileSync(file, content);
      expect(readWindowBounds(file), content).toBe(undefined);
    }
  });

  it('refuses a window nobody could see, which is the corruption that traps a user', () => {
    for (const content of [
      '{"x":0,"y":0,"width":0,"height":760}',
      '{"x":0,"y":0,"width":1100,"height":0}',
      '{"x":0,"y":0,"width":-1100,"height":-760}',
      '{"x":0,"y":0,"width":null,"height":null}',
    ]) {
      writeFileSync(file, content);
      expect(readWindowBounds(file), content).toBe(undefined);
    }
  });

  it('refuses infinities and NaN, which JSON cannot hold but a hand can type', () => {
    writeFileSync(file, '{"x":0,"y":0,"width":1e999,"height":760}');
    expect(readWindowBounds(file)).toBe(undefined);
  });

  it('does not turn an unwritable directory into a failure to close the window', () => {
    const missing = join(workspace, 'no-such-directory', WINDOW_BOUNDS_FILE);
    expect(() => {
      writeWindowBounds(missing, { x: 0, y: 0, width: 800, height: 600 });
    }).not.toThrow();
    expect(readWindowBounds(missing)).toBe(undefined);
  });
});

describe('fitting the window to the screen it opens on', () => {
  const big = { x: 0, y: 0, width: 2560, height: 1400 };
  const laptop = { x: 0, y: 32, width: 1366, height: 736 };

  it('opens a first run at its full size where the screen has room, and lets the platform place it', () => {
    expect(fitWindowBounds(undefined, big)).toEqual(FIRST_RUN_SIZE);
    expect(fitWindowBounds(undefined, { x: 0, y: 0, width: 1920, height: 1040 })).toEqual(FIRST_RUN_SIZE);
  });

  it('never opens a first run larger than a small screen', () => {
    expect(fitWindowBounds(undefined, laptop)).toEqual({ width: 1366, height: 736 });
    expect(fitWindowBounds(undefined, { x: 0, y: 0, width: 1024, height: 600 })).toEqual({ width: 1024, height: 600 });
  });

  it('keeps a saved size that fits, where it was', () => {
    const saved = { x: 200, y: 100, width: 1000, height: 700 };
    expect(fitWindowBounds(saved, big)).toEqual(saved);
  });

  it('shrinks a size saved on a bigger screen, and keeps the window on this one', () => {
    const saved = { x: 1200, y: 300, width: 1800, height: 1300 };
    expect(fitWindowBounds(saved, laptop)).toEqual({ x: 0, y: 32, width: 1366, height: 736 });
  });

  it('pulls a window back from off the edge of the screen', () => {
    const saved = { x: 2000, y: -500, width: 800, height: 600 };
    expect(fitWindowBounds(saved, laptop)).toEqual({ x: 566, y: 32, width: 800, height: 600 });
  });
});
