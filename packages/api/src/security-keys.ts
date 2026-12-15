import type { ErrorCode } from '@wrenmi/api-contract';

import { ApiFailure } from './router.js';
import {
  FILE_SALT_BYTES,
  Fido2Error,
  KEY_ACCESS_REFUSED,
  KEY_NOW_ASKS_PIN,
  addKey,
  keyAnswerFor,
  readContainerSnapshot,
  type Fido2,
  type JournalAccess,
  type KeyAnswer,
  type KeyCandidate,
  type SlotHeader,
} from '@wrenmi/container';
import { keyRecordRpId, type RandomBytesFn } from '@wrenmi/core';

export interface PresentKey {
  readonly path: string;
  readonly product: string;
  readonly pinSet: boolean;
  readonly alwaysUv: boolean;
  readonly canSkipPin: boolean;
  readonly model: string;
}

export interface KeyService {
  readonly fido2: Fido2;
  presentAll(): Promise<readonly PresentKey[]>;
  present(): Promise<PresentKey | null>;
  several(): Promise<boolean>;
}

function only(present: readonly PresentKey[]): PresentKey | null {
  if (present.length > 1) throw new ApiFailure(409, 'SEVERAL_KEYS', 'more than one security key is plugged in');
  return present[0] ?? null;
}

export function keyService(fido2: Fido2, devicePath?: string): KeyService {
  const describe = async (path: string, product: string): Promise<PresentKey | null> => {
    try {
      const info = await fido2.info(path);
      if (!info.extensions.includes('hmac-secret')) return null;
      return {
        path,
        product,
        pinSet: info.options['clientPin'] === true,
        alwaysUv: info.options['alwaysUv'] === true,
        canSkipPin:
          info.options['clientPin'] === true && info.options['alwaysUv'] !== true && info.options['makeCredUvNotRqd'] === true,
        model: Buffer.from(info.aaguid).toString('hex'),
      };
    } catch {
      return null;
    }
  };
  const presentAll = async (): Promise<readonly PresentKey[]> => {
    if (devicePath !== undefined) {
      const one = await describe(devicePath, 'Security key');
      return one === null ? [] : [one];
    }
    let listed;
    try {
      listed = await fido2.list();
    } catch (error) {
      if (error instanceof Fido2Error && error.code === KEY_ACCESS_REFUSED) {
        throw new ApiFailure(409, 'KEY_ACCESS_REFUSED', "Windows' permission to use a security key was not given");
      }
      return [];
    }
    const found = await Promise.all(
      listed.map((d) => describe(d.path, `${d.manufacturer} ${d.product}`.trim() || 'Security key')),
    );
    return found.filter((k): k is PresentKey => k !== null);
  };
  return {
    fido2,
    presentAll,
    present: async () => only(await presentAll()),
    several: async () => (await presentAll()).length > 1,
  };
}

export async function presentKeyAnswer(
  keys: KeyService | undefined,
  pin: string | undefined,
  options: {
    readonly insistOnPin?: boolean;
    readonly touching?: (waiting: boolean) => void;
  } = {},
): Promise<KeyAnswer | undefined> {
  const present = (await keys?.presentAll()) ?? [];
  if (keys === undefined || present.length === 0) return undefined;
  only(present);
  const pinFor = (): Promise<string | null> =>
    pin === undefined && options.insistOnPin === true
      ? Promise.reject(new PinNeeded())
      : Promise.resolve(pin ?? null);
  const answers = present.map((key) =>
    keyAnswerFor({
      fido2: keys.fido2,
      path: key.path,
      pin: pinFor,
      ...(options.touching === undefined ? {} : { touching: options.touching }),
    }),
  );
  return async (candidates, salt) => {
    for (const answer of answers) {
      const answered = await answer(candidates, salt);
      if (answered !== null) return answered;
    }
    return null;
  };
}

export async function secretFromAnyKey(
  keys: KeyService | undefined,
  pin: string | undefined,
  candidate: KeyCandidate,
  salt: Uint8Array,
): Promise<Uint8Array | null> {
  const plugged = (await keys?.presentAll()) ?? [];
  only(plugged);
  for (const present of plugged) {
    const answer = keyAnswerFor({ fido2: keys!.fido2, path: present.path, pin: () => Promise.resolve(pin ?? null) });
    const answered = await answer([candidate], salt);
    if (answered !== null) return answered.secret;
  }
  return null;
}

