import { checkedRandomBytes, ID_BYTES, hex, type RandomBytesFn } from '@wrenmi/core';

export type ImportSourceName = 'wrenmi' | 'dayone' | 'obsidian' | 'joplin' | 'markdown';

export type ImportRunAction = 'created' | 'replaced';

export interface ImportRunEntry {
  readonly docId: Uint8Array;
  readonly action: ImportRunAction;
  readonly versionId: Uint8Array | null;
  readonly priorDates: { readonly createdAt: number; readonly updatedAt: number } | null;
}

export interface ImportRun {
  readonly runId: Uint8Array;
  readonly finishedAt: number;
  readonly source: ImportSourceName;
  readonly notebookId: Uint8Array | null;
  readonly undoneAt: number | null;
  readonly created: number;
  readonly replaced: number;
}

interface Held {
  run: ImportRun;
  readonly entries: readonly ImportRunEntry[];
  undoneThrough: number;
  readonly notebooks: readonly Uint8Array[];
  readonly fields: readonly Uint8Array[];
}

export class ImportRunLog {
  readonly #randomBytes: RandomBytesFn;
  readonly #nowMs: () => number;
  #runs: Held[] = [];

  constructor(options: { readonly randomBytes: RandomBytesFn; readonly nowMs: () => number }) {
    this.#randomBytes = options.randomBytes;
    this.#nowMs = options.nowMs;
  }

  record(run: {
    readonly source: ImportSourceName;
    readonly notebookId: Uint8Array | null;
    readonly entries: readonly ImportRunEntry[];
    readonly fields?: readonly Uint8Array[];
    readonly notebooks?: readonly Uint8Array[];
  }): Uint8Array | null {
    if (run.entries.length === 0 && run.notebookId === null && (run.fields ?? []).length === 0) return null;
    const runId = checkedRandomBytes(this.#randomBytes, ID_BYTES);
    this.#runs.push({
      run: {
        runId,
        finishedAt: this.#nowMs(),
        source: run.source,
        notebookId: run.notebookId,
        undoneAt: null,
        created: run.entries.filter((e) => e.action === 'created').length,
        replaced: run.entries.filter((e) => e.action === 'replaced').length,
      },
      entries: [...run.entries],
      undoneThrough: 0,
      notebooks: [...(run.notebooks ?? (run.notebookId === null ? [] : [run.notebookId]))],
      fields: [...(run.fields ?? [])],
    });
    return runId;
  }

  list(): ImportRun[] {
    return this.#runs.map((held) => held.run).sort((a, b) => b.finishedAt - a.finishedAt);
  }

  fieldsOf(runId: Uint8Array): Uint8Array[] {
    return [...(this.#find(runId)?.fields ?? [])];
  }

  entriesOf(runId: Uint8Array): ImportRunEntry[] {
    return [...(this.#find(runId)?.entries ?? [])];
  }

  notebooksOf(runId: Uint8Array): Uint8Array[] {
    return [...(this.#find(runId)?.notebooks ?? [])];
  }

  undoneThrough(runId: Uint8Array): number {
    return this.#find(runId)?.undoneThrough ?? 0;
  }

  advance(runId: Uint8Array, count: number): void {
    const held = this.#find(runId);
    if (held !== undefined) held.undoneThrough = Math.min(held.entries.length, held.undoneThrough + count);
  }

  markUndone(runId: Uint8Array): boolean {
    const held = this.#find(runId);
    if (held === undefined || held.run.undoneAt !== null) return false;
    held.run = { ...held.run, undoneAt: this.#nowMs() };
    return true;
  }

  clear(): void {
    this.#runs = [];
  }

  #find(runId: Uint8Array): Held | undefined {
    const id = hex(runId);
    return this.#runs.find((held) => hex(held.run.runId) === id);
  }
}
