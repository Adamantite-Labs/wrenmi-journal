import { useEffect, useState } from 'react';

import { phraseFor, type DestroyVaultResponse, type SecurityKeysResponse } from '@wrenmi/api-contract';

import {
  ApiCallError,
  call,
  hasOsRecents,
  type OsRecentsState,
  type Transport,
} from './transport.js';
import type { ScreenNotice } from './notice.js';
import { PasswordConfirm, onPassword, refusalOf } from './PasswordConfirm.js';
import { Disclosure } from './Settings.js';
import { dateText } from './dates.js';
import { T } from './terms.js';
import { PasswordInput } from './PasswordInput.js';
import { STOPPING_IS_THE_RISK, WorkModal, type Work } from './WorkModal.js';
import { FailMark, Toast } from './Toast.js';

const KEYS_RECOVER =
  `If something stops it anyway, such as a crash or a power cut, ${T.App} finishes or undoes the change the ` +
  'next time you unlock. Letting it finish is still the safe way.';

function keyNamesOf(keys: readonly { readonly name?: string | undefined; readonly addedAt: number }[]): string {
  return keys.map((k) => k.name ?? `the one added ${dateText(k.addedAt)}`).join(', ');
}

export function PasswordAndEncryption({
  transport,
  onLocked,
  part,
}: {
  transport: Transport;
  part: 'password' | 'keys';
  onLocked: (notice: ScreenNotice) => void;
}) {

  const [keys, setKeys] = useState<SecurityKeysResponse | null>(null);
  useEffect(() => {
    void call<SecurityKeysResponse>(transport, 'GET', '/vault/keys').then(setKeys, () => setKeys(null));
  }, [part, transport]);
  const keyCount = keys?.keys.length ?? 0;
  const [changing, setChanging] = useState(false);
  const [fromNext, setFromNext] = useState('');
  const [fromAgain, setFromAgain] = useState('');
  const [breachBusy, setBreachBusy] = useState(false);
  const [keysLeft, setKeysLeft] = useState(false);

  const [rotateBusy, setRotateBusy] = useState(false);
  const [rotateSaid, setRotateSaid] = useState<string | null>(null);

  const [work, setWork] = useState<Work | null>(null);

  const fromMismatch = fromAgain !== '' && fromNext !== fromAgain;
  const fromReady = fromNext !== '' && fromAgain === fromNext;

  const rotateMakingRoom = async (password: string, keyPin: string | undefined, phase: (now: 'tidying' | 'again') => void): Promise<void> => {
    const body = { password, ...(keyPin === undefined ? {} : { keyPin }) };
    try {
      await call(transport, 'POST', '/vault/rotate-key', body);
    } catch (error) {
      if (!(error instanceof ApiCallError) || error.code !== 'ROTATION_NO_HEADROOM') throw error;
      phase('tidying');
      const tidied = await call<{ reclaimedBytes: number }>(transport, 'POST', '/vault/compact').catch(() => null);
      if (tidied === null || tidied.reclaimedBytes === 0) throw error;
      phase('again');
      await call(transport, 'POST', '/vault/rotate-key', body);
    }
  };

  const changingWork = (step: number, tidy = false): Work => ({
    title: 'Changing your password',
    lead: `${T.App} is setting your new password and giving this ${T.journal} new encryption keys. On a large ${T.journal} this can take a few minutes.`,
    steps: [
      'Setting your new password',
      ...(tidy ? [`Making room in your ${T.journal}`] : []),
      `Re-encrypting your ${T.journal} with new keys`,
      `Locking your ${T.journal}`,
    ],
    step,
    ifInterrupted: KEYS_RECOVER,
  });

  const changePassword = async (current: string, keyPin?: string): Promise<string | null> => {
    if (current === fromNext) return onPassword('That is the password you already have.');
    setKeysLeft(false);
    try {
      await call(transport, 'POST', '/vault/password', {
        currentPassword: current,
        newPassword: fromNext,
        ...(keyPin === undefined ? {} : { keyPin }),
      });
    } catch (error) {
      const code = error instanceof ApiCallError ? error.code : 'INTERNAL';
      if (code === 'PASSWORD_IN_USE') {
        return `That new password already opens another ${T.journal}. Choose a different one. A password with your security key counts as different from the password alone.`;
      }
      if (code.startsWith('KEY_') || code === 'NO_KEY' || code === 'SEVERAL_KEYS') return refusalOf(error);
      if (code === 'INVALID_CREDENTIALS') return onPassword(`That is not this ${T.journal}’s current password. Nothing has been changed.`);
      return 'The password could not be changed. Nothing has been changed.';
    }
    setChanging(false);
    void replaceKeysAfterChange(keyPin);
    return null;
  };

  const replaceKeysAfterChange = async (keyPin?: string): Promise<void> => {
    setBreachBusy(true);
    setWork(changingWork(1));
    let tidied = false;
    try {
      await rotateMakingRoom(fromNext, keyPin, (now) => {
        tidied = true;
        setWork(changingWork(now === 'tidying' ? 1 : 2, true));
      });
      setWork(changingWork(tidied ? 3 : 2, tidied));
      onLocked({ text: 'Password updated' });
    } catch (error) {
      setWork(null);
      const code = error instanceof ApiCallError ? error.code : 'INTERNAL';
      if (code === 'ROTATION_NO_HEADROOM') {
        setBreachBusy(false);
        setKeysLeft(true);
        return;
      }
      onLocked({
        text: 'Password updated, but the keys were not replaced',
        detail: 'Unlock with your new password, then replace them under Advanced › Maintenance.',
        failed: true,
      });
    }
  };

  const rotate = async (password: string, keyPin?: string) => {
    setRotateBusy(true);
    setRotateSaid(null);
    const creating = (step: number, tidy = false): Work => ({
      title: 'Replacing encryption keys',
      lead: `${T.App} is re-encrypting everything in this ${T.journal} with new keys. On a large ${T.journal} this can take a few minutes.`,
      steps: [
        ...(tidy ? [`Making room in your ${T.journal}`] : []),
        `Re-encrypting your ${T.journal} with new keys`,
        `Locking your ${T.journal}`,
      ],
      step,
      ifInterrupted: KEYS_RECOVER,
    });
    setWork(creating(0));
    let tidied = false;
    try {
      await rotateMakingRoom(password, keyPin, (now) => {
        tidied = true;
        setWork(creating(now === 'tidying' ? 0 : 1, true));
      });
      setWork(creating(tidied ? 2 : 1, tidied));
      onLocked({
        text: 'Encryption keys replaced',
        detail:
          `Everything in this ${T.journal} is re-encrypted under them. Unlock it with the same password. ` +
          'If somebody may know that password, change it as well: new keys do not change that it opens ' +
          `this ${T.journal}.`,
      });
    } catch (error) {
      setWork(null);
      const code = error instanceof ApiCallError ? error.code : 'INTERNAL';
      if (code === 'ROTATION_NO_HEADROOM') {
        setRotateSaid(`Not enough spare room to replace the keys, even after tidying up. Make the ${T.container} bigger first. Nothing was changed.`);
        setRotateBusy(false);
        return;
      }
      onLocked(
        code === 'INVALID_CREDENTIALS'
          ? {
              text: 'New keys were not created',
              detail:
                `That password did not open this ${T.journal}, so nothing was changed. The ${T.journal} ` +
                'locks whenever this is attempted, whatever the outcome.',
              failed: true,
            }
          : {
              text: 'New keys were not created',
              detail:
                `Your ${T.journal} is locked now. Unlock it with your password; if it does not open, ` +
                `check your copy of the ${T.container}.`,
              failed: true,
            },
      );
    }
  };

  const [confirming, setConfirming] = useState<'rotate' | null>(null);
  const closeConfirm = (): void => setConfirming(null);

  return (
    <>
      {part === 'password' && (
      <section className="settings-group" aria-label="Password" id="set-change-password">
        <h3>Password</h3>
        <article className="card">
          <p className="hint">Change the password you use to unlock this {T.journal}.</p>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (breachBusy || !fromReady) return;
              setChanging(true);
            }}
          >
            <label>
              New password
              <PasswordInput
                autoComplete="new-password"
                value={fromNext}
                onChange={(event) => setFromNext(event.target.value)}
              />
            </label>
            <label>
              Confirm new password
              <PasswordInput
                autoComplete="new-password"
                value={fromAgain}
                onChange={(event) => setFromAgain(event.target.value)}
              />
            </label>
            {fromMismatch && <p className="failed">Those two do not match.</p>}
            <p className="warn">A forgotten password cannot be recovered.</p>
            <div className="row">
              <button disabled={breachBusy || !fromReady}>
                {breachBusy ? 'Changing…' : 'Change password'}
              </button>
            </div>
          </form>
          {keysLeft && (
            <Toast tone="warn" mark={<FailMark />} title="Password changed" lifeMs={null} corner onClose={() => setKeysLeft(false)}>
              <span className="toast-line">
                Encryption keys not replaced: rewriting them needs more spare room than this {T.container} has. Make it bigger, then replace them under Advanced › Maintenance.
              </span>
            </Toast>
          )}
        </article>

        <Disclosure summary="How passwords and encryption work">
          <p className="hint">
            Your password is used to unlock the encryption protecting this {T.journal}.
          </p>
          <p className="hint">
            {T.App} does not store your password in a recoverable form, so a forgotten password
            cannot be reset.
          </p>
          <p className="hint">
            When you change your password normally, {T.App} also creates new encryption keys for the{' '}
            {T.journal}.
          </p>
        </Disclosure>
      </section>
      )}

      {part === 'keys' && (
      <section className="settings-group" aria-label="Re-encryption" id="set-encryption-keys">
          <h3>Re-encryption</h3>
          <p className="hint">Changing your password replaces the encryption keys too.</p>
          <article className="card">
            <div className="setting-action">
              <div>
                <span className="choice-label">Replace encryption keys</span>
                <span className="hint">Only needed if replacing them did not finish when you changed your password.</span>
              </div>
              <button
                className="secondary"
                disabled={rotateBusy}
                onClick={() => {
                  setRotateSaid(null);
                  setConfirming('rotate');
                }}
              >
                Replace encryption keys…
              </button>
            </div>

            {rotateSaid !== null && confirming === null && <p className="failed">{rotateSaid}</p>}
          </article>
      </section>
      )}

      {work !== null && <WorkModal work={work} />}

      {changing && (
        <PasswordConfirm
          title="Change your password"
          lead={
            <>
              <p>{`Enter your current password to confirm. When it finishes, this ${T.journal} locks: open it again with your new password.`}</p>
              {keyCount > 1 && (
                <p className="warn">
                  {`Only the key you use now stays. ${keyCount === 2 ? 'Your other key' : `Your other ${String(keyCount - 1)} keys`} will be removed from this ${T.journal}; you can add ${keyCount === 2 ? 'it' : 'them'} again afterwards in Settings › Keys & recovery. This ${T.journal}’s keys: ${keyNamesOf(keys?.keys ?? [])}.`}
                </p>
              )}
              {keyCount > 1 && keys?.recoveryWords === false && (
                <p className="warn">
                  {`After this, that will be this ${T.journal}’s only key, and it has no recovery words. If you lose the key, the ${T.journal} cannot be opened. Make recovery words first in Settings › Keys & recovery.`}
                </p>
              )}
            </>
          }
          confirmLabel="Change password"
          busyLabel="Changing…"
          onConfirm={changePassword}
          onCancel={() => setChanging(false)}
        />
      )}

      {confirming === 'rotate' && (
        <PasswordConfirm
          tone="danger"
          title="Replace encryption keys"
          lead={
            <>
              <p>{`Everything in this ${T.journal} is re-encrypted under new keys. Your password and your security keys stay the same.`}</p>
              <p className="warn">
                This alone does not lock anybody out. If somebody may know your password, use <em>Change password</em> instead.
              </p>
              <p className="warn">{`The ${T.journal} locks when this starts, even if the password is wrong. Do not interrupt it.`}</p>
            </>
          }
          confirmLabel="Replace keys"
          busyLabel="Replacing keys…"
          onConfirm={async (password, keyPin) => {
            closeConfirm();
            void rotate(password, keyPin);
            return null;
          }}
          onCancel={closeConfirm}
        />
      )}

    </>
  );
}

