import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

import { FORMAT_DOC_FIRST_LINE, FORMAT_DOC_MAX_LENGTH, isFormatDocument } from './format-doc.js';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, '..', '..', '..', 'packages', 'ui', 'src', 'recovery-card.ts'), 'utf8');

function theCard(): string {
  const version = /RECOVERY_FORMAT_VERSION = (\d+);/u.exec(source)?.[1];
  const body = /export const RECOVERY_CARD = `([\s\S]*?)`;/u.exec(source)?.[1];
  if (version === undefined || body === undefined) throw new Error('recovery-card.ts has changed shape');
  return body
    .replace('${String(RECOVERY_FORMAT_VERSION)}', version)
    .replace(/\\`/gu, '`')
    .replace(/\\\\/gu, '\\');
}

describe('the format documentation save channel', () => {
  it('accepts the card exactly as the interface ships it', () => {
    const card = theCard();
    expect(card.split('\n')[0]).toBe(FORMAT_DOC_FIRST_LINE);
    expect(isFormatDocument(card)).toBe(true);
    expect(card.length).toBeLessThan(FORMAT_DOC_MAX_LENGTH / 2);
  });

  it('refuses anything that is not a string', () => {
    for (const value of [undefined, null, 42, {}, ['x'], new Uint8Array(4)]) {
      expect(isFormatDocument(value)).toBe(false);
    }
  });

  it('refuses text that does not begin with the card', () => {
    expect(isFormatDocument('hello\n')).toBe(false);
    expect(isFormatDocument(`${FORMAT_DOC_FIRST_LINE} and more\n`)).toBe(false);
    expect(isFormatDocument(` ${FORMAT_DOC_FIRST_LINE}\n`)).toBe(false);
  });

  it('refuses anything longer than the card could be', () => {
    const long = `${FORMAT_DOC_FIRST_LINE}\n${'x'.repeat(FORMAT_DOC_MAX_LENGTH)}`;
    expect(isFormatDocument(long)).toBe(false);
  });

  it('refuses control characters, which a text document does not contain', () => {
    expect(isFormatDocument(`${FORMAT_DOC_FIRST_LINE}\nok\u0000`)).toBe(false);
    expect(isFormatDocument(`${FORMAT_DOC_FIRST_LINE}\n\u001b[31mred`)).toBe(false);
    expect(isFormatDocument(`${FORMAT_DOC_FIRST_LINE}\r\nwindows`)).toBe(false);
  });
});
