import { useCallback, useEffect, useState } from 'react';

import type { PresentKeyResponse } from '@wrenmi/api-contract';

import { keyModel } from './key-models.js';
import { useKeyProgress, useLookAgain } from './key-progress.js';
import { keyRefusal } from './key-refusal.js';
import { ConnectScreen, FoundScreen, KeyClose, KeyError, KeyPinField, RetryScreen, TouchScreen, isTouchFailure } from './key-screens.js';
import { T } from './terms.js';
import { ApiCallError, call, type Transport } from './transport.js';

export type PresentKey = NonNullable<PresentKeyResponse['present']> & { readonly alreadyAdded?: boolean };

export interface KeyChoice {
  readonly pin?: string;
}

export function KeySetup({
  transport,
  title,
  findKey,
  setUp,
  touches,
  onReady,
  onCancel,
  intro,
  name,
}: {
  transport: Transport;
  title: string;
  intro?: string;
  name?: string;
  findKey: () => Promise<PresentKey | null | 'several'>;
  setUp: (choice: KeyChoice) => Promise<void>;
  touches: number;
  onReady: (choice: KeyChoice, present: PresentKey, name: string) => void;
  onCancel: () => void;
}) {
  const [present, setPresent] = useState<PresentKey | null | undefined>(undefined);
  const [several, setSeveral] = useState(false);
  const [pin, setPin] = useState('');
  const [working, setWorking] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const [pinRefused, setPinRefused] = useState(false);
  const [retry, setRetry] = useState<string | null>(null);
  const [keyName, setKeyName] = useState(name ?? '');
  const [windowsRefused, setWindowsRefused] = useState(false);

  const ask = useCallback(
    (quiet: boolean): void => {
      if (!quiet) setPresent(undefined);
      void findKey().then(
        (got) => {
          setWindowsRefused(false);
          setSeveral(got === 'several');
          setPresent(got === 'several' ? null : got);
        },
        (error: unknown) => {
          if (error instanceof ApiCallError && error.code === 'KEY_ACCESS_REFUSED') setWindowsRefused(true);
          setPresent(null);
        },
      );
    },
    [findKey],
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

  const found = present !== undefined && present !== null;
  const already = found && present.alreadyAdded === true;
  useLookAgain((present === null || already) && !working && !windowsRefused, lookQuietly);

  const progress = useKeyProgress(transport, working);

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !working) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [working, onCancel]);

  const model = keyModel(present ?? null);
  const hasPin = found && present.pinSet;
  const ready = found && !already && (!hasPin || pin.length >= 4) && !working;

  const run = async (): Promise<void> => {
    if (!found) return;
    const choice: KeyChoice = hasPin ? { pin } : {};
    setWorking(true);
    setSaid(null);
    setRetry(null);
    try {
      await setUp(choice);
      onReady(choice, present, keyName.trim());
    } catch (error) {
      const code = error instanceof ApiCallError ? error.code : '';
      if (code === 'KEY_ACCESS_REFUSED') {
        setWindowsRefused(true);
        setPresent(null);
      } else if (code === 'NO_KEY' || code === 'SEVERAL_KEYS') {
        look();
      } else if (isTouchFailure(code)) {
        setRetry(keyRefusal(error));
      } else {
        setPin('');
        setPinRefused(code === 'KEY_PIN_INVALID' || code === 'KEY_PIN_BLOCKED');
        setSaid(keyRefusal(error));
      }
    } finally {
      setWorking(false);
    }
  };

  return (
    <div className="scrim">
      <form
        className="ingest-prompt card key-modal"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) void run();
        }}
      >
        <KeyClose disabled={working} onClose={onCancel} />

        {working ? (
          <TouchScreen progress={progress} touch={model.touch} of={touches} />
        ) : retry !== null && found ? (
          <RetryScreen said={retry} onRetry={() => void run()} onCancel={onCancel} />
        ) : !found || already ? (
          <ConnectScreen
            looking={present === undefined}
            several={several}
            windowsRefused={windowsRefused}
            onAgain={windowsRefused ? askWindowsAgain : look}
          >
            {intro !== undefined && <p>{intro}</p>}
            {already && <KeyError>{`This key is already one of this ${T.journal}’s keys. To add a backup, plug in a different key.`}</KeyError>}
          </ConnectScreen>
        ) : (
          <>
            <FoundScreen name={model.name} />
            {intro !== undefined && <p className="hint">{intro}</p>}
            {hasPin && (
              <KeyPinField
                mode="required"
                value={pin}
                invalid={said !== null && pinRefused}
                onChange={(value) => {
                  setPin(value);
                  setSaid(null);
                }}
                more={`You will enter it each time the key opens the ${T.journal}.`} autoFocus />
            )}
            {name !== undefined && (
              <label className="key-modal-pin">
                Enter a key name (optional)
                <input
                  type="text"
                  maxLength={40}
                  value={keyName}
                  placeholder="For example: Office, or Backup key"
                  autoFocus={!hasPin}
                  onChange={(event) => setKeyName(event.target.value)}
                />
                <span className="hint">So you can tell your keys apart. Kept inside this {T.journal}.</span>
              </label>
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
      </form>
    </div>
  );
}
