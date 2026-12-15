import { useEffect, useState } from 'react';

import { savesRoomByDefault, type ResizeResponse, type VaultUsageResponse } from '@wrenmi/api-contract';

import { count, mb, roughly, size } from './format.js';
import type { ScreenNotice } from './notice.js';
import { ApiCallError, call, type Transport } from './transport.js';
import { T } from './terms.js';
import { WorkModal } from './WorkModal.js';
import { PasswordConfirm, needsKeyPin, onPassword, refusalOf } from './PasswordConfirm.js';
import { SizeSlider } from './SizeSlider.js';

export function useUsage(transport: Transport, revision: number): VaultUsageResponse | null {
  const [usage, setUsage] = useState<VaultUsageResponse | null>(null);
  useEffect(() => {
    let live = true;
    void call<VaultUsageResponse>(transport, 'GET', '/vault/usage')
      .then((next) => {
        if (live) setUsage(next);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [transport, revision]);
  return usage;
}

export function UsageBar({
  transport,
  revision,
  onMakeBigger,
  onOpenStorage,
}: {
  transport: Transport;
  revision: number;
  onMakeBigger: () => void;
  onOpenStorage?: (() => void) | undefined;
}) {
  const usage = useUsage(transport, revision);
  if (usage === null) return null;
  const percent = Math.round(usage.fraction * 100);

  const opens = usage.full ? undefined : onOpenStorage;
  const bar = (
    <span
      className={usage.full ? 'bar full' : usage.warn ? 'bar warn' : 'bar'}
      {...(opens === undefined
        ? { role: 'img', 'aria-label': `This ${T.journal} is ${String(percent)} per cent full` }
        : { 'aria-hidden': true })}
    >
      <span className="fill" style={{ width: `${String(Math.min(100, percent))}%` }} />
    </span>
  );
  const said = usage.full ? (
    <span className="usage-line warn">
      This {T.journal} is full. Make the {T.container} bigger to save more.
    </span>
  ) : (
    <span className={usage.warn ? 'usage-line warn' : 'usage-line hint sr-only'}>
      This {T.journal} is {percent}% full, with room for about {count(usage.headroomTextEntries)} more entries.
    </span>
  );
  const head = (
    <span className="usage-head">
      <span className="usage-title">{T.Journal} capacity</span>
      {!usage.full && (
        <span className="usage-figure" aria-hidden="true">
          {percent}% full
        </span>
      )}
    </span>
  );
  const tip = usage.full
    ? undefined
    : `This ${T.journal} is ${String(percent)}% full, with room for about ${count(usage.headroomTextEntries)} more entries.`;

  return (
    <section className="usage">
      {opens === undefined ? (
        <>
          {head}
          {bar}
          {said}
        </>
      ) : (
        <button type="button" className="usage-open" onClick={opens} title={tip}>
          {head}
          {bar}
          {said}
        </button>
      )}
      {(usage.warn || usage.full) && (
        <button type="button" className="link" onClick={onMakeBigger}>
          Make the {T.container} bigger
        </button>
      )}
    </section>
  );
}

export function ContainerSize({
  transport,
  revision,
  onResized,
  askNonce = 0,
}: {
  transport: Transport;
  revision: number;
  onResized: (notice: ScreenNotice) => void;
  askNonce?: number;
}) {
  const usage = useUsage(transport, revision);
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    if (askNonce > 0) setAsking(true);
  }, [askNonce]);
  const [busy, setBusy] = useState(false);
  const [stop, setStop] = useState(0);
  const [confirming, setConfirming] = useState(false);

  if (usage === null) return null;

  const percent = Math.round(usage.fraction * 100);
  const offerResize = true;

  const chosen = stop === 0 ? undefined : usage.sizeOptions[stop - 1];

  const confirm = async (password: string, keyPin?: string): Promise<string | null> => {
    try {
      await call(transport, 'POST', '/vault/verify-password', { password, ...(keyPin === undefined ? {} : { keyPin }) });
    } catch (error) {
      const pin = needsKeyPin(error);
      if (pin !== null) return pin;
      if (error instanceof ApiCallError && error.code.startsWith('KEY_')) return refusalOf(error);
      if (error instanceof ApiCallError && error.code === 'INVALID_CREDENTIALS') {
        return onPassword(`That password did not open this ${T.journal}.`);
      }
      return 'The password could not be checked. Try again.';
    }
    setConfirming(false);
    void resize(password, keyPin);
    return null;
  };

  const resize = async (password: string, keyPin?: string) => {
    if (chosen === undefined) return;
    setBusy(true);
    try {
      const done = await call<ResizeResponse>(transport, 'POST', '/vault/resize', {
        targetBytes: chosen.nominalBytes,
        password,
        ...(keyPin === undefined ? {} : { keyPin }),
      });
      onResized({
        text: `${T.Container} size increased`,
        detail:
          `The ${T.container} is now ${mb(done.containerBytes)}, and each ${T.journal} in it holds about ` +
          `${mb(done.perVaultBytes)}.` +
          (done.keptPrevious
            ? ` The ${T.container} as it was is kept beside it, with “.previous” on the end of its name.`
            : ''),
      });
    } catch (error) {
      const code = error instanceof ApiCallError ? error.code : '';
      const fat32 =
        code === 'FILE_TOO_LARGE'
          ? 'This drive is formatted as FAT32, which cannot hold a file larger than 4 GB. '
          : code === 'CONTAINER_IN_USE'
            ? `This drive is formatted as exFAT or FAT32, as most USB sticks are. On Windows, that format cannot swap in the bigger ${T.container} file while another program has it open: another copy of ${T.App}, or a backup, sync or antivirus program reading it. Close that program and try again, or move the ${T.container} to a drive formatted as NTFS, which does not have this limit. `
            : '';
      onResized({
        text: `${T.Container} size not changed`,
        detail: `${fat32}Nothing was changed, and your ${T.journal} is locked. Unlock it with your password.`,
        failed: true,
      });
    }
  };

  if (asking) {
    const now = usage.current;
    return (
      <div className="usage asking">
        <h3>Make the {T.container} bigger</h3>
        <p>Give every {T.journal} in this {T.container} more room. It can be made larger, never smaller.</p>
        <SizeSlider
          stops={[now.containerBytes, ...usage.sizeOptions.map((option) => option.nominalBytes)]}
          index={stop}
          label={`New ${T.container} size`}
          startLabel={`Now, ${mb(now.containerBytes)}`}
          onChange={setStop}
        />
        {chosen === undefined ? (
          <p className="hint">Move the slider to choose a larger size.</p>
        ) : (
          <div className="size-summary" aria-live="polite">
            <h4>About {mb(chosen.nominalBytes)}</h4>
            <ul>
              <li>
                <strong>This {T.journal}:</strong> {mb(now.perVaultBytes)} → {mb(chosen.perVaultBytes)}, room
                for about {roughly(chosen.textEntries - now.textEntries).toLocaleString()} more written entries or{' '}
                {roughly(chosen.photographsDownscaled - now.photographsDownscaled).toLocaleString()} more photos
              </li>
              <li>
                <strong>Any other {T.journal} in it:</strong> the same increase
              </li>
              <li>
                <strong>File on disk:</strong> about {mb(now.containerBytes)} → about {mb(chosen.nominalBytes)}
              </li>
              <li>
                <strong>Free space needed:</strong> about {mb(Math.ceil(chosen.nominalBytes * 1.05))}
              </li>
              {now.savesRoom && now.picturesFollowSize && !savesRoomByDefault(chosen.nominalBytes) && (
                <li className="follows-size" data-testid="images-follow-size">
                  <strong>Images:</strong> at this size, added images keep their original size, unless you have chosen
                  otherwise in Settings
                </li>
              )}
            </ul>
          </div>
        )}
        <p className="hint">
          It takes a few minutes. If it stops part-way, the {T.container} stays as it was. When it
          finishes, this {T.journal} locks and opens again with your password.
        </p>
        <div className="row modal-actions">
          <button className="secondary" disabled={busy} onClick={() => setAsking(false)}>
            Cancel
          </button>
          <button className="emphasis" disabled={busy || chosen === undefined} onClick={() => setConfirming(true)}>
            Increase size…
          </button>
        </div>
        {confirming && chosen !== undefined && (
          <PasswordConfirm
            title={`Increase ${T.container} size`}
            lead={`Enter this ${T.journal}'s password to increase the ${T.container} to about ${mb(
              chosen.nominalBytes,
            )}.`}
            confirmLabel="Increase size"
            busyLabel="Checking…"
            onConfirm={confirm}
            onCancel={() => setConfirming(false)}
          />
        )}
        {busy && (
          <WorkModal
            work={{
              title: `Increasing the ${T.container} size`,
              lead: `${T.App} is building a larger ${T.container} and moving every ${T.journal} into it. This can take a few minutes.`,
              steps: [`Building the larger ${T.container}`],
              step: 0,
              ifInterrupted:
                `The larger ${T.container} is built beside the one you have and only replaces it once it ` +
                `is complete, so if something stops it anyway, your ${T.container} is left as it was.`,
            }}
          />
        )}
      </div>
    );
  }
  return (
    <div className="usage">
      <p className="usage-figures">
        {size(usage.usedBytes)} used of {size(usage.regionBytes)}
      </p>
      <div
        className={usage.full ? 'bar full' : usage.warn ? 'bar warn' : 'bar'}
        role="img"
        aria-label={`This ${T.journal} is ${String(percent)} per cent full`}
      >
        <div className="fill" style={{ width: `${String(Math.min(100, percent))}%` }} />
      </div>
      {usage.full ? (
        <p className="warn">
          This {T.journal} is full. Make the {T.container} bigger to save more.
        </p>
      ) : (
        <p className={usage.warn ? 'warn' : 'hint'}>
          Approximately {size(usage.headroomBytes)} available.
        </p>
      )}
      <div className="row">
        {offerResize && (
          <button className="secondary" onClick={() => setAsking(true)}>
            Make the {T.container} bigger…
          </button>
        )}
      </div>
    </div>
  );
}
