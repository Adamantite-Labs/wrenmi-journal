import { useCallback, useEffect, useState } from 'react';

import type { RecoveryWordsResponse, SecurityKeysResponse } from '@wrenmi/api-contract';

import { MAKE_RECOVERY_WORDS, noWayBack, wordsStanding } from './key-safety.js';
import { PasswordConfirm, refusalOf } from './PasswordConfirm.js';
import { StandingLine } from './StandingLine.js';
import { RecoveryWordsShown } from './RecoveryWordsShown.js';
import { KEYS_CHANGED } from './JournalKeys.js';
import { T } from './terms.js';
import { call, type Transport } from './transport.js';

export function RecoveryWords({ transport }: { transport: Transport }) {
  const [state, setState] = useState<SecurityKeysResponse | null>(null);
  const [asking, setAsking] = useState<'make' | 'remove' | null>(null);
  const [shown, setShown] = useState<string[] | null>(null);
  const [drawFailed, setDrawFailed] = useState(false);

  const refresh = useCallback(async (): Promise<void> => {
    try {
      setState(await call<SecurityKeysResponse>(transport, 'GET', '/vault/keys'));
    } catch {
      setState(null);
    }
  }, [transport]);

  useEffect(() => {
    void refresh();
    const again = (): void => void refresh();
    window.addEventListener(KEYS_CHANGED, again);
    return () => window.removeEventListener(KEYS_CHANGED, again);
  }, [refresh]);

  const draw = useCallback(async (): Promise<void> => {
    setAsking(null);
    await refresh();
    setDrawFailed(false);
    try {
      setShown((await call<RecoveryWordsResponse>(transport, 'POST', '/vault/recovery/draft')).words.split(' '));
    } catch {
      setDrawFailed(true);
    }
  }, [refresh, transport]);

  useEffect(() => {
    const start = (): void => void draw();
    window.addEventListener(MAKE_RECOVERY_WORDS, start);
    return () => window.removeEventListener(MAKE_RECOVERY_WORDS, start);
  }, [draw]);

  if (state === null) return null;
  const exists = state.recoveryWords;
  const keys = state.keys.length;
  const guarded = asking === 'remove' && noWayBack(keys, false);

  const close = (): void => {
    setAsking(null);
  };

  const leave = (): void => {
    setShown(null);
    setAsking(null);
    void call(transport, 'POST', '/vault/recovery/draft/discard').catch(() => undefined);
  };

  const confirm = async (password: string, keyPin?: string): Promise<string | null> => {
    const body = { password, ...(keyPin === undefined ? {} : { keyPin }) };
    try {
      if (asking === 'make') {
        await call<RecoveryWordsResponse>(transport, 'POST', '/vault/recovery', { ...body, fromDraft: true });
        setShown(null);
      } else {
        await call(transport, 'POST', '/vault/recovery/remove', body);
      }
      close();
      await refresh();
      window.dispatchEvent(new Event(KEYS_CHANGED));
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  return (
    <section className="settings-group" aria-label="Recovery words" id="set-recovery-words">
      <h3>Recovery words</h3>
      <article className="card">
        <p className="hint">
          Open this {T.journal} with 24 words if you forget your password or lose your security key.
        </p>
        <p className="hint">Using them asks for a new password and removes the security keys.</p>
        <StandingLine standing={wordsStanding(keys, exists)} />
        <div className="row">
          <button type="button" className="secondary" onClick={() => void draw()}>
            {exists ? 'Replace recovery words' : 'Make recovery words'}
          </button>
          {exists && (
            <button type="button" className="link quiet-danger" onClick={() => void refresh().then(() => setAsking('remove'))}>
              Remove
            </button>
          )}
        </div>
        {drawFailed && (
          <p className="failed" role="alert">
            New words could not be made. Try again.
          </p>
        )}
      </article>

      {asking !== null && (
        <PasswordConfirm
          {...(asking === 'remove' ? { tone: 'danger' as const } : {})}
          title={asking === 'make' ? (exists ? 'Replace recovery words' : 'Make recovery words') : 'Remove recovery words'}
          lead={
            asking === 'make' ? (
              <>
                <p>{`Enter your password to keep the words you wrote down for this ${T.journal}. Until then, nothing has changed.`}</p>
                {exists && (
                  <p className="warn">The old words stop opening this file. Copies and backups of it made before now still open with them.</p>
                )}
              </>
            ) : (
              <>
                <p className="warn">These words will no longer open this file. Copies and backups of it made before now still open with them.</p>
                {guarded && (
                  <p className="warn">{`Your one security key will be the only other way in: if it is lost, this ${T.journal} cannot be opened.`}</p>
                )}
              </>
            )
          }
          confirmLabel={asking === 'make' ? (exists ? 'Replace the words' : 'Keep the words') : 'Remove words'}
          busyLabel={asking === 'make' ? 'Saving…' : 'Removing…'}
          onConfirm={confirm}
          onCancel={asking === 'make' ? leave : close}
        />
      )}

      {shown !== null && asking === null && (
        <RecoveryWordsShown words={shown} doneLabel="Next" onDone={() => setAsking('make')} onCancel={leave} />
      )}
    </section>
  );
}
