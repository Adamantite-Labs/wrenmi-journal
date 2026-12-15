import { createHmac, randomBytes as nodeRandomBytes, randomFillSync } from 'node:crypto';
import { stat } from 'node:fs/promises';

import {
  HybridLogicalClock,
  bytesEqual,
  deriveKpw,
  generateRecoveryKey,
  keyRecordRpId,
  recoveryKeyToWords,
  deriveFromMasterKey,
  type Argon2idFn,
  type RandomBytesFn,
} from '@wrenmi/core';
import {
  ContainerBusyError,
  CompactionHeadroomError,
  acquireContainerLock,
  sweepResizeLeftovers,
  attachmentCapacityOf,
  compactVault,
  RotationHeadroomError,
  TEXT_ENTRY_BYTES,
  capacityFor,
  changePassword as resealSlotPassword,
  growContainer,
  destroyVault,
  eraseVault,
  nextSizeClass,
  sizeOptionsFor,
  openVault,
  planResize,
  readContainerSnapshot,
  unlockContainer,
  regionForContainerSize,
  rotateMasterKey,
  rotationHeadroomOf,
  usageOfSlot,
  verifySlot,
  KeyLimitError,
  FILE_SALT_BYTES,
  KEY_RECORD_BLOCKS,
  SLOT_COUNT,
  addKey as addSlotKey,
  keyWrapsOf,
  registeredKeys,
  removeKey as removeSlotKey,
  setKeyTouchOnly as setSlotKeyTouchOnly,
  doorKeyAnswer,
  recoveryWrapOf,
  removeRecoveryKey,
  replacePasswordWithRecovery,
  setRecoveryKey,
  readSlotMetadata,
  type JournalAccess,
  type KeyAnswer,
  type KeyCandidate,
  type Fido2Candidate,
  type KeyWrap,
  type ContainerLock,
  type OpenVault,
  type AttachmentCapacity,
  type CompactionResult,
  type VaultUsage,
} from '@wrenmi/container';
import {
  BlobRepository,
  EntryRepository,
  NotebookRepository,
  FieldRepository,
  PinRepository,
  IconRepository,
  SpellingRepository,
  KeyNameRepository,
  ensureVaultId,
  migrate,
  readAttachmentMetadataPolicy,
  readAutoLock,
  readImageOptimisation,
  readWebPictures,
  readSecurityGuidance,
  readShortcuts,
  readView,
  readVaultId,
  readWriting,
  readTrashSettings,
  readDocumentExport,
  readBackupSettings,
  writeBackupSettings,
  oldestEntryAt,
  reencryptUnderNewMasterKey,
  verifyRecords,
  writeAttachmentMetadataPolicy,
  writeAutoLock,
  writeImageOptimisation,
  writeWebPictures,
  writeSecurityGuidance,
  writeShortcuts,
  writeView,
  writeWriting,
  writeTrashSettings,
  writeDocumentExport,
  type AttachmentMetadataPolicy,
  type AutoLock,
  type ImageOptimisation,
  type WebPictures,
  type RekeyReport,
  type SecurityGuidance,
  type SqlDriver,
  type TrashSettings,
  type DocumentExportSettings,
  type BackupSettings,
  type View,
  type Writing,
  readOnlyDriver,
  NewerJournalError,
} from '@wrenmi/db';

import { DAY_MS, emptyTrash, type EmptiedTrash } from './empty-trash.js';
import { pictureSettingsFollowSize, savesRoomAt, startingSettingsFor, type StartingSettings } from './starting-settings.js';
import { ImportRunLog } from './import-runs.js';

import {
  APP_NAME,
  resolveShortcuts,
  shortcutProblem,
  type Shortcuts,
  type UpdateShortcuts,
  type VerifyResponse,
} from '@wrenmi/api-contract';

import { ApiFailure } from './router.js';
import {
  enrolPresentKey,
  prepareKey,
  prepareKeyForSalt,
  type PreparedKey,
  keyFailure,
  presentKeyAnswer,
  secretFromAnyKey,
  type KeyService,
  type PresentKey,
} from './security-keys.js';
import { loadDeviceIdentity, type DeviceIdentity } from './device-identity.js';
import { diagnostics } from './diagnostics.js';
import type { ImportSource } from './import-source.js';
import { attachmentMetadataStateOf } from './office-scrub.js';

const randomBytes: RandomBytesFn = (n) => randomFillSync(new Uint8Array(n));

export interface ImportVaultCapacity {
  readonly usedBytes: number;
  readonly regionBytes: number;
  readonly maxAttachmentBytes: number;
  readonly boundBy: 'wal' | 'database';
}

export type RotateOutcome =
  | { readonly rotated: false }
  | {
      readonly rotated: true;
      readonly keyEpoch: number;
      readonly resealed?: RekeyReport;
    };

export interface VaultUsageReport {
  readonly usage: VaultUsage;
  readonly attachments: AttachmentCapacity;
  readonly headroomTextEntries: number;
  readonly current: {
    readonly containerBytes: number;
    readonly perVaultBytes: number;
    readonly textEntries: number;
    readonly photographsDownscaled: number;
    readonly savesRoom: boolean;
    readonly picturesFollowSize: boolean;
  };
  readonly nextSize: {
    readonly nominalBytes: number;
    readonly perVaultBytes: number;
    readonly textEntries: number;
  };
  readonly sizeOptions: readonly {
    readonly nominalBytes: number;
    readonly perVaultBytes: number;
    readonly textEntries: number;
    readonly photographsOriginal: number;
    readonly photographsDownscaled: number;
  }[];
}

export interface ResizeOutcome {
  readonly perVaultBytes: number;
  readonly textEntries: number;
  readonly containerBytes: number;
  readonly addedBytes: number;
  readonly keptPrevious: boolean;
}

interface ActiveSession {
  readonly handle: string;
  readonly path: string;
  readonly vault: OpenVault;
  readonly lock: ContainerLock;
  readonly repo: EntryRepository;
  readonly blobs: BlobRepository;
  readonly notebooks: NotebookRepository;
  readonly fields: FieldRepository;
  readonly pins: PinRepository;
  readonly icons: IconRepository;
  readonly spelling: SpellingRepository;
  readonly keyNames: KeyNameRepository;
  readonly importRuns: ImportRunLog;
  readonly readOnly: boolean;
  readonly writableFrom: string | undefined;
  readonly db: SqlDriver;
  importReview: { readonly id: string; readonly source: ImportSource } | undefined;
  readonly changesAtOpen: number;
  trashSwept: boolean;
  keys: readonly KeyWrap[];
  keyCredentials: readonly Fido2Candidate[];
  hasRecovery: boolean;
  recovery: Uint8Array | undefined;
}

export const CONFIRMATION_MS = 60_000;
export const NEW_KEY_CONFIRMATION_MS = 5 * 60_000;

export class VaultSessionManager {
  #active: ActiveSession | undefined;

  readonly device: DeviceIdentity;
  readonly appVersion: string | undefined;

  constructor(
    readonly argon2id: Argon2idFn,
    options: {
      readonly deviceIdPath?: string;
      readonly appVersion?: string;
      readonly keys?: KeyService;
    } = {},
  ) {
    this.device = loadDeviceIdentity(options.deviceIdPath);
    this.appVersion = options.appVersion;
    this.keys = options.keys;
  }

  readonly keys: KeyService | undefined;

  #waitingForTouch = false;
  #touchStep: 1 | 2 | undefined;

