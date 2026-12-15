import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';

import { StaleAddonError, assertAddonCurrent, nativeSourceHash } from './addon-version.js';

const here = dirname(fileURLToPath(import.meta.url));
const packageRoot = join(here, '..');
const release = join(packageRoot, 'build', 'Release');
const scratch = join(packageRoot, 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const workspace = mkdtempSync(join(scratch, 'addon-version-'));
afterAll(() => rmSync(workspace, { recursive: true, force: true }));

describe('the native add-on matches its source', () => {
  it('hashes the same as the script binding.gyp compiles in', () => {
    const script = execFileSync(process.execPath, [join(packageRoot, 'scripts', 'native-source-hash.mjs')], {
      encoding: 'utf8',
    });
    expect(nativeSourceHash(packageRoot)).toBe(script);
    expect(script).toMatch(/^[0-9a-f]{16}$/);
  });

  it('changes with the C source and ignores the fetched libraries', () => {
    const root = join(workspace, 'pkg');
    mkdirSync(join(root, 'native', 'sqlite'), { recursive: true });
    writeFileSync(join(root, 'native', 'a.c'), 'int a;\n');
    const before = nativeSourceHash(root);
    writeFileSync(join(root, 'native', 'sqlite', 'big.c'), 'int b;\n');
    expect(nativeSourceHash(root)).toBe(before);
    writeFileSync(join(root, 'native', 'a.c'), 'int a2;\n');
    expect(nativeSourceHash(root)).not.toBe(before);
  });

  it('has nothing to compare where the sources are absent, as in the package', () => {
    expect(nativeSourceHash(join(workspace, 'no-such-package'))).toBeUndefined();
  });

  it('refuses an add-on built from other source, saying how to fix it', () => {
    const fake = { sourceHash: '0000000000000000' };
    expect(() => assertAddonCurrent(fake, '/x/wrenmi_vfs.node')).toThrow(StaleAddonError);
    expect(() => assertAddonCurrent({}, '/x/wrenmi_vfs.node')).toThrow(/npm run build:addon/);
    expect(() => assertAddonCurrent({ sourceHash: nativeSourceHash(packageRoot) }, 'x')).not.toThrow();
  });

  const built = ['wrenmi_vfs', 'wrenmi_argon2', 'wrenmi_fido2', 'wrenmi_fido2_test'].filter((name) =>
    existsSync(join(release, `${name}.node`)),
  );
  it.skipIf(built.length === 0)('is carried by every built add-on', () => {
    const require = createRequire(import.meta.url);
    for (const name of built) {
      const addon = require(join(release, `${name}.node`)) as { sourceHash?: string };
      expect(addon.sourceHash, name).toBe(nativeSourceHash(packageRoot));
    }
  });
});
