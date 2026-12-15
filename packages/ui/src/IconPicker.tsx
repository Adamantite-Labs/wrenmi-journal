import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';

import type { IconLibrary } from '@wrenmi/api-contract';

import { MarkIcon, PackIcon, parseIcon, useLibrary, type EmojiData, type Pack } from './icons.js';

export const COLUMNS = 8;
export const MOST_SHOWN = 320;

const LIBRARIES: readonly { readonly id: IconLibrary; readonly name: string; readonly sample: string }[] = [
  { id: 'emoji', name: 'Emoji', sample: 'emoji:🙂' },
  { id: 'lucide', name: 'Lucide', sample: 'lucide:feather' },
  { id: 'phosphor', name: 'Phosphor', sample: 'phosphor:star' },
];

export const SKIN_TONES = ['', '\u{1F3FB}', '\u{1F3FC}', '\u{1F3FD}', '\u{1F3FE}', '\u{1F3FF}'] as const;
const TONE_NAMES = ['Default', 'Light', 'Medium-light', 'Medium', 'Medium-dark', 'Dark'];

export function withTone(emoji: string, tone: string): string {
  if (tone === '') return emoji;
  const [first = '', ...rest] = Array.from(emoji);
  const after = rest[0] === '️' ? rest.slice(1) : rest;
  return [first, tone, ...after].join('');
}

let recent: string[] = [];
const MOST_RECENT = COLUMNS * 2;
function remember(icon: string): void {
  recent = [icon, ...recent.filter((one) => one !== icon)].slice(0, MOST_RECENT);
}

const fold = (text: string): string => text.normalize('NFC').toLocaleLowerCase();

export interface IconPickerProps {
  readonly at: { readonly x: number; readonly y: number };
  readonly forName: string;
  readonly current: string | null;
  readonly onChoose: (icon: string | null) => void;
  readonly onClose: () => void;
}

