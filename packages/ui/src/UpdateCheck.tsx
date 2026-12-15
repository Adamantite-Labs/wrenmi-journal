import { useState } from 'react';

import { copyText } from './copy.js';
import { openWebLink } from './LinkQuestion.js';
import { canCheckForUpdates, checkForUpdates, type UpdateReply } from './transport.js';

export function UpdateCheck() {
  const [checking, setChecking] = useState(false);
  const [reply, setReply] = useState<UpdateReply | null>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  if (!canCheckForUpdates()) return null;

  const check = async (): Promise<void> => {
    setChecking(true);
    setReply(null);
    setCopied(null);
    try {
      setReply((await checkForUpdates()) ?? null);
    } catch {
      setReply({ outcome: 'failed', current: '' });
    } finally {
      setChecking(false);
    }
  };
  const page = reply?.page;

  return (
    <div className="update-check">
      <p>
        <button type="button" className="link" disabled={checking} onClick={() => void check()}>
          {checking ? 'Checking…' : 'Check for updates'}
        </button>
      </p>
      <p role="status" className="update-check-answer">
        {reply?.outcome === 'latest' && 'You have the latest version.'}
        {reply?.outcome === 'newer' && `Version ${reply.latest ?? ''} is available. You have ${reply.current}.`}
        {reply?.outcome === 'failed' && 'Could not check.'}
      </p>
      {page !== undefined && (
        <p className="update-check-page">
          <button type="button" className="link" onClick={() => openWebLink(page)}>
            Open download page
          </button>
          <button type="button" className="link" onClick={() => setCopied(copyText(page))}>
            Copy link
          </button>
          <span role="status">{copied === null ? '' : copied ? 'Link copied.' : 'Could not copy.'}</span>
        </p>
      )}
    </div>
  );
}
