import { Fido2Error, type Fido2 } from './fido2.js';
import type { KeyAnswer, KeyCandidate } from './unlock.js';

export interface KeyAnswerOptions {
  readonly fido2: Fido2;
  readonly path: string;
  readonly pin: (candidate: KeyCandidate) => Promise<string | null>;
  readonly touching?: (waiting: boolean) => void;
}

export const KEY_NOW_ASKS_PIN = 'WJ_KEY_NOW_ASKS_PIN';

export function keyAnswerFor({ fido2, path, pin, touching }: KeyAnswerOptions): KeyAnswer {
  return async (candidates, salt) => {
    let index: number;
    try {
      index = await fido2.checkEach(
        path,
        candidates.map(({ rpId, credentialId }) => ({ rpId, credentialId })),
      );
    } catch {
      return null;
    }
    const candidate = candidates[index];
    if (candidate === undefined) return null;
    const given = candidate.pinUsed ? await pin(candidate) : null;
    if (candidate.pinUsed && given === null) return null;
    touching?.(true);
    try {
      const secret = await fido2.hmacSecret({
        path,
        rpId: candidate.rpId,
        credentialId: candidate.credentialId,
        salt,
        pin: candidate.pinUsed ? given : null,
      });
      return { index, secret };
    } catch (error) {
      if (!candidate.pinUsed && error instanceof Fido2Error && error.code === 'FIDO_ERR_PIN_REQUIRED') {
        throw new Fido2Error(KEY_NOW_ASKS_PIN, error.fidoCode);
      }
      throw error;
    } finally {
      touching?.(false);
    }
  };
}

export function doorKeyAnswer(options: {
  readonly fido2: Fido2;
  readonly path: string;
  readonly pin: string | null;
  readonly touching?: (waiting: boolean) => void;
  readonly throwawayRpId: () => string;
}): KeyAnswer {
  const { fido2, path, pin, touching, throwawayRpId } = options;
  return async (candidates, salt) => {
    const index = await fido2.checkEach(
      path,
      candidates.map(({ rpId, credentialId }) => ({ rpId, credentialId })),
    );
    const candidate = candidates[index];
    touching?.(true);
    try {
      if (candidate === undefined) {
        await fido2.makeCredential({ path, rpId: throwawayRpId(), pin });
        return null;
      }
      try {
        if (!candidate.pinUsed && pin !== null) {
          await fido2.verifyPin({ path, rpId: candidate.rpId, credentialId: candidate.credentialId, pin });
        }
        const secret = await fido2.hmacSecret({
          path,
          rpId: candidate.rpId,
          credentialId: candidate.credentialId,
          salt,
          pin: candidate.pinUsed ? pin : null,
        });
        return { index, secret };
      } catch (error) {
        if (!candidate.pinUsed && error instanceof Fido2Error && error.code === 'FIDO_ERR_PIN_REQUIRED') {
          throw new Fido2Error(KEY_NOW_ASKS_PIN, error.fidoCode);
        }
        throw error;
      }
    } finally {
      touching?.(false);
    }
  };
}
