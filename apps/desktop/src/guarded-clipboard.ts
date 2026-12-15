import { CLIPBOARD_CLEAR_MS, ClipboardGuard } from './clipboard-guard.js';

export interface SystemClipboard {
  readText(): Promise<string>;
  writeText(text: string): Promise<void>;
  clear(): void | Promise<void>;
}

export const CLIPBOARD_ANSWER_MS = 1_000;

export const COPY_LANDS_MS = 1_000;

/** How often the clipboard is read while a copy the page reported is not on it yet. */
export const COPY_POLL_MS = 10;

/** One step at a time, so a lock clears a copy that was still being noted when it came. */
export class GuardedClipboard {
  #last: Promise<void> = Promise.resolve();
  #waiting = 0;
  #timer: NodeJS.Timeout | undefined;
  #landed: (() => void) | undefined;

  constructor(
    private readonly system: SystemClipboard,
    private readonly conceal: (text: string) => void = () => undefined,
    private readonly guard: ClipboardGuard = new ClipboardGuard(),
    private readonly answerMs: number = CLIPBOARD_ANSWER_MS,
  ) {}

  get holdsCopy(): boolean {
    return this.guard.armed || this.#waiting > 0;
  }

  copy(text: string): Promise<void> {
    return this.#next(async () => {
      await this.#answer(this.system.writeText(text));
      await this.#note();
    });
  }

  /**
   * Said before the text is on the clipboard, so a quit or a lock in between waits for it.
   * The page's word that it copied can arrive before the clipboard holds the copy, so
   * what the clipboard held at the start is read at once, and the copy is noted once that has
   * changed, or once COPY_LANDS_MS from the start has passed.
   */
  copyStarting(): Promise<void> {
    if (this.#landed !== undefined) return this.#last;
    const before = this.#read();
    const deadline = Date.now() + COPY_LANDS_MS;
    let late: NodeJS.Timeout | undefined;
    const landed = new Promise<void>((resolve) => {
      this.#landed = resolve;
      late = setTimeout(resolve, COPY_LANDS_MS);
    }).finally(() => {
      clearTimeout(late);
      this.#landed = undefined;
    });
    return this.#next(async () => {
      await landed;
      await this.#changedFrom(await before, deadline);
      await this.#note();
    });
  }

  noteCopy(): Promise<void> {
    if (this.#landed === undefined) return this.#next(() => this.#note());
    this.#landed();
    return this.#last;
  }

  clearOurs(): Promise<void> {
    return this.#next(async () => {
      clearTimeout(this.#timer);
      if (!this.guard.armed) return;
      if (this.guard.decideOnLock(await this.#read()) === 'clear') await this.#clear();
    });
  }

  async #note(): Promise<void> {
    const text = await this.#read();
    if (text === '') return;
    this.guard.noteCopy(Date.now(), text);
    clearTimeout(this.#timer);
    this.#timer = setTimeout(() => void this.#expire(), CLIPBOARD_CLEAR_MS);
    this.#timer.unref();
    if (text !== null) this.#conceal(text);
  }

  /**
   * Returns once the clipboard holds text other than `before`, or at the deadline. The same words
   * copied again change nothing a read can see, but the new copy takes the marker off what is
   * already guarded, so it is put back while waiting.
   */
  async #changedFrom(before: string | null, deadline: number): Promise<void> {
    while (Date.now() < deadline) {
      if (before !== null) {
        const now = await this.#read();
        if (now !== null && now !== '' && now !== before) return;
        if (now === before && this.guard.holds(before)) this.#conceal(before);
      }
      await new Promise((resolve) => setTimeout(resolve, COPY_POLL_MS));
    }
  }

  #conceal(text: string): void {
    try {
      this.conceal(text);
    } catch { /* ignored: the clear does not depend on it */ }
  }

  #expire(): Promise<void> {
    return this.#next(async () => {
      if (!this.guard.armed) return;
      if (this.guard.decide(Date.now(), await this.#read()) === 'clear') await this.#clear();
    });
  }

  async #clear(): Promise<void> {
    await this.#answer(Promise.resolve(this.system.clear()));
  }

  #read(): Promise<string | null> {
    return this.#answer(this.system.readText());
  }

  #next(step: () => Promise<void>): Promise<void> {
    this.#waiting += 1;
    this.#last = this.#last.then(step).catch(() => undefined).finally(() => {
      this.#waiting -= 1;
    });
    return this.#last;
  }

  async #answer<T>(asked: Promise<T>): Promise<T | null> {
    let late: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        asked,
        new Promise<null>((resolve) => {
          late = setTimeout(() => resolve(null), this.answerMs);
        }),
      ]);
    } catch {
      return null;
    } finally {
      clearTimeout(late);
    }
  }
}
