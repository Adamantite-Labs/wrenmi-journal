import { T } from './terms.js';
import type { Transport, TransportReply } from './transport.js';

export const READING_REFUSED = 'READING_MODE';

const ALLOWED: readonly RegExp[] = [
  /^\/vault\/(lock|unlock|export|export\/lock-passphrase|verify|verify-password|destination-check|kept-copies|name-advice)$/,
  /^\/settings$/,
  /^\/markdown\/document$/,
];

const PREFERENCES = /^\/settings$/;

export function allowedWhileReading(method: string, path: string, body?: unknown, readOnly = false): boolean {
  if (method === 'GET' || method === 'HEAD') return true;
  const route = path.split('?')[0]!.replace(/^\/api\/v1/, '');
  if (readOnly) return ALLOWED.some((allowed) => allowed.test(route)) && !PREFERENCES.test(route);
  if (ALLOWED.some((allowed) => allowed.test(route))) return true;
  return (
    method === 'PATCH' &&
    /^\/pins\/groups\/[^/]+$/.test(route) &&
    typeof body === 'object' &&
    body !== null &&
    Object.keys(body).every((key) => key === 'open')
  );
}

const ACTIONS: readonly (readonly [RegExp, string])[] = [
  [/^POST \/entries$/, 'Adding an entry'],
  [/^(POST|PUT) \/entries\/[^/]+\/(versions\/[^/]+\/)?restore$/, 'Restoring an entry'],
  [/^PUT \/entries\/[^/]+\/notebook$/, 'Moving an entry'],
  [/^(PATCH|PUT) \/entries\/[^/]+(\/(markdown|dates|icon))?$/, 'Saving changes to an entry'],
  [/^\w+ \/entries\/tags\//, 'Changing tags'],
  [/^POST \/notebooks$/, 'Adding a notebook'],
  [/^\w+ \/notebooks\//, 'Changing a notebook'],
  [/^POST \/attachments$/, 'Adding a file'],
  [/^\w+ \/attachments/, 'Changing a file'],
  [/^\w+ \/pins/, 'Changing bookmarks'],
  [/^\w+ \/fields/, 'Changing fields'],
  [/^\w+ \/settings$/, 'Changing settings'],
  [/^\w+ \/spelling$/, 'Adding words to spellcheck'],
  [/^\w+ \/trash\//, 'Emptying the trash'],
  [/^\w+ \/vault\/import/, 'Importing'],
  [/^\w+ \/vault\/(password|rotate-key)$/, 'Changing the password'],
  [/^\w+ \/vault\/resize$/, `Making the ${T.journal} bigger`],
  [/^\w+ \/vault\/destroy$/, `Deleting the ${T.journal}`],
  [/^\w+ \/vault\/compact$/, 'Freeing up space'],
  [/^DELETE /, 'Deleting'],
];

export function refusedAction(method: string, path: string): string {
  const asked = `${method.toUpperCase()} ${path.split('?')[0]!.replace(/^\/api\/v1/, '')}`;
  return ACTIONS.find(([pattern]) => pattern.test(asked))?.[1] ?? 'That change';
}

export function readingGuard(
  transport: Transport,
  reading: () => boolean,
  refused: (method: string, path: string) => void,
  readOnly = false,
): Transport {
  return {
    async request(method: string, path: string, body?: unknown): Promise<TransportReply> {
      if ((readOnly || reading()) && !allowedWhileReading(method, path, body, readOnly)) {
        refused(method, path);
        return { status: 423, body: { error: { code: READING_REFUSED, message: 'Reading mode is on.' } } };
      }
      return transport.request(method, path, body);
    },
  };
}
