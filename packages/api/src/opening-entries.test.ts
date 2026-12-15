import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { markdown } from '@wrenmi/core';

import { openingBody, openingSources } from './opening-entries.js';
import { OPENING_PICTURE_BASE64 } from './opening-picture.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const ids = { password: 'a'.repeat(32), around: 'b'.repeat(32), picture: 'c'.repeat(32) };

describe('the opening entries', () => {
  it('are Markdown the editor reads in full', () => {
    for (const source of Object.values(openingSources(ids))) {
      expect(markdown.markdownToState(source).report.kept).toEqual({});
      expect(() => openingBody(source)).not.toThrow();
    }
  });

  it('link the welcome entry to the other two and show the picture', () => {
    const doc = JSON.stringify(markdown.parseMarkdown(openingSources(ids).welcome).doc);
    expect(doc).toContain(`"docId":"${ids.password}"`);
    expect(doc).toContain(`"docId":"${ids.around}"`);
    expect(doc).toContain(`"blobId":"${ids.picture}"`);
  });

  it('carry the application icon unchanged', () => {
    const icon = readFileSync(join(root, 'packages', 'ui', 'public', 'wrenmi-icon.png'));
    expect(Buffer.from(OPENING_PICTURE_BASE64, 'base64').equals(icon)).toBe(true);
  });

  it('refuse Markdown that would be kept as written', () => {
    expect(() => openingBody('<div>raw</div>')).toThrow();
  });
});
