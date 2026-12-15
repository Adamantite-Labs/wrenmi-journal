import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { AttachmentMetadataPolicy } from '@wrenmi/api-contract';
import { ATTACHMENT_METADATA_POLICIES } from '@wrenmi/db';

import { applyMetadataPolicy, resolveMetadataPolicy } from './attachment-policy.js';

const here = dirname(fileURLToPath(import.meta.url));
const PHOTOGRAPH = new Uint8Array(
  readFileSync(join(here, '..', '..', '..', 'fixtures', 'attachments', 'yellow-coupe.png')),
);
const PDF = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<< /Author (A Person) >>\n');

describe('the policy an upload runs under', () => {
  it('is the vault setting when the upload names nothing', () => {
    expect(resolveMetadataPolicy('keep', undefined)).toBe('keep');
    expect(resolveMetadataPolicy('remove', undefined)).toBe('remove');
  });

  it('lets one file override the setting in both directions', () => {
    expect(resolveMetadataPolicy('remove', 'keep')).toBe('keep');
    expect(resolveMetadataPolicy('keep', 'remove')).toBe('remove');
  });

  it('treats an unresolved "ask" as keep rather than scrubbing on nobody\'s answer', () => {
    expect(resolveMetadataPolicy('ask', undefined)).toBe('keep');
    expect(resolveMetadataPolicy('ask', 'remove')).toBe('remove');
  });

  it('offers exactly the three states the contract does', () => {
    expect([...ATTACHMENT_METADATA_POLICIES]).toEqual([...AttachmentMetadataPolicy.options]);
  });
});

describe('what the upload reports', () => {
  it('scrubs and says how much went', () => {
    const result = applyMetadataPolicy('remove', PHOTOGRAPH);
    expect(result.recognised).toBe(true);
    expect(result.format).toBe('png');
    expect(result.removedBytes).toBeGreaterThan(23_000);
    expect(result.bytes.byteLength).toBeLessThan(PHOTOGRAPH.byteLength);
  });

  it('keeps the bytes untouched, and still says it understood the file', () => {
    const result = applyMetadataPolicy('keep', PHOTOGRAPH);
    expect(result.bytes).toBe(PHOTOGRAPH);
    expect(result.removedBytes).toBe(0);
    expect(result.recognised).toBe(true);
    expect(result.format).toBe('png');
  });

  it('reports a file it cannot parse as unrecognised under either policy', () => {
    for (const policy of ['keep', 'remove'] as const) {
      const result = applyMetadataPolicy(policy, PDF);
      expect(result.recognised).toBe(false);
      expect(result.format).toBe('unrecognised');
      expect(result.removedBytes).toBe(0);
      expect(result.bytes).toEqual(PDF);
    }
  });
});
