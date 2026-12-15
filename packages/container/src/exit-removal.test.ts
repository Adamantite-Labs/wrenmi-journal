import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const ADDON = join(here, '..', 'build', 'Release', 'wrenmi_vfs.node');

describe.skipIf(!existsSync(ADDON) || process.platform === 'win32')('removing a directory as the process exits', () => {
  let root = '';
  let dir = '';

  beforeEach(() => {
    const scratch = join(here, '..', 'build', 'test-scratch');
    mkdirSync(scratch, { recursive: true });
    root = mkdtempSync(join(scratch, 'exit-'));
    dir = join(root, 'wrenmi-AbCdEf');
    mkdirSync(join(dir, 'deep', 'er'), { recursive: true });
    writeFileSync(join(dir, 'deep', 'er', 'file'), 'x');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  const run = (body: string) =>
    spawnSync(process.execPath, ['-e', `const { removeAtExit } = require(${JSON.stringify(ADDON)}); const fs = require('node:fs'); const dir = process.argv[1]; ${body}`, dir], {
      encoding: 'utf8',
    });

  it('removes it, with what was written after the last JavaScript ran', () => {
    const result = run(`
      console.log(removeAtExit(dir));
      process.on('exit', () => { fs.rmSync(dir, { recursive: true }); fs.mkdirSync(dir + '/Session Storage', { recursive: true }); fs.writeFileSync(dir + '/Preferences', '{}'); });
    `);
    expect(result.stdout.trim()).toBe('set');
    expect(existsSync(dir)).toBe(false);
    expect(readdirSync(root)).toEqual([]);
  });

  it('removes a link inside it, never what the link points at', () => {
    const outside = join(root, 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'keep'), 'x');
    symlinkSync(outside, join(dir, 'link'));
    expect(run('removeAtExit(dir)').status).toBe(0);
    expect(existsSync(dir)).toBe(false);
    expect(existsSync(join(outside, 'keep'))).toBe(true);
  });

  it('refuses a link, a file, the root and a relative path', () => {
    const link = join(root, 'link');
    symlinkSync(dir, link);
    const file = join(root, 'file');
    writeFileSync(file, 'x');
    const result = run(`console.log(${JSON.stringify([link, file, '/', 'relative'])}.map(removeAtExit).join())`);
    expect(result.stdout.trim()).toBe('failed,failed,failed,failed');
    expect(existsSync(join(dir, 'deep', 'er', 'file'))).toBe(true);
    expect(existsSync(file)).toBe(true);
  });

  it('leaves it alone when a child process exits', () => {
    const result = run(`
      removeAtExit(dir);
      require('node:child_process').spawnSync(process.execPath, ['-e', 'process.exit(0)']);
      console.log(fs.existsSync(dir));
    `);
    expect(result.stdout.trim()).toBe('true');
    expect(existsSync(dir)).toBe(false);
  });
});
