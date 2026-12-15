import type { Standing } from './key-safety.js';
import { DoneMark, WarnMark } from './Toast.js';

export function StandingLine({ standing }: { standing: Standing }) {
  const { tone, text } = standing;
  return (
    <p className={`status-line standing-${tone}`}>
      {tone === 'good' && (
        <span className="status-tick" aria-hidden="true">
          <DoneMark />
        </span>
      )}
      {tone === 'warning' && (
        <span className="status-warn" aria-hidden="true">
          <WarnMark />
        </span>
      )}
      <span>{text}</span>
    </p>
  );
}