export class PinNeeded extends Error {
  constructor() {
    super('the security key needs its PIN');
    this.name = 'PinNeeded';
  }
}

export function keyFailure(error: unknown): { readonly status: number; readonly code: ErrorCode } | null {
  if (error instanceof PinNeeded) return { status: 401, code: 'KEY_PIN_REQUIRED' };
  if (!(error instanceof Fido2Error)) return null;
  switch (error.code) {
    case KEY_NOW_ASKS_PIN:
      return { status: 409, code: 'KEY_ASKS_PIN_NOW' };
    case 'FIDO_ERR_PIN_REQUIRED':
      return { status: 400, code: 'KEY_PIN_REQUIRED' };
    case 'FIDO_ERR_PIN_INVALID':
    case 'FIDO_ERR_PIN_AUTH_INVALID':
      return { status: 401, code: 'KEY_PIN_INVALID' };
    case 'FIDO_ERR_PIN_BLOCKED':
    case 'FIDO_ERR_PIN_AUTH_BLOCKED':
      return { status: 409, code: 'KEY_PIN_BLOCKED' };
    case 'FIDO_ERR_OPERATION_DENIED':
    case 'FIDO_ERR_ACTION_TIMEOUT':
    case 'FIDO_ERR_USER_ACTION_TIMEOUT':
      return { status: 409, code: 'KEY_NOT_TOUCHED' };
    default:
      return { status: 409, code: 'KEY_FAILED' };
  }
}

export interface PreparedKey {
  readonly record: { readonly credentialId: Uint8Array; readonly rpSeed: Uint8Array; readonly pinUsed: boolean };
  readonly secret: Uint8Array;
}

export async function prepareKey(
  fido2: Fido2,
  present: PresentKey,
  path: string,
  pin: string | undefined,
  randomBytes: RandomBytesFn,
  touching?: (waiting: boolean) => void,
  touchStep?: (step: 1 | 2) => void,
): Promise<PreparedKey> {
  return prepareKeyForSalt(fido2, present, () => readSalt(path), pin, randomBytes, touching, touchStep);
}

async function readSalt(path: string): Promise<Uint8Array> {
  return (await readContainerSnapshot(path)).read(0, FILE_SALT_BYTES);
}

export async function prepareKeyForSalt(
  fido2: Fido2,
  present: PresentKey,
  saltOf: () => Promise<Uint8Array> | Uint8Array,
  pin: string | undefined,
  randomBytes: RandomBytesFn,
  touching?: (waiting: boolean) => void,
  touchStep?: (step: 1 | 2) => void,
): Promise<PreparedKey> {
  const keyPin = present.pinSet ? (pin ?? null) : null;
  if (present.pinSet && keyPin === null) throw new Fido2Error('FIDO_ERR_PIN_REQUIRED', 0x36);
  const pinEachTime = present.pinSet;
  const rpSeed = randomBytes(16);
  const rpId = keyRecordRpId(rpSeed);
  touching?.(true);
  try {
    touchStep?.(1);
    const credentialId = await fido2.makeCredential({ path: present.path, rpId, pin: keyPin });
    const salt = await saltOf();
    touchStep?.(2);
    const secret = await fido2.hmacSecret({ path: present.path, rpId, credentialId, salt, pin: pinEachTime ? keyPin : null });
    return { record: { credentialId, rpSeed, pinUsed: pinEachTime }, secret };
  } finally {
    touching?.(false);
  }
}

export async function enrolPresentKey(
  fido2: Fido2,
  present: PresentKey,
  access: JournalAccess,
  pin: string | undefined,
  randomBytes: RandomBytesFn,
  touching?: (waiting: boolean) => void,
): Promise<SlotHeader> {
  const prepared = await prepareKey(fido2, present, access.path, pin, randomBytes, touching);
  try {
    return (await addKey(access, prepared)).header;
  } finally {
    prepared.secret.fill(0);
  }
}
