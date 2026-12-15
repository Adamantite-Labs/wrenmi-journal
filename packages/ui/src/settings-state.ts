import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  SettingsResponse,
  Shortcuts,
  UpdateSettingsRequest,
  UpdateShortcuts,
} from '@wrenmi/api-contract';
import { DEFAULT_SHORTCUTS } from '@wrenmi/api-contract';

import { call, type Transport } from './transport.js';

export interface VaultSettings {
  readonly settings: SettingsResponse | null;
  readonly failed: boolean;
  readonly change: (patch: UpdateSettingsRequest) => void;
  readonly reload: () => void;
}

export type SettingsWrite =
  | { readonly patch: UpdateSettingsRequest; readonly saved: SettingsResponse }
  | { readonly patch: UpdateSettingsRequest; readonly error: unknown };

function present(from: Record<string, unknown> | undefined): Record<string, unknown> {
  return Object.fromEntries(Object.entries(from ?? {}).filter(([, v]) => v !== undefined));
}

function withShortcuts(previous: Shortcuts, patch: UpdateShortcuts | undefined): Shortcuts {
  if (patch === undefined) return previous;
  const next = { ...previous };
  for (const [action, key] of Object.entries(patch) as [keyof Shortcuts, string | null | undefined][]) {
    if (key === undefined) continue;
    next[action] = key === null ? DEFAULT_SHORTCUTS[action] : key;
  }
  return next;
}

export function useVaultSettings(transport: Transport, onWrite?: (write: SettingsWrite) => void): VaultSettings {
  const told = useRef(onWrite);
  told.current = onWrite;
  const [settings, setSettings] = useState<SettingsResponse | null>(null);
  const [failed, setFailed] = useState(false);

  const [readN, setReadN] = useState(0);
  const reload = useCallback(() => setReadN((n) => n + 1), []);
  useEffect(() => {
    let live = true;
    void call<SettingsResponse>(transport, 'GET', '/settings').then(
      (got) => {
        if (live) setSettings(got);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [transport, readN]);

  const change = useCallback(
    (patch: UpdateSettingsRequest): void => {
      setSettings((previous) => {
        if (previous === null) return previous;
        return {
          ...previous,
          attachmentMetadataPolicy:
            patch.attachmentMetadataPolicy ?? previous.attachmentMetadataPolicy,
          imageOptimisation: {
            ...previous.imageOptimisation,
            ...present(patch.imageOptimisation),
          },
          webPictures: { ...previous.webPictures, ...present(patch.webPictures) },
          guidance: { ...previous.guidance, ...present(patch.guidance) },
          autoLock: { ...previous.autoLock, ...present(patch.autoLock) },
          trash: { ...previous.trash, ...present(patch.trash) },
          shortcuts: withShortcuts(previous.shortcuts, patch.shortcuts),
        };
      });
      setFailed(false);
      void call<SettingsResponse>(transport, 'PATCH', '/settings', patch).then(
        (saved) => {
          setSettings(saved);
          told.current?.({ patch, saved });
        },
        (error: unknown) => {
          setFailed(true);
          told.current?.({ patch, error });
          void call<SettingsResponse>(transport, 'GET', '/settings').then(
            (got) => setSettings(got),
            () => undefined,
          );
        },
      );
    },
    [transport],
  );

  return { settings, failed, change, reload };
}
