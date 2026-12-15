import { z } from 'zod';
import { APP_NAME } from './common.js';

export const ShortcutAction = z.enum([
  'lock',
  'quit',
  'search',
  'previousEntry',
  'nextEntry',
  'settings',
  'newEntry',
  'newNotebook',
  'reading',
  'shortcuts',
]);
export type ShortcutAction = z.infer<typeof ShortcutAction>;

export const DEFAULT_SHORTCUTS: Readonly<Record<ShortcutAction, string>> = Object.freeze({
  lock: 'Mod+L',
  quit: 'Mod+Q',
  search: 'Mod+F',
  previousEntry: 'Alt+ArrowUp',
  nextEntry: 'Alt+ArrowDown',
  settings: 'Mod+,',
  newEntry: 'Mod+N',
  newNotebook: 'Mod+Shift+N',
  reading: 'Mod+Shift+E',
  shortcuts: 'Mod+/',
});

const KEY = String.raw`(?:[A-Z0-9]|F(?:[1-9]|1[0-2])|ArrowUp|ArrowDown|ArrowLeft|ArrowRight|Home|End|PageUp|PageDown|[,./\\;'\[\]\-=\x60])`;
const ACCELERATOR = new RegExp(String.raw`^(?:Mod\+)?(?:Alt\+)?(?:Shift\+)?${KEY}$`);

export const ShortcutKey = z.union([
  z.literal(''),
  z
    .string()
    .regex(ACCELERATOR)
    .refine((key) => /^(?:Mod|Alt)\+/.test(key) || /^(?:Shift\+)?F\d+$/.test(key), {
      message: 'a shortcut needs Ctrl, Alt or a function key',
    }),
]);

export const Shortcuts = z.record(ShortcutAction, ShortcutKey);
export type Shortcuts = z.infer<typeof Shortcuts>;

export const UpdateShortcuts = z.partialRecord(ShortcutAction, ShortcutKey.nullable());
export type UpdateShortcuts = z.infer<typeof UpdateShortcuts>;

export const RESERVED_SHORTCUTS: Readonly<Record<string, string>> = Object.freeze({
  'Mod+P': `printing, which ${APP_NAME} refuses`,
  F6: 'moving between the sidebar and the entry',
  'Shift+F6': 'moving between the sidebar and the entry',
  'Shift+F10': 'opening the menu of what has focus',
  'Mod+A': 'select all',
  'Mod+C': 'copy',
  'Mod+X': 'cut',
  'Mod+V': 'paste',
  'Mod+Shift+V': 'paste',
  'Mod+Z': 'undo',
  'Mod+Y': 'redo',
  'Mod+Shift+Z': 'redo',
  'Mod+B': 'bold',
  'Mod+I': 'italic',
  'Mod+U': 'underline',
  'Mod+E': 'inline code',
  'Mod+Shift+S': 'strikethrough',
  'Mod+Shift+B': 'quote',
  'Mod+Shift+7': 'numbered list',
  'Mod+Shift+8': 'bulleted list',
  'Mod+Alt+C': 'code block',
  'Mod+Alt+0': 'normal text',
  'Mod+Alt+1': 'heading 1',
  'Mod+Alt+2': 'heading 2',
  'Mod+Alt+3': 'heading 3',
  'Mod+Alt+4': 'heading 4',
  'Mod+Alt+5': 'heading 5',
  'Mod+Alt+6': 'heading 6',
});

export function resolveShortcuts(
  stored: Readonly<Partial<Record<ShortcutAction, string>>>,
): Shortcuts {
  const resolved = { ...DEFAULT_SHORTCUTS } as Record<ShortcutAction, string>;
  for (const action of ShortcutAction.options) {
    const key = stored[action];
    if (key !== undefined) resolved[action] = key;
  }
  return resolved;
}

export type ShortcutProblem =
  | { readonly kind: 'invalid'; readonly action: ShortcutAction }
  | { readonly kind: 'reserved'; readonly action: ShortcutAction; readonly use: string }
  | { readonly kind: 'taken'; readonly action: ShortcutAction; readonly by: ShortcutAction }
  | { readonly kind: 'unbound'; readonly action: 'shortcuts' };

export function shortcutProblem(bindings: Readonly<Record<ShortcutAction, string>>): ShortcutProblem | null {
  if (bindings.shortcuts === '') return { kind: 'unbound', action: 'shortcuts' };
  const holder = new Map<string, ShortcutAction>();
  for (const action of ShortcutAction.options) {
    const key = bindings[action];
    if (key === '') continue;
    if (!ShortcutKey.safeParse(key).success) return { kind: 'invalid', action };
    const use = RESERVED_SHORTCUTS[key];
    if (use !== undefined) return { kind: 'reserved', action, use };
    const by = holder.get(key);
    if (by !== undefined) return { kind: 'taken', action, by };
    holder.set(key, action);
  }
  return null;
}
