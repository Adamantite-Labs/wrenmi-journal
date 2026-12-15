import { useEffect, useRef } from 'react';

import { EncryptedArchive, ReadableExport, type ExportedNotebook } from './Export.js';
import type { Transport } from './transport.js';

export function ExportNotebook({
  notebook,
  transport,
  onClose,
}: {
  readonly notebook: ExportedNotebook;
  readonly transport: Transport;
  readonly onClose: () => void;
}) {
  const closeButton = useRef<HTMLButtonElement>(null);
  useEffect(() => closeButton.current?.focus(), []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="ingest-prompt card export-notebook" role="dialog" aria-modal="true" aria-label={`Export ${notebook.title}`}>
        <header>
          <h2>Export {notebook.title}</h2>
          <p className="hint">The notebook, every notebook inside it, and their entries. Nothing from beside it goes with them.</p>
        </header>
        <EncryptedArchive transport={transport} notebook={notebook} />
        <ReadableExport transport={transport} notebook={notebook} />
        <footer className="entry-history-foot">
          <button ref={closeButton} type="button" className="secondary" onClick={onClose}>
            Close
          </button>
        </footer>
      </div>
    </div>
  );
}
