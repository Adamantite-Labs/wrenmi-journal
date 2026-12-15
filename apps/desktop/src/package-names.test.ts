import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

import { afterAll, describe, expect, it } from 'vitest';

import { root } from './e2e/harness.js';

type Names = { productName: string; windowsProgram: string; macApp: string; macBinary: string; linuxBinary: string };
const { packageNames } = (await import(pathToFileURL(join(root, 'scripts', 'package-names.mjs')).href)) as {
  packageNames: (config?: string) => Names;
};

const scratch = join(root, 'apps', 'desktop', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const dir = mkdtempSync(join(scratch, 'names-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function namesOf(yaml: string): Names {
  const file = join(dir, `${String(Math.random()).slice(2)}.yml`);
  writeFileSync(file, yaml);
  return packageNames(file);
}

describe('the package names, from electron-builder.yml', () => {
  it('reads the repository’s own file as it stands', () => {
    const text = readFileSync(join(root, 'electron-builder.yml'), 'utf8');
    const product = /^productName:[ \t]*(.+)$/m.exec(text)![1]!.trim();
    const names = packageNames();
    expect(names.productName).toBe(product);
    expect(names.windowsProgram).toBe(`${product}.exe`);
    expect(names.macApp).toBe(`${product}.app`);
    expect(names.macBinary).toBe(product);
    expect(names.linuxBinary).toBe(/^linux:[\s\S]*?^ {2}executableName:[ \t]*(\S+)/m.exec(text)![1]);
  });

  it('takes a name with a space, quoted or not, and drops a comment after it', () => {
    for (const line of ['productName: Wrenmi Journal', "productName: 'Wrenmi Journal'", 'productName: "Wrenmi Journal"', 'productName: Wrenmi Journal  # a comment', "productName: 'Wrenmi Journal' # a comment"]) {
      const names = namesOf(`appId: x\n${line}\nlinux:\n  executableName: wrenmi-journal\n`);
      expect(names.productName).toBe('Wrenmi Journal');
      expect(names.windowsProgram).toBe('Wrenmi Journal.exe');
      expect(names.macApp).toBe('Wrenmi Journal.app');
      expect(names.linuxBinary).toBe('wrenmi-journal');
    }
  });

  it('reads the Linux binary from the linux section, not another section’s key of the same name', () => {
    const names = namesOf('productName: P\nwin:\n  executableName: not-this\nlinux:\n  target:\n    - AppImage\n  executableName: this-one\nappImage:\n  license: null\n');
    expect(names.linuxBinary).toBe('this-one');
  });

  it('refuses a file with no product name, rather than inventing one', () => {
    expect(() => namesOf('appId: x\nlinux:\n  executableName: e\n')).toThrow(/no productName/);
  });
});
