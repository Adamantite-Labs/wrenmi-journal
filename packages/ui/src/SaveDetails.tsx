import { useState } from 'react';

import { canSaveDiagnostics, saveDiagnostics } from './transport.js';

const SAID: Readonly<Record<string, string>> = {
  saved: 'Details saved.',
  failed: 'The details could not be saved.',
  refused: 'The details could not be saved.',
};

export function SaveDetails() {
  const [said, setSaid] = useState('');
  if (!canSaveDiagnostics()) return null;
  return (
    <span className="save-details">
      <button
        type="button"
        className="link"
        onClick={() => {
          setSaid('');
          void saveDiagnostics()?.then((reply) => setSaid(SAID[reply] ?? ''));
        }}
      >
        Save details…
      </button>
      {said === '' ? null : <span role="status"> {said}</span>}
    </span>
  );
}
