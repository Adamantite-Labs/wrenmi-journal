import { useId, useState, type MouseEvent } from 'react';

import { colourOf, type TagColours } from './tags.js';

const NO_COLOURS: TagColours = new Map();

function clean(raw: string): string {
  return raw.trim().replace(/\s+/g, ' ');
}

export interface TagMenuRequest {
  readonly tag: string;
  readonly x: number;
  readonly y: number;
  readonly remove: (() => void) | null;
  readonly files: readonly string[];
  readonly adopt: (() => void) | null;
}

function menuAt(
  event: MouseEvent<HTMLElement>,
  tag: string,
  remove: (() => void) | null,
  files: readonly string[] = [],
  adopt: (() => void) | null = null,
): TagMenuRequest {
  event.preventDefault();
  const box = event.currentTarget.getBoundingClientRect();
  const keyed = event.clientX === 0 && event.clientY === 0;
  return { tag, x: keyed ? box.left : event.clientX, y: keyed ? box.bottom : event.clientY, remove, files, adopt };
}

export function TagField({
  tags,
  known,
  colours = NO_COLOURS,
  onChange,
  inherited = [],
  onRemoveInherited,
  onTagMenu,
  listLabel = 'Tags on this entry',
  fromNotes,
}: {
  readonly tags: readonly string[];
  readonly listLabel?: string;
  readonly fromNotes?: ReadonlyMap<string, number>;
  readonly known: readonly string[];
  readonly colours?: TagColours;
  onChange: (next: readonly string[]) => void;
  inherited?: readonly { readonly tag: string; readonly files: readonly string[] }[];
  onRemoveInherited?: (tag: string) => void;
  onTagMenu?: ((menu: TagMenuRequest) => void) | undefined;
}) {
  const [draft, setDraft] = useState('');
  const labelId = useId();
  const noteCount = (tag: string): number => {
    for (const [name, count] of fromNotes ?? []) if (name.toLowerCase() === tag.toLowerCase()) return count;
    return 0;
  };

  const add = (raw: string): void => {
    const tag = clean(raw);
    setDraft('');
    if (tag === '') return;
    if (tags.some((existing) => existing.toLowerCase() === tag.toLowerCase())) return;
    onChange([...tags, tag]);
  };

  const remove = (tag: string): void => {
    onChange(tags.filter((existing) => existing !== tag));
  };

  const typed = clean(draft).toLowerCase();
  const suggestions =
    typed === ''
      ? []
      : known
          .filter(
            (tag) =>
              tag.toLowerCase().includes(typed) &&
              !tags.some((existing) => existing.toLowerCase() === tag.toLowerCase()),
          )
          .slice(0, 6);

  return (
    <div className="tag-field">
      <span className="tag-field-label" id={labelId}>
        Tags
      </span>
      <ul className="tag-chips" aria-label={listLabel}>
        {tags.map((tag) => (
          <li
            key={tag}
            className={`tag-chip${noteCount(tag) > 0 ? ' from-note' : ''}`}
            title={noteCount(tag) === 0 ? undefined : noteCount(tag) === 1 ? 'From a note' : `From ${String(noteCount(tag))} notes`}
            data-colour={colourOf(colours, tag)}
            onContextMenu={onTagMenu === undefined ? undefined : (event) => onTagMenu(menuAt(event, tag, () => remove(tag)))}
          >
            <span>{tag}</span>
            {noteCount(tag) > 0 && <span className="sr-only">, from a note</span>}
            <button
              type="button"
              aria-label={`Remove tag ${tag}`}
              onClick={() => remove(tag)}
            >
              <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
                <path
                  d="M2 2l6 6M8 2l-6 6"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                />
              </svg>
            </button>
          </li>
        ))}
        {inherited
          .filter(({ tag }) => !tags.some((own) => own.toLowerCase() === tag.toLowerCase()))
          .map(({ tag, files }) => {
            const from = `From ${files.join(', ')}`;
            return (
              <li
                key={`file:${tag}`}
                className="tag-chip from-file"
                data-colour={colourOf(colours, tag)}
                title={from}
                onContextMenu={
                  onTagMenu === undefined
                    ? undefined
                    : (event) =>
                        onTagMenu(menuAt(event, tag, onRemoveInherited === undefined ? null : () => onRemoveInherited(tag), files, () => add(tag)))
                }
              >
                <svg viewBox="0 0 24 24" width="11" height="11" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21.4 11.1 12.2 20.3a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5" />
                </svg>
                <span>{tag}</span>
                <span className="sr-only">{`, ${from.toLowerCase()}`}</span>
                {onRemoveInherited !== undefined && (
                  <button type="button" aria-label={`Remove tag ${tag} from ${files.join(', ')}`} onClick={() => onRemoveInherited(tag)}>
                    <svg viewBox="0 0 10 10" width="8" height="8" aria-hidden="true">
                      <path d="M2 2l6 6M8 2l-6 6" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                    </svg>
                  </button>
                )}
              </li>
            );
          })}
        <li className="tag-input">
          <input
            value={draft}
            aria-labelledby={labelId}
            placeholder={tags.length === 0 ? 'Add a tag' : 'Add another'}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => {
              const value = event.target.value;
              if (value.includes(',')) {
                for (const part of value.split(',')) add(part);
                return;
              }
              setDraft(value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                add(draft);
                return;
              }
              if (event.key === 'Backspace' && draft === '' && tags.length > 0) {
                event.preventDefault();
                remove(tags[tags.length - 1] as string);
              }
            }}
            onBlur={() => add(draft)}
          />
        </li>
      </ul>
      {suggestions.length > 0 && (
        <ul className="tag-suggestions" aria-label="Tags you have used before">
          {suggestions.map((tag) => (
            <li key={tag}>
              <button
                type="button"
                onMouseDown={(event) => {
                  event.preventDefault();
                  add(tag);
                }}
              >
                {tag}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
