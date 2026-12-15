import { createElement, useEffect, useState, type ReactNode } from 'react';

import { ENTRY_META_FIELD, ICON, ICON_KEY, type IconLibrary } from '@wrenmi/api-contract';

export interface Pack {
  readonly viewBox: string;
  readonly draw: 'stroke' | 'fill';
  readonly icons: Readonly<Record<string, { readonly s: readonly (readonly [string, Readonly<Record<string, string>>])[]; readonly t: string }>>;
}

export interface EmojiData {
  readonly groups: readonly { readonly name: string; readonly emojis: readonly (readonly [string, string, 0 | 1])[] }[];
}

const SHAPES: Readonly<Record<string, readonly string[]>> = {
  path: ['d'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
};
const GEOMETRY = /^[0-9MmLlHhVvCcSsQqTtAaZz.,\s+-]*$/u;

export const ENTRY_ICON_EVENT = 'wrenmi:entry-icon';

export const ICON_ORIGIN = 'wrenmi:icon';

export function setIconIn(doc: import('yjs').Doc, icon: string | null): void {
  doc.transact(() => {
    const meta = doc.getMap(ENTRY_META_FIELD);
    if (icon === null) meta.delete(ICON_KEY);
    else meta.set(ICON_KEY, icon);
  }, ICON_ORIGIN);
}

export type IconSubject = (
  | { readonly kind: 'entry' | 'notebook'; readonly docId: string }
  | { readonly kind: 'tag'; readonly tag: string }
  | { readonly kind: 'group'; readonly groupId: string }
) & { readonly name: string; readonly current: string | null };

export function parseIcon(icon: string | null | undefined): { readonly library: IconLibrary; readonly name: string } | null {
  if (typeof icon !== 'string' || !ICON.test(icon)) return null;
  const colon = icon.indexOf(':');
  return { library: icon.slice(0, colon) as IconLibrary, name: icon.slice(colon + 1) };
}

const loaded = new Map<string, Promise<unknown>>();
const ready = new Map<string, unknown>();

function load(library: 'lucide' | 'phosphor' | 'emoji'): Promise<unknown> {
  let found = loaded.get(library);
  if (found === undefined) {
    found = (
      library === 'lucide'
        ? import('./icons/lucide.json?raw')
        : library === 'phosphor'
          ? import('./icons/phosphor.json?raw')
          : import('./icons/emoji.json?raw')
    ).then((module: { default: string }) => {
      const data: unknown = JSON.parse(module.default);
      ready.set(library, data);
      return data;
    });
    loaded.set(library, found);
  }
  return found;
}

export function useLibrary<T extends Pack | EmojiData>(library: 'lucide' | 'phosphor' | 'emoji' | null): T | null {
  const [, again] = useState(0);
  const held = library === null ? undefined : ready.get(library);
  useEffect(() => {
    if (library === null || held !== undefined) return;
    let current = true;
    void load(library).then(
      () => {
        if (current) again((n) => n + 1);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [library, held]);
  return (held as T | undefined) ?? null;
}

export function shapesOf(shapes: Pack['icons'][string]['s']): ReactNode[] | null {
  const out: ReactNode[] = [];
  for (const [i, [tag, attrs]] of shapes.entries()) {
    const allowed = SHAPES[tag];
    if (allowed === undefined) return null;
    const props: Record<string, string | number> = { key: i };
    for (const [name, value] of Object.entries(attrs)) {
      if (!allowed.includes(name) || typeof value !== 'string' || !GEOMETRY.test(value)) return null;
      props[name] = value;
    }
    out.push(createElement(tag, props));
  }
  return out;
}

export function PackIcon({ library, name, size = 16 }: { library: 'lucide' | 'phosphor'; name: string; size?: number }) {
  const pack = useLibrary<Pack>(library);
  const icon = pack?.icons[name];
  const shapes = icon === undefined ? null : shapesOf(icon.s);
  if (pack === null || shapes === null) return null;
  return (
    <svg
      className={`mark-icon pack ${library}`}
      data-icon={library}
      viewBox={pack.viewBox}
      width={size}
      height={size}
      aria-hidden="true"
      focusable="false"
      {...(pack.draw === 'stroke'
        ? { fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' }
        : { fill: 'currentColor' })}
    >
      {shapes}
    </svg>
  );
}

export function MarkIcon({ icon, fallback = null, size = 16 }: { icon: string | null | undefined; fallback?: ReactNode; size?: number }) {
  const parsed = parseIcon(icon);
  if (parsed === null) return <>{fallback}</>;
  if (parsed.library === 'emoji') {
    return (
      <span className="mark-icon emoji" data-icon="emoji" aria-hidden="true" style={{ fontSize: `${String(size)}px` }}>
        {parsed.name}
      </span>
    );
  }
  return <PackIcon library={parsed.library} name={parsed.name} size={size} />;
}
