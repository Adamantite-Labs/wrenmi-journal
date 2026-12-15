import { useEffect, useRef } from 'react';

import type { ShortcutAction, Shortcuts } from '@wrenmi/api-contract';

import { T } from './terms.js';

export const SHORTCUT_LABELS: Readonly<Record<ShortcutAction, string>> = Object.freeze({
  lock: 'Lock',
  quit: `Quit ${T.App}`,
  search: 'Search',
  previousEntry: 'Previous entry',
  nextEntry: 'Next entry',
  settings: 'Open settings',
  newEntry: 'New entry',
  newNotebook: 'New notebook',
  reading: 'Reading mode',
  shortcuts: 'Show keyboard shortcuts',
});

export const SHORTCUT_DESCRIPTIONS: Readonly<Record<ShortcutAction, string>> = Object.freeze({
  lock: `Lock the ${T.journal}.`,
  quit: `Close ${T.App}.`,
  settings: 'Open Settings.',
  search: 'Search. In an open entry, finds in that entry; press again to search everything.',
  previousEntry: 'Go to the entry above in the list.',
  nextEntry: 'Go to the entry below in the list.',
  newEntry: 'Start a new entry.',
  newNotebook: 'Make a new notebook.',
  reading: 'Switch between editing and reading. While reading, no entry can be changed.',
  shortcuts: 'Show this list of keys.',
});

export type ShortcutGroupIcon = 'lock' | 'list' | 'pencil' | 'help';

export const SHORTCUT_GROUPS: ReadonlyArray<{
  readonly title: string;
  readonly icon: ShortcutGroupIcon;
  readonly actions: readonly ShortcutAction[];
}> = [
  { title: 'Locking and the app', icon: 'lock', actions: ['lock', 'quit', 'settings'] },
  { title: 'Moving between entries', icon: 'list', actions: ['search', 'previousEntry', 'nextEntry'] },
  { title: 'Writing', icon: 'pencil', actions: ['newEntry', 'newNotebook', 'reading'] },
  { title: 'Help', icon: 'help', actions: ['shortcuts'] },
];

export const FIXED_KEYS: ReadonlyArray<{ readonly label: string; readonly key: string }> = [
  { label: 'Move between the sidebar and the entry', key: 'F6' },
  { label: 'Move along the sidebar, a menu or the toolbar', key: 'ArrowDown' },
  { label: 'Open a notebook in the sidebar, or close it', key: 'ArrowRight' },
  { label: 'Open the entry and write in it', key: 'Enter' },
  { label: 'Move the entry to the trash, from the sidebar', key: 'Mod+Delete' },
  { label: 'Tick or untick the to-do the cursor is in', key: 'Mod+Enter' },
  { label: 'Tick or untick a box that has focus (Space does too)', key: 'Enter' },
  { label: 'Open the menu of what has focus', key: 'Shift+F10' },
  { label: 'Close a dialog, the photo viewer or a menu, or leave Settings', key: 'Escape' },
  { label: 'Bold', key: 'Mod+B' },
  { label: 'Italic', key: 'Mod+I' },
  { label: 'Underline', key: 'Mod+U' },
  { label: 'Superscript, x²', key: 'Mod+.' },
  { label: 'Subscript, x₂', key: 'Mod+,' },
  { label: 'Make the selected words a link', key: 'Mod+K' },
  { label: 'Undo', key: 'Mod+Z' },
  { label: 'Redo', key: 'Mod+Shift+Z' },
  { label: 'Heading 1', key: 'Mod+Alt+1' },
  { label: 'Heading 2', key: 'Mod+Alt+2' },
  { label: 'Heading 3', key: 'Mod+Alt+3' },
  { label: 'Bulleted list', key: 'Mod+Shift+8' },
  { label: 'Numbered list', key: 'Mod+Shift+7' },
];

export function isMac(): boolean {
  return typeof navigator !== 'undefined' && /Mac/i.test(navigator.platform || navigator.userAgent);
}

const MODIFIERS = new Set(['Control', 'Shift', 'Alt', 'Meta', 'AltGraph', 'CapsLock']);

export function keyFromEvent(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  mac = isMac(),
): string | null {
  if (MODIFIERS.has(event.key)) return null;
  if (mac ? event.ctrlKey : event.metaKey) return null;
  const mod = mac ? event.metaKey : event.ctrlKey;

  let key = event.key;
  const letter = /^Key([A-Z])$/.exec(event.code);
  const digit = /^Digit([0-9])$/.exec(event.code);
  if (letter !== null && !/^[a-zA-Z]$/.test(key)) key = letter[1]!;
  else if (digit !== null && (event.shiftKey || event.altKey || !/^[0-9]$/.test(key))) key = digit[1]!;
  if (/^[a-z]$/.test(key)) key = key.toUpperCase();

  return [mod ? 'Mod' : '', event.altKey ? 'Alt' : '', event.shiftKey ? 'Shift' : '', key]
    .filter(Boolean)
    .join('+');
}

const SHOWN: Readonly<Record<string, string>> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  PageUp: 'Page Up',
  PageDown: 'Page Down',
  Escape: 'Esc',
};

export function keysOf(binding: string, mac = isMac()): string[] {
  if (binding === '') return [];
  const parts = binding.split('+');
  return parts.map((part, at) => {
    if (at === parts.length - 1) return SHOWN[part] ?? part;
    if (part === 'Mod') return mac ? '⌘' : 'Ctrl';
    if (part === 'Alt') return mac ? '⌥' : 'Alt';
    return mac ? '⇧' : 'Shift';
  });
}

export function sayKey(binding: string, mac = isMac()): string {
  return keysOf(binding, mac).join(mac ? '' : '+');
}

let recording = false;
export function setRecording(on: boolean): void {
  recording = on;
}

export function isRecording(): boolean {
  return recording;
}

const REPEATS: ReadonlySet<ShortcutAction> = new Set(['previousEntry', 'nextEntry']);

export function useShortcuts(
  bindings: Shortcuts,
  actions: Partial<Record<ShortcutAction, () => void>>,
): void {
  const latest = useRef({ bindings, actions });
  latest.current = { bindings, actions };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (recording || event.defaultPrevented) return;
      const key = keyFromEvent(event);
      if (key === null) return;
      const { bindings: now, actions: run } = latest.current;
      for (const [action, bound] of Object.entries(now) as [ShortcutAction, string][]) {
        if (bound !== key) continue;
        const act = run[action];
        if (act === undefined) return;
        event.preventDefault();
        if (event.repeat && !REPEATS.has(action)) return;
        act();
        return;
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}
