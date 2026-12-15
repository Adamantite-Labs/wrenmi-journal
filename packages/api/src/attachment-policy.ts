import { recogniseFormat, type ScrubResult } from '@wrenmi/core';
import type { AttachmentMetadataPolicy } from '@wrenmi/db';

import { isOfficeDocument, scrubAttachment } from './office-scrub.js';

export type AppliedMetadataPolicy = 'keep' | 'remove';

export function resolveMetadataPolicy(
  setting: AttachmentMetadataPolicy,
  override: AppliedMetadataPolicy | undefined,
): AppliedMetadataPolicy {
  if (override !== undefined) return override;
  return setting === 'remove' ? 'remove' : 'keep';
}

export function applyMetadataPolicy(
  policy: AppliedMetadataPolicy,
  bytes: Uint8Array,
): ScrubResult {
  if (policy === 'remove') return scrubAttachment(bytes);
  const format = recogniseFormat(bytes);
  return { bytes, recognised: format !== 'unrecognised' || isOfficeDocument(bytes), format, removedBytes: 0 };
}