  get waitingForTouch(): boolean {
    return this.keyStatus.waitingForTouch;
  }

  get keyStatus(): { readonly waitingForTouch: boolean; readonly keyPin?: 'unasked' | 'accepted' | 'refused'; readonly touch?: 1 | 2 } {
    const live = this.keys?.fido2.status();
    const touch = this.#touchStep === undefined ? {} : { touch: this.#touchStep };
    return live === undefined ? { waitingForTouch: this.#waitingForTouch, ...touch } : { waitingForTouch: live.waitingForTouch, keyPin: live.pin, ...touch };
  }

  get isUnlocked(): boolean {
    return this.#active !== undefined;
  }

  get isReadOnly(): boolean {
    return this.#active?.readOnly === true;
  }

  get writableFrom(): string | undefined {
    return this.#active?.readOnly === true ? this.#active.writableFrom : undefined;
  }

  #refuseIfReadOnly(): void {
    if (this.#active?.readOnly === true) throw new ApiFailure(409, 'READ_ONLY', 'this journal is open read-only');
  }

  // Every failure must look the same.
  async unlock(
    path: string,
    password: Uint8Array,
    keyPin?: string,
    recoveryKey?: Uint8Array,
    useKey = false,
  ): Promise<string> {
    if (this.#active !== undefined) await this.lock();
    diagnostics.clear();

    let present: PresentKey | null = null;
    if (useKey && recoveryKey === undefined) {
      present = (await this.keys?.present()) ?? null;
      if (this.keys === undefined || present === null) throw new ApiFailure(409, 'NO_KEY', 'no security key is plugged in');
      if (present.pinSet && !present.canSkipPin && keyPin === undefined) {
        throw new ApiFailure(400, 'KEY_PIN_REQUIRED', 'the key has a PIN');
      }
    }

    let lock: ContainerLock;
    try {
      const acquired = acquireContainerLock(path);
      if (acquired === null) throw new ContainerBusyError(path);
      lock = acquired;

      await sweepResizeLeftovers(path);
    } catch (error) {
      if (error instanceof ContainerBusyError) {
        throw new ApiFailure(409, 'CONTAINER_IN_USE', 'the container is open in another instance');
      }
      throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    }

    let vault: OpenVault | null;
    try {
      const keyAnswer =
        present === null || this.keys === undefined
          ? undefined
          : doorKeyAnswer({
              fido2: this.keys.fido2,
              path: present.path,
              pin: present.pinSet ? (keyPin ?? null) : null,
              touching: (waiting) => {
                this.#waitingForTouch = waiting;
              },
              throwawayRpId: () => keyRecordRpId(randomBytes(16)),
            });
      vault = await openVault({
        path,
        password,
        argon2id: this.argon2id,
        randomBytes,
        ...(recoveryKey === undefined ? {} : { factors: { recoveryKey } }),
        ...(keyAnswer === undefined ? {} : { keyAnswer }),
      });
    } catch (error) {
      lock.release();
      this.#waitingForTouch = false;
      const failure = keyFailure(error);
      if (failure !== null) throw new ApiFailure(failure.status, failure.code, 'the security key did not open it');
      throw error;
    }
    if (vault === null) {
      lock.release();
      throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    }

    try {
      const raw = vault.db as unknown as SqlDriver;
      let readOnly = false;
      let writableFrom: string | undefined;
      try {
        migrate(raw, this.appVersion);
      } catch (error) {
        if (!(error instanceof NewerJournalError) || !error.readable) throw error;
        readOnly = true;
        writableFrom = error.writableFrom;
      }
      const db = readOnly ? readOnlyDriver(raw) : raw;
      const vaultId = readOnly ? readVaultId(db) : ensureVaultId(db, randomBytes);
      if (vaultId === null) throw new Error('vault id is missing or malformed; refusing to open the vault');
      const repo = new EntryRepository({
        db,
        masterKey: vault.session.header.masterKey,
        vaultId,
        clock: new HybridLogicalClock(this.device.bytes, () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      });

      if (!readOnly) {
        repo.reindexIfEmpty();
        repo.reindexFieldsIfEmpty();
      }

      const blobs = new BlobRepository({
        db,
        blobKey: deriveFromMasterKey(vault.session.header.masterKey, 'blob'),
        vaultId,
        randomBytes,
        nowMs: () => Date.now(),
        measureMetadata: attachmentMetadataStateOf,
      });

      const notebooks = new NotebookRepository({
        db,
        masterKey: vault.session.header.masterKey,
        vaultId,
        clock: new HybridLogicalClock(this.device.bytes, () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
        entries: repo,
      });

      const fields = new FieldRepository({
        db,
        masterKey: vault.session.header.masterKey,
        vaultId,
        clock: new HybridLogicalClock(this.device.bytes, () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
        entries: repo,
      });

      const pins = new PinRepository({
        db,
        masterKey: vault.session.header.masterKey,
        vaultId,
        clock: new HybridLogicalClock(this.device.bytes, () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      });
      const icons = new IconRepository({
        db,
        masterKey: vault.session.header.masterKey,
        vaultId,
        clock: new HybridLogicalClock(this.device.bytes, () => Date.now()),
        randomBytes,
        nowMs: () => Date.now(),
      });

      const spelling = new SpellingRepository({ db, masterKey: vault.session.header.masterKey, vaultId, randomBytes });
      const keyNames = new KeyNameRepository({ db, masterKey: vault.session.header.masterKey, vaultId, randomBytes });

      const handle = nodeRandomBytes(32).toString('hex');
      const importRuns = new ImportRunLog({ randomBytes, nowMs: () => Date.now() });
      this.#active = {
        handle, path, vault, lock, repo, blobs, notebooks, fields, pins, icons, spelling, keyNames, importRuns, db, readOnly, writableFrom,
        importReview: undefined,
        changesAtOpen: changesOf(db),
        trashSwept: false,
        keys: keyWrapsOf(vault.session.header),
        keyCredentials: keyWrapsOf(vault.session.header).flatMap((k) => {
          const record = vault.session.ownKeyRecords?.[k.block];
          return record === undefined ? [] : [{ rpId: keyRecordRpId(record.rpSeed), credentialId: record.credentialId }];
        }),
        hasRecovery: recoveryWrapOf(vault.session.header) !== null,
        recovery: recoveryKey === undefined ? undefined : new Uint8Array(recoveryKey),
      };

      return handle;
    } catch (error) {
      await vault.close();
      lock.release();
      if (error instanceof NewerJournalError) {
        throw new ApiFailure(409, 'NEWER_JOURNAL', `this journal was changed by a newer version of ${APP_NAME}`);
      }
      throw error;
    }
  }

  async usage(handle: string | undefined): Promise<VaultUsageReport> {
    const active = this.#requireSession(handle);
    const usage = usageOfSlot(active.vault.geometry, active.vault.db);
    const attachments = attachmentCapacityOf(active.vault.geometry, active.vault.db);

    const { size } = await stat(active.path);
    const nominalBytes = nextSizeClass(size);
    const next = capacityFor(regionForContainerSize(nominalBytes));
    const now = capacityFor(active.vault.geometry.regionBytes);

    return {
      usage,
      attachments,
      headroomTextEntries: Math.floor(usage.headroomBytes / TEXT_ENTRY_BYTES),
      current: {
        containerBytes: size,
        perVaultBytes: now.perVaultBytes,
        textEntries: now.textEntries,
        photographsDownscaled: now.photographsDownscaled,
        savesRoom: savesRoomAt(active.vault.geometry.regionBytes),
        picturesFollowSize: pictureSettingsFollowSize(active.db),
      },
      nextSize: {
        nominalBytes,
        perVaultBytes: next.perVaultBytes,
        textEntries: next.textEntries,
      },
      sizeOptions: sizeOptionsFor(size),
    };
  }

  importCapacity(handle: string | undefined): ImportVaultCapacity {
    const active = this.#requireSession(handle);
    const usage = usageOfSlot(active.vault.geometry, active.vault.db);
    const attachments = attachmentCapacityOf(active.vault.geometry, active.vault.db);
    return {
      usedBytes: usage.usedBytes,
      regionBytes: usage.regionBytes,
      maxAttachmentBytes: attachments.maxBytes,
      boundBy: attachments.boundBy,
    };
  }

  // The order matters: unmount first.
  async resize(handle: string | undefined, targetBytes?: number): Promise<ResizeOutcome> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    const { keepPreviousContainer } = readSecurityGuidance(active.db);
    this.#active = undefined;
    try {
      await active.vault.close();
      const { size } = await stat(active.path);
      const plan = planResize(randomBytes, size, targetBytes);
      const { addedBytes, previousPath } = await growContainer(active.path, {
        regionBytes: plan.regionBytes,
        randomBytes,
        keepPrevious: keepPreviousContainer,
        release: () => active.lock.release(),
      });
      return {
        perVaultBytes: plan.capacity.perVaultBytes,
        textEntries: plan.capacity.textEntries,
        containerBytes: plan.containerBytes,
        addedBytes,
        keptPrevious: previousPath !== undefined,
      };
    } finally {
      active.lock.release();
    }
  }

  async verifyPassword(
    handle: string | undefined,
    password: Uint8Array,
    keyPin?: string,
    hold = false,
    holdMs = CONFIRMATION_MS,
  ): Promise<boolean> {
    const active = this.#requireSession(handle);
    const at = this.#heldFor(active, password) ? this.#confirmation!.at : Date.now();
    const reopened = await this.#reopen(active, password, keyPin, undefined, hold);
    if (reopened === null) return false;
    if (hold) {
      this.#confirmation = {
        handle: active.handle,
        tag: this.#tagOf(password),
        at,
        holdMs,
        access: { ...reopened.access, kPw: new Uint8Array(reopened.access.kPw), headerKey: new Uint8Array(reopened.access.headerKey) },
      };
    }
    reopened.access.kPw.fill(0);
    return true;
  }

  #heldFor(active: ActiveSession, password: Uint8Array): boolean {
    const held = this.#confirmation;
    return held !== undefined && held.handle === active.handle && Date.now() - held.at < held.holdMs && bytesEqual(held.tag, this.#tagOf(password));
  }

  #confirmation:
    | { readonly handle: string; readonly tag: Uint8Array; readonly at: number; readonly holdMs: number; readonly access: JournalAccess }
    | undefined;
  readonly #confirmKey = new Uint8Array(nodeRandomBytes(32));

  #tagOf(password: Uint8Array): Uint8Array {
    return new Uint8Array(createHmac('sha256', this.#confirmKey).update(password).digest());
  }

  #dropConfirmation(): void {
    this.#confirmation?.access.kPw.fill(0);
    this.#confirmation = undefined;
    this.#dropHeldSecrets();
  }

  #heldSecrets:
    | { readonly handle: string; tag: Uint8Array; readonly at: number; readonly bySecretOf: Map<string, Uint8Array>; afterChange?: true }
    | undefined;

  #dropHeldSecrets(): void {
    for (const secret of this.#heldSecrets?.bySecretOf.values() ?? []) secret.fill(0);
    this.#heldSecrets = undefined;
  }

  #holdSecret(handle: string, password: Uint8Array, candidate: KeyCandidate, salt: Uint8Array, secret: Uint8Array): void {
    const tag = this.#tagOf(password);
    if (this.#heldSecrets?.handle !== handle || !bytesEqual(this.#heldSecrets.tag, tag)) {
      this.#dropHeldSecrets();
      this.#heldSecrets = { handle, tag, at: Date.now(), bySecretOf: new Map() };
    }
    this.#heldSecrets.bySecretOf.set(secretRef(candidate, salt), new Uint8Array(secret));
  }

  #heldAnswerFor(active: ActiveSession, password: Uint8Array, forChange = false): KeyAnswer | undefined {
    const held = this.#heldSecrets;
    if (held === undefined || held.handle !== active.handle || Date.now() - held.at >= 60_000) return undefined;
    if (!bytesEqual(held.tag, this.#tagOf(password)) || (forChange && held.afterChange === true)) return undefined;
    return async (candidates, salt) => {
      for (const [index, candidate] of candidates.entries()) {
        const secret = held.bySecretOf.get(secretRef(candidate, salt));
        if (secret !== undefined) return { index, secret: new Uint8Array(secret) };
      }
      return null;
    };
  }

  async #keyAnswerFor(active: ActiveSession, password: Uint8Array, keyPin: string | undefined, forChange = false): Promise<KeyAnswer | undefined> {
    if (active.keys.length === 0) return undefined;
    const held = this.#heldAnswerFor(active, password, forChange);
    let asked: KeyAnswer | undefined;
    const ask = async (): Promise<KeyAnswer | undefined> => {
      asked ??= await presentKeyAnswer(this.keys, keyPin, { insistOnPin: true, touching: (waiting) => (this.#waitingForTouch = waiting) });
      return asked;
    };
    if (held === undefined) return ask();
    return async (candidates, salt) => (await held(candidates, salt)) ?? (await (await ask())?.(candidates, salt)) ?? null;
  }

  async #reopen(
    active: ActiveSession,
    password: Uint8Array,
    keyPin: string | undefined,
    keyElsewhere?: string,
    holdSecret = false,
  ): Promise<{ readonly access: JournalAccess; readonly keyAnswer: KeyAnswer | undefined; readonly sharedWithKey: boolean } | null> {
    const held = this.#confirmation;
    const usable = this.#heldFor(active, password);
    this.#confirmation = undefined;
    if (held !== undefined && usable) {
      const sharedWithKey = keyElsewhere === undefined ? false : await this.#sharedWithKeyElsewhere(active, password, keyElsewhere);
      return { access: held.access, keyAnswer: undefined, sharedWithKey };
    }
    held?.access.kPw.fill(0);
    return this.#reopenFresh(active, password, keyPin, keyElsewhere, holdSecret);
  }

  async #sharedWithKeyElsewhere(active: ActiveSession, password: Uint8Array, device: string): Promise<boolean> {
    const fido2 = this.keys?.fido2;
    if (fido2 === undefined) return false;
    const snapshot = await readContainerSnapshot(active.path);
    const slot = active.vault.session.slot;
    let shared = false;
    await unlockContainer({
      read: snapshot.read,
      fileSize: snapshot.fileSize,
      password,
      argon2id: this.argon2id,
      keyAnswer: async (candidates) => {
        const others = candidates.filter((_, index) => Math.floor(index / KEY_RECORD_BLOCKS) % SLOT_COUNT !== slot);
        shared = (await fido2.checkEach(device, others.map(({ rpId, credentialId }) => ({ rpId, credentialId })))) >= 0;
        return null;
      },
    });
    return shared;
  }

  async #reopenFresh(
    active: ActiveSession,
    password: Uint8Array,
    keyPin: string | undefined,
    keyElsewhere?: string,
    holdSecret = false,
  ): Promise<{ readonly access: JournalAccess; readonly keyAnswer: KeyAnswer | undefined; readonly sharedWithKey: boolean } | null> {
    const snapshot = await readContainerSnapshot(active.path);
    const slot = active.vault.session.slot;
    const anyKey =
      active.keys.length === 0
        ? undefined
        : await presentKeyAnswer(this.keys, keyPin, {
            insistOnPin: true,
            touching: (waiting) => {
              this.#waitingForTouch = waiting;
            },
          });
    const slotOf = (index: number): number => Math.floor(index / KEY_RECORD_BLOCKS) % SLOT_COUNT;
    let sharedWithKey = false;
    const fido2 = this.keys?.fido2;
    const keyAnswer: KeyAnswer | undefined =
      anyKey === undefined && (keyElsewhere === undefined || fido2 === undefined)
        ? undefined
        : async (candidates, salt) => {
            if (keyElsewhere !== undefined && fido2 !== undefined) {
              const others = candidates.filter((_, index) => slotOf(index) !== slot);
              sharedWithKey = (await fido2.checkEach(keyElsewhere, others.map(({ rpId, credentialId }) => ({ rpId, credentialId })))) >= 0;
            }
            if (anyKey === undefined) return null;
            const mine = candidates.map((candidate, index) => ({ candidate, index })).filter(({ index }) => slotOf(index) === slot);
            const answered = await anyKey(
              mine.map(({ candidate }) => candidate),
              salt,
            );
            if (answered === null) return null;
            if (holdSecret) this.#holdSecret(active.handle, password, mine[answered.index]!.candidate, salt, answered.secret);
            return { index: mine[answered.index]!.index, secret: answered.secret };
          };
    let opened;
    try {
      opened = await unlockContainer({
        read: snapshot.read,
        fileSize: snapshot.fileSize,
        password,
        argon2id: this.argon2id,
        ...(keyAnswer === undefined ? {} : { keyAnswer }),
      });
    } catch (error) {
      const failure = keyFailure(error);
      if (failure !== null) throw new ApiFailure(failure.status, failure.code, 'the security key did not answer');
      throw error;
    }
    if (opened === null || opened.slot !== slot || !bytesEqual(opened.header.masterKey, active.vault.session.header.masterKey)) {
      return null;
    }
    const kPw = await deriveKpw(this.argon2id, password, snapshot.read(0, FILE_SALT_BYTES));
    return {
      access: {
        path: active.path,
        slot: opened.slot,
        headerKey: opened.headerKey,
        header: opened.header,
        kPw,
        opener: opened.factors,
        randomBytes,
      },
      keyAnswer: anyKey === undefined ? undefined : keyAnswer,
      sharedWithKey,
    };
  }

  #holding = false;

  #draft:
    | { readonly salt: Uint8Array; readonly keys: (PreparedKey | undefined)[]; readonly words: (Uint8Array | undefined)[] }
    | undefined;

  startCreationDraft(): void {
    this.discardCreationDraft();
    this.#draft = { salt: new Uint8Array(randomBytes(FILE_SALT_BYTES)), keys: [], words: [] };
  }

  discardCreationDraft(): void {
    const draft = this.#draft;
    this.#draft = undefined;
    if (draft === undefined) return;
    draft.salt.fill(0);
    for (const key of draft.keys) key?.secret.fill(0);
    for (const words of draft.words) words?.fill(0);
  }

  async prepareCreationKey(journal: number, keyPin?: string): Promise<void> {
    if (this.#active !== undefined) throw new ApiFailure(409, 'VAULT_UNLOCKED', 'lock the open vault before creating another');
    const draft = this.#draft;
    if (draft === undefined) throw new ApiFailure(409, 'INVALID_REQUEST', 'no container is being planned');
    const present = await this.keys?.present();
    if (this.keys === undefined || present === null || present === undefined) throw new ApiFailure(409, 'NO_KEY', 'no security key is plugged in');
    let key: PreparedKey;
    try {
      key = await keyFailuresAsApi(() =>
        prepareKeyForSalt(
          this.keys!.fido2,
          present,
          () => draft.salt,
          keyPin,
          randomBytes,
          (waiting) => {
            this.#waitingForTouch = waiting;
          },
          (step) => {
            this.#touchStep = step;
          },
        ),
      );
    } finally {
      this.#touchStep = undefined;
    }
    if (this.#draft !== draft) {
      key.secret.fill(0);
      return;
    }
    draft.keys[journal]?.secret.fill(0);
    draft.keys[journal] = key;
  }

  removeCreationKey(journal: number): void {
    const draft = this.#draft;
    if (draft === undefined) return;
    draft.keys[journal]?.secret.fill(0);
    draft.keys[journal] = undefined;
  }

  setCreationWords(journal: number, recoveryKey: Uint8Array): void {
    const draft = this.#draft;
    if (draft === undefined) throw new ApiFailure(409, 'INVALID_REQUEST', 'no container is being planned');
    draft.words[journal]?.fill(0);
    draft.words[journal] = recoveryKey;
  }

  removeCreationWords(journal: number): void {
    const draft = this.#draft;
    if (draft === undefined) return;
    draft.words[journal]?.fill(0);
    draft.words[journal] = undefined;
  }

  creationDraft():
    | { readonly salt: Uint8Array; readonly keys: readonly (PreparedKey | undefined)[]; readonly words: readonly (Uint8Array | undefined)[] }
    | undefined {
    return this.#draft;
  }

  get isHoldingForBackup(): boolean {
    return this.#holding;
  }

  holdForBackup(handle: string | undefined): void {
    const active = this.#requireSession(handle);
    if (this.#holding) throw new ApiFailure(409, 'BACKUP_RUNNING', 'a backup is already being made');
    if (!active.readOnly) {
      active.db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      active.db.exec('PRAGMA query_only = ON');
    }
    this.#holding = true;
  }

  releaseBackup(handle: string | undefined, copied: boolean, fingerprint?: string, nowMs: number = Date.now()): void {
    const active = this.#requireSession(handle);
    if (!this.#holding) return;
    this.#endHold(active);
    if (copied && !active.readOnly) writeBackupSettings(active.db, { lastAt: nowMs, fingerprint });
  }

  #endHold(active: ActiveSession): void {
    if (!active.readOnly) active.db.exec('PRAGMA query_only = OFF');
    this.#holding = false;
  }

  recoveryState(handle: string | undefined): { readonly opened: boolean; readonly exists: boolean } {
    const active = this.#requireSession(handle);
    return { opened: active.recovery !== undefined, exists: active.hasRecovery };
  }

  #recoveryDraft: { readonly path: string; readonly at: number; readonly key: Uint8Array } | undefined;

  #discardRecoveryDraft(): void {
    this.#recoveryDraft?.key.fill(0);
    this.#recoveryDraft = undefined;
  }

  draftRecoveryWords(handle: string | undefined): string {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    this.#discardRecoveryDraft();
    const key = generateRecoveryKey(randomBytes);
    this.#recoveryDraft = { path: active.path, at: Date.now(), key };
    return recoveryKeyToWords(key);
  }

  discardRecoveryDraft(handle: string | undefined): void {
    this.#requireSession(handle);
    this.#discardRecoveryDraft();
  }

  async makeRecoveryWords(handle: string | undefined, password: Uint8Array, keyPin?: string, fromDraft = false): Promise<string> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    const draft = this.#recoveryDraft;
    if (fromDraft && (draft === undefined || draft.path !== active.path || Date.now() - draft.at > 30 * 60_000)) {
      this.#discardRecoveryDraft();
      throw new ApiFailure(409, 'INVALID_REQUEST', 'no recovery words are waiting');
    }
    const reopened = await this.#reopen(active, password, keyPin);
    if (reopened === null) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    const recoveryKey = fromDraft ? draft!.key : generateRecoveryKey(randomBytes);
    try {
      await setRecoveryKey(reopened.access, recoveryKey);
      active.hasRecovery = true;
      return recoveryKeyToWords(recoveryKey);
    } finally {
      if (fromDraft) this.#discardRecoveryDraft();
      else recoveryKey.fill(0);
      reopened.access.kPw.fill(0);
    }
  }

  async removeRecoveryWords(handle: string | undefined, password: Uint8Array, keyPin?: string): Promise<void> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    const reopened = await this.#reopen(active, password, keyPin);
    if (reopened === null) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    try {
      await removeRecoveryKey(reopened.access);
      active.hasRecovery = false;
    } finally {
      reopened.access.kPw.fill(0);
    }
  }

  async recoverPassword(handle: string | undefined, newPassword: Uint8Array): Promise<void> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    const recoveryKey = active.recovery;
    if (recoveryKey === undefined) throw new ApiFailure(409, 'INVALID_REQUEST', 'this journal was not opened with its recovery words');
    const session = active.vault.session;
    await this.#refuseSharedPassword(active.path, newPassword, session.slot);
    const snapshot = await readContainerSnapshot(active.path);
    const geometry = snapshot.geometry.slots[session.slot]!;
    const header = (await readSlotMetadata(active.path, geometry, session.headerKey)).newest?.header ?? session.header;
    const newKpw = await deriveKpw(this.argon2id, newPassword, snapshot.read(0, FILE_SALT_BYTES));
    try {
      await replacePasswordWithRecovery({
        path: active.path,
        slot: session.slot,
        headerKey: session.headerKey,
        header,
        recoveryKey,
        newKpw,
        randomBytes,
      });
      active.keys = [];
      active.keyCredentials = [];
      recoveryKey.fill(0);
      active.recovery = undefined;
    } finally {
      newKpw.fill(0);
    }
  }

