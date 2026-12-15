import { describe, expect, it } from 'vitest';

import { documentMediaTypeOf, isPdf } from './document.js';

const text = (s: string): Uint8Array => new TextEncoder().encode(s);

describe('a PDF, by its bytes', () => {
  it('is one when it starts as one, or within its first kilobyte', () => {
    expect(isPdf(text('%PDF-1.7\n'))).toBe(true);
    expect(isPdf(text(`${' '.repeat(500)}%PDF-1.4`))).toBe(true);
    expect(isPdf(text(`${' '.repeat(2000)}%PDF-1.4`))).toBe(false);
    expect(isPdf(text('%PDF'))).toBe(false);
    expect(isPdf(new Uint8Array())).toBe(false);
  });

  it('is stored as a PDF only when it is one, whatever it claimed', () => {
    expect(documentMediaTypeOf(text('%PDF-1.7'), 'application/octet-stream')).toBe('application/pdf');
    expect(documentMediaTypeOf(text('<script>alert(1)</script>'), 'application/pdf')).toBe('application/octet-stream');
    expect(documentMediaTypeOf(text('a,b\n1,2'), 'text/csv')).toBe('text/csv');
  });
});
