import { useId, useState } from 'react';
import { T } from './terms.js';

export function openWebLink(href: string): void {
  window.open(href, '_blank', 'noopener,noreferrer');
}

export function isWebLink(href: string | null | undefined): href is string {
  return typeof href === 'string' && /^(https?:|mailto:)/i.test(href.trim());
}

export function LinkQuestion({
  href,
  onAnswer,
  canStopAsking = true,
}: {
  readonly href: string;
  readonly canStopAsking?: boolean;
  readonly onAnswer: (answer: { readonly open: boolean; readonly stopAsking: boolean }) => void;
}) {
  const [stopAsking, setStopAsking] = useState(false);
  const heading = useId();
  return (
    <div className="scrim">
      <div
        className="ingest-prompt card link-question"
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onAnswer({ open: false, stopAsking: false });
          }
        }}
      >
        <h2 id={heading}>Open this link?</h2>
        <p>This link leaves {T.App} and opens in your browser.</p>
        <p className="link-question-address">{href}</p>
        {canStopAsking && (
        <label className="choice">
          <input type="checkbox" checked={stopAsking} onChange={(e) => setStopAsking(e.currentTarget.checked)} />
          <span>
            <span className="choice-label">Don&apos;t ask again</span>
            <span className="hint">You can turn this back on in Settings, Privacy.</span>
          </span>
        </label>
        )}
        <div className="row modal-actions">
          <button type="button" className="secondary" onClick={() => onAnswer({ open: false, stopAsking: false })}>
            Cancel
          </button>
          <button type="button" autoFocus onClick={() => onAnswer({ open: true, stopAsking })}>
            Open link
          </button>
        </div>
      </div>
    </div>
  );
}
