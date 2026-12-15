import type { ReactNode } from 'react';
import { useEffect, useState } from 'react';

import type { SecurityKeysResponse } from '@wrenmi/api-contract';

import { copyRecoveryCard } from './copy.js';
import { call, canSaveFormatDocument, saveFormatDocument, type Transport } from './transport.js';
import { RECOVERY_CARD } from './recovery-card.js';
import { Disclosure } from './Settings.js';
import { T } from './terms.js';
import { dateText } from './dates.js';

export function LongTermAccess({
  heading: Heading = 'h4',
  children,
}: {
  heading?: 'h2' | 'h4';
  children: ReactNode;
}) {
  const [said, setSaid] = useState<'copied' | 'not-copied' | 'saved' | 'not-saved' | null>(null);
  const [saving, setSaving] = useState(false);
  return (
    <article className="card long-term-access">
      <Heading>Long-term access</Heading>
      {children}
      <div className="row recovery-actions">
        <button
          type="button"
          className="secondary"
          onClick={() => setSaid(copyRecoveryCard() ? 'copied' : 'not-copied')}
        >
          Copy format documentation
        </button>
        {canSaveFormatDocument() && (
          <button
            type="button"
            className="secondary"
            disabled={saving}
            onClick={() => {
              const asked = saveFormatDocument(RECOVERY_CARD);
              if (asked === undefined) return;
              setSaid(null);
              setSaving(true);
              void asked.then(
                (outcome) => {
                  setSaving(false);
                  if (outcome === 'saved') setSaid('saved');
                  else if (outcome !== 'cancelled') setSaid('not-saved');
                },
                () => {
                  setSaving(false);
                  setSaid('not-saved');
                },
              );
            }}
          >
            Save as text file…
          </button>
        )}
        {said !== null && (
          <span className="hint" role="status">
            {said === 'copied'
              ? 'Copied.'
              : said === 'saved'
                ? 'Saved.'
                : said === 'not-saved'
                  ? 'It could not be saved there. Try another place.'
                  : 'It could not be copied. Open it below and select the text instead.'}
          </span>
        )}
      </div>
      <Disclosure summary="View format documentation">
        <pre className="recovery-card">{RECOVERY_CARD}</pre>
      </Disclosure>
    </article>
  );
}

export function WhatOpensIt({ transport }: { transport: Transport }) {
  const [state, setState] = useState<SecurityKeysResponse | null>(null);
  useEffect(() => {
    let live = true;
    call<SecurityKeysResponse>(transport, 'GET', '/vault/keys').then(
      (got) => {
        if (live) setState(got);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [transport]);
  if (state === null) return null;
  const keys = state.keys;
  return (
    <div className="ways-in">
      <p className="hint">This {T.journal} opens with:</p>
      <ul>
        {keys.length === 0 ? (
          <li>
            <strong>Its password</strong>
          </li>
        ) : (
          <li>
            <strong>Its password and one of its security keys</strong>
            <ul>
              {keys.map((key) => (
                <li key={key.id}>
                  <strong>{key.name ?? 'Security key'}</strong>
                  <span className="hint">
                    {' '}
                    added {dateText(key.addedAt)}, {key.touchOnly ? 'a touch alone' : 'with its PIN'}
                  </span>
                </li>
              ))}
            </ul>
          </li>
        )}
        {state.recoveryWords && (
          <li>
            <strong>Its recovery words</strong>
            <span className="hint">, on their own</span>
          </li>
        )}
      </ul>
      <p className="hint">With the format documentation and one of these, it can be opened without {T.App}.</p>
    </div>
  );
}
