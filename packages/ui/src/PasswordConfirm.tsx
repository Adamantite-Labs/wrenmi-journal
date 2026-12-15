import { useJournalKeys } from './JournalKeys.js';
import { useKeyProgress, useLookAgain } from './key-progress.js';
import { keyRefusal } from './key-refusal.js';
import { KeyClose, KeyError, KeyPinField, RetryScreen, TouchScreen, isTouchFailure } from './key-screens.js';
import { call, type Transport } from './transport.js';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

import { T } from './terms.js';
import { PasswordInput } from './PasswordInput.js';
import { ApiCallError } from './transport.js';

export const NEEDS_KEY_PIN = '\u0000needs-key-pin';

export function needsKeyPin(error: unknown): typeof NEEDS_KEY_PIN | null {
  return error instanceof ApiCallError && error.code === 'KEY_PIN_REQUIRED' ? NEEDS_KEY_PIN : null;
}

const TOUCH_RETRY = '\u0000touch-retry';

const ON_PASSWORD = '\u0000on-password';
const ON_PIN = '\u0000on-pin';

export function onPassword(text: string): string {
  return ON_PASSWORD + text;
}

export function refusalOf(error: unknown): string {
  if (error instanceof ApiCallError && isTouchFailure(error.code)) return TOUCH_RETRY + keyRefusal(error);
  const code = error instanceof ApiCallError ? error.code : '';
  if (code === 'INVALID_CREDENTIALS') return ON_PASSWORD + keyRefusal(error);
  if (code === 'KEY_PIN_INVALID' || code === 'KEY_PIN_BLOCKED') return ON_PIN + keyRefusal(error);
  return needsKeyPin(error) ?? keyRefusal(error);
}

const NO_TRANSPORT: Transport = { request: () => Promise.reject(new Error('no key here')) };

