import { Fragment, useId } from 'react';

import { Branch } from './Pinned.js';

export interface EditItem {
  readonly label: string;
  readonly onSelect: () => void;
  readonly disabled?: boolean;
  readonly apart?: boolean;
  readonly detail?: string;
}

export function EditBranch({
  items,
  open,
  setOpen,
}: {
  readonly items: readonly (EditItem | false | null | undefined)[];
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
}) {
  const shown = items.filter((item): item is EditItem => typeof item === 'object' && item !== null);
  if (shown.length === 0) return null;
  const blocked = shown.every((item) => item.disabled === true);
  const first = shown.find((item) => item.disabled !== true);
  return (
    <Branch label="Edit" open={open} setOpen={setOpen} disabled={blocked}>
      {shown.map((item, at) => (
        <Fragment key={item.label}>
          {item.apart === true && at > 0 && <hr role="separator" />}
          <button
            type="button"
            role="menuitem"
            className={item.detail === undefined ? undefined : 'with-detail'}
            disabled={item.disabled}
            autoFocus={item === first}
            onClick={item.onSelect}
          >
            {item.label}
            {item.detail !== undefined && <span className="menu-detail">{item.detail}</span>}
          </button>
        </Fragment>
      ))}
    </Branch>
  );
}

export function closeBranchOnHover(setOpen: (open: boolean) => void) {
  return (event: React.MouseEvent<HTMLElement>): void => {
    if ((event.target as Element).closest('.menu-branch') === null) setOpen(false);
  };
}

export interface ReduceChoice {
  readonly key: string;
  readonly label: string;
  readonly keeps: string;
  readonly result?: string;
  readonly disabled?: boolean;
}

export function ReduceSizeDialog({
  name,
  what,
  choices,
  said = [],
  onPick,
  onClose,
}: {
  readonly name: string;
  readonly what: string;
  readonly choices: readonly ReduceChoice[];
  readonly said?: readonly string[];
  readonly onPick: (key: string) => void;
  readonly onClose: () => void;
}) {
  const heading = useId();
  const first = choices.find((choice) => choice.disabled !== true);
  return (
    <div className="scrim">
      <div
        className="ingest-prompt card reduce-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={heading}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') onClose();
        }}
      >
        <h2 id={heading}>Reduce file size</h2>
        <p className="hint file-details-for" title={name}>
          {name}
        </p>
        <p>{what}</p>
        {choices.length > 0 && (
          <div className="reduce-choices">
            {choices.map((choice) => (
              <button
                key={choice.key}
                type="button"
                className="reduce-choice"
                disabled={choice.disabled}
                autoFocus={choice === first}
                onClick={() => onPick(choice.key)}
              >
                <span className="reduce-name">
                  {choice.label}{' '}
                  <span className="reduce-keeps">· {choice.keeps}</span>
                </span>
                {choice.result !== undefined && <span className="reduce-result">{choice.result}</span>}
              </button>
            ))}
          </div>
        )}
        {said.map((line) => (
          <p key={line} className="hint">
            {line}
          </p>
        ))}
        <p className="hint">This cannot be undone.</p>
        <div className="row">
          <button type="button" className="secondary" {...(first === undefined ? { autoFocus: true } : {})} onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
