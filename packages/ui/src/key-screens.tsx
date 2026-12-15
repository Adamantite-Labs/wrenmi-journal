import type { ReactNode } from 'react';

import { ConnectArt, CrossIcon, FoundArt, OpenedArt, RefreshIcon, Spinner, TouchArt } from './key-art.js';
import { useJournalKeys } from './JournalKeys.js';
import type { KeyProgress } from './key-progress.js';
import { PasswordInput } from './PasswordInput.js';
import { T } from './terms.js';

export function sentence(name: string): string {
  return name.charAt(0).toUpperCase() + name.slice(1);
}

export function KeyClose({ disabled, onClose }: { disabled: boolean; onClose: () => void }) {
  return (
    <button type="button" className="key-modal-close" aria-label="Close" disabled={disabled} onClick={onClose}>
      <CrossIcon />
    </button>
  );
}

export function KeyError({ children }: { children: ReactNode }) {
  return (
    <p className="failed key-modal-error" role="alert">
      <CrossIcon />
      <span>{children}</span>
    </p>
  );
}

export function ConnectScreen({
  looking,
  several,
  onAgain,
  windowsRefused = false,
  children,
}: {
  looking: boolean;
  several: boolean;
  onAgain: () => void;
  windowsRefused?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="key-modal-stage">
      <ConnectArt />
      <h2>Connect your security key</h2>
      <p role="status">
        {looking
          ? 'Looking for your security key…'
          : windowsRefused
            ? `Windows did not give ${T.App} permission to use a security key. On Windows, ${T.App} asks for it once each time it runs.`
            : several
              ? 'More than one security key is plugged in. Unplug all but one.'
              : 'Plug in your security key to continue.'}
      </p>
      {children}
      <button type="button" className="key-modal-again" disabled={looking} onClick={onAgain}>
        <RefreshIcon />
        {windowsRefused ? 'Ask Windows again' : 'Check again'}
      </button>
    </div>
  );
}

export function FoundScreen({ name }: { name: string }) {
  return (
    <div className="key-modal-stage">
      <FoundArt />
      <h2>Security key found</h2>
      <p>{`${sentence(name)} was found. Keep it plugged in.`}</p>
    </div>
  );
}

export function KeyPinField({
  mode,
  value,
  onChange,
  more,
  autoFocus = false,
  invalid = false,
}: {
  mode: 'required' | 'optional';
  invalid?: boolean;
  value: string;
  onChange: (value: string) => void;
  more?: string;
  autoFocus?: boolean;
}) {
  const base = `The PIN you set on the key itself, not your ${T.journal}’s password.`;
  const hint = mode === 'optional' ? `${base} Leave it empty only if this ${T.journal} opens with a touch alone.` : more === undefined ? base : `${base} ${more}`;
  return (
    <label className="key-modal-pin">
      Key PIN
      <PasswordInput value={value} autoComplete="off" spellCheck={false} autoFocus={autoFocus} aria-invalid={invalid} onChange={(event) => onChange(event.target.value)} />
      <span className="hint">{hint}</span>
    </label>
  );
}

export function TouchScreen({ progress, touch, of = 1 }: { progress: KeyProgress; touch: string; of?: number }) {
  const which = Math.min(progress.touches + 1, of);
  return (
    <div className="key-modal-stage" aria-live="polite">
      {progress.touchNow ? (
        <>
          <TouchArt />
          <h2>{of > 1 ? `Touch ${String(which)} of ${String(of)}` : 'Now touch your key'}</h2>
          <p>{touch}</p>
        </>
      ) : (
        <>
          <Spinner />
          <h2>{of > 1 && progress.touches > 0 ? 'Getting your key ready for the next touch…' : 'Getting your key ready…'}</h2>
        </>
      )}
      {of > 1 && (
        <ol className="key-modal-touches" aria-label="Touches">
          {Array.from({ length: of }, (_, i) => (
            <li key={i} className={i < progress.touches ? 'done' : i === progress.touches && progress.touchNow ? 'now' : ''}>
              {i < progress.touches && (
                <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" focusable="false">
                  <path d="M5 12.5 10 17.5 19 7.5" />
                </svg>
              )}
              <span className="sr-only">{i < progress.touches ? `Touch ${String(i + 1)}: done` : `Touch ${String(i + 1)}`}</span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

export function isTouchFailure(code: string): boolean {
  return code === 'KEY_NOT_TOUCHED' || code === 'KEY_FAILED';
}

export function RetryScreen({ said, onRetry, onCancel }: { said: string; onRetry: () => void; onCancel: () => void }) {
  return (
    <>
      <div className="key-modal-stage">
        <ConnectArt />
        <h2>Let’s try that again</h2>
      </div>
      <KeyError>{said}</KeyError>
      <div className="password-confirm-actions">
        <button type="button" className="secondary" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="emphasis" autoFocus onClick={onRetry}>
          Try again
        </button>
      </div>
    </>
  );
}

export function TouchNowNotice() {
  const keys = useJournalKeys();
  if (keys === null || !keys.touchNow) return null;
  return (
    <div className="key-modal-stage key-touch-notice" role="alert">
      <TouchArt />
      <h3>Now touch your key</h3>
      <p>{keys.touch}</p>
    </div>
  );
}

export function WorkingScreen({ label }: { label: string }) {
  return (
    <div className="key-modal-stage" aria-live="polite">
      <Spinner />
      <h2>{label}</h2>
    </div>
  );
}

export function DoneScreen({ label }: { label: string }) {
  return (
    <div className="key-modal-stage" aria-live="polite">
      <OpenedArt />
      <h2>{label}</h2>
    </div>
  );
}
