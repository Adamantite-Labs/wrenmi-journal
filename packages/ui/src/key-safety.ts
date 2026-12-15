import { T } from './terms.js';

export const MAKE_RECOVERY_WORDS = 'wrenmi:make-recovery-words';

export type Tone = 'good' | 'warning' | 'notice' | 'plain';

export interface Standing {
  readonly tone: Tone;
  readonly text: string;
}

export function noWayBack(keys: number, words: boolean): boolean {
  return keys === 1 && !words;
}

export function keysStanding(keys: number, words: boolean): Standing {
  if (keys === 0) return { tone: 'plain', text: `No security keys. Your password alone opens this ${T.journal}.` };
  if (noWayBack(keys, words)) return { tone: 'warning', text: `If you lose this key, this ${T.journal} cannot be opened.` };
  if (keys === 1) return { tone: 'good', text: `One key. If it is lost, your recovery words open this ${T.journal}.` };
  return { tone: 'good', text: `${String(keys)} keys. Any one of them opens this ${T.journal} with your password.` };
}

export function wordsStanding(keys: number, words: boolean): Standing {
  if (words) return { tone: 'good', text: `This ${T.journal} has recovery words.` };
  if (keys === 0) return { tone: 'notice', text: `If you forget your password, this ${T.journal} cannot be opened.` };
  return { tone: 'plain', text: 'No recovery words.' };
}
