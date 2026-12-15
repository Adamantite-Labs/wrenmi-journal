export const CLIPBOARD_CLEAR_MS = 30_000;

export const CONCEALED_FORMAT = {
  darwin: 'org.nspasteboard.ConcealedType',
  win32: 'ExcludeClipboardContentFromMonitorProcessing',
} as const;

export function concealedFormat(platform: NodeJS.Platform): string | undefined {
  if (platform === 'darwin') return CONCEALED_FORMAT.darwin;
  return undefined;
}

export type ClipboardAction = 'clear' | 'nothing';

export class ClipboardGuard {
  #armedAt: number | null = null;
  #copied: string | null = null;

  constructor(private readonly clearAfterMs: number = CLIPBOARD_CLEAR_MS) {}

  /** `null` is a clipboard that could not be read: taken as the application's own, so it is cleared. */
  noteCopy(now: number, text: string | null): void {
    this.#armedAt = now;
    this.#copied = text;
  }

  disarm(): void {
    this.#armedAt = null;
    this.#copied = null;
  }

  get armed(): boolean {
    return this.#armedAt !== null;
  }

  /** Armed for exactly this text: never for a copy whose text could not be read. */
  holds(text: string): boolean {
    return this.#armedAt !== null && this.#copied === text;
  }

  decide(now: number, current: string | null): ClipboardAction {
    if (this.#armedAt === null) return 'nothing';
    if (!this.#isOurs(current)) {
      this.disarm();
      return 'nothing';
    }
    if (now - this.#armedAt < this.clearAfterMs) return 'nothing';
    this.disarm();
    return 'clear';
  }

  decideOnLock(current: string | null): ClipboardAction {
    if (this.#armedAt === null) return 'nothing';
    const ours = this.#isOurs(current);
    this.disarm();
    return ours ? 'clear' : 'nothing';
  }

  #isOurs(current: string | null): boolean {
    return current === null || this.#copied === null || current === this.#copied;
  }
}