export function DestroyJournal({ onOpen }: { onOpen: () => void }) {
  return (
    <article className="card danger-zone">
      <h4>Reset or delete this {T.journal}</h4>
      <p className="hint">
        Reset this {T.journal}, erasing every entry, notebook, image, tag and setting, or delete it completely.
      </p>
      <p>
        <strong>The {T.container} file is not touched.</strong>
      </p>
      <p className="warn">
        <strong>This cannot be undone.</strong>
      </p>
      <div className="row">
        <button className="danger" onClick={onOpen}>
          Reset or delete {T.journal}…
        </button>
      </div>
    </article>
  );
}

const RESET_MARK = (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M20 11a8 8 0 0 0-14.5-4.5L4 8" />
    <path d="M4 4v4h4" />
    <path d="M4 13a8 8 0 0 0 14.5 4.5L20 16" />
    <path d="M20 20v-4h-4" />
  </svg>
);

const DELETE_MARK = (
  <svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d="M4 6.5h16M9.5 6.5V4.5h5v2" />
    <path d="M6 6.5l1 13a1.5 1.5 0 0 0 1.5 1.4h7a1.5 1.5 0 0 0 1.5-1.4l1-13" />
    <path d="M10 10.5v6.5M14 10.5v6.5" />
  </svg>
);

