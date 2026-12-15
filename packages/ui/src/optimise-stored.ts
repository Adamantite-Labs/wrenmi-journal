import type { AttachmentResponse, ReplaceAttachmentResponse } from '@wrenmi/api-contract';
import { QUALITY_PRESETS } from '@wrenmi/api-contract';

import { call, type Transport } from './transport.js';
import { base64Of, bytesOf } from './base64.js';
import { optimiseImage, type NotOptimisedReason } from './optimise.js';
import { presetsMet, worthSaving } from './attachment-offers.js';

export type OptimiseStoredResult =
  | {
      readonly outcome: 'optimised';
      readonly was: string;
      readonly now: string;
      readonly beforeBytes: number;
      readonly afterBytes: number;
      readonly entriesChanged: number;
    }
  | { readonly outcome: 'not-optimised'; readonly why: NotOptimisedReason }
  | { readonly outcome: 'failed' };

export const PRESETS = ['high', 'balanced', 'maximum'] as const;
export type Preset = (typeof PRESETS)[number];

export interface Saving {
  readonly preset: Preset;
  readonly beforeBytes: number;
  readonly afterBytes: number;
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mediaType: string;
}

export type NoSaving = NotOptimisedReason | 'failed';

export async function measureSavings(
  transport: Transport,
  blobId: string,
): Promise<{
  readonly savings: Saving[];
  readonly noSaving: Preset[];
  readonly met: readonly Preset[];
  readonly why?: NoSaving;
}> {
  let held: AttachmentResponse;
  try {
    held = await call<AttachmentResponse>(transport, 'GET', `/attachments/${blobId}`);
  } catch {
    return { savings: [], noSaving: [], met: [], why: 'failed' };
  }

  const before = bytesOf(held.data);
  const savings: Saving[] = [];
  const noSaving: Preset[] = [];
  let why: NoSaving | undefined;
  const met = presetsMet(held.storedAs);

  for (const preset of PRESETS) {
    if (met.includes(preset)) {
      noSaving.push(preset);
      continue;
    }
    const encoded = await optimiseImage(new Blob([before], { type: held.mediaType }), {
      quality: QUALITY_PRESETS[preset].quality,
      maxEdge: QUALITY_PRESETS[preset].maxEdge,
    });
    if (encoded === 'unreadable-format') {
      why = encoded;
      break;
    }
    if (typeof encoded === 'string' || !worthSaving(before.byteLength, encoded.bytes.byteLength)) {
      noSaving.push(preset);
      continue;
    }
    savings.push({
      preset,
      beforeBytes: before.byteLength,
      afterBytes: encoded.bytes.byteLength,
      bytes: encoded.bytes,
      mediaType: encoded.mediaType,
    });
  }

  if (savings.length === 0 && why === undefined) why = 'not-smaller';
  return why === undefined ? { savings, noSaving, met } : { savings, noSaving, met, why };
}

export async function applySaving(
  transport: Transport,
  blobId: string,
  saving: Saving,
): Promise<OptimiseStoredResult> {
  try {
    const replaced = await call<ReplaceAttachmentResponse>(
      transport,
      'POST',
      '/attachments/replace',
      {
        blobId,
        data: base64Of(saving.bytes),
        mediaType: saving.mediaType,
        storedAs: saving.preset,
      },
    );
    return {
      outcome: 'optimised',
      was: replaced.was,
      now: replaced.now,
      beforeBytes: replaced.beforeBytes,
      afterBytes: replaced.afterBytes,
      entriesChanged: replaced.entriesChanged,
    };
  } catch {
    return { outcome: 'failed' };
  }
}

export async function optimiseStored(
  transport: Transport,
  blobId: string,
  preset: Preset,
): Promise<OptimiseStoredResult> {
  let held: AttachmentResponse;
  try {
    held = await call<AttachmentResponse>(transport, 'GET', `/attachments/${blobId}`);
  } catch {
    return { outcome: 'failed' };
  }

  if (presetsMet(held.storedAs).includes(preset)) return { outcome: 'not-optimised', why: 'not-smaller' };

  const before = bytesOf(held.data);
  const encoded = await optimiseImage(new Blob([before], { type: held.mediaType }), {
    quality: QUALITY_PRESETS[preset].quality,
    maxEdge: QUALITY_PRESETS[preset].maxEdge,
  });

  if (typeof encoded === 'string') return { outcome: 'not-optimised', why: encoded };

  if (!worthSaving(before.byteLength, encoded.bytes.byteLength)) {
    return { outcome: 'not-optimised', why: 'not-smaller' };
  }

  return applySaving(transport, blobId, {
    preset,
    beforeBytes: before.byteLength,
    afterBytes: encoded.bytes.byteLength,
    bytes: encoded.bytes,
    mediaType: encoded.mediaType,
  });
}
