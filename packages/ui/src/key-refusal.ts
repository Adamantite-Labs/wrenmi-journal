import { T } from './terms.js';
import { ApiCallError } from './transport.js';

export const MAX_KEYS = 3;

export function keyRefusal(error: unknown): string {
  const code = error instanceof ApiCallError ? error.code : '';
  switch (code) {
    case 'INVALID_CREDENTIALS':
      return `That password did not open this ${T.journal}.`;
    case 'PASSWORD_IN_USE':
      return `That password with this key already opens another ${T.journal}. Use a different key, or change this ${T.journal}’s password first.`;
    case 'KEY_NOT_PRESENT':
      return 'Plug in that key to change how it opens.';
    case 'KEY_ASKS_PIN_NOW':
      return 'This key always asks for its PIN, so it cannot open with a touch alone.';
    case 'SEVERAL_KEYS':
      return 'More than one security key is plugged in. Unplug all but one, then try again.';
    case 'NO_KEY':
      return 'No security key is plugged in.';
    case 'KEY_ACCESS_REFUSED':
      return `Windows did not give ${T.App} permission to use a security key.`;
    case 'CONFIRM_KEY_AGAIN':
      return `That took too long. Start again, and confirm with one of this ${T.journal}’s keys.`;
    case 'KEY_ALREADY_ADDED':
      return `This key is already one of this ${T.journal}’s keys.`;
    case 'KEY_LIMIT':
      return `This ${T.journal} already has ${String(MAX_KEYS)} keys. Remove one to add another.`;
    case 'KEY_PIN_REQUIRED':
      return 'This key has a PIN. Enter it to continue.';
    case 'KEY_PIN_INVALID':
      return 'The key did not accept that PIN.';
    case 'KEY_PIN_BLOCKED':
      return 'The key has locked its PIN after too many wrong tries. It has to be reset before it can be used again.';
    case 'KEY_NOT_TOUCHED':
      return 'The key was not touched in time. Try again, and touch it when it blinks.';
    default:
      return 'The key did not answer. Check it is plugged in and try again.';
  }
}
