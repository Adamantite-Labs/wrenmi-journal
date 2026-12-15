function Stick({ sparks }: { sparks?: 'left' | 'right' }) {
  return (
    <>
      <g transform="rotate(40 32 34)">
        <rect x="23" y="22" width="18" height="30" rx="8" />
        <path d="M27 22v-11h10v11" />
        <path d="M30 15h1M33 15h1" />
        <circle className="key-art-accent" cx="32" cy="42" r="3.5" />
      </g>
      {sparks === 'left' && <path d="M16 17l-3-5M12 22l-6-3M11 28H4" />}
      {sparks === 'right' && <path d="M46 7l2-5M50 11l5-3M52 16h6" />}
    </>
  );
}

function Art({ children, label }: { children: React.ReactNode; label: string }) {
  return (
    <svg className={`key-art key-art-${label}`} viewBox="0 0 64 64" width="140" height="140" aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

export function ConnectArt() {
  return (
    <Art label="connect">
      <Stick sparks="left" />
    </Art>
  );
}

export function FoundArt() {
  return (
    <Art label="found">
      <Stick />
      <circle className="key-art-badge" cx="47" cy="47" r="10" />
      <path className="key-art-good" d="M42.5 47.5l3 3 6-6.5" />
    </Art>
  );
}

export function TouchArt() {
  return (
    <Art label="touch">
      <Stick sparks="right" />
      <circle className="key-art-ring" cx="27" cy="42" r="7" />
      <g className="key-art-hand" transform="translate(20 39) scale(1.1)" strokeWidth="1.8">
        <path d="M18 11a2 2 0 1 1 4 0v3a8 8 0 0 1-8 8h-2c-2.8 0-4.5-.86-5.99-2.34l-3.6-3.6a2 2 0 0 1 2.83-2.82L7 15" />
        <path d="M10 9.5V4a2 2 0 0 0-2-2a2 2 0 0 0-2 2v10" />
        <path d="M14 10V9a2 2 0 0 0-2-2a2 2 0 0 0-2 2v1" />
        <path d="M18 11v-1a2 2 0 0 0-2-2a2 2 0 0 0-2 2" />
      </g>
    </Art>
  );
}

export function OpenedArt() {
  return (
    <Art label="opened">
      <circle className="key-art-good" cx="32" cy="32" r="22" />
      <path className="key-art-good" d="M22 33l7 7 13-14" />
    </Art>
  );
}

export function Spinner() {
  return <span className="key-spinner" aria-hidden="true" />;
}

export function RefreshIcon() {
  return (
    <svg className="key-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8M21 3v5h-5M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16M8 16H3v5" />
    </svg>
  );
}

export function CrossIcon() {
  return (
    <svg className="key-icon" viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false">
      <path d="M18 6 6 18M6 6l12 12" />
    </svg>
  );
}
