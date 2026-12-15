import { useEffect, useState } from 'react';

import {
  CANNOT_BE_COUNTED,
  CLOSES_THE_APP,
  NOTHING_OF_OURS,
  ONLY_DURABLE_IF_YOU_STOP,
  dataDirectoryLine,
  fileMeaning,
  whatStays,
} from './leaving.js';
import { dateTime, size } from './format.js';
import type { ReactNode } from 'react';

import type { HostPlatform } from './host-artifacts.js';
import { Disclosure } from './Settings.js';
import { hostFacts, leaveMachine, leavePlan, type LeaveOutcome } from './transport.js';
import { T } from './terms.js';

export function LocalData({
  containerPath,
  refresh,
  children,
}: {
  containerPath?: string | undefined;
  refresh?: unknown;
  children?: ReactNode;
}) {
  const [plan, setPlan] = useState<LeaveOutcome | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [platform, setPlatform] = useState<HostPlatform>('other');

  const paths = containerPath === undefined ? [] : [containerPath];

  useEffect(() => {
    void leavePlan(containerPath === undefined ? [] : [containerPath])?.then(setPlan);
  }, [containerPath, refresh]);

  useEffect(() => {
    void hostFacts()?.then((facts) => setPlatform(facts.platform));
  }, []);

  return (
    <>
      <article className="card leave-machine">
        <h4>What {T.App} stores locally</h4>
        <p className="hint">
          {T.App} keeps a small amount of app information on this computer, outside your{' '}
          {T.container}.
        </p>
        {plan === null ? (
          <p className="hint">Looking…</p>
        ) : plan.inventory.files.length === 0 && plan.inventory.recentEntries === 0 ? (
          <p className="hint">{NOTHING_OF_OURS}</p>
        ) : (
          <dl className="stored">
            {plan.inventory.files.map((file) => (
              <div key={file.name}>
                <dt>{fileMeaning(file.name)}</dt>
                <dd>
                  {size(file.bytes)} · Last updated {dateTime(file.modified)}
                </dd>
              </div>
            ))}
            {plan.inventory.dataDirectoryBytes !== null && (
              <div>
                <dt>{T.App}’s folder on this computer, in total</dt>
                <dd>{size(plan.inventory.dataDirectoryBytes)}</dd>
              </div>
            )}
            {plan.inventory.recentEntries > 0 && (
              <div>
                <dt>
                  {plan.inventory.recentEntries === 1
                    ? `Recent-files entry for this ${T.container}`
                    : `Recent-files entries for this ${T.container}`}
                </dt>
                <dd>
                  {plan.inventory.recentEntries}{' '}
                  {plan.inventory.recentEntries === 1 ? 'entry' : 'entries'}
                </dd>
              </div>
            )}
          </dl>
        )}
      </article>

      <article className="card">
        <h4>Clean up this computer</h4>
        <p>
          <strong>Nothing here deletes or changes your {T.container} or the {T.journals} in it.</strong>
        </p>
        {children}
        <section className="setting-action cleanup-option" aria-label={`Remove ${T.App} data from this computer`}>
          <div>
            <h5>Remove {T.App} data from this computer</h5>
            <span className="hint">
              Removes the local information {T.App} created on this computer, including its
              recent-files entry, window size and position, and installation identifier.
            </span>
            <span className="hint">Your {T.container} file is not changed or deleted.</span>
            <span className="hint">{ONLY_DURABLE_IF_YOU_STOP}</span>
          </div>
          <button className="secondary" onClick={() => setConfirming(true)}>
            Remove local {T.App} data…
          </button>
        </section>

        <Disclosure summary={`What ${T.App} cannot remove`}>
          <p className="hint">
            {T.App} can remove data that it created and can access. Your operating system or other
            apps may keep separate records that {T.App} cannot control:
          </p>
          <ul className="hint">
            <li>system and application logs</li>
            <li>app-launch history</li>
            <li>terminal or shell history</li>
            <li>temporary system information</li>
            <li>backups or snapshots</li>
            <li>records created by other applications</li>
          </ul>
          <p className="hint">
            These records belong to your operating system or other software, so {T.App} cannot
            reliably find or remove them.
          </p>
          <Disclosure summary="Details for this computer">
            <ul className="hint">
              {CANNOT_BE_COUNTED.map((item) => (
                <li key={item}>{item}</li>
              ))}
              {whatStays(platform).map((item) => (
                <li key={item}>{item}</li>
              ))}
            </ul>
          </Disclosure>
        </Disclosure>
      </article>

      {confirming && (
        <div className="scrim">
          <div
            className="ingest-prompt card"
            role="dialog"
            aria-modal="true"
            aria-label={`Remove ${T.App} data from this computer`}
          >
            <h2 className="confirm-title">Remove {T.App} data from this computer?</h2>
            <p>
              This removes {T.App}&rsquo;s local application data from this computer and then
              closes the application.
            </p>
            <p>Your {T.container} is not deleted or changed.</p>
            <p className="hint">{CLOSES_THE_APP}</p>
            {plan !== null && <p className="hint">{dataDirectoryLine(plan.dataDirectory)}</p>}
            <div className="row modal-actions">
              <button className="secondary" data-escape disabled={busy} onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                className="danger"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void leaveMachine(paths);
                }}
              >
                {busy ? 'Removing…' : `Remove and close ${T.App}`}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
