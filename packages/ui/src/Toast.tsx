import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

function stack(): HTMLElement {
  let host = document.getElementById('toast-stack');
  if (host === null) {
    host = document.createElement('div');
    host.id = 'toast-stack';
    host.className = 'toast-stack';
    document.body.append(host);
  }
  return host;
}

export function Toast({
  tone,
  mark,
  title,
  children,
  lifeMs,
  onClose,
  compact = false,
  corner = false,
}: {
  tone: 'accent' | 'good' | 'bad' | 'warn';
  mark: ReactNode;
  title: string;
  children?: ReactNode;
  lifeMs: number | null;
  onClose?: () => void;
  compact?: boolean;
  corner?: boolean;
}) {
  const [shown, setShown] = useState(true);
  const [shownFor, setShownFor] = useState(title);
  if (shownFor !== title) {
    setShownFor(title);
    setShown(true);
  }
  const closed = useRef(onClose);
  closed.current = onClose;
  useEffect(() => {
    if (lifeMs === null || !shown) return;
    const timer = setTimeout(() => {
      setShown(false);
      closed.current?.();
    }, lifeMs);
    return () => clearTimeout(timer);
  }, [title, lifeMs, shown]);
  if (!shown) return null;
  const drawn = (
    <div className={`toast ${tone}${compact ? ' compact' : ''}${corner ? ' corner' : ''}`} role="status">
      <span className="toast-mark" aria-hidden="true">
        {mark}
      </span>
      <span className="toast-text">
        <strong>{title}</strong>
        {children}
      </span>
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss"
        onClick={() => {
          setShown(false);
          onClose?.();
        }}
      >
        <svg
          viewBox="0 0 24 24"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M6 6l12 12M18 6L6 18" />
        </svg>
      </button>
    </div>
  );
  return compact ? drawn : createPortal(drawn, stack());
}

export const DoneMark = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path d="M7.8 12.3 10.9 15.4 16.4 9.4" fill="none" stroke="var(--toast-fill)" strokeWidth="2.4" />
  </svg>
);

export const WarnMark = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" strokeLinecap="round">
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path d="M12 7v6.2M12 16.8v.1" fill="none" stroke="var(--toast-fill)" strokeWidth="2.4" />
  </svg>
);

export const FailMark = () => (
  <svg viewBox="0 0 24 24" width="24" height="24" strokeLinecap="round">
    <circle cx="12" cy="12" r="10" fill="currentColor" />
    <path d="M8.8 8.8l6.4 6.4M15.2 8.8l-6.4 6.4" fill="none" stroke="var(--toast-fill)" strokeWidth="2.4" />
  </svg>
);
