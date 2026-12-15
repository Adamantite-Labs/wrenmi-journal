import { useCallback, useEffect, useState } from 'react';

import type { RecoveryWordsResponse, RemoveSecurityKeyResponse, SecurityKeysResponse } from '@wrenmi/api-contract';

import { keyModel } from './key-models.js';

import { dateText } from './dates.js';
import { MAKE_RECOVERY_WORDS, keysStanding, noWayBack } from './key-safety.js';
import { StandingLine } from './StandingLine.js';
import { PasswordConfirm, refusalOf } from './PasswordConfirm.js';
import { KEYS_CHANGED } from './JournalKeys.js';
import { KeySetup, type KeyChoice } from './KeySetup.js';
import { RecoveryWordsShown } from './RecoveryWordsShown.js';
import { T } from './terms.js';
import { DoneMark, FailMark, Toast, WarnMark } from './Toast.js';
import { call, type Transport } from './transport.js';

import { MAX_KEYS } from './key-refusal.js';

export { keyRefusal } from './key-refusal.js';

export function SecurityKeys({ transport }: { transport: Transport }) {
  const [state, setState] = useState<SecurityKeysResponse | null>(null);
  const [step, setStep] = useState<'setup' | 'password' | 'confirm' | null>(null);
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const [removing, setRemoving] = useState<number | null>(null);
  const [switching, setSwitching] = useState<{ readonly id: number; readonly touchOnly: boolean } | null>(null);
  const [pin, setPin] = useState('');
  const [said, setSaid] = useState<{ readonly tone: 'good' | 'bad' | 'warn'; readonly title: string; readonly line?: string; readonly n: number } | null>(null);
  const say = (tone: 'good' | 'bad' | 'warn', title: string, line?: string): void =>
    setSaid((was) => ({ tone, title, ...(line === undefined ? {} : { line }), n: (was?.n ?? 0) + 1 }));
  const tell = (ok: boolean, title: string, line?: string): void => say(ok ? 'good' : 'bad', title, line);
  const [newName, setNewName] = useState('');
  const [ifLost, setIfLost] = useState<'words' | 'second' | 'none'>('words');
  const [understood, setUnderstood] = useState(false);
  const [second, setSecond] = useState(false);
  const [shownWords, setShownWords] = useState<string[] | null>(null);
  const [pending, setPending] = useState<{ readonly password: string; readonly keyPin?: string } | null>(null);
  const [renaming, setRenaming] = useState<{ readonly id: number; readonly name: string } | null>(null);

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

  const findKey = useCallback(async () => {
    const got = await call<SecurityKeysResponse>(transport, 'GET', '/vault/keys');
    setState(got);
    return got.several === true ? 'several' : got.present;
  }, [transport]);
  const prepare = useCallback(
    async (choice: KeyChoice): Promise<void> => {
      setPin(choice.pin ?? '');
      await call(transport, 'POST', '/vault/keys/prepare', choice.pin === undefined ? {} : { keyPin: choice.pin });
    },
    [transport],
  );

  const close = (): void => {
    setStep(null);
    setRemoving(null);
    setSwitching(null);
    setPin('');
    setNewName('');
    setIfLost('words');
    setUnderstood(false);
    setSecond(false);
    setRenaming(null);
    setConfirmed(null);
  };

  const stopAdding = (): void => {
    if (second) say('warn', 'One key added. No second key yet.', `If you lose it, this ${T.journal} cannot be opened. Add a second key or make recovery words.`);
    close();
  };

  const backToChoice = (): void => {
    setPending(null);
    setShownWords(null);
    void call(transport, 'POST', '/vault/recovery/draft/discard').catch(() => undefined);
    setIfLost('second');
    setStep('password');
  };

  const rename = async (): Promise<void> => {
    if (renaming === null) return;
    try {
      setState(await call<SecurityKeysResponse>(transport, 'POST', '/vault/keys/name', { id: renaming.id, name: renaming.name.trim() }));
      window.dispatchEvent(new Event(KEYS_CHANGED));
      close();
    } catch {
      tell(false, 'Name not saved');
      close();
    }
  };

  const putKey = async (password: string, keyPin: string | undefined, thenAnother = false): Promise<void> => {
    const next = await call<SecurityKeysResponse>(transport, 'POST', '/vault/keys', {
      password,
      ...(keyPin === undefined ? {} : { keyPin }),
      ...(newName.trim() === '' ? {} : { name: newName.trim() }),
      ...(thenAnother ? { thenAnother: true } : {}),
    });
    setState(next);
    window.dispatchEvent(new Event(KEYS_CHANGED));
  };

  const add = async (password: string, askedPin?: string): Promise<string | null> => {
    const keyPin = (state?.keys.length ?? 0) > 0 ? askedPin : (askedPin ?? (pin === '' ? undefined : pin));
    const first = (state?.keys.length ?? 0) === 0 && state?.recoveryWords !== true;
    try {
      if (first && ifLost === 'words') {
        await call(transport, 'POST', '/vault/verify-password', { password });
        const drawn = await call<RecoveryWordsResponse>(transport, 'POST', '/vault/recovery/draft');
        setPending({ password, ...(keyPin === undefined ? {} : { keyPin }) });
        setStep(null);
        setShownWords(drawn.words.split(' '));
        return null;
      }
      const another = first && ifLost === 'second';
      await putKey(password, keyPin, another);
      tell(true, 'Security key added', another ? 'Now add the second one.' : undefined);
      close();
      if (another) {
        setSecond(true);
        setConfirmed(password);
        setStep('setup');
      }
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  const keepWordsAndKey = async (): Promise<void> => {
    if (pending === null) return;
    const { password, keyPin } = pending;
    setPending(null);
    setShownWords(null);
    try {
      await call(transport, 'POST', '/vault/recovery', { password, fromDraft: true });
    } catch {
      tell(false, 'Nothing added', 'The recovery words could not be kept. Try again.');
      close();
      return;
    }
    try {
      await putKey(password, keyPin);
      tell(true, 'Security key added', 'Your recovery words are kept too.');
    } catch (error) {
      void refresh();
      window.dispatchEvent(new Event(KEYS_CHANGED));
      tell(false, 'Security key not added', `${refusalOf(error)} Your recovery words are kept.`);
    }
    close();
  };

  const leaveWords = (): void => {
    setPending(null);
    setShownWords(null);
    void call(transport, 'POST', '/vault/recovery/draft/discard').catch(() => undefined);
    close();
  };

  const confirmWithKey = async (password: string, keyPin?: string): Promise<string | null> => {
    try {
      await call(transport, 'POST', '/vault/verify-password', { password, ...(keyPin === undefined ? {} : { keyPin }), forNewKey: true });
      setConfirmed(password);
      setStep('setup');
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  const addAnother = useCallback(
    async (choice: KeyChoice): Promise<void> => {
      if (confirmed === null) return;
      const next = await call<SecurityKeysResponse>(transport, 'POST', '/vault/keys', {
        password: confirmed,
        ...(choice.pin === undefined ? {} : { keyPin: choice.pin }),
        ...(newName.trim() === '' ? {} : { name: newName.trim() }),
      });
      setState(next);
      window.dispatchEvent(new Event(KEYS_CHANGED));
    },
    [transport, confirmed, newName],
  );

  const remove = async (password: string, keyPin?: string): Promise<string | null> => {
    if (removing === null) return null;
    try {
      const next = await call<RemoveSecurityKeyResponse>(transport, 'POST', '/vault/keys/remove', {
        password,
        id: removing,
        ...(keyPin === undefined ? {} : { keyPin }),
      });
      setState(next);
      window.dispatchEvent(new Event(KEYS_CHANGED));
      tell(true, 'Security key removed', next.passwordAdded ? `It was the last one, so your password alone opens this ${T.journal} again.` : undefined);
      close();
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  const switchKey = async (password: string, keyPin?: string): Promise<string | null> => {
    if (switching === null) return null;
    try {
      const next = await call<SecurityKeysResponse>(transport, 'POST', '/vault/keys/touch-only', {
        password,
        id: switching.id,
        touchOnly: switching.touchOnly,
        ...(keyPin === undefined ? {} : { keyPin }),
      });
      setState(next);
      window.dispatchEvent(new Event(KEYS_CHANGED));
      tell(true, switching.touchOnly ? 'This key now opens with a touch alone' : 'This key now asks for its PIN again');
      close();
      return null;
    } catch (error) {
      return refusalOf(error);
    }
  };

  if (state === null) return null;
  const { keys, present } = state;
  const keyAsked = { name: keyModel(present).name, touch: keyModel(present).touch, transport, found: present !== null, several: state.several === true };
  const full = keys.length >= MAX_KEYS;

  return (
    <section className="settings-group" aria-label="Security keys" id="set-security-keys">
      <h3>Security keys</h3>
      <article className="card">
        <p className="hint">
          Require a security key you plug in and touch, as well as your password, to open this {T.journal}. You can add up to {MAX_KEYS}.
        </p>
        <StandingLine standing={keysStanding(keys.length, state.recoveryWords)} />
        {noWayBack(keys.length, state.recoveryWords) && (
          <div className="row standing-actions">
            <button type="button" className="secondary" onClick={() => window.dispatchEvent(new Event(MAKE_RECOVERY_WORDS))}>
              Make recovery words
            </button>
          </div>
        )}
        {keys.length > 0 && (
          <ul className="key-list" aria-label="Your security keys">
            {keys.map((key) => (
              <li key={key.id} className="key-item">
                <div className="key-head">
                  <span className="key-name">
                    <span>{key.name ?? 'Security key'}</span>
                    <span className="hint">Added {dateText(key.addedAt)}</span>
                  </span>
                  <button type="button" className="secondary" onClick={() => setRenaming({ id: key.id, name: key.name ?? '' })}>
                    Rename
                  </button>
                  <button type="button" className="secondary" onClick={() => setRemoving(key.id)}>
                    Remove
                  </button>
                </div>
                {(key.touchOnly || present?.pinSet === true) && (
                  <label className="check key-touch">
                    <input
                      type="checkbox"
                      checked={key.touchOnly}
                      disabled={!key.touchOnly && present?.canSkipPin !== true}
                      onChange={(event) => setSwitching({ id: key.id, touchOnly: event.target.checked })}
                    />
                    <span className="key-touch-name">Open with a touch alone</span>
                    <span className="hint">{`This key's touch and your password open this ${T.journal}, without the key's PIN.`}</span>
                    <span className="hint">
                      {!key.touchOnly && present?.canSkipPin !== true
                        ? 'Your key always asks for its PIN, so this is not available.'
                        : 'When on: anyone with this key and your password can open it. Changing your keys still asks for the PIN.'}
                    </span>
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
        {keys.length > 0 && <p className="hint">To open it, tick Use a security key at the door.</p>}
        <div className="row">
          <button type="button" className="secondary" disabled={full} onClick={() => setStep(keys.length === 0 ? 'setup' : 'confirm')}>
            {keys.length === 0 ? 'Add a security key' : 'Add another key'}
          </button>
        </div>
        {full && <p className="hint">{`All ${MAX_KEYS} keys are added. Remove one to add another.`}</p>}
      </article>

      {said !== null && (
        <Toast
          key={said.n}
          tone={said.tone}
          mark={said.tone === 'good' ? <DoneMark /> : said.tone === 'warn' ? <WarnMark /> : <FailMark />}
          title={said.title}
          lifeMs={10_000}
          corner
          onClose={() => setSaid(null)}
        >
          {said.line !== undefined && <span className="toast-line">{said.line}</span>}
        </Toast>
      )}

      {step === 'confirm' && (
        <PasswordConfirm
          title={second ? 'Add a second key' : 'Add another key'}
          look="key"
          heading={`Step 1 of 2 · Confirm with a key this ${T.journal} already has`}
          lead={<p>{`Plug in one of this ${T.journal}’s keys, enter your password and that key’s PIN, and touch it when it blinks. Then you plug in the new key.`}</p>}
          confirmLabel="Continue"
          busyLabel="Confirming…"
          onConfirm={confirmWithKey}
          onCancel={stopAdding}
        >
          <label>
            Name for the new key (optional)
            <input type="text" value={newName} maxLength={40} placeholder="For example: Office, or Safe at home" onChange={(event) => setNewName(event.target.value)} />
            <span className="hint">So you can tell your keys apart. Kept inside this {T.journal}.</span>
          </label>
        </PasswordConfirm>
      )}

      {step === 'setup' && confirmed === null && (
        <KeySetup
          transport={transport}
          title="Add a security key"
          findKey={findKey}
          setUp={prepare}
          touches={2}
          onReady={() => setStep('password')}
          onCancel={stopAdding}
        />
      )}

      {step === 'setup' && confirmed !== null && (
        <KeySetup
          transport={transport}
          title={second ? 'Add a second key' : 'Add another key'}
          intro={`Step 2 of 2 · Unplug the key you just used, and plug in the new one.`}
          findKey={findKey}
          setUp={addAnother}
          touches={2}
          onReady={() => {
            tell(true, 'Security key added');
            close();
          }}
          onCancel={stopAdding}
        />
      )}

      {step === 'password' && present !== null && (
        <PasswordConfirm
          title="Add a security key"
          look="key"
          heading="Confirm with your password"
          lead={
            keys.length === 0 ? (
              <>
                <p>{`The key is ready. Enter your ${T.journal}’s password to add it.`}</p>
                {state.recoveryWords ? (
                  <p className="warn">{`After this, your password alone will not open this ${T.journal}. You will need this key or your recovery words.`}</p>
                ) : (
                  <>
                    <p className="warn">{`After this, your password alone will not open this ${T.journal}.`}</p>
                    <fieldset className="choices if-lost">
                      <legend>If this key is lost</legend>
                      {(
                        [
                          ['words', 'Make recovery words', `24 words that open this ${T.journal} on their own, shown once after the key is added.`],
                          ['second', 'Add a second key next', 'Another key, kept somewhere else, added straight after this one.'],
                          ['none', 'No way back', 'Nothing else opens it.'],
                        ] as const
                      ).map(([value, name, line]) => (
                        <label key={value} className="choice">
                          <input type="radio" name="if-lost" value={value} checked={ifLost === value} onChange={() => setIfLost(value)} />
                          <span>
                            <span className="choice-label">{name}</span>
                            <span className="hint">{line}</span>
                          </span>
                        </label>
                      ))}
                      {ifLost === 'none' && (
                        <label className="choice no-way-back">
                          <input type="checkbox" checked={understood} onChange={(event) => setUnderstood(event.target.checked)} />
                          <span>
                            <span className="choice-label">{`Losing this key loses this ${T.journal}`}</span>
                          </span>
                        </label>
                      )}
                    </fieldset>
                  </>
                )}
              </>
            ) : null
          }
          confirmLabel="Add key"
          busyLabel="Adding…"
          ready={keys.length > 0 || state.recoveryWords || ifLost !== 'none' || understood}
          onConfirm={add}
          onCancel={stopAdding}
        >
          <label>
            Name (optional)
            <input type="text" value={newName} maxLength={40} placeholder="For example: Office, or Safe at home" onChange={(event) => setNewName(event.target.value)} />
            <span className="hint">So you can tell your keys apart. Kept inside this {T.journal}.</span>
          </label>
        </PasswordConfirm>
      )}

      {shownWords !== null && (
        <RecoveryWordsShown
          words={shownWords}
          doneLabel="Add key"
          onDone={() => void keepWordsAndKey()}
          cancelLabel="Choose another way"
          onCancel={backToChoice}
          onClose={leaveWords}
        />
      )}

      {renaming !== null && (
        <div className="scrim">
          <form
            className="ingest-prompt card"
            role="dialog"
            aria-modal="true"
            aria-label="Rename this key"
            onSubmit={(event) => {
              event.preventDefault();
              void rename();
            }}
            onKeyDown={(event) => {
              if (event.key === 'Escape') close();
            }}
          >
            <h2 className="confirm-title">Rename this key</h2>
            <label>
              Name
              <input
                type="text"
                value={renaming.name}
                maxLength={40}
                autoFocus
                placeholder="For example: Office, or Safe at home"
                onChange={(event) => setRenaming({ ...renaming, name: event.target.value })}
              />
              <span className="hint">Leave it empty to take the name away.</span>
            </label>
            <div className="password-confirm-actions">
              <button type="button" className="secondary" onClick={close}>
                Cancel
              </button>
              <button className="emphasis">Save</button>
            </div>
          </form>
        </div>
      )}

      {switching !== null && (
        <PasswordConfirm
          title={switching.touchOnly ? 'Open with a touch alone' : 'Ask for the PIN again'}
          look="key"
          lead={<p>Plug in this key, then enter your password and the key’s PIN.</p>}
          keyFirst={{ ...keyAsked, pin: 'required' }}
          touches={2}
          confirmLabel="Change"
          busyLabel="Changing…"
          onConfirm={switchKey}
          onCancel={close}
        />
      )}

      {removing !== null && (
        <PasswordConfirm
          tone="danger"
          title="Remove this security key"
          lead={
            <>
              <p className="warn">{`This key will no longer open this ${T.journal}.`}</p>
              <p>{`To confirm, plug in any one of this ${T.journal}’s keys, enter your password and that key’s PIN, and touch it once when it blinks.`}</p>
              {noWayBack(keys.length - 1, state.recoveryWords) && (
                <p className="warn">{`One key will be left and no recovery words: if it is lost, this ${T.journal} cannot be opened.`}</p>
              )}
            </>
          }
          confirmLabel="Remove key"
          busyLabel="Removing…"
          onConfirm={remove}
          onCancel={close}
        />
      )}
    </section>
  );
}
