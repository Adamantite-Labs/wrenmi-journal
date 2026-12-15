import { useEffect, useState } from 'react';

import type { UnlockProgressResponse } from '@wrenmi/api-contract';

import { call, type Transport } from './transport.js';

export interface KeyProgress {
  readonly pin: 'unasked' | 'accepted' | 'refused';
  readonly touchNow: boolean;
  readonly touched: boolean;
  readonly touches: number;
}

const FRESH: KeyProgress = { pin: 'unasked', touchNow: false, touched: false, touches: 0 };

export function useKeyProgress(transport: Transport, busy: boolean): KeyProgress {
  const [progress, setProgress] = useState<KeyProgress>(FRESH);
  useEffect(() => {
    if (!busy) {
      setProgress((was) => ({ ...FRESH, pin: was.pin === 'refused' ? 'refused' : 'unasked' }));
      return;
    }
    setProgress(FRESH);
    const timer = setInterval(() => {
      void call<UnlockProgressResponse>(transport, 'GET', '/vault/unlock/progress').then(
        (now) =>
          setProgress((was) => ({
            pin: now.keyPin === undefined || now.keyPin === 'unasked' ? was.pin : now.keyPin,
            touchNow: now.waitingForTouch,
            touched: was.touched || (was.touchNow && !now.waitingForTouch),
            touches: now.touch !== undefined ? now.touch - 1 : was.touches + (was.touchNow && !now.waitingForTouch ? 1 : 0),
          })),
        () => undefined,
      );
    }, 200);
    return () => clearInterval(timer);
  }, [busy, transport]);
  return progress;
}

export function useLookAgain(waiting: boolean, look: () => void): void {
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(look, 1500);
    return () => clearInterval(timer);
  }, [waiting, look]);
}
