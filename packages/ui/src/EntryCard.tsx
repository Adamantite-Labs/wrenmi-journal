import { dateText, timeText } from './dates.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import type { EntryLayout, EntrySummary } from '@wrenmi/api-contract';

import { SmallThumb } from './AttachmentImage.js';
import { MarkIcon } from './icons.js';
import { colourOf, type TagColours } from './tags.js';
import type { Transport } from './transport.js';

const MOST_TAGS = 6;

export const dayOf = (ms: number): string => {
  const d = new Date(ms);
  return `${String(d.getFullYear())}-${String(d.getMonth())}-${String(d.getDate())}`;
};

export function startsDay(
  entries: readonly EntrySummary[],
  dated: (entry: EntrySummary) => number,
): boolean[] {
  const days = entries.map((entry) => dayOf(dated(entry)));
  return days.map((day, at) => at === 0 || day !== days[at - 1]);
}

export function EntryCard({
  entry,
  at,
  showDate,
  snippet,
  transport,
  layout = 'detailed',
}: {
  entry: EntrySummary;
  at: number;
  showDate: boolean;
  snippet?: string | undefined;
  transport: Transport;
  layout?: EntryLayout;
}) {
  const when = new Date(at);
  const month = when.toLocaleString(undefined, { month: 'short' }).toUpperCase();
  const day = when.toLocaleString(undefined, { day: '2-digit' });
  const time = (
    <span className="when">
      <span className="sr-only">{when.toLocaleDateString(undefined, { dateStyle: 'full' })}, </span>
      {timeText(at)}
    </span>
  );
  if (layout === 'compact') {
    return (
      <span className="entry-text">
        <span className="entry-title">
          <MarkIcon icon={entry.icon} size={14} />
          {entry.title === '' ? 'Untitled' : entry.title}
        </span>
        {snippet !== undefined && <span className="card-excerpt snippet">{snippet}</span>}
        <span className="card-meta">
          <span className="card-line" aria-hidden="true">{dateText(at)}</span>
          <span className="card-dot" aria-hidden="true">•</span>
          {time}
        </span>
      </span>
    );
  }
  const text = snippet ?? entry.excerpt;
  return (
    <>
      <span className="card-date" aria-hidden="true">
        {showDate && (
          <>
            <span className="card-month">{month}</span>
            <span className="card-day">{day}</span>
            <span className="card-year">{String(when.getFullYear())}</span>
          </>
        )}
      </span>
      <span className="entry-text">
        <span className="entry-title">
          <MarkIcon icon={entry.icon} size={14} />
          {entry.title === '' ? 'Untitled' : entry.title}
        </span>
        {text !== '' && (
          <span className={snippet === undefined ? 'card-excerpt' : 'card-excerpt snippet'}>{text}</span>
        )}
        <span className="card-meta">{time}</span>
      </span>
      {entry.thumbnail !== null && <SmallThumb transport={transport} blobId={entry.thumbnail} />}
    </>
  );
}

export function TagStrip({
  tags: own,
  fileTags = [],
  colours,
}: {
  tags: readonly string[];
  fileTags?: readonly string[];
  colours: TagColours;
}) {
  const tags = [...own, ...fileTags];
  const strip = useRef<HTMLSpanElement>(null);
  const [cut, setCut] = useState(tags.length > MOST_TAGS);

  const measure = () => {
    const box = strip.current;
    if (box === null) return;
    setCut(tags.length > MOST_TAGS || box.scrollWidth > box.clientWidth + 1);
  };
  useLayoutEffect(measure);
  useEffect(() => {
    const box = strip.current;
    if (box === null || typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver(measure);
    watch.observe(box);
    return () => watch.disconnect();
  }, [tags.join('\u0000')]);

  return (
    <span ref={strip} className={cut ? 'card-tags cut' : 'card-tags'}>
      {tags.slice(0, MOST_TAGS).map((tag, i) => {
        const fromFile = i >= own.length;
        return (
          <span
            key={`${fromFile ? 'file:' : ''}${tag}`}
            className={fromFile ? 'card-tag from-file' : 'card-tag'}
            data-colour={colourOf(colours, tag)}
            {...(fromFile ? { title: 'From a file in this entry' } : {})}
          >
            {tag}
          </span>
        );
      })}
    </span>
  );
}
