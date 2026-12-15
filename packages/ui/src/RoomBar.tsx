import { useEffect, useRef, useState } from 'react';

import type { VaultUsageResponse } from '@wrenmi/api-contract';

import { T } from './terms.js';
import type { Transport } from './transport.js';
import { useUsage } from './Usage.js';

export const NEARLY_FULL_FRACTION = 0.9;

export type RoomLevel = 0 | 1 | 2 | 3;

export function roomLevel(usage: Pick<VaultUsageResponse, 'fraction' | 'warn' | 'full'>): RoomLevel {
  if (usage.full) return 3;
  if (usage.fraction >= NEARLY_FULL_FRACTION) return 2;
  if (usage.warn) return 1;
  return 0;
}

export function roomWords(level: RoomLevel, percent: number, crossed: boolean): { title: string; detail: string } {
  if (level === 3) {
    return {
      title: `This ${T.journal} is full.`,
      detail: 'Nothing more can be added to it until it has more room.',
    };
  }
  const now = crossed ? 'now ' : '';
  if (level === 2) {
    return {
      title: `This ${T.journal} is ${now}nearly full: ${String(percent)}%.`,
      detail: 'Make room soon, or new entries and files will be refused.',
    };
  }
  return {
    title: `This ${T.journal} is ${now}${String(percent)}% full.`,
    detail: 'It needs more room to keep growing.',
  };
}

export function RoomBar({
  transport,
  revision,
  onFreeUp,
  onMakeBigger,
  onOpenStorage,
}: {
  readonly transport: Transport;
  readonly revision: number;
  readonly onFreeUp: () => void;
  readonly onMakeBigger: () => void;
  readonly onOpenStorage: () => void;
}) {
  const usage = useUsage(transport, revision);
  const level = usage === null ? 0 : roomLevel(usage);
  const [dismissed, setDismissed] = useState<RoomLevel>(0);
  const [crossed, setCrossed] = useState(false);
  const last = useRef<RoomLevel | null>(null);

  useEffect(() => {
    if (usage === null) return;
    const was = last.current;
    last.current = level;
    if (was !== null && level > was) {
      setCrossed(true);
      setDismissed(0);
    }
  }, [usage, level]);

  if (usage === null || level === 0 || level <= dismissed) return null;
  const words = roomWords(level, Math.round(usage.fraction * 100), crossed);

  return (
    <div
      className={level === 3 ? 'room-bar urgent full' : level === 2 ? 'room-bar urgent' : 'room-bar'}
      role={crossed || level === 3 ? 'alert' : 'status'}
      aria-label={`How full this ${T.journal} is`}
    >
      <p>
        <button type="button" className="link room-bar-open" onClick={onOpenStorage}>
          <strong>{words.title}</strong>
        </button>{' '}
        <span>{words.detail}</span>
      </p>
      <div className="room-bar-actions">
        <button type="button" onClick={onFreeUp}>
          Free up space…
        </button>
        <button type="button" className="secondary" onClick={onMakeBigger}>
          Make the {T.container} bigger…
        </button>
        <button
          type="button"
          className="room-bar-dismiss"
          aria-label="Dismiss until it is fuller"
          title="Dismiss until it is fuller"
          onClick={() => {
            setDismissed(level);
            setCrossed(false);
          }}
        >
          ×
        </button>
      </div>
    </div>
  );
}
