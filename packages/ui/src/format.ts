import { dateText, dateTimeText, timeText } from './dates.js';

export function mb(bytes: number): string {
  const megabytes = bytes / (1024 * 1024);
  if (megabytes >= 1024) {
    const gigabytes = megabytes / 1024;
    return `${gigabytes >= 10 ? String(Math.round(gigabytes)) : gigabytes.toFixed(1)} GB`;
  }
  return megabytes >= 100 ? `${String(Math.round(megabytes))} MB` : `${megabytes.toFixed(1)} MB`;
}

export function roughly(count: number): number {
  const step = count >= 100_000 ? 1000 : count >= 1000 ? 100 : count >= 100 ? 10 : 1;
  return Math.round(count / step) * step;
}

export function size(bytes: number): string {
  if (bytes === 0) return 'empty';
  if (bytes < 1024) return `${String(bytes)} bytes`;
  const kilobytes = bytes / 1024;
  if (kilobytes < 1024) return `${kilobytes < 10 ? kilobytes.toFixed(1) : String(Math.round(kilobytes))} KB`;
  return mb(bytes);
}

export function written(atMs: number): string {
  return dateTimeText(atMs);
}

export function dateTime(atMs: number): string {
  return `${dateText(atMs)} at ${clockTime(atMs)}`;
}

export function clockTime(atMs: number): string {
  return timeText(atMs);
}

export const count = (value: number): string => value.toLocaleString();

export function duration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds % 3600 === 0 && seconds >= 3600) {
    const hours = seconds / 3600;
    return hours === 1 ? '1 hour' : `${String(hours)} hours`;
  }
  if (seconds % 60 === 0 && seconds >= 60) {
    const minutes = seconds / 60;
    return minutes === 1 ? '1 minute' : `${String(minutes)} minutes`;
  }
  return seconds === 1 ? '1 second' : `${String(seconds)} seconds`;
}
