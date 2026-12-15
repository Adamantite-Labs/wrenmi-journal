import { RECOVERY_CARD } from './recovery-card.js';

// Never use navigator.clipboard: the clipboard guard would miss it.
export function copyText(text: string): boolean {
  let wrote = false;
  const onCopy = (event: ClipboardEvent): void => {
    if (event.clipboardData === null) return;
    event.clipboardData.setData('text/plain', text);
    event.preventDefault();
    wrote = true;
  };
  document.addEventListener('copy', onCopy);
  try {
    document.execCommand('copy');
  } catch { /* ignored */ } finally {
    document.removeEventListener('copy', onCopy);
  }
  return wrote;
}

let unguarded = false;

export function isUnguardedCopy(): boolean {
  return unguarded;
}

export function copyRecoveryCard(): boolean {
  unguarded = true;
  try {
    return copyText(RECOVERY_CARD);
  } finally {
    unguarded = false;
  }
}