  listKeys(handle: string | undefined): readonly KeyWrap[] {
    return this.#requireSession(handle).keys;
  }

  keyNames(handle: string | undefined): Readonly<Record<string, string>> {
    return this.#requireSession(handle).keyNames.names();
  }

  nameKey(handle: string | undefined, wrap: number, name: string): void {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    const key = active.keys.find((k) => k.wrap === wrap);
    if (key === undefined) throw new ApiFailure(404, 'NOT_FOUND', 'no such key');
    active.keyNames.set(key.addedAt, name);
  }

  pruneKeyNames(handle: string | undefined): void {
    const active = this.#requireSession(handle);
    if (active.readOnly) return;
    active.keyNames.keepOnly(active.keys.map((k) => k.addedAt));
  }

  askWindowsAgain(): void {
    this.keys?.fido2.askWindowsAgain?.();
  }

  async severalKeys(): Promise<boolean> {
    return (await this.keys?.several()) ?? false;
  }

  async presentKeyAnywhere(): Promise<{ readonly product: string; readonly pinSet: boolean; readonly alwaysUv: boolean; readonly canSkipPin: boolean; readonly model: string } | null> {
    if (await this.severalKeys()) return null;
    const present = await this.keys?.present();
    return present === null || present === undefined
      ? null
      : { product: present.product, pinSet: present.pinSet, alwaysUv: present.alwaysUv, canSkipPin: present.canSkipPin, model: present.model };
  }

