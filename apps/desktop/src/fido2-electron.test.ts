import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const addon = join(root, 'packages', 'container', 'build', 'Release', 'wrenmi_fido2.node');
const electron = (() => {
  try {
    return createRequire(import.meta.url)('electron') as unknown as string;
  } catch {
    return '';
  }
})();

describe.skipIf(!existsSync(addon) || electron === '' || !existsSync(electron))('the key addon under Electron', () => {
  it('loads, lists keys, and leaves Electron its own crypto', () => {
    const script = `
      const a = require(${JSON.stringify(addon)});
      const c = require('node:crypto');
      a.list().then((devices) => {
        process.stdout.write(JSON.stringify({
          version: a.version(),
          listed: Array.isArray(devices),
          sha: c.createHash('sha256').update('abc').digest('hex'),
        }));
      }, (e) => { process.stderr.write(String(e)); process.exit(1); });`;
    const out = execFileSync(electron, ['-e', script], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
      encoding: 'utf8',
      timeout: 30_000,
    });
    const result = JSON.parse(out) as { version: string; listed: boolean; sha: string };
    expect(result.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(result.listed).toBe(true);
    expect(result.sha).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
