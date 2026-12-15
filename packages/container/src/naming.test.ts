import { describe, expect, it } from 'vitest';

import {
  CLAIMED_FORMAT_EXTENSIONS,
  SUGGESTED_CONTAINER_NAMES,
  adviseContainerName,
} from './naming.js';

describe('adviseContainerName', () => {
  it('passes a name that claims nothing', () => {
    for (const name of ['backup', 'scratch', 'disk2', 'notes']) {
      expect(adviseContainerName(name).verdict).toBe('ok');
    }
  });

  it('flags a name asserting a format the bytes cannot deliver', () => {
    const advice = adviseContainerName('holiday.jpg');
    expect(advice.verdict).toBe('claims-a-format');
    expect(advice.extension).toBe('jpg');
    expect(advice.message).toContain('.jpg');
  });

  it('flags the demo filename from the phase that introduced this rule', () => {
    expect(adviseContainerName('/home/someone/Pictures/holiday.jpg').verdict).toBe(
      'claims-a-format',
    );
  });

  it('is case-insensitive about the extension', () => {
    expect(adviseContainerName('SCAN.PDF').verdict).toBe('claims-a-format');
    expect(adviseContainerName('scan.PdF').extension).toBe('pdf');
  });

  it('examines only the final path component', () => {
    expect(adviseContainerName('/var/photos.jpg/backup').verdict).toBe('ok');
    expect(adviseContainerName('C:\\photos.jpg\\backup').verdict).toBe('ok');
  });

  it('treats a dotfile as a name, not as an extension', () => {
    expect(adviseContainerName('.notes').verdict).toBe('ok');
    expect(adviseContainerName('/home/someone/.scratch').verdict).toBe('ok');
  });

  it('treats a trailing dot as having no extension', () => {
    expect(adviseContainerName('backup.').verdict).toBe('ok');
  });

  it('gives a quieter word about an extension that claims nothing', () => {
    const advice = adviseContainerName('backup.dat');
    expect(advice.verdict).toBe('has-an-extension');
    expect(advice.extension).toBe('dat');
    expect(advice.message).toContain('.dat');
  });

  it('never says the container is refused, because it is not', () => {
    for (const name of ['holiday.jpg', 'backup.dat']) {
      expect(adviseContainerName(name).message).not.toMatch(/refus|not allowed|cannot use|invalid/i);
    }
  });

  it('suggests only names that pass its own rule', () => {
    for (const name of SUGGESTED_CONTAINER_NAMES) {
      expect(adviseContainerName(name).verdict).toBe('ok');
    }
    expect(SUGGESTED_CONTAINER_NAMES.length).toBeGreaterThan(0);
  });

  it('suggests nothing that invites a question', () => {
    for (const name of SUGGESTED_CONTAINER_NAMES) {
      expect(name).not.toMatch(/journal|vault|diary|secret|private|wrenmi|crypt/i);
    }
  });

  it('lists extensions in lower case, since lookups are lower-cased', () => {
    for (const extension of CLAIMED_FORMAT_EXTENSIONS) {
      expect(extension).toBe(extension.toLowerCase());
    }
  });
});
