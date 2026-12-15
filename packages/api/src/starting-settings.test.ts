import { describe, expect, it } from 'vitest';
import { ROOM_SAVING_DEFAULTS, savesRoomByDefault } from '@wrenmi/api-contract';
import { CUSTOM_SIZES, GROWTH_SIZES, SIZE_JITTER, regionForContainerSize, sizePreset } from '@wrenmi/container';
import { DEFAULT_IMAGE_OPTIMISATION } from '@wrenmi/db';

import { savesRoomAt, startingSettingsFor } from './starting-settings.js';

const smallest = (nominal: number): number => regionForContainerSize(Math.round(nominal * (1 - SIZE_JITTER)));
const largest = (nominal: number): number => regionForContainerSize(Math.round(nominal * (1 + SIZE_JITTER)));

describe('what a journal starts with, from the size its container has now', () => {
  it('saves room at every length a size of 600 MB or less is given, and at none a larger size is', () => {
    const sizes = new Set<number>([
      ...GROWTH_SIZES,
      ...CUSTOM_SIZES,
      ...(['text-only', 'everyday', 'archive'] as const).map((id) => sizePreset(id)!.containerBytes),
    ]);
    expect([...sizes].some((nominal) => savesRoomByDefault(nominal))).toBe(true);
    expect([...sizes].some((nominal) => !savesRoomByDefault(nominal))).toBe(true);
    for (const nominal of sizes) {
      expect(savesRoomAt(smallest(nominal)), String(nominal)).toBe(savesRoomByDefault(nominal));
      expect(savesRoomAt(largest(nominal)), String(nominal)).toBe(savesRoomByDefault(nominal));
    }
  });

  it('removes metadata at every size, at Maximum saving where room is saved and at the original size elsewhere', () => {
    expect(startingSettingsFor(smallest(600 * 1024 * 1024))).toEqual(ROOM_SAVING_DEFAULTS);
    expect(startingSettingsFor(smallest(750 * 1024 * 1024))).toEqual({
      attachmentMetadataPolicy: 'remove',
      imageOptimisation: { ...DEFAULT_IMAGE_OPTIMISATION, policy: 'original' },
    });
  });
});
