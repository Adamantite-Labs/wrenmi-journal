import { dateFormats, dayText, timeText } from './dates.js';
import { usePanelDismiss } from './keyboard.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { EntrySummary, FieldDefinition, FieldRole, FieldValue, ListEntriesResponse, ListFieldsResponse } from '@wrenmi/api-contract';

import { call, type Transport } from './transport.js';

export function dayOf(at: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${String(at.getFullYear())}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

export function dayAfter(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return dayOf(new Date(y, m - 1, d + days));
}

export function splitDue(due: string): { readonly day: string; readonly time: string | null } {
  const [day = due, time] = due.split('T');
  return { day, time: time === undefined || time === '' ? null : time };
}

export function dueText(due: string, options: { year?: boolean } = {}): string {
  const { day, time } = splitDue(due);
  const said = dayText(day, options);
  if (time === null) return said;
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const [h, min] = time.split(':').map(Number) as [number, number];
  return `${said}, ${timeText(new Date(y, m - 1, d, h, min).getTime())}`;
}

export function shortDay(due: string): string {
  return dueText(due, { year: false });
}

export function clockOf(at: Date): string {
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

export function untilMidnight(now: Date): number {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  return Math.max(1_000, next.getTime() - now.getTime());
}

export function withoutRoles(
  values: Readonly<Record<string, FieldValue>>,
  fields: readonly FieldDefinition[],
): Record<string, FieldValue> {
  const roles = new Set(fields.filter((f) => f.role != null).map((f) => f.fieldId));
  return Object.fromEntries(Object.entries(values).filter(([id]) => !roles.has(id)));
}

export function roleFields(fields: readonly FieldDefinition[]): Partial<Record<FieldRole, string>> {
  const out: Partial<Record<FieldRole, string>> = {};
  for (const field of fields) if (field.role != null) out[field.role] = field.fieldId;
  return out;
}

export const BUCKETS = ['overdue', 'today', 'week', 'later', 'undated'] as const;
export type Bucket = (typeof BUCKETS)[number];
export const BUCKET_WORDS: Readonly<Record<Bucket, string>> = {
  overdue: 'Overdue',
  today: 'Today',
  week: 'This week',
  later: 'Later',
  undated: 'No date',
};

export function bucketed(entries: readonly EntrySummary[], today: string, now = ''): Record<Bucket, EntrySummary[]> {
  const out: Record<Bucket, EntrySummary[]> = { overdue: [], today: [], week: [], later: [], undated: [] };
  const weekEnd = dayAfter(today, 6);
  for (const entry of entries) {
    const todo = entry.todo;
    if (todo == null || todo.done) continue;
    const { day: due, time } = todo.due === null ? { day: null, time: null } : splitDue(todo.due);
    const late = due === today && time !== null && now !== '' && time <= now;
    const bucket: Bucket =
      due === null ? 'undated' : due < today || late ? 'overdue' : due === today ? 'today' : due <= weekEnd ? 'week' : 'later';
    out[bucket].push(entry);
  }
  for (const list of Object.values(out)) {
    list.sort((a, b) => (a.todo?.due ?? '').localeCompare(b.todo?.due ?? '') || a.title.localeCompare(b.title));
  }
  return out;
}

export function reminderWords(buckets: Record<Bucket, readonly EntrySummary[]>): string | null {
  const today = buckets.today.length;
  const late = buckets.overdue.length;
  if (today === 0 && late === 0) return null;
  const todayWords = today === 0 ? '' : `${String(today)} ${today === 1 ? 'to-do is' : 'to-dos are'} due today`;
  const lateWords = late === 0 ? '' : `${String(late)} ${late === 1 ? 'is' : 'are'} overdue`;
  if (today === 0) return `${String(late)} ${late === 1 ? 'to-do is' : 'to-dos are'} overdue.`;
  return late === 0 ? `${todayWords}.` : `${todayWords}, and ${lateWords}.`;
}

export function TodoStrip({
  fields,
  values,
  onChange,
  focusDue = false,
}: {
  readonly fields: readonly FieldDefinition[];
  readonly values: Readonly<Record<string, FieldValue>>;
  readonly onChange: (fieldId: string, value: FieldValue | null) => void;
  readonly focusDue?: boolean;
}) {
  const roles = roleFields(fields);
  const isTodo = roles.todo !== undefined && values[roles.todo] === true;
  if (!isTodo) return null;

  const done = roles.done !== undefined && values[roles.done] === true;
  const dueValue = roles.due === undefined ? undefined : values[roles.due];
  const due = typeof dueValue === 'string' ? dueValue : '';
  return (
    <div className="todo-strip" role="group" aria-label="To-do">
      <label className="todo-done">
        <input
          type="checkbox"
          checked={done}
          onChange={(event) => {
            if (roles.done !== undefined) onChange(roles.done, event.currentTarget.checked ? true : null);
          }}
        />
        Done
      </label>
      <DueChip
        value={due}
        startOpen={focusDue}
        onPick={(next) => {
          if (roles.due !== undefined) onChange(roles.due, next === '' ? null : next);
        }}
      />
      <button
        type="button"
        className="todo-unmake link"
        onClick={() => {
          for (const id of [roles.todo, roles.done, roles.due]) if (id !== undefined) onChange(id, null);
        }}
      >
        Remove due date
      </button>
    </div>
  );
}

export function DueShelf({
  transport,
  entries,
  openDocId,
  onOpen,
  onTickOpen,
  onTicked,
}: {
  readonly transport: Transport;
  readonly entries: readonly EntrySummary[] | null;
  readonly openDocId: string | null;
  readonly onOpen: (docId: string, notebookId: string | null) => void;
  readonly onTickOpen: (fieldId: string, value: true | null) => boolean;
  readonly onTicked: (docId: string) => void;
}) {
  const [ownRead, setOwnRead] = useState<readonly EntrySummary[]>([]);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const [today, setToday] = useState(() => dayOf(new Date()));
  const [expanded, setExpanded] = useState(false);
  const [putAway, setPutAway] = useState<string | null>(null);
  const borrowed = entries !== null;

  useEffect(() => {
    const id = setTimeout(() => setToday(dayOf(new Date())), untilMidnight(new Date()));
    return () => clearTimeout(id);
  }, [today]);

  useEffect(() => {
    if (borrowed) return;
    let live = true;
    void call<ListEntriesResponse>(transport, 'GET', '/entries')
      .then((listed) => {
        if (live) setOwnRead(listed.entries);
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [transport, borrowed]);

  const source = entries ?? ownRead;
  useEffect(() => {
    setTicked((was) => {
      if (was.size === 0) return was;
      const still = [...was].filter((id) => source.some((e) => e.docId === id && e.todo != null && !e.todo.done));
      return still.length === was.size ? was : new Set(still);
    });
  }, [source]);
  const [clock, setClock] = useState(() => clockOf(new Date()));
  useEffect(() => {
    const next = source
      .map((entry) => (entry.todo == null || entry.todo.done || entry.todo.due === null ? null : splitDue(entry.todo.due)))
      .filter((due): due is { day: string; time: string } => due !== null && due.day === today && due.time !== null && due.time > clock)
      .map((due) => due.time)
      .sort()[0];
    if (next === undefined) return;
    const [h, m] = next.split(':').map(Number) as [number, number];
    const now = new Date();
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m).getTime();
    const id = setTimeout(() => setClock(clockOf(new Date())), Math.max(1_000, at - now.getTime() + 500));
    return () => clearTimeout(id);
  }, [source, today, clock]);
  const buckets = useMemo(
    () => bucketed(source.filter((entry) => !ticked.has(entry.docId)), today, clock),
    [source, ticked, today, clock],
  );
  const said = reminderWords(buckets);
  const any = BUCKETS.some((bucket) => buckets[bucket].length > 0);

  const tick = useCallback(
    async (docId: string) => {
      setTicked((was) => new Set([...was, docId]));
      try {
        const done = roleFields((await call<ListFieldsResponse>(transport, 'GET', '/fields')).fields).done;
        if (done === undefined) throw new Error('no Done field');
        if (docId === openDocId && onTickOpen(done, true)) return;
        await call(transport, 'PATCH', `/entries/${docId}`, { fields: { [done]: true } });
        onTicked(docId);
        setOwnRead((was) => was.map((e) => (e.docId === docId && e.todo != null ? { ...e, todo: { ...e.todo, done: true } } : e)));
      } catch {
        setTicked((was) => new Set([...was].filter((id) => id !== docId)));
      }
    },
    [openDocId, onTickOpen, onTicked, transport],
  );
  if (!any) return null;
  return (
    <div className="shelf due-shelf">
      <h2 className="shelf-head">
        <button
          type="button"
          className="shelf-name"
          aria-expanded={expanded}
          onClick={() => setExpanded((was) => !was)}
        >
          <span className="shelf-mark" aria-hidden="true">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <rect x="4" y="4" width="16" height="16" rx="3" />
              <path d="m8.5 12 2.5 2.5 4.5-5" />
            </svg>
          </span>
          <span className="shelf-label">Due</span>
        </button>
      </h2>

      {said !== null && putAway !== `${today} ${said}` && (
        <div className="due-reminder" role="status">
          <p>{said}</p>
          <div className="row">
            {!expanded && (
              <button type="button" className="secondary" onClick={() => setExpanded(true)}>
                Show them
              </button>
            )}
            <button type="button" className="secondary" aria-label="Put the reminder away until tomorrow" onClick={() => setPutAway(`${today} ${said}`)}>
              Not now
            </button>
          </div>
        </div>
      )}

      {expanded && (
        <div className="due-list">
          {BUCKETS.filter((bucket) => buckets[bucket].length > 0).map((bucket) => (
            <section key={bucket} className={`due-group ${bucket}`} aria-label={BUCKET_WORDS[bucket]}>
              <h3>{BUCKET_WORDS[bucket]}</h3>
              <ul>
                {buckets[bucket].map((entry) => {
                  const title = entry.title === '' ? 'Untitled' : entry.title;
                  return (
                    <li key={entry.docId}>
                      <input type="checkbox" checked={false} aria-label={`Done: ${title}`} onChange={() => void tick(entry.docId)} />
                      <button
                        type="button"
                        className="due-title"
                        aria-current={entry.docId === openDocId ? 'true' : undefined}
                        onClick={() => onOpen(entry.docId, entry.notebookId)}
                      >
                        {title}
                      </button>
                      {entry.todo?.due != null && bucket !== 'today' && <span className="due-date">{shortDay(entry.todo.due)}</span>}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

const CALENDAR = (
  <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <rect x="3.5" y="5" width="17" height="15.5" rx="2" />
    <path d="M3.5 10h17M8 3v4M16 3v4" />
  </svg>
);

export function DueChip({
  value,
  onPick,
  startOpen = false,
}: {
  readonly value: string;
  readonly onPick: (due: string) => void;
  readonly startOpen?: boolean;
}) {
  const [open, setOpen] = useState(startOpen);
  useEffect(() => {
    if (startOpen) setOpen(true);
  }, [startOpen]);
  const box = useRef<HTMLSpanElement | null>(null);
  usePanelDismiss(open, box, () => setOpen(false));
  return (
    <span className="tool-pop todo-due" ref={box}>
      <button type="button" className="due-chip" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        {CALENDAR}
        {value === '' ? 'Due date' : `Due ${dueText(value, { year: false })}`}
      </button>
      {open && <DuePicker value={value} onPick={onPick} onDone={() => setOpen(false)} />}
    </span>
  );
}

export function DuePicker({
  value,
  onPick,
  onDone,
}: {
  readonly value: string;
  readonly onPick: (due: string) => void;
  readonly onDone: () => void;
}) {
  const { day, time } = value === '' ? { day: null, time: null } : splitDue(value);
  const today = dayOf(new Date());
  const [shown, setShown] = useState(() => {
    const [y, m] = (day ?? today).split('-').map(Number) as [number, number];
    return { year: y, month: m - 1 };
  });
  const [timing, setTiming] = useState(time !== null);
  const sundayFirst = ['mdy', 'mon-d'].includes(dateFormats().date) || (dateFormats().date === 'auto' && navigator.language === 'en-US');
  const names = sundayFirst ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] : ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
  const first = new Date(shown.year, shown.month, 1);
  const lead = (first.getDay() + (sundayFirst ? 0 : 6)) % 7;
  const length = new Date(shown.year, shown.month + 1, 0).getDate();
  const cells = [...Array<null>(lead).fill(null), ...Array.from({ length }, (_, i) => dayOf(new Date(shown.year, shown.month, i + 1)))];
  const title = first.toLocaleString('en-GB', { month: 'long', year: 'numeric' });
  const turn = (by: number) => setShown(({ year, month }) => ({ year: year + Math.floor((month + by) / 12), month: (((month + by) % 12) + 12) % 12 }));
  const put = (nextDay: string | null, nextTime: string | null) => onPick(nextDay === null ? '' : nextTime === null ? nextDay : `${nextDay}T${nextTime}`);

  return (
    <div className="tool-panel due-picker" role="dialog" aria-label="Due date">
      <div className="due-picker-head">
        <p className="tool-panel-title">Due date</p>
        {value !== '' && (
          <button type="button" className="link due-clear" onClick={() => put(null, null)}>
            Clear
          </button>
        )}
      </div>
      <div className="due-month">
        <button type="button" className="due-turn" aria-label="Previous month" onClick={() => turn(-1)}>
          ‹
        </button>
        <span aria-live="polite">{title}</span>
        <button type="button" className="due-turn" aria-label="Next month" onClick={() => turn(1)}>
          ›
        </button>
      </div>
      <div className="due-grid" role="grid" aria-label={title}>
        {names.map((name) => (
          <span key={name} className="due-weekday" aria-hidden="true">
            {name}
          </span>
        ))}
        {cells.map((cell, i) =>
          cell === null ? (
            <span key={`gap-${String(i)}`} aria-hidden="true" />
          ) : (
            <button
              key={cell}
              type="button"
              className={['due-cell', cell === today ? 'today' : '', cell === day ? 'on' : ''].filter(Boolean).join(' ')}
              aria-pressed={cell === day}
              aria-label={dayText(cell)}
              autoFocus={cell === (day ?? today)}
              onClick={() => put(cell, time)}
            >
              {Number(cell.slice(8))}
            </button>
          ),
        )}
      </div>
      <div className="due-time">
        {timing ? (
          <>
            <label>
              Time
              <input
                type="time"
                value={time ?? ''}
                onChange={(event) => put(day ?? today, event.currentTarget.value === '' ? null : event.currentTarget.value)}
              />
            </label>
            <button
              type="button"
              className="due-untime"
              aria-label="Remove the time"
              onClick={() => {
                setTiming(false);
                if (day !== null) put(day, null);
              }}
            >
              ✕
            </button>
          </>
        ) : (
          <button type="button" className="link" onClick={() => setTiming(true)}>
            Add time
          </button>
        )}
        <button type="button" className="secondary due-done" onClick={onDone}>
          Done
        </button>
      </div>
    </div>
  );
}
