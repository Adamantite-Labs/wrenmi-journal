import type { ReactNode } from 'react';

export function Callout({
  tone,
  title,
  children,
  aside,
  list,
}: {
  tone: 'warn' | 'info';
  title: string;
  children?: ReactNode;
  aside?: ReactNode;
  list?: readonly string[];
}) {
  return (
    <div className={`callout callout-${tone}`} role="note">
      <span className="callout-mark" aria-hidden="true">
        {tone === 'warn' ? '!' : 'i'}
      </span>
      <div className="callout-body">
        <p className="callout-title">{title}</p>
        {children !== undefined && <p className="callout-text">{children}</p>}
        {list !== undefined && (
          <ul className="callout-list">
            {list.map((point) => (
              <li key={point}>{point}</li>
            ))}
          </ul>
        )}
        {aside !== undefined && <p className="callout-aside">{aside}</p>}
      </div>
    </div>
  );
}
