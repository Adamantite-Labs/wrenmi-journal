import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';

import type { SecurityKeysResponse, UnlockProgressResponse } from '@wrenmi/api-contract';

import { keyModel } from './key-models.js';
import { call, type Transport } from './transport.js';

export const KEYS_CHANGED = 'wrenmi:keys-changed';

export interface JournalKeys {
  readonly transport: Transport;
  readonly hasKeys: boolean;
  readonly found: boolean;
  readonly several: boolean;
  readonly pin: 'required' | 'optional' | null;
  readonly name: string;
  readonly touch: string;
  readonly refresh: () => void;
  readonly touchNow: boolean;
}

const JournalKeysContext = createContext<JournalKeys | null>(null);

export function useJournalKeys(): JournalKeys | null {
  return useContext(JournalKeysContext);
}

export function JournalKeysProvider({ transport, children }: { transport: Transport; children: ReactNode }) {
  const [state, setState] = useState<SecurityKeysResponse | null>(null);
  const [touchNow, setTouchNow] = useState(false);

  const refresh = useCallback((): void => {
    void call<SecurityKeysResponse>(transport, 'GET', '/vault/keys').then(setState, () => setState(null));
  }, [transport]);
  useEffect(() => {
    refresh();
    window.addEventListener(KEYS_CHANGED, refresh);
    return () => window.removeEventListener(KEYS_CHANGED, refresh);
  }, [refresh]);

  const hasKeys = (state?.keys.length ?? 0) > 0;
  useEffect(() => {
    if (!hasKeys) {
      setTouchNow(false);
      return;
    }
    const timer = setInterval(() => {
      void call<UnlockProgressResponse>(transport, 'GET', '/vault/unlock/progress').then(
        (now) => setTouchNow(now.waitingForTouch),
        () => undefined,
      );
    }, 300);
    return () => clearInterval(timer);
  }, [hasKeys, transport]);

  const value = useMemo((): JournalKeys => {
    const keys = state?.keys ?? [];
    const present = state?.present ?? null;
    const model = keyModel(present);
    const allTouch = keys.length > 0 && keys.every((k) => k.touchOnly);
    const noneTouch = keys.every((k) => !k.touchOnly);
    const pin = present !== null && !present.pinSet ? null : allTouch ? null : noneTouch ? 'required' : 'optional';
    return { transport, hasKeys, found: present !== null, several: state?.several === true, pin, name: model.name, touch: model.touch, refresh, touchNow };
  }, [state, transport, hasKeys, refresh, touchNow]);

  return (
    <JournalKeysContext.Provider value={value}>
      {children}
    </JournalKeysContext.Provider>
  );
}
