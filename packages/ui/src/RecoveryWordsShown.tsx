import { useId, useState, type ReactNode } from 'react';

import { copyText } from './copy.js';
import { KeyClose } from './key-screens.js';
import { T } from './terms.js';

export function threePositions(count: number, random: (n: number) => Uint32Array = (n) => crypto.getRandomValues(new Uint32Array(n))): number[] {
  const chosen = new Set<number>();
  while (chosen.size < Math.min(3, count)) chosen.add(random(1)[0]! % count);
  return [...chosen].sort((a, b) => a - b);
}

const same = (typed: string, word: string): boolean => typed.trim().toLowerCase() === word.toLowerCase();

export function RecoveryWordsShown({
  words,
  label,
  intro,
  doneLabel = 'Done',
  onDone,
  onCancel,
  cancelLabel = 'Cancel',
  onClose,
}: {
  words: readonly string[];
  label?: string;
  intro?: ReactNode;
  doneLabel?: string;
  onDone: () => void;
  onCancel?: () => void;
  cancelLabel?: string;
  onClose?: () => void;
}) {
  const id = useId();
  const [checking, setChecking] = useState(false);
  const [copied, setCopied] = useState<'yes' | 'no' | null>(null);
  const [asked] = useState(() => threePositions(words.length));
  const [typed, setTyped] = useState<string[]>(['', '', '']);
  const [tried, setTried] = useState(false);
  const wrong = asked.filter((at, i) => !same(typed[i] ?? '', words[at] ?? ''));
  const title = label === undefined ? 'Your recovery words' : `Recovery words for ${label}`;

  return (
    <div className="scrim">
      <div
        className="ingest-prompt card recovery-words-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        onKeyDown={(event) => {
          if (event.key === 'Escape') (onClose ?? onCancel)?.();
        }}
      >
        {onClose !== undefined && <KeyClose disabled={false} onClose={onClose} />}
        <h2 id={`${id}-title`} className="confirm-title">
          {title}
        </h2>
        {!checking ? (
          <>
            {intro !== undefined && <div className="recovery-words-intro">{intro}</div>}
            <p className="warn">Write these down now, in order. They are not shown again, and {T.App} does not keep them.</p>
            <ol className="recovery-words selectable" aria-label="Recovery words, in order">
              {words.map((word, index) => (
                <li key={index}>
                  <span className="recovery-word-number" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>{word}</span>
                </li>
              ))}
            </ol>
            <p className="hint">{`Keep them somewhere safe, away from this computer: whoever has them can open this ${T.journal}, and learns that it exists.`}</p>
            <div className="row">
              <button
                type="button"
                className="secondary"
                onClick={() => setCopied(copyText(words.join(' ')) ? 'yes' : 'no')}
              >
                {copied === 'yes' ? 'Copied ✓' : 'Copy all'}
              </button>
              {copied !== null && (
                <span className={copied === 'yes' ? 'hint' : 'failed'} role="status">
                  {copied === 'yes' ? 'Copied. Clipboard clears in 30 seconds.' : 'Could not copy. Select the words instead.'}
                </span>
              )}
            </div>
            <div className="password-confirm-actions">
              {onCancel !== undefined && (
                <button type="button" className="secondary" onClick={onCancel}>
                  {cancelLabel}
                </button>
              )}
              <button type="button" className="emphasis" onClick={() => setChecking(true)}>
                Next
              </button>
            </div>
          </>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              setTried(true);
              if (wrong.length === 0) onDone();
            }}
          >
            <p>To check you have them, type these three words.</p>
            {asked.map((at, i) => (
              <label key={at}>
                Word {at + 1}
                <input
                  type="text"
                  autoComplete="off"
                  spellCheck={false}
                  autoCapitalize="off"
                  value={typed[i]}
                  aria-invalid={tried && wrong.includes(at)}
                  onChange={(event) => {
                    const next = [...typed];
                    next[i] = event.target.value;
                    setTyped(next);
                  }}
                />
              </label>
            ))}
            {tried && wrong.length > 0 && (
              <p className="failed" role="alert">
                {wrong.length === 1 ? `That is not word ${String(wrong[0]! + 1)}.` : `Those are not words ${wrong.map((at) => String(at + 1)).join(', ')}.`}
              </p>
            )}
            <div className="password-confirm-actions">
              <button
                type="button"
                className="secondary"
                onClick={() => {
                  setChecking(false);
                  setTried(false);
                }}
              >
                Back to the words
              </button>
              <button className="emphasis">{doneLabel}</button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
