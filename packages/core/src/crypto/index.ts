export {
  ascii,
  bytesEqual,
  concatBytes,
  fromUtf8,
  readU32le,
  u16be,
  u32le,
  utf8,
} from './bytes.js';
export { checkedRandomBytes, type RandomBytesFn } from './random.js';
export {
  ALGO_XCHACHA20_POLY1305,
  ENVELOPE_MAGIC,
  HEADER_BYTES,
  ID_BYTES,
  MAX_PAYLOAD_BYTES,
  NONCE_BYTES,
  PADDING_BUCKETS,
  TAG_BYTES,
  bucketFor,
  envelopeKeyEpoch,
  openRecord,
  padPlaintext,
  recordAad,
  sealRecord,
  unpadPlaintext,
  type RecordContext,
} from './envelope.js';

export {
  ARGON2ID_PARAMS,
  KEY_BYTES,
  deriveKpw,
  type Argon2idFn,
  type Argon2idParams,
} from './argon2.js';

export {
  BLOB_ID_BYTES,
  BLOB_MAGIC,
  CHUNK_BYTES,
  BLOB_CHUNK_BYTES,
  resealChunks,
  blobId,
  chunkAad,
  chunkCount,
  openBlob,
  openChunk,
  sealBlob,
  sealChunk,
  splitChunks,
  type SealedChunk,
} from './blob.js';

export {
  TAG_HMAC_BYTES,
  TAG_LABEL,
  deriveTagKey,
  normaliseTag,
  tagHmac,
} from './tag.js';

export { FIELD_LABEL, deriveFieldKey, fieldHmac, fieldLookupTerms } from './field.js';

export {
  HKDF_LABELS,
  REGION_KEY_BYTES,
  deriveAuthWrapKey,
  deriveFromMasterKey,
  deriveKek,
  deriveRegionKeys,
  hkdfSha512,
  type MasterKeyPurpose,
} from './hkdf.js';

export {
  WRAP_ARRAY_BYTES,
  WRAP_ENTRY_BYTES,
  WRAP_CIPHERTEXT_BYTES,
  WRAP_NONCE_BYTES,
  openAuthWrap,
  randomAuthWrap,
  randomWrapArray,
  rewrapAuthWrap,
  sealAuthWrap,
  trialOpenAllWraps,
  type WrapMatch,
} from './authwrap.js';

export {
  MK_NONCE_BYTES,
  WRAPPED_MK_BYTES,
  generateSlotKeys,
  rotateMasterKey,
  unwrapMasterKey,
  wrapMasterKey,
  type SlotKeys,
} from './masterkey.js';

export {
  RECOVERY_KEY_BYTES,
  RECOVERY_WORD_COUNT,
  generateRecoveryKey,
  isValidRecoveryPhrase,
  recoveryKeyFromWords,
  recoveryKeyToWords,
} from './recovery.js';

export {
  DEVICE_LABELS,
  DEVICE_SEED_BYTES,
  PUBLIC_KEY_BYTES,
  SIGNATURE_BYTES,
  deriveDeviceKeys,
  deviceSharedSecret,
  generateDeviceSeed,
  signWithDevice,
  verifyDeviceSignature,
  type DeviceKeys,
  type Keypair,
} from './device.js';

export {
  ARGON2ID_VECTORS,
  assertArgon2idConformance,
  checkArgon2idConformance,
  type Argon2idVector,
  type ConformanceFailure,
} from './conformance.js';

export { IMPORT_ID_LABEL, importDocId } from './import-id.js';

export {
  KEY_RECORD_BYTES,
  KEY_RP_SEED_BYTES,
  MAX_CREDENTIAL_ID_BYTES,
  deriveKeyRecordKey,
  keyRecordRpId,
  openKeyRecord,
  sealKeyRecord,
  type KeyRecord,
} from './key-record.js';
