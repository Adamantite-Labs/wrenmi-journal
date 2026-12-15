export const COVER_EVENT = 'wrenmi:cover';

let covered = false;

export function isCovered(): boolean {
  return covered;
}

export function setCovered(up: boolean): void {
  if (covered === up) return;
  covered = up;
  window.dispatchEvent(new Event(COVER_EVENT));
}
