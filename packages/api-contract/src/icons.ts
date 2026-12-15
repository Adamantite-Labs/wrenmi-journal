import { z } from 'zod';

import { DocId } from './common.js';

export const ICON_LIBRARIES = ['emoji', 'lucide', 'phosphor'] as const;
export type IconLibrary = (typeof ICON_LIBRARIES)[number];

export const ICON = /^(?:emoji:[^\s\p{Cc}]{1,24}|(?:lucide|phosphor):[a-z0-9-]{1,64})$/u;
export const Icon = z.string().max(160).regex(ICON);
export type Icon = z.infer<typeof Icon>;

export const ICON_KEY = 'icon';

export const SetIconRequest = z.object({ icon: Icon.nullable() });
export type SetIconRequest = z.infer<typeof SetIconRequest>;

export const SetTagIconRequest = z.object({ tag: z.string().min(1).max(100), icon: Icon.nullable() });
export type SetTagIconRequest = z.infer<typeof SetTagIconRequest>;

export const EntryIconResponse = z.object({ docId: DocId, icon: Icon.nullable() });
export type EntryIconResponse = z.infer<typeof EntryIconResponse>;
