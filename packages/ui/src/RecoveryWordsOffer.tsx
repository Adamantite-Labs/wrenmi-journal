import { useEffect } from 'react';

import { T } from './terms.js';

export const RECOVERY_OFFER_TITLE = 'Make recovery words?';

export function RecoveryWordsOffer({ onMake, onLater }: { onMake: () => void; onLater: () => void }) {
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onLater();
    };
    document.addEventListener('keydown', key);
    return () => document.removeEventListener('keydown', key);
  }, [onLater]);

  return (
    <div className="scrim">
      <div className="ingest-prompt card recovery-offer" role="dialog" aria-modal="true" aria-labelledby="recovery-offer-title">
        <h2 className="confirm-title" id="recovery-offer-title">
          {RECOVERY_OFFER_TITLE}
        </h2>
        <p>{`A forgotten password cannot be reset. Recovery words are 24 words that open this ${T.journal} without it, like a spare key.`}</p>
        <p>Now is a good time to make them. This is asked once.</p>
        <div className="row modal-actions">
          <button type="button" className="secondary" onClick={onLater}>
            Not now
          </button>
          <button type="button" className="emphasis" autoFocus onClick={onMake}>
            Create recovery words
          </button>
        </div>
      </div>
    </div>
  );
}