  async checkKey(keyPin?: string): Promise<void> {
    const present = await this.keys?.present();
    if (this.keys === undefined || present === null || present === undefined) {
      throw new ApiFailure(409, 'NO_KEY', 'no security key is plugged in');
    }
    if (present.pinSet && keyPin === undefined) throw new ApiFailure(400, 'KEY_PIN_REQUIRED', 'the key has a PIN');
    const fido2 = this.keys.fido2;
    this.#waitingForTouch = true;
    try {
      await keyFailuresAsApi(() =>
        fido2.makeCredential({ path: present.path, rpId: keyRecordRpId(randomBytes(16)), pin: present.pinSet ? (keyPin ?? null) : null }),
      );
    } finally {
      this.#waitingForTouch = false;
    }
  }

  async #refuseSharedPassword(path: string, password: Uint8Array, slot: number): Promise<void> {
    const snapshot = await readContainerSnapshot(path);
    const other = await unlockContainer({ read: snapshot.read, fileSize: snapshot.fileSize, password, argon2id: this.argon2id });
    if (other !== null && other.slot !== slot) {
      throw new ApiFailure(409, 'PASSWORD_IN_USE', 'that password already opens another journal');
    }
  }

  async presentKey(handle: string | undefined): Promise<{
    readonly product: string;
    readonly pinSet: boolean;
    readonly alwaysUv: boolean;
    readonly canSkipPin: boolean;
    readonly model: string;
    readonly alreadyAdded: boolean;
  } | null> {
    const active = this.#requireSession(handle);
    if (await this.severalKeys()) return null;
    const present = await this.keys?.present();
    if (present === null || present === undefined) return null;
    return {
      product: present.product,
      pinSet: present.pinSet,
      alwaysUv: present.alwaysUv,
      canSkipPin: present.canSkipPin,
      model: present.model,
      alreadyAdded: await this.#alreadyAdded(active, present.path),
    };
  }

  #prepared: { readonly path: string; readonly device: string; readonly at: number; readonly key: PreparedKey } | undefined;

  #discardPrepared(): void {
    this.#prepared?.key.secret.fill(0);
    this.#prepared = undefined;
  }

  async prepareKey(handle: string | undefined, keyPin?: string): Promise<void> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    if (active.keys.length >= 3) throw new ApiFailure(409, 'KEY_LIMIT', 'a journal holds at most three security keys');
    const present = await this.keys?.present();
    if (this.keys === undefined || present === null || present === undefined) {
      throw new ApiFailure(409, 'NO_KEY', 'no security key is plugged in');
    }
    this.#discardPrepared();
    let key;
    try {
      key = await keyFailuresAsApi(() =>
        prepareKey(
          this.keys!.fido2,
          present,
          active.path,
          keyPin,
          randomBytes,
          (waiting) => {
            this.#waitingForTouch = waiting;
          },
          (step) => {
            this.#touchStep = step;
          },
        ),
      );
    } finally {
      this.#touchStep = undefined;
    }
    this.#prepared = { path: active.path, device: present.path, at: Date.now(), key };
  }

  async addKey(handle: string | undefined, password: Uint8Array, keyPin?: string, thenAnother = false): Promise<readonly KeyWrap[]> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    if (active.keys.length > 0 && !this.#heldFor(active, password)) {
      throw new ApiFailure(409, 'CONFIRM_KEY_AGAIN', 'confirm with one of this journal’s keys first');
    }
    const fresh =
      active.keys.length === 0 &&
      this.#prepared !== undefined &&
      this.#prepared.path === active.path &&
      Date.now() - this.#prepared.at < 30 * 60_000
        ? this.#prepared
        : undefined;
    const prepared = fresh?.key;
    const present = (await this.keys?.present()) ?? null;
    if (this.keys === undefined || (prepared === undefined && present === null)) {
      throw new ApiFailure(409, 'NO_KEY', 'no security key is plugged in');
    }
    const reopened = await this.#reopen(active, password, keyPin, fresh?.device ?? present?.path);
    if (reopened === null) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    const { access } = reopened;
    if (reopened.sharedWithKey) {
      access.kPw.fill(0);
      throw new ApiFailure(409, 'PASSWORD_IN_USE', 'that password with this key already opens another journal');
    }
    const fido2 = this.keys.fido2;
    try {
      const known = await registeredKeys(access);
      if (known.length > 0 && present !== null) {
        const mine = await fido2.checkEach(
          present.path,
          known.map((k) => ({ rpId: keyRecordRpId(k.record.rpSeed), credentialId: k.record.credentialId })),
        );
        if (mine >= 0) throw new ApiFailure(409, 'KEY_ALREADY_ADDED', 'this key is already one of this journal’s');
      }
      const header =
        prepared !== undefined
          ? (await addSlotKey(access, prepared)).header
          : await enrolPresentKey(fido2, present!, access, keyPin, randomBytes);
      this.#discardPrepared();
      active.keys = keyWrapsOf(header);
      await this.#rememberCredentials(active, { ...access, header });
      if (thenAnother) {
        this.#confirmation = {
          handle: active.handle,
          tag: this.#tagOf(password),
          at: Date.now(),
          holdMs: NEW_KEY_CONFIRMATION_MS,
          access: { ...access, header, kPw: new Uint8Array(access.kPw), headerKey: new Uint8Array(access.headerKey) },
        };
      }
      return active.keys;
    } catch (error) {
      if (error instanceof KeyLimitError) throw new ApiFailure(409, 'KEY_LIMIT', error.message);
      const failure = keyFailure(error);
      if (failure !== null) throw new ApiFailure(failure.status, failure.code, 'the security key did not answer');
      throw error;
    } finally {
      access.kPw.fill(0);
    }
  }

  async removeKey(
    handle: string | undefined,
    password: Uint8Array,
    wrap: number,
    keyPin?: string,
  ): Promise<{ readonly keys: readonly KeyWrap[]; readonly passwordAdded: boolean }> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    if (!active.keys.some((k) => k.wrap === wrap)) throw new ApiFailure(404, 'NOT_FOUND', 'no such key');
    const reopened = await this.#reopen(active, password, keyPin);
    if (reopened === null) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    try {
      const { header, passwordAdded } = await removeSlotKey(reopened.access, wrap);
      active.keys = keyWrapsOf(header);
      await this.#rememberCredentials(active, { ...reopened.access, header });
      return { keys: active.keys, passwordAdded };
    } finally {
      reopened.access.kPw.fill(0);
    }
  }

  async setKeyTouchOnly(
    handle: string | undefined,
    password: Uint8Array,
    wrap: number,
    touchOnly: boolean,
    keyPin?: string,
  ): Promise<readonly KeyWrap[]> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    if (!active.keys.some((k) => k.wrap === wrap)) throw new ApiFailure(404, 'NOT_FOUND', 'no such key');
    if (this.keys === undefined) throw new ApiFailure(409, 'NO_KEY', 'no security key is plugged in');
    const fido2 = this.keys.fido2;
    const reopened = await this.#reopen(active, password, keyPin);
    if (reopened === null) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');
    const { access } = reopened;
    try {
      const key = (await registeredKeys(access)).find((k) => k.wrap === wrap)!;
      if (key.touchOnly === touchOnly) return active.keys;
      const candidate = { rpId: keyRecordRpId(key.record.rpSeed), credentialId: key.record.credentialId };
      let owner: PresentKey | undefined;
      for (const present of await this.keys.presentAll()) {
        if ((await fido2.checkEach(present.path, [candidate])) === 0) {
          owner = present;
          break;
        }
      }
      if (owner === undefined) throw new ApiFailure(409, 'KEY_NOT_PRESENT', 'that key is not plugged in');
      if (touchOnly && !owner.canSkipPin) throw new ApiFailure(409, 'KEY_ASKS_PIN_NOW', 'this key always asks for its PIN');
      if (!touchOnly && !owner.pinSet) throw new ApiFailure(409, 'KEY_FAILED', 'this key has no PIN');
      if (!touchOnly && keyPin === undefined) throw new ApiFailure(400, 'KEY_PIN_REQUIRED', 'the key has a PIN');
      const salt = (await readContainerSnapshot(active.path)).read(0, FILE_SALT_BYTES);
      const secret = await fido2.hmacSecret({ ...candidate, path: owner.path, salt, pin: touchOnly ? null : keyPin! });
      try {
        active.keys = keyWrapsOf(await setSlotKeyTouchOnly(access, key, touchOnly, secret));
      } finally {
        secret.fill(0);
      }
      return active.keys;
    } catch (error) {
      if (error instanceof ApiFailure) throw error;
      const failure = keyFailure(error);
      if (failure !== null) throw new ApiFailure(failure.status, failure.code, 'the security key did not answer');
      throw error;
    } finally {
      access.kPw.fill(0);
    }
  }

  async #rememberCredentials(active: ActiveSession, access: Pick<JournalAccess, 'path' | 'slot' | 'header' | 'kPw'>): Promise<void> {
    active.keyCredentials = (await registeredKeys(access)).map((k) => ({
      rpId: keyRecordRpId(k.record.rpSeed),
      credentialId: k.record.credentialId,
    }));
  }

  async #alreadyAdded(active: ActiveSession, path: string): Promise<boolean> {
    if (this.keys === undefined || active.keyCredentials.length === 0) return false;
    try {
      return (await this.keys.fido2.checkEach(path, active.keyCredentials)) >= 0;
    } catch {
      return false;
    }
  }

  #presentSecret(
    keyPin: string | undefined,
    record: { readonly rpSeed: Uint8Array; readonly credentialId: Uint8Array; readonly pinUsed: boolean },
    salt: Uint8Array,
  ): Promise<Uint8Array | null> {
    return secretFromAnyKey(
      this.keys,
      keyPin,
      { rpId: keyRecordRpId(record.rpSeed), credentialId: record.credentialId, pinUsed: record.pinUsed },
      salt,
    );
  }

  async destroy(
    handle: string | undefined,
    password: Uint8Array,
    newPassword?: Uint8Array,
    erase = false,
    keyPin?: string,
  ): Promise<{ readonly passwordChanged: boolean; readonly erased: boolean; readonly keysKept: number }> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);

    const reopened = await this.#reopen(active, password, keyPin);
    if (reopened === null) throw new ApiFailure(401, 'INVALID_CREDENTIALS', 'did not open');

    const salt = (await readContainerSnapshot(active.path)).read(0, FILE_SALT_BYTES);
    const kept: { record: Awaited<ReturnType<typeof registeredKeys>>[number]['record']; secret: Uint8Array; addedAt: number }[] = [];
    if (!erase) {
      for (const key of await registeredKeys(reopened.access)) {
        const secret = await this.#presentSecret(keyPin, key.record, salt);
        if (secret !== null) kept.push({ record: key.record, secret, addedAt: key.addedAt });
      }
    }
    reopened.access.kPw.fill(0);

    const slot = active.vault.session.slot;
    this.#active = undefined;
    try {
      await active.vault.close();
      if (erase) {
        await eraseVault({ path: active.path, slot, randomBytes });
        return { passwordChanged: false, erased: true, keysKept: 0 };
      }
      const created = await destroyVault({
        path: active.path,
        slot,
        password: newPassword ?? password,
        argon2id: this.argon2id,
        randomBytes,
      });
      if (kept.length > 0) {
        const kPw = await deriveKpw(this.argon2id, newPassword ?? password, salt);
        let header = created.header;
        for (const key of kept) {
          header = (
            await addSlotKey(
              { path: active.path, slot, headerKey: created.headerKey, header, kPw, opener: [kPw], randomBytes },
              key,
            )
          ).header;
          key.secret.fill(0);
        }
        kPw.fill(0);
      }
      return { passwordChanged: newPassword !== undefined, erased: false, keysKept: kept.length };
    } finally {
      active.lock.release();
    }
  }

  async changePassword(
    handle: string | undefined,
    currentPassword: Uint8Array,
    newPassword: Uint8Array,
    keyPin?: string,
  ): Promise<boolean> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    await this.#refuseSharedPassword(active.path, newPassword, active.vault.session.slot);
    const keyAnswer = await this.#keyAnswerFor(active, currentPassword, keyPin, true);
    const salt = (await readContainerSnapshot(active.path)).read(0, FILE_SALT_BYTES);
    const changed = await keyFailuresAsApi(() => resealSlotPassword({
      path: active.path,
      oldPassword: currentPassword,
      newPassword,
      argon2id: this.argon2id,
      randomBytes,
      ...(keyAnswer === undefined ? {} : { keyAnswer }),
      keySecret: async (key) => {
        const held = this.#heldAnswerFor(active, currentPassword, true);
        const candidate = { rpId: keyRecordRpId(key.record.rpSeed), credentialId: key.record.credentialId, pinUsed: key.record.pinUsed };
        return (await held?.([candidate], salt))?.secret ?? this.#presentSecret(keyPin, key.record, salt);
      },
      expectSlot: active.vault.session.slot,
    }));
    if (changed !== null && (changed.keysMoved.length > 0 || changed.keysRemoved.length > 0)) {
      active.keys = active.keys.filter((k) => !changed.keysRemoved.includes(k.wrap));
      active.keyCredentials = active.keys.length === 0 ? [] : active.keyCredentials;
    }
    if (changed === null) {
      this.#dropHeldSecrets();
      return false;
    }
    const held = this.#heldSecrets;
    if (held?.handle === active.handle && held.afterChange !== true && bytesEqual(held.tag, this.#tagOf(currentPassword))) {
      held.tag = this.#tagOf(newPassword);
      held.afterChange = true;
    } else {
      this.#dropHeldSecrets();
    }
    return true;
  }

  async rotate(handle: string | undefined, password: Uint8Array, keyPin?: string): Promise<RotateOutcome> {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);

    const headroom = rotationHeadroomOf(active.vault.geometry, active.vault.db);
    if (!headroom.canRotate) {
      throw new RotationHeadroomError(active.vault.session.slot, headroom);
    }

    this.#active = undefined;
    let report: RekeyReport | undefined;
    try {
      await active.vault.close();
      const keyAnswer = await this.#keyAnswerFor(active, password, keyPin);
      const rotated = await keyFailuresAsApi(() => rotateMasterKey({
        path: active.path,
        password,
        argon2id: this.argon2id,
        randomBytes,
        ...(keyAnswer === undefined ? {} : { keyAnswer }),
        reencrypt: (slot, keys) => {
          const db = slot as unknown as SqlDriver;
          report = reencryptUnderNewMasterKey({
            db,
            vaultId: ensureVaultId(db, randomBytes),
            oldMasterKey: keys.oldMasterKey,
            newMasterKey: keys.newMasterKey,
            keyEpoch: active.vault.session.header.keyEpoch + 1,
            randomBytes,
          });
        },
      }));
      if (rotated === null) return { rotated: false };
      return {
        rotated: true,
        keyEpoch: rotated.keyEpoch,
        ...(report === undefined ? {} : { resealed: report }),
      };
    } finally {
      this.#dropConfirmation();
      active.lock.release();
    }
  }

  async lock(): Promise<void> {
    diagnostics.clear();
    const active = this.#active;
    if (active !== undefined && this.#holding) this.#endHold(active);
    this.#active = undefined;
    this.#discardPrepared();
    this.#discardRecoveryDraft();
    this.#dropConfirmation();
    if (active === undefined) return;
    active.recovery?.fill(0);
    try {
      await active.vault.close();
    } finally {
      active.lock.release();
    }
  }

  require(handle: string | undefined): EntryRepository {
    return this.#requireSession(handle).repo;
  }

  requireBlobs(handle: string | undefined): BlobRepository {
    return this.#requireSession(handle).blobs;
  }

  holdImportReview(handle: string | undefined, source: ImportSource): string {
    const active = this.#requireSession(handle);
    const id = Buffer.from(nodeRandomBytes(16)).toString('hex');
    active.importReview = { id, source };
    return id;
  }

  importReview(handle: string | undefined, id: string): ImportSource | undefined {
    const held = this.#requireSession(handle).importReview;
    return held?.id === id ? held.source : undefined;
  }

  closeImportReview(handle: string | undefined, id: string): void {
    const active = this.#requireSession(handle);
    if (active.importReview?.id === id) active.importReview = undefined;
  }

  requireImportRuns(handle: string | undefined): ImportRunLog {
    return this.#requireSession(handle).importRuns;
  }

  requireFields(handle: string | undefined): FieldRepository {
    return this.#requireSession(handle).fields;
  }

  requirePins(handle: string | undefined): PinRepository {
    return this.#requireSession(handle).pins;
  }

  requireSpelling(handle: string | undefined): SpellingRepository {
    return this.#requireSession(handle).spelling;
  }

  requireIcons(handle: string | undefined): IconRepository {
    return this.#requireSession(handle).icons;
  }

  requireNotebooks(handle: string | undefined): NotebookRepository {
    return this.#requireSession(handle).notebooks;
  }

  #starting(active: ActiveSession): StartingSettings {
    return startingSettingsFor(active.vault.geometry.regionBytes);
  }

  attachmentMetadataPolicy(handle: string | undefined): AttachmentMetadataPolicy {
    const active = this.#requireSession(handle);
    return readAttachmentMetadataPolicy(active.db, this.#starting(active).attachmentMetadataPolicy);
  }

  async verify(handle: string | undefined): Promise<VerifyResponse> {
    const active = this.#requireSession(handle);
    const { session } = active.vault;
    const slot = await verifySlot({
      path: active.path,
      slot: active.vault.geometry,
      headerKey: session.headerKey,
      header: session.header,
      db: active.vault.db,
    });
    const vaultId = readVaultId(active.db);
    const records =
      vaultId === null
        ? {
            entries: 0,
            tags: 0,
            notebooks: 0,
            fields: 0,
            attachments: 0,
            chunks: 0,
            problems: [
              { kind: 'table' as const, id: 'meta', detail: "the journal's own id could not be read" },
            ],
          }
        : verifyRecords({ db: active.db, masterKey: session.header.masterKey, vaultId });
    const problems = [
      ...slot.problems.map((problem) => ({ kind: problem.kind, detail: problem.detail })),
      ...records.problems.map((problem) => ({
        kind: problem.kind,
        id: problem.id,
        ...(problem.entries === undefined ? {} : { entries: [...problem.entries] }),
        detail: problem.detail,
      })),
    ];
    return {
      healthy: problems.length === 0,
      checked: {
        pages: slot.pages,
        entries: records.entries,
        tags: records.tags,
        notebooks: records.notebooks,
        fields: records.fields,
        attachments: records.attachments,
        chunks: records.chunks,
      },
      problems,
    };
  }

  compact(handle: string | undefined): CompactionResult {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    try {
      return compactVault(active.vault.geometry, active.vault.db);
    } catch (error) {
      if (error instanceof CompactionHeadroomError) {
        throw new ApiFailure(409, 'COMPACT_NO_HEADROOM', error.message);
      }
      throw error;
    }
  }

  attachmentCapacity(handle: string | undefined): AttachmentCapacity {
    const active = this.#requireSession(handle);
    return attachmentCapacityOf(active.vault.geometry, active.vault.db);
  }

  imageOptimisation(handle: string | undefined): ImageOptimisation {
    const active = this.#requireSession(handle);
    return readImageOptimisation(active.db, this.#starting(active).imageOptimisation);
  }

  setImageOptimisation(
    handle: string | undefined,
    patch: Partial<Record<keyof ImageOptimisation, unknown>>,
  ): ImageOptimisation {
    const active = this.#requireSession(handle);
    return writeImageOptimisation(active.db, patch, this.#starting(active).imageOptimisation);
  }

  webPictures(handle: string | undefined): WebPictures {
    return readWebPictures(this.#requireSession(handle).db);
  }

  setWebPictures(
    handle: string | undefined,
    patch: Partial<Record<keyof WebPictures, unknown>>,
  ): WebPictures {
    const { db } = this.#requireSession(handle);
    writeWebPictures(db, patch);
    return readWebPictures(db);
  }

  securityGuidance(handle: string | undefined): SecurityGuidance {
    return readSecurityGuidance(this.#requireSession(handle).db);
  }

  autoLock(handle: string | undefined): AutoLock {
    return readAutoLock(this.#requireSession(handle).db);
  }

  setAutoLock(
    handle: string | undefined,
    patch: Partial<Record<keyof AutoLock, unknown>>,
  ): AutoLock {
    const { db } = this.#requireSession(handle);
    writeAutoLock(db, patch);
    return readAutoLock(db);
  }

  writing(handle: string | undefined): Writing {
    return readWriting(this.#requireSession(handle).db);
  }

  setWriting(handle: string | undefined, patch: Partial<Record<keyof Writing, unknown>>): Writing {
    const { db } = this.#requireSession(handle);
    writeWriting(db, patch);
    return readWriting(db);
  }

  trashSettings(handle: string | undefined): TrashSettings {
    return readTrashSettings(this.#requireSession(handle).db);
  }

  setTrashSettings(
    handle: string | undefined,
    patch: Partial<Record<keyof TrashSettings, unknown>>,
  ): TrashSettings {
    const { db } = this.#requireSession(handle);
    writeTrashSettings(db, patch);
    return readTrashSettings(db);
  }

  documentExport(handle: string | undefined): DocumentExportSettings {
    return readDocumentExport(this.#requireSession(handle).db);
  }

  setDocumentExport(handle: string | undefined, patch: Partial<Record<keyof DocumentExportSettings, unknown>>): DocumentExportSettings {
    return writeDocumentExport(this.#requireSession(handle).db, patch);
  }

  backupSettings(handle: string | undefined): BackupSettings & { readonly since: number | null } {
    const { db } = this.#requireSession(handle);
    const stored = readBackupSettings(db);
    return { ...stored, since: stored.lastAt ?? oldestEntryAt(db) };
  }

  setBackupSettings(
    handle: string | undefined,
    patch: Partial<Record<'reminderDays' | 'lastAt', unknown>>,
  ): BackupSettings & { readonly since: number | null } {
    writeBackupSettings(this.#requireSession(handle).db, patch);
    return this.backupSettings(handle);
  }

  emptyTrash(handle: string | undefined, options: { readonly limit?: number | undefined } = {}): EmptiedTrash {
    this.#refuseIfReadOnly();
    const active = this.#requireSession(handle);
    return emptyTrash({ entries: active.repo, notebooks: active.notebooks, blobs: active.blobs }, options);
  }

  afterRequest(nowMs: number = Date.now()): EmptiedTrash | null {
    const active = this.#active;
    if (active === undefined || active.trashSwept || active.readOnly || this.#holding) return null;
    if (changesOf(active.db) === active.changesAtOpen) return null;
    active.trashSwept = true;
    const { autoEmpty, days } = readTrashSettings(active.db);
    if (!autoEmpty) return null;
    return emptyTrash(
      { entries: active.repo, notebooks: active.notebooks, blobs: active.blobs },
      { before: nowMs - days * DAY_MS },
    );
  }

  view(handle: string | undefined): View {
    return readView(this.#requireSession(handle).db);
  }

  setView(handle: string | undefined, patch: Partial<Record<keyof View, unknown>>): View {
    const { db } = this.#requireSession(handle);
    writeView(db, patch);
    return readView(db);
  }

  shortcuts(handle: string | undefined): Shortcuts {
    return resolveShortcuts(readShortcuts(this.#requireSession(handle).db));
  }

  setShortcuts(handle: string | undefined, patch: UpdateShortcuts): Shortcuts {
    const { db } = this.#requireSession(handle);
    const stored: Record<string, string> = { ...readShortcuts(db) };
    for (const [action, key] of Object.entries(patch)) {
      if (key === null) delete stored[action];
      else if (key !== undefined) stored[action] = key;
    }
    const problem = shortcutProblem(resolveShortcuts(stored));
    if (problem !== null) {
      const said =
        problem.kind === 'taken'
          ? `${problem.action} would take the key ${problem.by} already uses`
          : problem.kind === 'reserved'
            ? `${problem.action} would take the key for ${problem.use}`
            : problem.kind === 'unbound'
              ? 'the list of shortcuts must keep a key'
              : `${problem.action} is not a key that can be bound`;
      throw new ApiFailure(400, 'INVALID_REQUEST', said);
    }
    writeShortcuts(db, patch);
    return this.shortcuts(handle);
  }

  setSecurityGuidance(
    handle: string | undefined,
    patch: Partial<Record<keyof SecurityGuidance, unknown>>,
  ): SecurityGuidance {
    const { db } = this.#requireSession(handle);
    writeSecurityGuidance(db, patch);
    return readSecurityGuidance(db);
  }

  setAttachmentMetadataPolicy(
    handle: string | undefined,
    policy: AttachmentMetadataPolicy,
  ): AttachmentMetadataPolicy {
    const active = this.#requireSession(handle);
    writeAttachmentMetadataPolicy(active.db, policy);
    return readAttachmentMetadataPolicy(active.db, this.#starting(active).attachmentMetadataPolicy);
  }

  #requireSession(handle: string | undefined): ActiveSession {
    const active = this.#active;
    if (active === undefined) throw new ApiFailure(401, 'VAULT_LOCKED', 'the vault is locked');
    if (handle !== active.handle) {
      throw new ApiFailure(401, 'VAULT_LOCKED', 'the vault is locked');
    }
    return active;
  }
}

function secretRef(candidate: KeyCandidate, salt: Uint8Array): string {
  return `${Buffer.from(candidate.credentialId).toString('hex')}:${candidate.pinUsed ? 1 : 0}:${Buffer.from(salt).toString('hex')}`;
}

function changesOf(db: SqlDriver): number {
  return Number(db.query('SELECT total_changes()')[0]?.[0] ?? 0);
}

async function keyFailuresAsApi<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    const failure = keyFailure(error);
    if (failure !== null) throw new ApiFailure(failure.status, failure.code, 'the security key did not answer');
    throw error;
  }
}