export function DeleteJournalPage({
  transport,
  onLocked,
  onCancel,
}: {
  transport: Transport;
  onLocked: (notice: ScreenNotice) => void;
  onCancel: () => void;
}) {
  const [erase, setErase] = useState(false);
  const [asking, setAsking] = useState(false);
  const [phrase, setPhrase] = useState('');
  const [working, setWorking] = useState(false);
  const what = erase ? `Delete this ${T.journal} completely` : `Reset this ${T.journal}`;
  const words = phraseFor(erase);
  const [keys, setKeys] = useState<SecurityKeysResponse | null>(null);
  useEffect(() => {
    void call<SecurityKeysResponse>(transport, 'GET', '/vault/keys').then(setKeys, () => setKeys(null));
  }, [transport]);
  const hasKeys = keys !== null && keys.keys.length > 0;

  const close = (): void => {
    setAsking(false);
    setPhrase('');
  };

  const go = async (password: string, keyPin?: string): Promise<string | null> => {
    setWorking(true);
    try {
      const done = await call<DestroyVaultResponse>(transport, 'POST', '/vault/destroy', {
        password,
        phrase,
        acknowledged: true,
        ...(erase ? { erase: true } : {}),
        ...(keyPin === undefined ? {} : { keyPin }),
      });
      onLocked(
        done.erased
          ? { text: `${T.Journal} deleted`, detail: `This ${T.journal} and its password are gone. The password no longer opens anything.` }
          : {
              text: `${T.Journal} reset`,
              detail:
                hasKeys && done.keysKept === 0
                  ? `This ${T.journal} is empty. It opens with the same password as before. Its security keys were removed; add them again in Settings.`
                  : `This ${T.journal} is empty. It opens with the same password as before.`,
            },
      );
      return null;
    } catch {
      setWorking(false);
      return onPassword('Nothing was erased. Check the password and try again.');
    }
  };

  return (
    <section className="settings-group delete-journal">
      <fieldset className="delete-choices">
        <legend className="sr-only">What to do with this {T.journal}</legend>
        <label className={`delete-choice${erase ? '' : ' is-chosen'}`}>
          <span className="delete-choice-mark" aria-hidden="true">
            {RESET_MARK}
          </span>
          <input type="radio" name="delete-how" checked={!erase} onChange={() => setErase(false)} autoFocus />
          <strong>Reset this {T.journal}</strong>
          <span className="hint">
            All entries, notebooks, images, tags and settings are erased, but the {T.journal} remains and opens with the
            same password.
          </span>
          {hasKeys && (
            <span className="hint">Security keys plugged in when you reset stay with it. Any others are removed.</span>
          )}
          {keys?.recoveryWords === true && (
            <span className="hint">Its recovery words stop working. Make new ones afterwards in Settings.</span>
          )}
        </label>
        <label className={`delete-choice${erase ? ' is-chosen' : ''}`}>
          <span className="delete-choice-mark" aria-hidden="true">
            {DELETE_MARK}
          </span>
          <input type="radio" name="delete-how" checked={erase} onChange={() => setErase(true)} />
          <strong>Delete this {T.journal} completely</strong>
          <span className="hint">
            The {T.journal} and its password are gone for good, and the password will open nothing afterwards.
          </span>
        </label>
      </fieldset>
      <p className="warn">
        <strong>This cannot be undone.</strong>
      </p>
      <div className="row">
        <button type="button" className="emphasis" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="danger" onClick={() => setAsking(true)}>
          {erase ? `Delete ${T.journal}…` : `Reset ${T.journal}…`}
        </button>
      </div>

      {asking && (
        <PasswordConfirm
          tone="danger"
          title={what}
          lead={
            erase ? (
              <p className="warn">
                <strong>This {T.journal} and its password will be gone for good.</strong> The password will open nothing.
              </p>
            ) : (
              <p className="warn">
                <strong>Everything in this {T.journal} will be permanently erased.</strong> It stays, empty.
              </p>
            )
          }
          confirmLabel={erase ? `Delete ${T.journal}` : `Reset ${T.journal}`}
          busyLabel={erase ? 'Deleting…' : 'Resetting…'}
          ready={phrase === words}
          onConfirm={go}
          onCancel={close}
        >
          <label>
            Type {words} to confirm
            <input value={phrase} onChange={(e) => setPhrase(e.target.value)} autoComplete="off" spellCheck={false} />
          </label>
        </PasswordConfirm>
      )}
      {working && (
        <WorkModal
          work={{
            title: erase ? `Deleting this ${T.journal}` : `Resetting this ${T.journal}`,
            lead: erase
              ? `${T.App} is deleting this ${T.journal} and its password.`
              : `${T.App} is erasing everything in this ${T.journal} and leaving it empty.`,
            steps: [erase ? `Erasing the ${T.journal}` : 'Erasing entries, notebooks, images and settings'],
            step: 0,
            ifInterrupted: STOPPING_IS_THE_RISK,
          }}
        />
      )}
    </section>
  );
}

export function RecentFilesHistory({ recents }: { recents: OsRecentsState | undefined }) {
  if (!hasOsRecents() || recents === undefined) return null;

  return (
    <section className="setting-action cleanup-option" aria-label="Recent-files history">
      <div>
        <h5>Recent files</h5>
        {recents.backend === 'none' ? (
          <>
            <span className="hint">
              Your operating system may record files you open in its recent-files list.
            </span>
            <span className="hint">{recents.caveat}</span>
          </>
        ) : (
          <>
            <span className="hint">
              {T.App} removes this {T.container} (and only this {T.container}) from this computer&rsquo;s
              recent-files list whenever it locks or quits. Nothing to do here.
            </span>
            {recents.caveat !== undefined && <span className="hint">{recents.caveat}</span>}
          </>
        )}
      </div>
    </section>
  );
}
