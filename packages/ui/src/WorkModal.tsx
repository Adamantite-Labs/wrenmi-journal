import { useId } from 'react';

import { TouchNowNotice } from './key-screens.js';
import { T } from './terms.js';

export interface Work {
  readonly title: string;
  readonly lead: string;
  readonly steps: readonly string[];
  readonly step: number;
  readonly ifInterrupted: string;
  readonly progress?: { readonly done: number; readonly total: number; readonly say?: string };
}

export function sayProgress(progress: { readonly done: number; readonly total: number }): string {
  const total = Math.max(progress.total, progress.done);
  return `${progress.done.toLocaleString()} of ${total.toLocaleString()}`;
}

export function WorkModal({ work }: { work: Work }) {
  const id = useId();
  const count = work.steps.length;
  const step = Math.min(Math.max(work.step, 0), count - 1);
  return (
    <div className="scrim">
      <div
        className="ingest-prompt card work-modal"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-lead ${id}-warn`}
      >
        <div className="work-head">
          <span className="work-mark" aria-hidden="true" />
          <h2 id={`${id}-title`} className="confirm-title">
            {work.title}
          </h2>
          <p id={`${id}-lead`} className="hint">
            {work.lead}
          </p>
        </div>

        <TouchNowNotice />

        {work.progress !== undefined ? (
          <div
            className="work-bar"
            role="progressbar"
            aria-label="Progress"
            aria-valuemin={0}
            aria-valuemax={Math.max(work.progress.total, work.progress.done)}
            aria-valuenow={work.progress.done}
            aria-valuetext={work.progress.say ?? sayProgress(work.progress)}
          >
            <span
              className="work-done"
              style={{
                width: `${String((work.progress.done / Math.max(work.progress.total, work.progress.done, 1)) * 100)}%`,
              }}
            />
          </div>
        ) : (
        <div
          className="work-bar"
          role="progressbar"
          aria-label="Progress"
          aria-valuemin={0}
          aria-valuemax={count}
          aria-valuenow={step}
          aria-valuetext={`Step ${String(step + 1)} of ${String(count)}: ${work.steps[step] ?? ''}`}
        >
          <span className="work-done" style={{ width: `${String((step / count) * 100)}%` }} />
          <span
            className="work-now"
            style={{
              left: `${String((step / count) * 100)}%`,
              width: `${String(100 / count)}%`,
            }}
          />
        </div>
        )}

        {count > 1 && (
          <ol className="work-steps">
            {work.steps.map((label, at) => (
              <li key={label} className={at < step ? 'done' : at === step ? 'now' : 'later'}>
                <span className="work-step-mark" aria-hidden="true">
                  {at < step ? '✓' : ''}
                </span>
                {label}
                {at === step && <span className="sr-only"> (in progress)</span>}
              </li>
            ))}
          </ol>
        )}

        <div id={`${id}-warn`} className="work-warn">
          <strong>Keep {T.App} open until this finishes.</strong>
          <p>
            Keep your computer awake, too.{' '}
            {work.ifInterrupted}
          </p>
        </div>
      </div>
    </div>
  );
}

export const STOPPING_IS_THE_RISK =
  'Stopping it part-way is the one way this could go wrong, so let it finish.';
