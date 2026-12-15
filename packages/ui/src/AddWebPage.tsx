import { useId, useState } from 'react';

import { T } from './terms.js';
import type { WebPageAnswer, WebPageRefusal } from './transport.js';

export const REFUSALS: Readonly<Record<WebPageRefusal, string>> = {
  address: 'Only web addresses that start with https:// can be added — not this computer or your own network.',
  unreachable: 'The site did not answer, or answered with an error. Check the address and try again.',
  timeout: 'The site took too long to answer. Try again later.',
  'too-large': 'The page is too large to keep.',
  'not-a-page': 'That address is a file, not a web page. Download it, then use Attach › File.',
  'not-a-picture': 'The site did not answer with a page.',
  script:
    `This page needs JavaScript, which ${T.App} never runs, so it could not be kept. ` +
    'Save it as a PDF from your browser and use Attach › File.',
  login:
    `This page needs you to sign in or subscribe, and ${T.App} never sends your cookies. ` +
    'Save it as a PDF from your browser, signed in, and use Attach › File.',
  consent:
    'A cookie notice came back instead of the page. Save it as a PDF from your browser and use Attach › File.',
  failed: 'The page could not be made into a PDF.',
};

export function addressOf(typed: string): string {
  const trimmed = typed.trim();
  if (trimmed === '') return '';
  return /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function siteOf(address: string): string | null {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' ? url.hostname : null;
  } catch {
    return null;
  }
}

export function AddWebPage({
  add,
  onAdded,
  onClose,
}: {
  readonly add: (address: string) => Promise<WebPageAnswer>;
  readonly onAdded: (file: File, address: string, choosePages: boolean) => void;
  readonly onClose: () => void;
}) {
  const [typed, setTyped] = useState('');
  const [choosePages, setChoosePages] = useState(false);
  const [state, setState] = useState<{ readonly kind: 'idle' } | { readonly kind: 'working' } | { readonly kind: 'refused'; readonly why: string }>({
    kind: 'idle',
  });
  const heading = useId();
  const address = addressOf(typed);
  const site = siteOf(address);
  const working = state.kind === 'working';

  const submit = (): void => {
    if (site === null) {
      setState({ kind: 'refused', why: REFUSALS.address });
      return;
    }
    setState({ kind: 'working' });
    void add(address).then(
      (answer) => {
        if (!answer.ok) {
          setState({ kind: 'refused', why: REFUSALS[answer.reason] });
          return;
        }
        onAdded(new File([answer.pdf as Uint8Array<ArrayBuffer>], answer.name, { type: 'application/pdf' }), answer.url, choosePages);
        onClose();
      },
      () => setState({ kind: 'refused', why: REFUSALS.failed }),
    );
  };

  return (
    <div className="scrim">
      <form
        className="ingest-prompt card add-web-page"
        noValidate
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        onSubmit={(e) => {
          e.preventDefault();
          if (!working) submit();
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && !working) {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <h2 id={heading}>Add a web page</h2>
        <p>Saves this page as a PDF on this entry, as it looks today, using the site&apos;s print layout where it has one.</p>
        <label className="field">
          <span className="field-label">Address</span>
          <input
            type="text"
            inputMode="url"
            autoFocus
            spellCheck={false}
            placeholder="https://"
            value={typed}
            disabled={working}
            onChange={(e) => {
              setTyped(e.currentTarget.value);
              if (state.kind === 'refused') setState({ kind: 'idle' });
            }}
          />
        </label>
        <p className="hint">
          {site === null ? 'The site' : <strong>{site}</strong>}
          {', and the sites it keeps its pictures and fonts on, will see your internet address and the time. '}
          Nothing is sent from your browser or this {T.journal}, and nothing on the page is run.
        </p>
        <p className="hint">Pages built by JavaScript, and pages behind a login or a cookie notice, cannot be kept this way.</p>
        <label className="choice">
          <input type="checkbox" checked={choosePages} disabled={working} onChange={(e) => setChoosePages(e.currentTarget.checked)} />
          <span>
            <span className="choice-label">Choose which pages to keep</span>
            <span className="hint">Leave out a page of header, or the ads and footer at the end.</span>
          </span>
        </label>
        {state.kind === 'refused' && (
          <p className="failed" role="alert">
            {state.why}
          </p>
        )}
        {working && (
          <p className="hint" role="status">
            Fetching the page and making the PDF…
          </p>
        )}
        <div className="row modal-actions">
          <button type="button" className="secondary" disabled={working} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={working || typed.trim() === ''}>
            Add page
          </button>
        </div>
      </form>
    </div>
  );
}
