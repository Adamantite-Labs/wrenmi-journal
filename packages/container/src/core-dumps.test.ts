import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { assertCoreDumpsDisabled, type CoreDumpStatus } from './core-dumps.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonPath = join(here, '..', 'build', 'Release', 'wrenmi_vfs.node');
const addonBuilt = existsSync(addonPath);
const POSIX = process.platform !== 'win32';

function inChild(body: string): unknown {
  const script = `const addon = require(${JSON.stringify(addonPath)});\n${body}`;
  const out = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8' });
  return JSON.parse(out.trim()) as unknown;
}

const status = (over: Partial<CoreDumpStatus>): CoreDumpStatus => ({
  supported: true,
  disabled: true,
  soft: 0,
  hard: 0,
  errno: 0,
  failedCall: null,
  ...over,
});

describe('the start-up policy', () => {
  it('accepts a limit that read back as zero', () => {
    expect(() => assertCoreDumpsDisabled(status({}))).not.toThrow();
  });

  it('refuses to continue when the syscall failed', () => {
    expect(() =>
      assertCoreDumpsDisabled(status({ disabled: false, errno: 22, failedCall: 'setrlimit' })),
    ).toThrow(/setrlimit failed with errno 22/);
  });

  it('refuses to continue when the limit read back non-zero', () => {
    expect(() => assertCoreDumpsDisabled(status({ disabled: false, soft: -1, hard: -1 }))).toThrow(
      /read back as soft=-1 hard=-1/,
    );
  });

  it('says why it stopped in terms of what is at risk, not what call failed', () => {
    expect(() => assertCoreDumpsDisabled(status({ disabled: false }))).toThrow(
      /master key and decrypted entries/,
    );
  });

  it('is quiet where the OS has no such limit, rather than reporting a missing control', () => {
    const windows = status({ supported: false, disabled: false, soft: -1, hard: -1 });
    expect(() => assertCoreDumpsDisabled(windows)).not.toThrow();
    expect(assertCoreDumpsDisabled(windows).supported).toBe(false);
  });
});

describe.skipIf(!addonBuilt || !POSIX)('the limit itself (POSIX)', () => {
  it('reports the limit it observed rather than the call it made', () => {
    const result = inChild(
      'console.log(JSON.stringify(addon.disableCoreDumps()));',
    ) as CoreDumpStatus;
    expect(result).toMatchObject({ supported: true, disabled: true, soft: 0, hard: 0, errno: 0 });
    expect(result.failedCall).toBeNull();
  });

  it('starts from a process that could have dumped, so the assertion means something', () => {
    const before = inChild(
      'const {execSync} = require("node:child_process");' +
        'console.log(JSON.stringify(execSync("ulimit -H -c", {shell: "/bin/sh"}).toString().trim()));',
    );
    expect(before).not.toBe('0');
  });

  it('is inherited by child processes — the renderer, GPU and utility ones', () => {
    const inherited = inChild(
      'addon.disableCoreDumps();' +
        'const {execSync} = require("node:child_process");' +
        'const limits = "echo $(ulimit -S -c) $(ulimit -H -c)";' +
        'console.log(JSON.stringify(execSync(limits, {shell: "/bin/sh"}).toString().trim()));',
    );
    expect(inherited).toBe('0 0');
  });

  it('cannot be raised again afterwards, by this process or a child', () => {
    const raised = inChild(
      'addon.disableCoreDumps();' +
        'const {execSync} = require("node:child_process");' +
        'let out;' +
        'try { out = execSync("ulimit -c unlimited 2>/dev/null; ulimit -c", {shell: "/bin/sh"}).toString().trim(); }' +
        'catch { out = "0"; }' +
        'console.log(JSON.stringify(out));',
    );
    expect(raised).toBe('0');
  });

  it('is idempotent, so a second call is not an error', () => {
    const twice = inChild(
      'addon.disableCoreDumps();' + 'console.log(JSON.stringify(addon.disableCoreDumps()));',
    ) as CoreDumpStatus;
    expect(twice).toMatchObject({ supported: true, disabled: true });
  });
});
