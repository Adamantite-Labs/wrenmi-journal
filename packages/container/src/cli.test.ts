import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { QUANTUM_BYTES, SLOT_COUNT, deriveGeometry } from './geometry.js';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const cli = join(here, '..', 'dist', 'cli.js');
const runnable = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node')) && existsSync(cli);

const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'a different passphrase entirely';

let workspace = '';
let container = '';

async function run(
  args: readonly string[],
  stdin = '',
): Promise<{ stdout: string; stderr: string; code: number }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cli, ...args], {
      encoding: 'utf8',
      timeout: 120_000,
      ...(stdin === '' ? {} : {}),
    });
    return { stdout, stderr, code: 0 };
  } catch (error) {
    const failure = error as { stdout?: string; stderr?: string; code?: number };
    return { stdout: failure.stdout ?? '', stderr: failure.stderr ?? '', code: failure.code ?? 1 };
  }
}

function runWithInput(
  args: readonly string[],
  stdin: string,
): Promise<{ stdout: string; stderr: string; code: number }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [cli, ...args],
      { encoding: 'utf8', timeout: 120_000 },
      (error, stdout, stderr) => {
        resolve({
          stdout,
          stderr,
          code: error === null ? 0 : ((error as { code?: number }).code ?? 1),
        });
      },
    );
    child.stdin?.end(stdin);
  });
}

beforeAll(() => {
  if (!runnable) return;
  const scratch = join(here, '..', 'build', 'test-scratch');
  mkdirSync(scratch, { recursive: true });
  workspace = mkdtempSync(join(scratch, 'cli-'));
  container = join(workspace, 'vault.bin');
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

describe.skipIf(!runnable)('the container harness', () => {
  it(
    'survives create -> fill -> grow -> password change -> rotate -> reopen',
    async () => {
      const created = await run(['create', container, '--quanta', '1']);
      expect(created.code, created.stderr).toBe(0);
      expect(created.stdout).toContain('every byte is random');

      const initial = statSync(container).size;
      expect(deriveGeometry(initial).regionBytes).toBe(QUANTUM_BYTES);

      expect((await run(['create', container])).code).not.toBe(0);

      const added = await runWithInput(['add-vault', container, '--slot', '2'], `${PASSWORD}\n`);
      expect(added.code, added.stderr).toBe(0);
      expect(added.stdout).toContain('slot 2');
      const born = Math.floor(statSync(container).birthtimeMs);
      expect(born, 'this file system records no creation time').toBeGreaterThan(0);
      expect((await runWithInput(['unlock', container], `${PASSWORD}\n`)).stdout).toContain(
        `created    ${new Date(born).toISOString()}`,
      );

      expect(
        (await runWithInput(
          ['sql', container, 'CREATE TABLE entries(id INTEGER PRIMARY KEY, body TEXT)'],
          `${PASSWORD}\n`,
        )).code,
      ).toBe(0);
      for (let i = 0; i < 20; i++) {
        const inserted = await runWithInput(
          ['sql', container, `INSERT INTO entries(body) VALUES('row ${String(i)}')`],
          `${PASSWORD}\n`,
        );
        expect(inserted.code, inserted.stderr).toBe(0);
      }

      const dumped = await runWithInput(['dump', container], `${PASSWORD}\n`);
      expect(dumped.stdout).toMatch(/entries\s+20 rows/);

      const grown = await run(['grow', container, '--steps', '2']);
      expect(grown.code, grown.stderr).toBe(0);
      expect(statSync(container).size).toBe(initial + 2 * QUANTUM_BYTES * SLOT_COUNT);
      expect((await runWithInput(['dump', container], `${PASSWORD}\n`)).stdout).toMatch(
        /entries\s+20 rows/,
      );

      const changed = await runWithInput(
        ['passwd', container],
        `${PASSWORD}\n${NEW_PASSWORD}\n`,
      );
      expect(changed.code, changed.stderr).toBe(0);
      expect(changed.stdout).toContain('re-sealed 1 auth-wrap');

      const stale = await runWithInput(['unlock', container], `${PASSWORD}\n`);
      expect(stale.code).toBe(1);
      expect(stale.stdout.trim()).toBe('did not open');

      const unflagged = await runWithInput(['rotate', container], `${NEW_PASSWORD}\n`);
      expect(unflagged.code).toBe(1);
      expect(unflagged.stdout).toContain('will not guess');
      expect((await runWithInput(['dump', container], `${NEW_PASSWORD}\n`)).stdout).toContain(
        'key epoch 0',
      );

      const rotated = await runWithInput(
        ['rotate', container, '--no-record-envelopes'],
        `${NEW_PASSWORD}\n`,
      );
      expect(rotated.code, rotated.stderr).toBe(0);
      expect(rotated.stdout).toContain('key epoch 1');
      expect(rotated.stdout).toContain('already copied stays readable');

      const reopened = await runWithInput(['sql', container, 'SELECT count(*) FROM entries'], `${NEW_PASSWORD}\n`);
      expect(reopened.code, reopened.stderr).toBe(0);
      expect(reopened.stdout.trim()).toBe('20');

      const finalDump = await runWithInput(['dump', container], `${NEW_PASSWORD}\n`);
      expect(finalDump.stdout).toContain('key epoch 1');
    },
    600_000,
  );

  it('refuses a second instance while the container is open', async () => {
    const { acquireContainerLock } = await import('./lock.js');
    const held = acquireContainerLock(container);
    expect(held).not.toBeNull();
    try {
      const blocked = await runWithInput(['unlock', container], `${NEW_PASSWORD}\n`);
      expect(blocked.code).toBe(2);
      expect(blocked.stderr).toContain('already open in another instance');
    } finally {
      held?.release();
    }
  }, 120_000);

  it('warns when a container is given an extension that claims a format', async () => {
    const disguised = join(workspace, 'holiday.jpg');
    const created = await run(['create', disguised, '--quanta', '1']);

    expect(created.code, created.stderr).toBe(0);
    expect(created.stderr).toContain('claims to be a .jpg');
    expect(created.stderr).toContain('Use no extension at all');
    expect(created.stdout).toContain('every byte is random');
    expect(statSync(disguised).size).toBeGreaterThan(0);
  });

  it('says nothing about a name that claims nothing', async () => {
    const plain = await run(['create', join(workspace, 'scratch'), '--quanta', '1']);
    expect(plain.code, plain.stderr).toBe(0);
    expect(plain.stderr).not.toContain('claims to be');

    const dotfile = await run(['create', join(workspace, '.backup'), '--quanta', '1']);
    expect(dotfile.code, dotfile.stderr).toBe(0);
    expect(dotfile.stderr).not.toContain('claims to be');
  });

  it('reports a geometry for a file that is not a container at all', async () => {
    const jpeg = join(workspace, 'holiday.jpg');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(jpeg, Buffer.from('ffd8ffe000104a464946', 'hex'));

    const described = await run(['geometry', jpeg]);
    expect(described.code, described.stderr).toBe(0);
    expect(described.stdout).toContain('usable     no');
    expect(described.stdout).toContain('says nothing about whether');
  });

  it('leaves no plaintext the harness itself put there', async () => {
    const bytes = readFileSync(container);
    expect(bytes.includes('entries')).toBe(false);
    expect(bytes.includes('row 19')).toBe(false);
    expect(bytes.includes('SQLite format 3')).toBe(false);
  });

  it('prints usage rather than a stack trace for an unknown command', async () => {
    const confused = await run(['frobnicate', container]);
    expect(confused.code).toBe(1);
    expect(confused.stdout).toContain('wrenmi-container');
    expect(confused.stderr).toContain('unknown command');
  });
});
