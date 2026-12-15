import { resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

import { resolveBundlePath } from './app-protocol.js';

const ROOT = resolve('/opt/wrenmi/bundle');

describe('resolveBundlePath', () => {
  it('serves index.html for the root', () => {
    expect(resolveBundlePath(ROOT, '/')).toBe(resolve(ROOT, 'index.html'));
    expect(resolveBundlePath(ROOT, '')).toBe(resolve(ROOT, 'index.html'));
  });

  it('resolves an ordinary asset', () => {
    expect(resolveBundlePath(ROOT, '/assets/index-abc.js')).toBe(
      resolve(ROOT, 'assets', 'index-abc.js'),
    );
  });

  it('refuses traversal, plain and encoded', () => {
    for (const path of [
      '/../secrets',
      '/../../etc/passwd',
      '/assets/../../etc/passwd',
      '/%2e%2e/secrets',
      '/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
      '/..%2f..%2fetc%2fpasswd',
    ]) {
      expect(resolveBundlePath(ROOT, path), path).toBeNull();
    }
  });

  it('refuses a sibling directory whose name merely starts with the root', () => {
    const sneaky = `${ROOT}-backup/secrets`;
    expect(resolveBundlePath(ROOT, `/../${sneaky.split(sep).pop()!}`)).toBeNull();
    expect(resolveBundlePath(ROOT, '/../bundle-backup/secrets')).toBeNull();
  });

  it('refuses an absolute path', () => {
    expect(resolveBundlePath(ROOT, '//etc/passwd')).toBe(resolve(ROOT, 'etc', 'passwd'));
    expect(resolveBundlePath(ROOT, '/etc/passwd')).toBe(resolve(ROOT, 'etc', 'passwd'));
  });

  it('refuses a NUL, which truncates a name in some syscalls', () => {
    expect(resolveBundlePath(ROOT, '/index.html\0.png')).toBeNull();
  });

  it('refuses a malformed escape rather than guessing', () => {
    expect(resolveBundlePath(ROOT, '/%')).toBeNull();
    expect(resolveBundlePath(ROOT, '/%zz')).toBeNull();
  });

  it('stays inside the root for everything it does return', () => {
    const base = resolve(ROOT);
    for (const path of ['/', '/index.html', '/assets/a.js', '/deep/nested/thing.css', '//x']) {
      const got = resolveBundlePath(ROOT, path);
      if (got === null) continue;
      expect(got === base || got.startsWith(base + sep), `${path} -> ${got}`).toBe(true);
    }
  });
});
