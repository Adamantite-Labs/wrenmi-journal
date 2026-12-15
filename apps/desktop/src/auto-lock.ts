export type LockTrigger = 'idle' | 'suspend' | 'screen-lock' | 'blur';

export type LockMode = 'soft' | 'hard';

export const DEFAULT_LOCK_MODE: LockMode = 'hard';

export function keepsFileChosen(mode: LockMode, trigger: LockTrigger | 'user'): boolean {
  if (trigger === 'suspend' || trigger === 'screen-lock') return false;
  return mode === 'soft';
}

export type SoftExpiry = 'stay' | 'hard';

export interface SoftExpiryPolicy {
  readonly then: SoftExpiry;
  readonly afterMs: number;
}

export const DEFAULT_SOFT_EXPIRY: SoftExpiryPolicy = Object.freeze({
  then: 'stay',
  afterMs: 30 * 60 * 1000,
});

export function softLockDeadline(
  keptFile: boolean,
  policy: SoftExpiryPolicy,
): { readonly afterMs: number } | null {
  if (!keptFile || policy.then === 'stay') return null;
  return { afterMs: policy.afterMs };
}

export interface QuitPolicy {
  readonly enabled: boolean;
  readonly afterMs: number;
}

export const DEFAULT_QUIT_POLICY: QuitPolicy = Object.freeze({
  enabled: false,
  afterMs: 30 * 60 * 1000,
});

export function quitDeadline(policy: QuitPolicy): { readonly afterMs: number } | null {
  return policy.enabled ? { afterMs: policy.afterMs } : null;
}

export function announcedDeadline(
  keptFile: boolean,
  forgetAt: number | null,
  quitAt: number | null,
): { readonly at: number; readonly then: 'hard' | 'quit' } | null {
  if (!keptFile) return null;
  if (quitAt !== null && (forgetAt === null || quitAt <= forgetAt)) {
    return { at: quitAt, then: 'quit' };
  }
  return forgetAt === null ? null : { at: forgetAt, then: 'hard' };
}

export const DEFAULT_IDLE_MS = 5 * 60 * 1000;

export const DEFAULT_BLUR_GRACE_MS = 5 * 60 * 1000;

export interface AutoLockPolicy {
  readonly idleMs: number;
  readonly blurGraceMs: number;
}

export const DEFAULT_POLICY: AutoLockPolicy = Object.freeze({
  idleMs: DEFAULT_IDLE_MS,
  blurGraceMs: DEFAULT_BLUR_GRACE_MS,
});

export function effectiveBlurGrace(policy: AutoLockPolicy): number {
  return Math.min(policy.blurGraceMs, policy.idleMs);
}

export class AutoLockDecider {
  #lastActivity: number;
  #blurredSince: number | null = null;
  #immediate: LockTrigger | null = null;
  #armed = false;
  #policy: AutoLockPolicy;
  #lastIdleReading: number | null = null;
  #idleMonitorMoves = false;

  constructor(policy: AutoLockPolicy = DEFAULT_POLICY, now = 0) {
    this.#policy = policy;
    this.#lastActivity = now;
  }

  get policy(): AutoLockPolicy {
    return this.#policy;
  }

  setPolicy(policy: AutoLockPolicy): void {
    this.#policy = policy;
  }

  get trustsSystemIdle(): boolean {
    return this.#idleMonitorMoves;
  }

  arm(now: number): void {
    this.#armed = true;
    this.#lastActivity = now;
    this.#blurredSince = null;
    this.#immediate = null;
  }

  disarm(): void {
    this.#armed = false;
    this.#blurredSince = null;
    this.#immediate = null;
  }

  get isArmed(): boolean {
    return this.#armed;
  }

  noteActivity(now: number): void {
    this.#lastActivity = now;
    this.#blurredSince = null;
  }

  noteFocus(now: number): void {
    this.#blurredSince = null;
    this.#lastActivity = now;
  }

  noteSystemIdle(now: number, idleSeconds: number | null): void {
    if (idleSeconds === null || !Number.isFinite(idleSeconds) || idleSeconds < 0) return;
    if (this.#lastIdleReading !== null && idleSeconds > this.#lastIdleReading) {
      this.#idleMonitorMoves = true;
    }
    this.#lastIdleReading = idleSeconds;
    if (!this.#idleMonitorMoves) return;
    if (this.#blurredSince !== null) return;

    const lastInput = now - idleSeconds * 1000;
    if (lastInput > this.#lastActivity) this.#lastActivity = lastInput;
  }

  noteBlur(now: number): void {
    this.#blurredSince ??= now;
  }

  noteSuspend(): void {
    this.#immediate = 'suspend';
  }

  noteScreenLock(): void {
    this.#immediate = 'screen-lock';
  }

  shouldLock(now: number): LockTrigger | null {
    if (!this.#armed) return null;
    if (this.#immediate !== null) return this.#immediate;

    if (now - this.#lastActivity >= this.#policy.idleMs) return 'idle';
    if (this.#blurredSince !== null && now - this.#blurredSince >= effectiveBlurGrace(this.#policy)) {
      return 'blur';
    }
    return null;
  }
}
