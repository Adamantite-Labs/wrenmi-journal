import { sayProgress, type Work } from './WorkModal.js';

export const BATCH = 200;

export const COUNTED_FROM = BATCH;

export interface Batch {
  readonly count: number;
  readonly done: boolean;
}

export async function inBatches(step: () => Promise<Batch>, onCount: (done: number) => void): Promise<number> {
  let total = 0;
  for (let idle = 0; idle < 3; ) {
    const batch = await step();
    total += batch.count;
    onCount(total);
    if (batch.done) return total;
    idle = batch.count === 0 ? idle + 1 : 0;
  }
  return total;
}

export function deletingWork(
  kind: 'destroy' | 'trash' | 'undo',
  title: string,
  progress: { readonly done: number; readonly total: number },
): Work {
  return {
    title,
    lead: `${kind === 'trash' ? 'Moving to the trash' : kind === 'undo' ? 'Undoing' : 'Deleting'}… ${sayProgress(progress)}`,
    steps: [title],
    step: 0,
    progress,
    ifInterrupted: {
      destroy: 'If it stops part-way, what was deleted by then is gone and the rest is still in the trash. No entry is ever half deleted.',
      trash: 'If it stops part-way, what was moved by then is in the trash and the rest is where it was.',
      undo: 'If it stops part-way, what was undone by then stays undone and the rest stays as the import left it. No entry is ever half undone.',
    }[kind],
  };
}
