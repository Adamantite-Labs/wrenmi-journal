import { ROOM_SAVING_DEFAULTS, ROOM_SAVING_UP_TO_BYTES } from '@wrenmi/api-contract';
import { SIZE_JITTER, regionForContainerSize } from '@wrenmi/container';
import {
  DEFAULT_ATTACHMENT_METADATA_POLICY,
  DEFAULT_IMAGE_OPTIMISATION,
  readAttachmentMetadataPolicy,
  readImageOptimisation,
  type AttachmentMetadataPolicy,
  type ImageOptimisation,
  type SqlDriver,
} from '@wrenmi/db';

export interface StartingSettings {
  readonly attachmentMetadataPolicy: AttachmentMetadataPolicy;
  readonly imageOptimisation: ImageOptimisation;
}

const ROOMY: StartingSettings = Object.freeze({
  attachmentMetadataPolicy: DEFAULT_ATTACHMENT_METADATA_POLICY,
  // Removing metadata no longer holds pictures at their own size, so this says it.
  imageOptimisation: Object.freeze({ ...DEFAULT_IMAGE_OPTIMISATION, policy: 'original' }),
});

// The largest region a container made at the room-saving size is given.
export const ROOM_SAVING_UP_TO_REGION_BYTES = regionForContainerSize(
  Math.round(ROOM_SAVING_UP_TO_BYTES * (1 + SIZE_JITTER)),
);

export function savesRoomAt(regionBytes: number): boolean {
  return regionBytes <= ROOM_SAVING_UP_TO_REGION_BYTES;
}

// What applies while the person has chosen nothing, from the size the container has now.
export function startingSettingsFor(regionBytes: number): StartingSettings {
  return savesRoomAt(regionBytes) ? ROOM_SAVING_DEFAULTS : ROOMY;
}

// True while a size that starts differently would change how pictures are added.
export function pictureSettingsFollowSize(db: SqlDriver): boolean {
  const at = (starting: StartingSettings): string =>
    JSON.stringify([
      readAttachmentMetadataPolicy(db, starting.attachmentMetadataPolicy),
      readImageOptimisation(db, starting.imageOptimisation),
    ]);
  return at(ROOM_SAVING_DEFAULTS) !== at(ROOMY);
}
