import type { ReactNode } from 'react';

import { FileKindIcon, fileKindOf } from './file-kinds.js';

const icon = (children: ReactNode) => (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {children}
  </svg>
);

export const VIEWER_ICONS = {
  find: icon(
    <>
      <circle cx="11" cy="11" r="6.5" />
      <path d="M16 16l4 4" />
    </>,
  ),
  copy: icon(
    <>
      <rect x="8" y="8" width="12" height="12" rx="2" />
      <path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2" />
    </>,
  ),
  entry: icon(<path d="M12 5v14M5 12h14" />),
  download: icon(<path d="M12 4v11M7 10l5 5 5-5M5 20h14" />),
  formatted: icon(
    <>
      <path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" />
      <circle cx="12" cy="12" r="2.8" />
    </>,
  ),
  written: icon(<path d="M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14" />),
  up: icon(<path d="M6 15l6-6 6 6" />),
  down: icon(<path d="M6 9l6 6 6-6" />),
  close: icon(<path d="M6 6l12 12M18 6 6 18" />),
  left: icon(<path d="M15 6l-6 6 6 6" />),
  right: icon(<path d="M9 6l6 6-6 6" />),
  tick: icon(<path d="M5 12.5l4.5 4.5L19 7.5" />),
  pages: icon(
    <>
      <rect x="7" y="3" width="13" height="16" rx="2" />
      <path d="M4 7v12a2 2 0 0 0 2 2h10M10.5 8h6M10.5 11.5h6M10.5 15h4" />
    </>,
  ),
} as const;

export function ViewerTool({
  label,
  children,
  disabled,
  pressed,
  onClick,
}: {
  readonly label: string;
  readonly children: ReactNode;
  readonly disabled?: boolean;
  readonly pressed?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <button type="button" className="viewer-tool" aria-label={label} title={label} disabled={disabled} aria-pressed={pressed} onClick={onClick}>
      {children}
    </button>
  );
}

export function ViewerHead({
  name,
  mediaType,
  detail,
  centre,
  tools,
  onClose,
}: {
  readonly name: string;
  readonly mediaType: string;
  readonly detail?: string;
  readonly centre?: ReactNode;
  readonly tools?: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <header className="pdf-preview-head viewer-head">
      <span className="viewer-title">
        <FileKindIcon icon={fileKindOf(mediaType, name).icon} size={20} />
        <span className="viewer-names">
          <span className="pdf-preview-name" title={name}>
            {name}
          </span>
          {detail !== undefined && detail !== '' && <span className="viewer-detail">{detail}</span>}
        </span>
      </span>
      <span className="viewer-centre">{centre}</span>
      <span className="viewer-tools">
        {tools}
        {tools !== undefined && tools !== null && tools !== false && <span className="viewer-rule" aria-hidden="true" />}
        <button type="button" className="viewer-close" autoFocus onClick={onClose}>
          {VIEWER_ICONS.close}
          Close
        </button>
      </span>
    </header>
  );
}
