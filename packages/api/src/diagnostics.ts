import { ApiFailure } from './router.js';
import { APP_NAME } from '@wrenmi/api-contract';

const LIMIT = 50;
const MESSAGE_LIMIT = 300;

interface Kept {
  readonly at: string;
  readonly route: string;
  readonly code: string;
  readonly kind: string;
  readonly message: string;
}

export function redact(text: string): string {
  return text
    .replace(/(?:[A-Za-z]:)?(?:[\\/][^\s'"`,:;()<>[\]{}]+){2,}/g, '<path>')
    .replace(/\b[0-9a-f]{16,}\b/gi, '<id>')
    .replace(/\d{7,}/g, '<n>')
    .slice(0, MESSAGE_LIMIT);
}

function kindOf(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const e = error as Error & { code?: unknown; syscall?: unknown };
  const parts = [error.name];
  if (typeof e.code === 'string') parts.push(e.code);
  if (typeof e.syscall === 'string') parts.push(e.syscall);
  return parts.join(' ');
}

export class Diagnostics {
  #kept: Kept[] = [];

  record(route: string, error: unknown, answered: ApiFailure | undefined): void {
    const cause = error instanceof ApiFailure && error.cause !== undefined ? error.cause : error;
    this.#kept.push({
      at: new Date().toISOString(),
      route,
      code: answered?.code ?? (error instanceof ApiFailure ? error.code : 'INTERNAL'),
      kind: kindOf(cause),
      message: redact(cause instanceof Error ? cause.message : String(cause)),
    });
    if (this.#kept.length > LIMIT) this.#kept.shift();
  }

  clear(): void {
    this.#kept = [];
  }

  get size(): number {
    return this.#kept.length;
  }

  text(versions: Readonly<Record<string, string>>): string {
    const head = [
      `${APP_NAME} diagnostics`,
      `Saved ${new Date().toISOString()}`,
      ...Object.entries(versions).map(([k, v]) => `${k}: ${v}`),
      '',
      `Failures since ${APP_NAME} started or a journal was last opened or locked, oldest first.`,
      'Paths and ids have been removed.',
      '',
    ];
    const rows = this.#kept.map((k) => `${k.at}  ${k.route}  ${k.code}  ${k.kind}\n    ${k.message}`);
    return [...head, ...(rows.length === 0 ? ['(none)'] : rows), ''].join('\n');
  }
}

export const diagnostics = new Diagnostics();
