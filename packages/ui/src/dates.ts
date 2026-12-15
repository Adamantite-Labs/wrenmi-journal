import type { DateFormat, TimeFormat } from '@wrenmi/api-contract';

let dateFormat: DateFormat = 'auto';
let timeFormat: TimeFormat = 'auto';

export function applyDateFormats(date: DateFormat, time: TimeFormat): void {
  dateFormat = date;
  timeFormat = time;
}

export function dateFormats(): { date: DateFormat; time: TimeFormat } {
  return { date: dateFormat, time: timeFormat };
}

const pad = (value: number): string => String(value).padStart(2, '0');
const monthName = (at: Date): string => at.toLocaleString('en-GB', { month: 'short' }).replace('Sept', 'Sep');

export function dateText(atMs: number, { year = true, format = dateFormat }: { year?: boolean; format?: DateFormat } = {}): string {
  const at = new Date(atMs);
  const d = at.getDate();
  const m = at.getMonth() + 1;
  const y = String(at.getFullYear());
  switch (format) {
    case 'dmy':
      return year ? `${pad(d)}/${pad(m)}/${y}` : `${pad(d)}/${pad(m)}`;
    case 'mdy':
      return year ? `${pad(m)}/${pad(d)}/${y}` : `${pad(m)}/${pad(d)}`;
    case 'ymd':
      return year ? `${y}-${pad(m)}-${pad(d)}` : `${pad(m)}-${pad(d)}`;
    case 'd-mon':
      return year ? `${String(d)} ${monthName(at)} ${y}` : `${String(d)} ${monthName(at)}`;
    case 'mon-d':
      return year ? `${monthName(at)} ${String(d)}, ${y}` : `${monthName(at)} ${String(d)}`;
    case 'auto':
      return at.toLocaleDateString(undefined, year ? { year: 'numeric', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric' });
  }
}

export function dayText(day: string, options?: { year?: boolean }): string {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  const at = new Date(y, (m || 1) - 1, d || 1);
  return Number.isNaN(at.getTime()) ? day : dateText(at.getTime(), options);
}

export function timeText(atMs: number, { seconds = false, format = timeFormat }: { seconds?: boolean; format?: TimeFormat } = {}): string {
  const parts: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) };
  const at = new Date(atMs);
  if (format === 'h12') return at.toLocaleTimeString('en-US', { ...parts, hourCycle: 'h12' });
  if (format === 'h23') return at.toLocaleTimeString('en-GB', { ...parts, hour: '2-digit', hourCycle: 'h23' });
  return at.toLocaleTimeString(undefined, parts);
}

export function dateTimeText(atMs: number, options?: { seconds?: boolean }): string {
  return `${dateText(atMs)}, ${timeText(atMs, options)}`;
}
