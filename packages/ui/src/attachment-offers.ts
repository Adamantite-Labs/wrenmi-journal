import type { MetadataState, StoredAs } from '@wrenmi/api-contract';

import { fileKindOf } from './file-kinds.js';

type Preset = 'high' | 'balanced' | 'maximum';

const ORDER: readonly Preset[] = ['high', 'balanced', 'maximum'];

export function presetsMet(storedAs: StoredAs): readonly Preset[] {
  const at = ORDER.indexOf(storedAs as Preset);
  return at === -1 ? [] : ORDER.slice(0, at + 1);
}

export const SAVING_FLOOR = { fraction: 0.05, bytes: 4 * 1024 } as const;

export function worthSaving(before: number, after: number): boolean {
  const saved = before - after;
  return saved >= SAVING_FLOOR.bytes && saved >= before * SAVING_FLOOR.fraction;
}

const REWRITABLE = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'audio/mpeg',
  'audio/mp4',
  'audio/wav',
  'audio/flac',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text',
  'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation',
]);

export function isOfficeDocument(item: { readonly mediaType: string; readonly name?: string | null }): boolean {
  const kind = fileKindOf(item.mediaType, item.name).kind;
  return kind === 'document' || kind === 'spreadsheet' || kind === 'presentation';
}

export const OFFICE_SCRUB_LIMIT = 'Comments and tracked changes stay in the document';

export type MetadataOffer =
  | 'offer'
  | 'none-left'
  | 'unreadable'
  | 'absent';

export function metadataOffer(item: { readonly metadata: MetadataState; readonly mediaType: string }): MetadataOffer {
  switch (item.metadata) {
    case 'present':
      return 'offer';
    case 'clean':
      return 'none-left';
    case 'unreadable':
      return 'unreadable';
    case 'unsupported':
      return 'absent';
    case 'unknown':
      return REWRITABLE.has(item.mediaType) ? 'offer' : 'absent';
  }
}

export function metadataOfferSaid(offer: MetadataOffer): string | undefined {
  if (offer === 'none-left') return 'Nothing left to remove';
  if (offer === 'unreadable') return 'This file could not be read';
  return undefined;
}

export const PRESET_SPENT = 'Already as small as this makes it';
