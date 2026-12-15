export { FORMAT_VERSION } from '@wrenmi/core';
export {
  argon2BuildVariant,
  loadArgon2Addon,
  loadArgon2id,
} from './argon2.js';
export * from './geometry.js';
export {
  createContainer,
  createContainerFile,
  type CreateContainerOptions,
  type CreateContainerFileOptions,
  type CreatedContainer,
  type CreatedContainerFile,
} from './create.js';
export {
  growContainer,
  movesFor,
  sizeAfterGrowth,
  sweepResizeLeftovers,
  InsufficientSpaceError,
  FileTooLargeError,
  type GrowOptions,
  type Move,
  type GrowResult,
} from './grow.js';
export { destroyVault, eraseVault, type DestroyVaultOptions, type EraseVaultOptions } from './destroy.js';
export {
  copyOffset,
  judgeCopies,
  readSlotMetadata,
  repairSlotMetadata,
  type CopyState,
  type MetadataCopy,
  type RepairResult,
  type SlotMetadata,
} from './metadata.js';
export {
  diffImages,
  outside,
  regionsOf,
  snapshotContainer,
  summarise,
  type ChangedRange,
  type ContainerDiff,
  type ContainerImage,
  type Region,
  type RegionKind,
} from './forensics.js';
export {
  readAt,
  readContainerSnapshot,
  writeAt,
  type ContainerSnapshot,
} from './file.js';
export {
  changePassword,
  type ChangePasswordOptions,
  type ChangePasswordResult,
} from './password.js';
export { createVault, type CreateVaultOptions, type CreatedVault } from './vault.js';
export {
  disableCoreDumps,
  assertCoreDumpsDisabled,
  type CoreDumpStatus,
} from './core-dumps.js';
export { markClipboardConcealed, type ClipboardMark } from './clipboard.js';
export { openCreatedVault } from './session.js';
export {
  openVault,
  withVault,
  type OpenVault,
  type OpenVaultOptions,
  type VaultResult,
  type VaultSession,
} from './session.js';
export {
  NO_MASTER_KEY_RECORDS,
  RotationHeadroomError,
  resumeRotation,
  rotateMasterKey,
  settlePendingRotation,
  sizesOf,
  type ReencryptFn,
  type ResumeResult,
  type RotateOptions,
  type RotateResult,
} from './rotate.js';
export {
  ContainerBusyError,
  ContainerLock,
  acquireContainerLock,
  containerPath,
  withContainerLock,
} from './lock.js';
export * from './slot-header.js';
export {
  KEY_CANDIDATES,
  readerFor,
  unlockContainer,
  type KeyAnswer,
  type KeyCandidate,
  type ContainerReader,
  type UnlockFactors,
  type UnlockRequest,
  type UnlockedSlot,
} from './unlock.js';
export {
  MountedSlot,
  mountSlot,
  withMountedSlot,
  type MountOptions,
  type MountStatus,
  type SlotSizes,
} from './vfs.js';
export {
  DEFAULT_PRESET_ID,
  EMPTY_VAULT_BYTES,
  PHOTO_DOWNSCALED_BYTES,
  PHOTO_ORIGINAL_BYTES,
  SIZE_JITTER,
  SIZE_PRESETS,
  CUSTOM_SIZES,
  TEXT_ENTRY_BYTES,
  assignSlots,
  capacityFor,
  planContainerSize,
  regionForContainerSize,
  sizePreset,
  type Capacity,
  type PlannedSize,
  type SizePreset,
} from './creation-plan.js';
export {
  USAGE_WARNING_FRACTION,
  attachmentCapacityFrom,
  attachmentCapacityOf,
  CompactionHeadroomError,
  compactVault,
  databaseBytes,
  freelistBytes,
  liveDatabaseBytes,
  rotationHeadroomOf,
  usageOf,
  usageOfSlot,
  type AttachmentCapacity,
  type CompactionResult,
  type RotationHeadroom,
  type VaultUsage,
} from './usage.js';
export {
  CONTAINER_SIZE_CLASSES,
  GROWTH_SIZES,
  nextSizeClass,
  planResize,
  sizeOptionsFor,
  type ResizePlan,
  type SizeOption,
} from './resize.js';
export {
  CLAIMED_FORMAT_EXTENSIONS,
  SUGGESTED_CONTAINER_NAMES,
  adviseContainerName,
  type ContainerNameAdvice,
  type ContainerNameVerdict,
} from './naming.js';
export { verifySlot, type SlotProblem, type SlotReport, type VerifySlotOptions } from './verify.js';
export { FAT32_FILE_LIMIT_BYTES, ReplaceInUseError, fileLimitFor } from './filesystem.js';

export {
  FIDO2_MAX_CANDIDATES,
  Fido2Error,
  HMAC_SALT_BYTES,
  fido2AddonPath,
  answeringInTime,
  fido2Over,
  loadFido2,
  loadFido2Addon,
  type Fido2Addon,
  type Fido2,
  type Fido2Status,
  type Fido2Candidate,
  type Fido2Device,
  type Fido2Info,
} from './fido2.js';

export {
  KEY_ACCESS_FAILED,
  KEY_ACCESS_OPERATIONS,
  KEY_ACCESS_REFUSED,
  keyAccessAddon,
  keyAccessPipe,
  parseKeyAccessArgs,
  serveKeyAccess,
  type KeyAccessLaunch,
  type KeyAccessOptions,
} from './key-access.js';

export { KEY_NOW_ASKS_PIN, doorKeyAnswer, keyAnswerFor, type KeyAnswerOptions } from './key-answer.js';

export {
  KeyLimitError,
  addKey,
  keepKeys,
  keepRecoveryKey,
  keyWrapsOf,
  moveKeyToPassword,
  setKeyTouchOnly,
  recoveryWrapOf,
  registeredKeys,
  removeKey,
  removeRecoveryKey,
  replacePasswordWithRecovery,
  setRecoveryKey,
  type JournalAccess,
  type KeyWrap,
  type RegisteredKey,
} from './keys.js';
export { StaleAddonError } from './addon-version.js';