export function PasswordConfirm({
  title,
  lead,
  confirmLabel,
  busyLabel,
  onConfirm,
  onCancel,
  tone,
  ready = true,
  children,
  keyFirst,
  look,
  heading,
  touches = 1,
}: {
  title: string;
  lead: ReactNode;
  confirmLabel: string;
  busyLabel: string;
  onConfirm: (password: string, keyPin?: string) => Promise<string | null>;
  onCancel: () => void;
  tone?: 'danger';
  ready?: boolean;
  children?: ReactNode;
  look?: 'key';
  heading?: string;
  touches?: number;
  keyFirst?: {
    readonly pin: 'required' | 'optional' | null;
    readonly name: string;
    readonly touch: string;
    readonly transport: Transport;
    readonly found?: boolean;
    readonly several?: boolean;
  };
}) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState('');
  const [failedOn, setFailedOn] = useState<'password' | 'pin' | null>(null);
  const journalKeys = useJournalKeys();
  const key =
    keyFirst ??
    (journalKeys?.hasKeys === true
      ? { pin: journalKeys.pin, name: journalKeys.name, touch: journalKeys.touch, transport: journalKeys.transport, found: journalKeys.found, several: journalKeys.several }
      : undefined);
  const [askPin, setAskPin] = useState(key?.pin === 'required');
  const pinOptional = key?.pin === 'optional';
  const refreshKeys = journalKeys?.refresh;
  useEffect(() => {
    refreshKeys?.();
  }, [refreshKeys]);
  const [keyPin, setKeyPin] = useState('');
  const field = useRef<HTMLInputElement>(null);
  const form = useRef<HTMLFormElement>(null);
  const [touchRetry, setTouchRetry] = useState<string | null>(null);

  useEffect(() => {
    field.current?.focus();
  }, []);

  const [gating, setGating] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const progress = useKeyProgress(key?.transport ?? NO_TRANSPORT, gating);
  const acting = key !== undefined && touches > 1 && confirmed && busy;
  const actProgress = useKeyProgress(key?.transport ?? NO_TRANSPORT, acting);
  const noKey = key !== undefined && (key.found === false || key.several === true);
  const lookAgain = useCallback(() => refreshKeys?.(), [refreshKeys]);
  useLookAgain(noKey && journalKeys !== null && keyFirst === undefined, lookAgain);
  const pinShort = (askPin || pinOptional) && keyPin.length > 0 && keyPin.length < 4;
  const pinMissing = askPin && keyPin.length === 0;

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onCancel]);

  return (
    <div className="scrim">
      <form
        ref={form}
        className={`ingest-prompt card password-confirm${look === 'key' ? ' key-modal' : ''}${tone === 'danger' ? ' danger' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onSubmit={(event) => {
          event.preventDefault();
          if (busy || password === '' || !ready || pinShort || pinMissing) return;
          setFailed('');
          setFailedOn(null);
          setTouchRetry(null);
          setBusy(true);
          const pinGiven = (askPin || pinOptional) && keyPin !== '' ? keyPin : undefined;
          void (async (): Promise<string | null> => {
            if (key !== undefined && !confirmed) {
              setGating(true);
              try {
                await call(key.transport, 'POST', '/vault/verify-password', { password, ...(pinGiven === undefined ? {} : { keyPin: pinGiven }) });
              } catch (error) {
                return refusalOf(error);
              } finally {
                setGating(false);
              }
              setConfirmed(true);
            }
            return onConfirm(password, pinGiven);
          })().then((said) => {
            setBusy(false);
            if (said !== null) setConfirmed(false);
            if (said === null) return;
            if (said.startsWith(TOUCH_RETRY)) {
              setTouchRetry(said.slice(TOUCH_RETRY.length));
              return;
            }
            if (said === NEEDS_KEY_PIN) {
              setAskPin(true);
              setFailed('Enter your security key’s PIN.');
              setFailedOn('pin');
              return;
            }
            if (said.startsWith(ON_PIN)) {
              setFailed(said.slice(ON_PIN.length));
              setFailedOn('pin');
              setKeyPin('');
              return;
            }
            if (said.startsWith(ON_PASSWORD)) {
              setFailed(said.slice(ON_PASSWORD.length));
              setFailedOn('password');
              setPassword('');
              field.current?.focus();
              return;
            }
            setFailed(said);
          });
        }}
      >
        {look === 'key' ? (
          <>
            <KeyClose disabled={busy} onClose={onCancel} />
            {!gating && !acting && (
              <div className="key-modal-stage">
                <h2>{heading ?? title}</h2>
                <div className="key-modal-lead">{lead}</div>
              </div>
            )}
          </>
        ) : (
          <div className="password-confirm-head">
            <span className="password-confirm-mark" aria-hidden="true">
              <svg
                viewBox="0 0 24 24"
                width="26"
                height="26"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
              >
                <rect x="5" y="10.5" width="14" height="10" rx="2.5" />
                <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
              </svg>
            </span>
            <h2 className="confirm-title">{title}</h2>
            <div className="hint">{lead}</div>
          </div>
        )}

        {gating && key !== undefined ? (
          <TouchScreen progress={progress} touch={key.touch} of={touches} />
        ) : acting && key !== undefined ? (
          <TouchScreen progress={{ ...actProgress, touches: Math.min(1 + actProgress.touches, touches - 1) }} touch={key.touch} of={touches} />
        ) : touchRetry !== null ? (
          <RetryScreen said={touchRetry} onRetry={() => form.current?.requestSubmit()} onCancel={onCancel} />
        ) : (
          <>
            <label>
              {T.Journal} password
              <PasswordInput
                ref={field}
                value={password}
                autoComplete="off"
                placeholder={`Enter this ${T.journal}'s password`}
                aria-invalid={failedOn === 'password'}
                onChange={(event) => {
                  setPassword(event.target.value);
                  if (failedOn === 'password') setFailedOn(null);
                }}
              />
            </label>
            {failedOn === 'password' && failed !== '' && <KeyError>{failed}</KeyError>}
            {(askPin || pinOptional) && (
              <KeyPinField
                mode={askPin ? 'required' : 'optional'}
                value={keyPin}
                invalid={failedOn === 'pin'}
                onChange={(value) => {
                  setKeyPin(value);
                  if (failedOn === 'pin') setFailedOn(null);
                }}
              />
            )}
            {failedOn === 'pin' && failed !== '' && <KeyError>{failed}</KeyError>}
            {children}
            {noKey && (
              <p className="key-modal-status" role="status">
                {key?.several === true ? 'More than one security key is plugged in. Unplug all but one.' : 'Plug in your security key to continue.'}
              </p>
            )}
            {confirmed && busy && <p className="key-modal-good">Key confirmed. You can let go of it.</p>}
            {failedOn === null && failed !== '' && <KeyError>{failed}</KeyError>}
          </>
        )}
        {!gating && !acting && touchRetry === null && (
          <div className="password-confirm-actions">
            <button type="button" className="secondary" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
            <button
              className={tone === 'danger' ? 'danger' : 'emphasis'}
              disabled={busy || password === '' || !ready || pinShort || pinMissing}
            >
              {busy ? busyLabel : confirmLabel}
            </button>
          </div>
        )}
      </form>
    </div>
  );
}