export function IconPicker({ at, forName, current, onChoose, onClose }: IconPickerProps) {
  const [library, setLibrary] = useState<IconLibrary>(parseIcon(current)?.library ?? 'emoji');
  const [query, setQuery] = useState('');
  const [tone, setTone] = useState<string>(SKIN_TONES[0]);
  const box = useRef<HTMLDivElement | null>(null);
  const grid = useRef<HTMLDivElement | null>(null);
  const field = useRef<HTMLInputElement | null>(null);
  const [placed, setPlaced] = useState<{ left: number; top: number } | null>(null);

  const emoji = useLibrary<EmojiData>(library === 'emoji' ? 'emoji' : null);
  const pack = useLibrary<Pack>(library === 'emoji' ? null : library);

  useLayoutEffect(() => {
    const el = box.current;
    if (el === null) return;
    const rect = el.getBoundingClientRect();
    const margin = 8;
    const left = Math.min(Math.max(margin, at.x), Math.max(margin, window.innerWidth - margin - rect.width));
    const below = at.y + rect.height <= window.innerHeight - margin;
    const top = below ? at.y : Math.max(margin, window.innerHeight - margin - rect.height);
    setPlaced((was) => (was?.left === left && was.top === top ? was : { left, top }));
  });

  useEffect(() => {
    field.current?.focus();
  }, [library]);

  useEffect(() => {
    const away = (event: PointerEvent) => {
      if (box.current?.contains(event.target as Node) === true) return;
      onClose();
    };
    document.addEventListener('pointerdown', away);
    return () => document.removeEventListener('pointerdown', away);
  }, [onClose]);

  const choose = (icon: string | null): void => {
    if (icon !== null) remember(icon);
    onChoose(icon);
  };

  const wanted = fold(query.trim());
  const emojiGroups = useMemo(() => {
    if (emoji === null) return [];
    return emoji.groups
      .map((group) => ({
        name: group.name,
        emojis: group.emojis.filter(([, name]) => wanted === '' || fold(name).includes(wanted)),
      }))
      .filter((group) => group.emojis.length > 0);
  }, [emoji, wanted]);
  const packFound = useMemo(() => {
    if (pack === null) return { names: [] as string[], more: 0 };
    const all = Object.entries(pack.icons)
      .filter(([name, icon]) => wanted === '' || name.includes(wanted) || fold(icon.t).includes(wanted))
      .map(([name]) => name);
    return { names: all.slice(0, MOST_SHOWN), more: Math.max(0, all.length - MOST_SHOWN) };
  }, [pack, wanted]);

  const onGridKey = (event: KeyboardEvent<HTMLDivElement>): void => {
    const cells = Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('button.icon-cell') ?? []);
    const at = cells.indexOf(document.activeElement as HTMLButtonElement);
    if (at === -1) return;
    const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -COLUMNS, ArrowDown: COLUMNS }[event.key];
    if (step === undefined) return;
    event.preventDefault();
    const next = at + step;
    if (next < 0) field.current?.focus();
    else cells[Math.min(next, cells.length - 1)]?.focus();
  };

  const cell = (icon: string, label: string, key: string) => (
    <button
      key={key}
      type="button"
      className={`icon-cell${icon === current ? ' on' : ''}`}
      aria-label={label}
      aria-pressed={icon === current}
      title={label}
      onClick={() => choose(icon)}
    >
      <MarkIcon icon={icon} size={20} />
    </button>
  );

  const shownRecent = recent.filter((icon) => parseIcon(icon)?.library === library);

  return createPortal(
    <div
      ref={box}
      className="icon-picker"
      role="dialog"
      aria-label={`Icon for “${forName}”`}
      style={placed === null ? { visibility: 'hidden', left: 0, top: 0 } : { left: `${String(placed.left)}px`, top: `${String(placed.top)}px` }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="icon-picker-head">
        <input
          ref={field}
          type="search"
          aria-label={`Search ${LIBRARIES.find((l) => l.id === library)!.name}`}
          placeholder="Search"
          value={query}
          spellCheck={false}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown') {
              event.preventDefault();
              grid.current?.querySelector<HTMLButtonElement>('button.icon-cell')?.focus();
            } else if (event.key === 'Enter') {
              event.preventDefault();
              grid.current?.querySelector<HTMLButtonElement>('button.icon-cell')?.click();
            }
          }}
        />
        {current !== null && (
          <button type="button" className="icon-picker-remove" onClick={() => choose(null)}>
            Remove icon
          </button>
        )}
      </div>

      {library === 'emoji' && (
        <div className="icon-picker-tones" role="radiogroup" aria-label="Skin tone">
          {SKIN_TONES.map((one, i) => (
            <button
              key={TONE_NAMES[i]}
              type="button"
              role="radio"
              aria-checked={tone === one}
              aria-label={`${TONE_NAMES[i]!} skin tone`}
              title={`${TONE_NAMES[i]!} skin tone`}
              className={tone === one ? 'on' : ''}
              onClick={() => setTone(one)}
            >
              <span aria-hidden="true">{withTone('\u{1F44B}', one)}</span>
            </button>
          ))}
        </div>
      )}

      <div className="icon-picker-grid" ref={grid} onKeyDown={onGridKey}>
        {wanted === '' && shownRecent.length > 0 && (
          <section aria-label="Recently used">
            <h3>Recently used</h3>
            <div className="icon-picker-cells">{shownRecent.map((icon) => cell(icon, parseIcon(icon)!.name, `recent:${icon}`))}</div>
          </section>
        )}
        {library === 'emoji' ? (
          emoji === null ? (
            <p className="icon-picker-note">Loading…</p>
          ) : emojiGroups.length === 0 ? (
            <p className="icon-picker-note">No emoji called “{query.trim()}”.</p>
          ) : (
            emojiGroups.map((group) => (
              <section key={group.name} aria-label={group.name}>
                <h3>{group.name}</h3>
                <div className="icon-picker-cells">
                  {group.emojis.map(([char, name, toned]) => {
                    const shown = toned === 1 ? withTone(char, tone) : char;
                    return cell(`emoji:${shown}`, name, char);
                  })}
                </div>
              </section>
            ))
          )
        ) : pack === null ? (
          <p className="icon-picker-note">Loading…</p>
        ) : packFound.names.length === 0 ? (
          <p className="icon-picker-note">No icon called “{query.trim()}”.</p>
        ) : (
          <>
            <div className="icon-picker-cells">
              {packFound.names.map((name) => (
                <button
                  key={name}
                  type="button"
                  className={`icon-cell${`${library}:${name}` === current ? ' on' : ''}`}
                  aria-label={name.replace(/-/g, ' ')}
                  aria-pressed={`${library}:${name}` === current}
                  title={name.replace(/-/g, ' ')}
                  onClick={() => choose(`${library}:${name}`)}
                >
                  <PackIcon library={library as 'lucide' | 'phosphor'} name={name} size={20} />
                </button>
              ))}
            </div>
            {packFound.more > 0 && (
              <p className="icon-picker-note">{packFound.more.toLocaleString()} more — type to find one.</p>
            )}
          </>
        )}
      </div>

      <div className="icon-picker-libraries" role="tablist" aria-label="Icon libraries">
        {LIBRARIES.map((one) => (
          <button
            key={one.id}
            type="button"
            role="tab"
            aria-selected={library === one.id}
            className={library === one.id ? 'on' : ''}
            onClick={() => {
              setLibrary(one.id);
              setQuery('');
            }}
          >
            <MarkIcon icon={one.sample} size={16} />
            <span>{one.name}</span>
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
