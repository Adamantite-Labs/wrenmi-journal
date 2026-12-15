export type AttachKind = 'image' | 'audio' | 'file' | 'web';

interface Attacher {
  readonly kinds: readonly AttachKind[];
  readonly attach: (kind: AttachKind) => void;
}

let current: Attacher | null = null;

export function setAttacher(next: Attacher | null): void {
  current = next;
}

export function attacher(): Attacher | null {
  return current;
}
