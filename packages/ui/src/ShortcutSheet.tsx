import { useEffect, useRef } from 'react';

import type { Shortcuts } from '@wrenmi/api-contract';

import { FIXED_KEYS, SHORTCUT_GROUPS, SHORTCUT_LABELS, keysOf, sayKey, type ShortcutGroupIcon } from './shortcuts.js';

export function Keys({ binding }: { binding: string }) {
  if (binding === '') return <span className="hint">No key</span>;
  return (
    <span className="keys" aria-label={sayKey(binding)}>
      {keysOf(binding).map((key, at) => (
        <kbd key={at} aria-hidden="true">
          {key}
        </kbd>
      ))}
    </span>
  );
}

const GROUP_MARKS: Readonly<Record<ShortcutGroupIcon, readonly string[]>> = {
  lock: ['M6.5 11h11a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 18.5v-6A1.5 1.5 0 0 1 6.5 11Z', 'M8 11V7.5a4 4 0 0 1 8 0V11'],
  list: ['M9 6h11', 'M9 12h11', 'M9 18h11', 'M4.5 6h.01', 'M4.5 12h.01', 'M4.5 18h.01'],
  pencil: ['M4 20h4L19 9a2.12 2.12 0 0 0-3-3L5 17v3Z', 'M14.5 7.5l2 2'],
  help: ['M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18Z', 'M9.6 9.3a2.5 2.5 0 1 1 3.4 2.6c-.6.3-1 .8-1 1.4v.4', 'M12 17h.01'],
};

export function GroupIcon({ icon }: { icon: ShortcutGroupIcon }) {
  return (
    <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none"
         stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {GROUP_MARKS[icon].map((d) => (
        <path key={d} d={d} />
      ))}
    </svg>
  );
}

export function ShortcutSheet({
  bindings,
  onClose,
  onChange,
}: {
  bindings: Shortcuts;
  onClose: () => void;
  onChange?: (() => void) | undefined;
}) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
  }, []);
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="scrim" onClick={(event) => event.target === event.currentTarget && onClose()}>
      <div className="ingest-prompt card shortcut-sheet" role="dialog" aria-modal="true" aria-label="Keyboard shortcuts">
        <header className="shortcut-sheet-head">
          <h2>Keyboard shortcuts</h2>
          <p>
            Press <Keys binding={bindings.shortcuts} /> to open or close this list.
          </p>
        </header>
        <div className="shortcut-sheet-body">
          {SHORTCUT_GROUPS.map((group) => (
            <section key={group.title} aria-label={group.title}>
              <h3>{group.title}</h3>
              <dl className="shortcut-keys">
                {group.actions.map((action) => (
                  <div key={action}>
                    <dt>{SHORTCUT_LABELS[action]}</dt>
                    <dd>
                      <Keys binding={bindings[action]} />
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <section aria-label="Always">
            <h3>Always</h3>
            <dl className="shortcut-keys">
              {FIXED_KEYS.map((fixed) => (
                <div key={fixed.label}>
                  <dt>{fixed.label}</dt>
                  <dd>
                    <Keys binding={fixed.key} />
                  </dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
        <div className="password-confirm-actions">
          {onChange !== undefined && (
            <button type="button" className="secondary" onClick={onChange}>
              Change shortcuts
            </button>
          )}
          <button type="button" className="emphasis" ref={close} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
