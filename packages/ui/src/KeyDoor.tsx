import { useCallback, useEffect, useRef, useState } from 'react';

import type { PresentKeyResponse, UnlockResponse } from '@wrenmi/api-contract';

import { keyModel } from './key-models.js';
import { useKeyProgress, useLookAgain } from './key-progress.js';
import { ConnectScreen, DoneScreen, FoundScreen, KeyClose, KeyError, KeyPinField, RetryScreen, TouchScreen, WorkingScreen, isTouchFailure } from './key-screens.js';
import { T } from './terms.js';
import { ApiCallError, call, type Transport } from './transport.js';

const OPENED_FOR_MS = 600;

function keySays(code: string): string | null {
  switch (code) {
    case 'KEY_PIN_REQUIRED':
      return 'Enter the key’s PIN to continue.';
    case 'KEY_PIN_INVALID':
      return 'The key did not accept that PIN. Try again.';
    case 'KEY_PIN_BLOCKED':
      return 'The key has locked its PIN after too many wrong tries. It has to be reset before it can be used again.';
    case 'KEY_NOT_TOUCHED':
      return 'The key was not touched in time. Press Try again, and touch it when it blinks.';
    case 'KEY_ASKS_PIN_NOW':
      return `This key now always asks for its PIN, so it can no longer open this ${T.journal}. Open it another way, then remove the key and add it again.`;
    case 'KEY_FAILED':
      return 'The key did not answer. Check it is plugged in and press Try again.';
    default:
      return null;
  }
}

export function KeyDoor({
  transport,
  path,
  password,
  onOpened,
  onDidNotOpen,
  onCancel,
}: {
  transport: Transport;
  path: string;
  password: string;
  onOpened: (opened: UnlockResponse) => void;
  onDidNotOpen: (code: string, withoutPin: boolean) => void;
  onCancel: () => void;
}) {
  const [present, setPresent] = useState<PresentKeyResponse['present'] | undefined>(undefined);
  const [several, setSeveral] = useState(false);
  const [windowsRefused, setWindowsRefused] = useState(false);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [pinRefused, setPinRefused] = useState(false);
  const [opened, setOpened] = useState<UnlockResponse | null>(null);
  const [retry, setRetry] = useState<string | null>(null);
  const started = useRef(false);

  const ask = useCallback(
    (quiet: boolean): void => {
      if (!quiet) setPresent(undefined);
      void call<PresentKeyResponse>(transport, 'GET', '/keys/present').then(
        (got) => {
          setWindowsRefused(false);
          setSeveral(got.several === true);
          setPresent(got.present);
        },
        (error: unknown) => {
          if (error instanceof ApiCallError && error.code === 'KEY_ACCESS_REFUSED') setWindowsRefused(true);
          setPresent(null);
        },
      );
    },
    [transport],
  );
  const look = useCallback(() => ask(false), [ask]);
  const lookQuietly = useCallback(() => ask(true), [ask]);
  const askWindowsAgain = useCallback(() => {
    void call(transport, 'POST', '/keys/ask-again').then(
      () => {
        setWindowsRefused(false);
        look();
      },
      () => undefined,
    );
  }, [transport, look]);
  useEffect(look, [look]);
  useLookAgain(present === null && !busy && !windowsRefused, lookQuietly);

  const progress = useKeyProgress(transport, busy);

  useEffect(() => {
    if (opened === null) return;
    const timer = setTimeout(() => onOpened(opened), OPENED_FOR_MS);
    return () => clearTimeout(timer);
  }, [opened, onOpened]);

  const working = busy || opened !== null;
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !working) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [working, onCancel]);

  const model = keyModel(present ?? null);
  const found = present !== undefined && present !== null;
  const pinMode = !found || !present.pinSet ? null : present.canSkipPin ? 'optional' : 'required';
  const pinOk = pinMode === null || (pinMode === 'optional' && pin.length === 0) || pin.length >= 4;
  const ready = found && pinOk && !working;

  const go = useCallback(async (): Promise<void> => {
    if (!found) return;
    const keyPin = pinMode !== null && pin.length > 0 ? pin : undefined;
    setBusy(true);
    setSaid(null);
    setRetry(null);
    try {
      const got = await call<UnlockResponse>(transport, 'POST', '/vault/unlock', {
        path,
        password,
        useKey: true,
        ...(keyPin !== undefined ? { keyPin } : {}),
      });
      setPin('');
      setOpened(got);
    } catch (error) {
      const code = error instanceof ApiCallError ? error.code : 'INTERNAL';
      if (code === 'KEY_ACCESS_REFUSED') {
        setPin('');
        setWindowsRefused(true);
        setPresent(null);
        return;
      }
      if (code === 'NO_KEY' || code === 'SEVERAL_KEYS') {
        setPin('');
        look();
        return;
      }
      const words = keySays(code);
      if (words !== null && isTouchFailure(code)) {
        setRetry(words);
        return;
      }
      setPin('');
      if (words !== null) {
        setPinRefused(code === 'KEY_PIN_INVALID' || code === 'KEY_PIN_BLOCKED' || code === 'KEY_PIN_REQUIRED');
        setSaid(words);
        return;
      }
      onDidNotOpen(code, present.pinSet && keyPin === undefined);
    } finally {
      setBusy(false);
    }
  }, [found, pinMode, pin, transport, path, password, look, onDidNotOpen, present]);

  useEffect(() => {
    if (found && pinMode === null && !started.current && !working) {
      started.current = true;
      void go();
    }
  }, [found, pinMode, working, go]);

  const stage =
    opened !== null ? 'opened' : busy ? (progress.touched && !progress.touchNow ? 'opening' : 'touch') : !found ? 'connect' : retry !== null ? 'retry' : 'found';

  return (
    <div className="scrim">
      <form
        className="ingest-prompt card key-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Open with your security key"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void go();
        }}
      >
        <KeyClose disabled={working} onClose={onCancel} />

        {stage === 'connect' && <ConnectScreen
            looking={present === undefined}
            several={several}
            windowsRefused={windowsRefused}
            onAgain={windowsRefused ? askWindowsAgain : look}
          />}

        {stage === 'found' && (
          <>
            <FoundScreen name={model.name} />
            {pinMode !== null && (
              <KeyPinField
                mode={pinMode}
                value={pin}
                invalid={said !== null && pinRefused}
                onChange={(value) => {
                  setPin(value);
                  setSaid(null);
                }}
                autoFocus
              />
            )}
            {said !== null && <KeyError>{said}</KeyError>}
            <div className="password-confirm-actions">
              <button type="button" className="secondary" onClick={onCancel}>
                Cancel
              </button>
              <button className="emphasis" disabled={!ready}>
                Continue
              </button>
            </div>
          </>
        )}

        {stage === 'retry' && retry !== null && <RetryScreen said={retry} onRetry={() => void go()} onCancel={onCancel} />}
        {stage === 'touch' && <TouchScreen progress={progress} touch={model.touch} />}
        {stage === 'opening' && <WorkingScreen label={`Opening your ${T.journal}…`} />}
        {stage === 'opened' && <DoneScreen label={`Opening your ${T.journal}…`} />}
      </form>
    </div>
  );
}
