import { randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { markClipboardConcealed } from './clipboard.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));

describe.skipIf(!addonBuilt)('the concealed-type marker', () => {
  it('marks nothing when the clipboard does not hold the text it was asked about', () => {
    const unseen = `wrenmi-${randomBytes(16).toString('hex')}`;
    expect(markClipboardConcealed(unseen)).toBe(process.platform === 'darwin' ? 'changed' : 'unsupported');
  });

  it('refuses what is not text', () => {
    expect(() => (markClipboardConcealed as (v: unknown) => unknown)(42)).toThrow(TypeError);
  });
});
