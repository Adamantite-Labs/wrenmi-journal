import { describe, expect, it } from 'vitest';

import { importDocId } from './import-id.js';

describe('importDocId', () => {
  const vault = new Uint8Array(16).fill(7);
  const other = new Uint8Array(16).fill(8);

  it('is the same on every run into one journal, so a re-run recognises what it brought', () => {
    expect(importDocId(vault, 'dayone:entry:ABC')).toEqual(importDocId(vault, 'dayone:entry:ABC'));
    expect(importDocId(vault, 'dayone:entry:ABC')).toHaveLength(16);
  });

  it('differs between records, and between journals', () => {
    expect(importDocId(vault, 'dayone:entry:ABC')).not.toEqual(importDocId(vault, 'dayone:entry:ABD'));
    expect(importDocId(vault, 'dayone:entry:ABC')).not.toEqual(importDocId(other, 'dayone:entry:ABC'));
  });

  it('is not the source id, nor anything spelled from it', () => {
    const uuid = '61283E6C68E25A4B80193BF6B63995C3';
    const id = Buffer.from(importDocId(vault, `dayone:entry:${uuid}`)).toString('hex');
    expect(id).not.toBe(uuid.toLowerCase());
    expect(id).not.toContain(uuid.toLowerCase().slice(0, 8));
  });

  it('refuses a key that is not a vault id', () => {
    expect(() => importDocId(new Uint8Array(15), 'x')).toThrow();
  });
});
