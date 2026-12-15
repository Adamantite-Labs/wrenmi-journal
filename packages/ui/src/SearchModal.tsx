import { dateText, timeText } from './dates.js';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';

import {
  AttachmentKind,
  MATCH_CLOSE,
  MATCH_OPEN,
  MAX_RATING,
  type FieldDefinition,
  type ListFieldsResponse,
  type Notebook,
  type SearchDateField,
  type SearchHit,
  type SearchResponse,
} from '@wrenmi/api-contract';

import { indentOf } from './indent.js';
import { TagStrip } from './EntryCard.js';
import { EntryIcon, NotebookIcon } from './marks.js';
import { NotebookTrail, byPlace, trailOf } from './NotebookTree.js';
import { Keys } from './ShortcutSheet.js';
import { colourOf, type TagColours } from './tags.js';
import { call, type Transport } from './transport.js';

export const SEARCH_PAGE = 50;
const MOST_NAMES = 3;
const SETTLE_MS = 120;
const DAY = 86_400_000;

export type DatePreset = 'any' | 'today' | 'week' | 'month' | 'year' | 'custom';

const DATE_PRESETS: ReadonlyArray<{ readonly value: DatePreset; readonly label: string }> = [
  { value: 'any', label: 'Any time' },
  { value: 'today', label: 'Today' },
  { value: 'week', label: 'Last 7 days' },
  { value: 'month', label: 'Last 30 days' },
  { value: 'year', label: 'This year' },
  { value: 'custom', label: 'Choose dates…' },
];

interface Filters {
  readonly notebook: string | null;
  readonly tags: readonly string[];
  readonly dateField: SearchDateField;
  readonly date: DatePreset;
  readonly fromDay: string;
  readonly toDay: string;
  readonly attachments: readonly AttachmentKind[];
  readonly fields: readonly FieldFilter[];
}

interface FieldFilter {
  readonly fieldId: string;
  readonly value: string | null;
}

const NO_FILTERS: Filters = {
  notebook: null,
  tags: [],
  dateField: 'created',
  date: 'any',
  fromDay: '',
  toDay: '',
  attachments: [],
  fields: [],
};

const startOfDay = (ms: number): number => {
  const day = new Date(ms);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
};

export function dateRange(
  preset: DatePreset,
  now: number,
  fromDay = '',
  toDay = '',
): { readonly from?: number; readonly to?: number } | null {
  const today = startOfDay(now);
  switch (preset) {
    case 'any':
      return null;
    case 'today':
      return { from: today };
    case 'week':
      return { from: today - 6 * DAY };
    case 'month':
      return { from: today - 29 * DAY };
    case 'year':
      return { from: new Date(new Date(now).getFullYear(), 0, 1).getTime() };
    case 'custom': {
      const at = (day: string) => {
        const [y, m, d] = day.split('-').map(Number);
        return new Date(y ?? 0, (m ?? 1) - 1, d ?? 1).getTime();
      };
      const range: { from?: number; to?: number } = {};
      if (fromDay !== '') range.from = at(fromDay);
      if (toDay !== '') range.to = at(toDay) + DAY;
      return range.from === undefined && range.to === undefined ? null : range;
    }
  }
}

export function asTyped(words: string): string {
  const trimmed = words.trim();
  if (trimmed === '') return '';
  const balanced = (trimmed.match(/"/g)?.length ?? 0) % 2 === 0;
  return balanced && /[\p{L}\p{N}]$/u.test(trimmed) ? `${trimmed}*` : trimmed;
}

const fold = (text: string): string =>
  text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase();

const termsOf = (words: string): string[] =>
  words
    .replace(/["*]/g, ' ')
    .split(/\s+/)
    .filter((term) => term !== '');

function Marked({ text, terms }: { text: string; terms: readonly string[] }) {
  if (terms.length === 0) return <>{text}</>;
  const folded = fold(text);
  if (folded.length !== text.length) return <>{text}</>;
  const marks: [number, number][] = [];
  for (const term of terms.map(fold)) {
    let at = folded.indexOf(term);
    while (at !== -1) {
      const before = at === 0 ? '' : folded[at - 1]!;
      if (!/[\p{L}\p{N}]/u.test(before)) {
        let end = at + term.length;
        while (end < folded.length && /[\p{L}\p{N}]/u.test(folded[end]!)) end++;
        marks.push([at, end]);
      }
      at = folded.indexOf(term, at + 1);
    }
  }
  if (marks.length === 0) return <>{text}</>;
  marks.sort((a, b) => a[0] - b[0]);
  const parts: ReactNode[] = [];
  let from = 0;
  for (const [start, end] of marks) {
    if (start < from) continue;
    parts.push(text.slice(from, start), <mark key={start}>{text.slice(start, end)}</mark>);
    from = end;
  }
  parts.push(text.slice(from));
  return <>{parts}</>;
}

export function Snippet({ text }: { text: string }) {
  const parts: ReactNode[] = [];
  let rest = text;
  let key = 0;
  for (;;) {
    const open = rest.indexOf(MATCH_OPEN);
    if (open === -1) break;
    const close = rest.indexOf(MATCH_CLOSE, open);
    if (close === -1) break;
    parts.push(rest.slice(0, open), <mark key={key++}>{rest.slice(open + 1, close)}</mark>);
    rest = rest.slice(close + 1);
  }
  parts.push(rest.replaceAll(MATCH_OPEN, '').replaceAll(MATCH_CLOSE, ''));
  return <>{parts}</>;
}

const shortDate = (ms: number): string => dateText(ms);
const clock = (ms: number): string => timeText(ms);

const plural = (count: number, one: string, many: string): string =>
  `${String(count)} ${count === 1 ? one : many}`;

function subtreeOf(notebooks: readonly Notebook[], root: string): string[] {
  const found = [root];
  for (let at = 0; at < found.length; at++) {
    for (const child of notebooks) if (child.parentId === found[at]) found.push(child.docId);
  }
  return found;
}

function treeOrder(notebooks: readonly Notebook[]): { notebook: Notebook; depth: number }[] {
  const out: { notebook: Notebook; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const notebook of notebooks
      .filter((one) => one.parentId === parent)
      .sort(byPlace)) {
      out.push({ notebook, depth });
      walk(notebook.docId, depth + 1);
    }
  };
  walk(null, 0);
  return out;
}

const Glyph = ({ d, size = 16 }: { d: readonly string[]; size?: number }) => (
  <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" fill="none"
       stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    {d.map((path) => (
      <path key={path} d={path} />
    ))}
  </svg>
);
const GLASS = ['M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13Z', 'm16 16 4 4'];
const TAG = ['M3.5 12.2V5a1.5 1.5 0 0 1 1.5-1.5h7.2l8.3 8.3a1.5 1.5 0 0 1 0 2.1l-7 7a1.5 1.5 0 0 1-2.1 0Z', 'M8 8h.01'];
const CALENDAR = ['M5.5 5h13A1.5 1.5 0 0 1 20 6.5v12a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-12A1.5 1.5 0 0 1 5.5 5Z', 'M4 10h16', 'M8.5 3v4', 'M15.5 3v4'];
const PICTURE = ['M5.5 4h13A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 18.5v-13A1.5 1.5 0 0 1 5.5 4Z', 'M9 10.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3Z', 'm20 15-4.5-4.5L6 20'];
const FIELD = ['M4 6.5h16', 'M4 12h11', 'M4 17.5h7'];
const PAGE = ['M14 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V8Z', 'M14 3.5V8h4.5'];
const NOTE = ['M9 18V5.5l11-2V16', 'M9 18a3 3 0 1 1-3-3 3 3 0 0 1 3 3Z', 'M20 16a3 3 0 1 1-3-3 3 3 0 0 1 3 3Z'];
const CLIP = ['m20 11.5-8.1 8.1a5 5 0 0 1-7.1-7.1l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7l-8.5 8.5a1.7 1.7 0 0 1-2.4-2.4l7.8-7.8'];
const CHEVRON = ['m7 10 5 5 5-5'];

const ATTACHMENT_LABELS: Readonly<Record<AttachmentKind, string>> = { picture: 'Pictures', audio: 'Audio', file: 'Files' };
const ATTACHMENT_MARKS: Readonly<Record<AttachmentKind, readonly string[]>> = { picture: PICTURE, audio: NOTE, file: PAGE };
const CROSS = ['M7 7l10 10', 'M17 7 7 17'];
const RETURN = ['M19 6v5a3 3 0 0 1-3 3H6', 'm10 10-4 4 4 4'];

type Menu = 'notebook' | 'tags' | 'date' | 'attachments' | 'fields' | null;

type Option =
  | { readonly kind: 'notebook'; readonly notebook: Notebook }
  | { readonly kind: 'tag'; readonly tag: string }
  | { readonly kind: 'entry'; readonly hit: SearchHit }
  | { readonly kind: 'more' };

export function SearchModal({
  transport,
  notebooks,
  tags,
  colours,
  onOpenEntry,
  initialWords = '',
  initialTags = [],
  onShowNotebook,
  onClose,
}: {
  transport: Transport;
  notebooks: readonly Notebook[];
  tags: readonly string[];
  colours: TagColours;
  onOpenEntry: (docId: string, words: string) => void;
  initialWords?: string;
  initialTags?: readonly string[];
  onShowNotebook: (docId: string) => void;
  onClose: () => void;
}) {
  const [words, setWords] = useState(initialWords);
  const [filters, setFilters] = useState<Filters>(() => ({ ...NO_FILTERS, tags: initialTags }));
  const [menu, setMenu] = useState<Menu>(null);
  const [hits, setHits] = useState<readonly SearchHit[]>([]);
  const [total, setTotal] = useState(0);
  const [searched, setSearched] = useState(false);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState(0);
  const [counts, setCounts] = useState<ReadonlyMap<string, number>>(new Map());
  const [fieldDefs, setFieldDefs] = useState<readonly FieldDefinition[]>([]);
  useEffect(() => {
    void call<ListFieldsResponse>(transport, 'GET', '/fields')
      .then((got) => setFieldDefs(got.fields))
      .catch(() => undefined);
  }, [transport]);
  const input = useRef<HTMLInputElement>(null);
  const dialog = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const asked = useRef(0);

  useEffect(() => {
    const before = document.activeElement;
    input.current?.focus();
    return () => {
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  const hadMenu = useRef(false);
  useEffect(() => {
    if (menu === null && hadMenu.current) input.current?.focus();
    hadMenu.current = menu !== null;
  }, [menu]);

  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      event.preventDefault();
      close.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const byId = useMemo(() => new Map(notebooks.map((one) => [one.docId, one])), [notebooks]);
  const range = dateRange(filters.date, Date.now(), filters.fromDay, filters.toDay);
  const filtered =
    filters.notebook !== null ||
    filters.tags.length > 0 ||
    range !== null ||
    filters.attachments.length > 0 ||
    filters.fields.length > 0;
  const typed = words.trim() !== '';

  const requestFor = (offset: number): string | null => {
    if (!typed && !filtered) return null;
    const params = new URLSearchParams();
    if (typed) params.set('q', asTyped(words));
    if (filters.notebook !== null) {
      for (const id of subtreeOf(notebooks, filters.notebook)) params.append('notebook', id);
    }
    for (const tag of filters.tags) params.append('tag', tag);
    if (range !== null) {
      params.set('dateField', filters.dateField);
      if (range.from !== undefined) params.set('from', String(range.from));
      if (range.to !== undefined) params.set('to', String(range.to));
    } else if (filters.dateField !== 'created') {
      params.set('dateField', filters.dateField);
    }
    for (const kind of filters.attachments) params.append('attachment', kind);
    for (const field of filters.fields) {
      const value = field.value?.trim() ?? '';
      params.append('field', value === '' ? field.fieldId : `${field.fieldId}:${value}`);
    }
    params.set('limit', String(SEARCH_PAGE));
    if (offset > 0) params.set('offset', String(offset));
    return `/entries/search?${params.toString()}`;
  };
  const first = requestFor(0);

  useEffect(() => {
    const ask = ++asked.current;
    if (first === null) {
      setHits([]);
      setTotal(0);
      setSearched(false);
      setFailed(false);
      return;
    }
    const timer = setTimeout(() => {
      call<SearchResponse>(transport, 'GET', first).then(
        (found) => {
          if (ask !== asked.current) return;
          setHits(found.hits);
          setTotal(found.total);
          setSearched(true);
          setFailed(false);
          setActive(0);
          list.current?.scrollTo?.({ top: 0 });
        },
        () => {
          if (ask !== asked.current) return;
          setHits([]);
          setTotal(0);
          setSearched(false);
          setFailed(true);
        },
      );
    }, typed ? SETTLE_MS : 0);
    return () => clearTimeout(timer);
  }, [first, transport, typed]);

  const more = () => {
    const next = requestFor(hits.length);
    if (next === null) return;
    const ask = asked.current;
    void call<SearchResponse>(transport, 'GET', next).then(
      (found) => {
        if (ask !== asked.current) return;
        setHits((now) => [...now, ...found.hits]);
        setTotal(found.total);
      },
      () => undefined,
    );
  };

  const names = useMemo<Option[]>(() => {
    const terms = termsOf(words).map(fold);
    if (terms.length === 0) return [];
    const holds = (name: string) => terms.every((term) => fold(name).includes(term));
    const found: Option[] = [
      ...notebooks.filter((one) => holds(one.title)).map((notebook) => ({ kind: 'notebook' as const, notebook })),
      ...tags.filter(holds).map((tag) => ({ kind: 'tag' as const, tag })),
    ];
    return found.slice(0, MOST_NAMES);
  }, [words, notebooks, tags]);

  useEffect(() => {
    let current = true;
    for (const option of names) {
      const key = option.kind === 'notebook' ? `n:${option.notebook.docId}` : option.kind === 'tag' ? `t:${option.tag}` : '';
      if (key === '' || counts.has(key)) continue;
      const query =
        option.kind === 'notebook'
          ? `notebook=${option.notebook.docId}`
          : `tag=${encodeURIComponent(option.kind === 'tag' ? option.tag : '')}`;
      void call<SearchResponse>(transport, 'GET', `/entries/search?${query}&limit=1`).then(
        (found) => {
          if (current) setCounts((now) => new Map(now).set(key, found.total));
        },
        () => undefined,
      );
    }
    return () => {
      current = false;
    };
  }, [names, transport, counts]);

  const options: Option[] = [
    ...names,
    ...hits.map((hit) => ({ kind: 'entry' as const, hit })),
    ...(hits.length < total ? [{ kind: 'more' as const }] : []),
  ];
  const at = Math.min(active, Math.max(0, options.length - 1));

  const goToTag = (tag: string): void => {
    if (counts.get(`t:${tag}`) === 1) {
      void call<SearchResponse>(transport, 'GET', `/entries/search?tag=${encodeURIComponent(tag)}&limit=1`).then(
        (found) => {
          const only = found.hits[0];
          if (only === undefined) return;
          onClose();
          onOpenEntry(only.docId, '');
        },
        () => undefined,
      );
      return;
    }
    setWords('');
    setFilters((now) => ({ ...now, tags: [tag] }));
    setActive(0);
    input.current?.focus();
  };

  const choose = (option: Option | undefined) => {
    if (option === undefined) return;
    if (option.kind === 'more') return more();
    if (option.kind === 'tag') return goToTag(option.tag);
    onClose();
    if (option.kind === 'entry') onOpenEntry(option.hit.docId, words);
    else onShowNotebook(option.notebook.docId);
  };

  useEffect(() => {
    document.getElementById(`search-option-${String(at)}`)?.scrollIntoView?.({ block: 'nearest' });
  }, [at]);

  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (menu !== null) setMenu(null);
      else onClose();
      return;
    }
    if (event.key === 'Tab') {
      const focusable = [
        ...(dialog.current?.querySelectorAll<HTMLElement>('input, button, [tabindex="0"]') ?? []),
      ].filter((el) => !el.hasAttribute('disabled'));
      const firstEl = focusable[0];
      const lastEl = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === firstEl) {
        event.preventDefault();
        lastEl?.focus();
      } else if (!event.shiftKey && document.activeElement === lastEl) {
        event.preventDefault();
        firstEl?.focus();
      }
      return;
    }
    if (event.target !== input.current) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (options[at + 1]?.kind === 'more') {
        more();
        setActive(at + 1);
      } else setActive(Math.min(at + 1, options.length - 1));
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActive(Math.max(at - 1, 0));
    } else if (event.key === 'Enter') {
      event.preventDefault();
      choose(options[at]);
    }
  };

  const terms = termsOf(words);
  const notebookName = (id: string | null) => (id === null ? '' : (byId.get(id)?.title ?? ''));
  const datedBy = (hit: SearchHit) => (filters.dateField === 'updated' ? hit.updatedAt : hit.createdAt);
  const set = (patch: Partial<Filters>) => setFilters((now) => ({ ...now, ...patch }));
  const dateLabel = DATE_PRESETS.find((one) => one.value === filters.date)?.label ?? '';
  const dateChip =
    range === null
      ? 'Date'
      : `${filters.dateField === 'updated' ? 'Edited' : 'Created'}: ${
          filters.date === 'custom' ? [filters.fromDay, filters.toDay].filter(Boolean).join(' – ') : dateLabel.toLowerCase()
        }`;

  const optionId = (index: number) => `search-option-${String(index)}`;
  const row = (option: Option, index: number) => ({
    id: optionId(index),
    role: 'option',
    'aria-selected': index === at,
    className: index === at ? 'search-row on' : 'search-row',
    onMouseMove: () => {
      if (index !== at) setActive(index);
    },
    onClick: () => choose(option),
  });

  const goTo = options.slice(0, names.length);
  const entryRows = options.slice(names.length);

  return (
    <div className="scrim search-scrim">
      <div
        ref={dialog}
        className="search-modal"
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        onKeyDown={onKeyDown}
        onMouseDown={(event) => {
          if (menu !== null && !(event.target as HTMLElement).closest('.search-menu, .search-chip')) setMenu(null);
        }}
      >
        <div className="search-box">
          <Glyph d={GLASS} size={20} />
          <input
            ref={input}
            id="search-words"
            type="text"
            role="combobox"
            aria-label="Search"
            aria-expanded={options.length > 0}
            aria-controls="search-results"
            aria-activedescendant={options.length > 0 ? optionId(at) : undefined}
            placeholder="Search titles and text"
            value={words}
            onChange={(event) => setWords(event.target.value)}
            autoComplete="off"
            spellCheck={false}
          />
          {words !== '' && (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear the search"
              onClick={() => {
                setWords('');
                input.current?.focus();
              }}
            >
              Clear
            </button>
          )}
          <span className="search-esc hint">
            <Keys binding="Escape" /> to close
          </span>
          <button type="button" className="search-close" aria-label="Close search" onClick={onClose}>
            <Glyph d={CROSS} />
          </button>
        </div>

        <div className="search-filters" role="group" aria-label="Filters">
          <Chip
            icon={<NotebookIcon />}
            label={filters.notebook === null ? 'Notebook' : notebookName(filters.notebook)}
            on={filters.notebook !== null}
            open={menu === 'notebook'}
            onToggle={() => setMenu(menu === 'notebook' ? null : 'notebook')}
            onClear={() => set({ notebook: null })}
            clearLabel="Clear the notebook filter"
          >
            <div className="search-menu" role="group" aria-label="Notebook">
              <MenuChoice on={filters.notebook === null} onPick={() => (set({ notebook: null }), setMenu(null))}>
                All notebooks
              </MenuChoice>
              {treeOrder(notebooks).map(({ notebook, depth }) => (
                <MenuChoice
                  key={notebook.docId}
                  depth={depth}
                  on={filters.notebook === notebook.docId}
                  onPick={() => (set({ notebook: notebook.docId }), setMenu(null))}
                >
                  {notebook.title}
                </MenuChoice>
              ))}
            </div>
          </Chip>
          <Chip
            icon={<Glyph d={TAG} />}
            label={filters.tags.length === 0 ? 'Tags' : filters.tags.join(', ')}
            on={filters.tags.length > 0}
            open={menu === 'tags'}
            onToggle={() => setMenu(menu === 'tags' ? null : 'tags')}
            onClear={() => set({ tags: [] })}
            clearLabel="Clear the tags filter"
          >
            <div className="search-menu" role="group" aria-label="Tags">
              {tags.length === 0 && <p className="hint">No tags yet.</p>}
              {tags.map((tag) => {
                const on = filters.tags.includes(tag);
                return (
                  <label key={tag} className="search-menu-check">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() => set({ tags: on ? filters.tags.filter((one) => one !== tag) : [...filters.tags, tag] })}
                    />
                    <span className="card-tag" data-colour={colourOf(colours, tag)}>
                      {tag}
                    </span>
                  </label>
                );
              })}
              {filters.tags.length > 1 && <p className="hint">Entries with all of these.</p>}
            </div>
          </Chip>
          <Chip
            icon={<Glyph d={CALENDAR} />}
            label={dateChip}
            on={range !== null}
            open={menu === 'date'}
            onToggle={() => setMenu(menu === 'date' ? null : 'date')}
            onClear={() => set({ date: 'any', fromDay: '', toDay: '', dateField: 'created' })}
            clearLabel="Clear the date filter"
          >
            <div className="search-menu search-date" role="group" aria-label="Date">
              <div className="search-segment" role="radiogroup" aria-label="Which date">
                {(['created', 'updated'] as const).map((field) => (
                  <button
                    key={field}
                    type="button"
                    role="radio"
                    aria-checked={filters.dateField === field}
                    className={filters.dateField === field ? 'on' : ''}
                    onClick={() => set({ dateField: field })}
                  >
                    {field === 'created' ? 'Created' : 'Last edited'}
                  </button>
                ))}
              </div>
              {DATE_PRESETS.map((preset) => (
                <MenuChoice
                  key={preset.value}
                  on={filters.date === preset.value}
                  onPick={() => {
                    set({ date: preset.value });
                    if (preset.value !== 'custom') setMenu(null);
                  }}
                >
                  {preset.label}
                </MenuChoice>
              ))}
              {filters.date === 'custom' && (
                <div className="search-days">
                  <label>
                    From
                    <input type="date" value={filters.fromDay} onChange={(e) => set({ fromDay: e.target.value })} />
                  </label>
                  <label>
                    To
                    <input type="date" value={filters.toDay} onChange={(e) => set({ toDay: e.target.value })} />
                  </label>
                </div>
              )}
            </div>
          </Chip>
          <Chip
            icon={<Glyph d={CLIP} />}
            label={
              filters.attachments.length === 0
                ? 'Attachments'
                : filters.attachments.map((kind) => ATTACHMENT_LABELS[kind]).join(', ')
            }
            on={filters.attachments.length > 0}
            open={menu === 'attachments'}
            onToggle={() => setMenu(menu === 'attachments' ? null : 'attachments')}
            onClear={() => set({ attachments: [] })}
            clearLabel="Clear the attachments filter"
          >
            <div className="search-menu" role="group" aria-label="Attachments">
              {AttachmentKind.options.map((kind) => {
                const on = filters.attachments.includes(kind);
                return (
                  <label key={kind} className="search-menu-check">
                    <input
                      type="checkbox"
                      checked={on}
                      onChange={() =>
                        set({
                          attachments: on ? filters.attachments.filter((one) => one !== kind) : [...filters.attachments, kind],
                        })
                      }
                    />
                    <Glyph d={ATTACHMENT_MARKS[kind]} />
                    {ATTACHMENT_LABELS[kind]}
                  </label>
                );
              })}
              {filters.attachments.length > 1 && <p className="hint">Entries with any of these.</p>}
            </div>
          </Chip>
          {fieldDefs.length > 0 && (
            <Chip
              icon={<Glyph d={FIELD} />}
              label={fieldChip(fieldDefs, filters.fields)}
              on={filters.fields.length > 0}
              open={menu === 'fields'}
              onToggle={() => setMenu(menu === 'fields' ? null : 'fields')}
              onClear={() => set({ fields: [] })}
              clearLabel="Clear the fields filter"
            >
              <FieldsMenu fields={fieldDefs} chosen={filters.fields} onChange={(fields) => set({ fields })} />
            </Chip>
          )}
        </div>

        <div className="search-results" id="search-results" role="listbox" aria-label="Results" ref={list}>
          {!typed && !filtered && (
            <p className="search-empty hint">
              Type to search titles and text. Use “quotes” for an exact phrase, or a filter to list
              entries without typing.
            </p>
          )}
          {failed && <p className="search-empty failed">Search could not run just now.</p>}

          {goTo.length > 0 && (
            <section className="search-section" aria-label="Go to" role="group">
              <h3>Go to</h3>
              {goTo.map((option, index) => {
                const notebook = option.kind === 'notebook' ? option.notebook : null;
                const tag = option.kind === 'tag' ? option.tag : '';
                const count = counts.get(notebook !== null ? `n:${notebook.docId}` : `t:${tag}`);
                return (
                  <div key={notebook?.docId ?? `tag:${tag}`} {...row(option, index)}>
                    <span className="search-mark-box" aria-hidden="true">
                      {notebook !== null ? <NotebookIcon /> : <Glyph d={TAG} />}
                    </span>
                    <span className="search-row-text">
                      <span className="search-row-title">
                        <Marked text={notebook?.title ?? tag} terms={terms} />
                      </span>
                      <span className="search-row-meta">
                        {notebook !== null ? 'Notebook' : 'Tag'}
                        {count !== undefined && (
                          <>
                            <span aria-hidden="true"> • </span>
                            {plural(count, 'entry', 'entries')}
                          </>
                        )}
                      </span>
                    </span>
                    <span className="search-row-action" aria-hidden="true">
                      {notebook !== null ? 'Show in sidebar' : count === 1 ? 'Open entry' : 'Show entries'}
                    </span>
                  </div>
                );
              })}
            </section>
          )}

          {searched && (
            <section className="search-section" aria-label="Entries" role="group">
              <h3>
                Entries
                <span className="search-total">
                  {typed ? plural(total, 'entry', 'entries') : `${plural(total, 'entry', 'entries')}, newest first`}
                </span>
              </h3>
              {total === 0 && (
                <p className="search-empty hint">
                  No entries match.{filtered ? ' Remove a filter to see more.' : ''}
                </p>
              )}
              {entryRows.map((option, offset) => {
                const index = names.length + offset;
                if (option.kind === 'more') {
                  return (
                    <div key="more" {...row(option, index)} className={`${row(option, index).className} search-more`}>
                      Show more — {plural(total - hits.length, 'entry', 'entries')} left
                    </div>
                  );
                }
                if (option.kind !== 'entry') return null;
                const { hit } = option;
                const when = datedBy(hit);
                return (
                  <div key={hit.docId} {...row(option, index)}>
                    <span className="search-mark-box plain" aria-hidden="true">
                      <EntryIcon />
                    </span>
                    <span className="search-row-text">
                      <span className="search-row-title">
                        <Marked text={hit.title === '' ? 'Untitled' : hit.title} terms={terms} />
                      </span>
                      <span className="search-row-meta">
                        {trailOf(notebooks, hit.notebookId).length > 0 && (
                          <>
                            <span className="search-row-trail">
                              <NotebookTrail trail={trailOf(notebooks, hit.notebookId)} />
                            </span>
                            <span aria-hidden="true"> • </span>
                          </>
                        )}
                        {shortDate(when)}
                        <span aria-hidden="true"> • </span>
                        {clock(when)}
                      </span>
                      {hit.snippet !== '' && (
                        <span className="search-row-snippet">
                          {hit.inNote === true && <span className="search-row-in-note">In a note: </span>}
                          <Snippet text={hit.snippet} />
                        </span>
                      )}
                      {(hit.tags.length > 0 || (hit.fileTags ?? []).length > 0) && (
                        <span className="search-row-tags">
                          <TagStrip tags={hit.tags} fileTags={(hit.fileTags ?? []).filter((t) => !hit.tags.includes(t))} colours={colours} />
                        </span>
                      )}
                    </span>
                    {index === at && (
                      <span className="search-enter" aria-hidden="true">
                        <Glyph d={RETURN} />
                      </span>
                    )}
                  </div>
                );
              })}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function fieldChip(fields: readonly FieldDefinition[], chosen: readonly FieldFilter[]): string {
  if (chosen.length === 0) return 'Fields';
  return chosen
    .map((one) => {
      const field = fields.find((f) => f.fieldId === one.fieldId);
      const name = field?.name ?? 'Field';
      const value = one.value?.trim() ?? '';
      if (value === '') return name;
      if (field?.type === 'yesno') return `${name}: ${value === 'true' ? 'yes' : 'no'}`;
      if (field?.type === 'rating') return `${name}: ${'★'.repeat(Number(value))}`;
      return `${name}: ${value}`;
    })
    .join(', ');
}

function FieldsMenu({
  fields,
  chosen,
  onChange,
}: {
  fields: readonly FieldDefinition[];
  chosen: readonly FieldFilter[];
  onChange: (next: FieldFilter[]) => void;
}) {
  const valueOf = (fieldId: string): string | null | undefined => chosen.find((one) => one.fieldId === fieldId)?.value;
  const setValue = (fieldId: string, value: string | null): void =>
    onChange(chosen.map((one) => (one.fieldId === fieldId ? { fieldId, value } : one)));
  return (
    <div className="search-menu search-fields" role="group" aria-label="Fields">
      {fields.map((field) => {
        const value = valueOf(field.fieldId);
        const on = value !== undefined;
        return (
          <div key={field.fieldId} className="search-field">
            <label className="search-menu-check">
              <input
                type="checkbox"
                checked={on}
                onChange={() =>
                  onChange(on ? chosen.filter((one) => one.fieldId !== field.fieldId) : [...chosen, { fieldId: field.fieldId, value: null }])
                }
              />
              {field.name}
            </label>
            {on && <FieldValueFilter field={field} value={value} onChange={(next) => setValue(field.fieldId, next)} />}
          </div>
        );
      })}
      {chosen.length > 1 && <p className="hint">Entries with all of these.</p>}
    </div>
  );
}

function FieldValueFilter({
  field,
  value,
  onChange,
}: {
  field: FieldDefinition;
  value: string | null;
  onChange: (value: string | null) => void;
}) {
  const label = `${field.name} value`;
  const listed: readonly (readonly [string, string])[] | null =
    field.type === 'choice'
      ? field.options.map((o) => [o, o] as const)
      : field.type === 'yesno'
        ? [
            ['true', 'Yes'],
            ['false', 'No'],
          ]
        : field.type === 'rating'
          ? Array.from({ length: MAX_RATING }, (_, i) => [String(i + 1), '★'.repeat(i + 1)] as const)
          : null;
  if (listed !== null) {
    return (
      <select aria-label={label} value={value ?? ''} onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}>
        <option value="">Any value</option>
        {listed.map(([v, shown]) => (
          <option key={v} value={v}>
            {shown}
          </option>
        ))}
      </select>
    );
  }
  return (
    <input
      aria-label={label}
      type={field.type === 'date' ? 'date' : field.type === 'number' ? 'number' : 'text'}
      step="any"
      placeholder="Any value"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
    />
  );
}

function Chip({
  icon,
  label,
  on,
  open,
  onToggle,
  onClear,
  clearLabel,
  children,
}: {
  icon: ReactNode;
  label: string;
  on: boolean;
  open: boolean;
  onToggle: () => void;
  onClear: () => void;
  clearLabel: string;
  children: ReactNode;
}) {
  return (
    <span className={on ? 'search-chip-group on' : 'search-chip-group'}>
      <button type="button" className={on ? 'search-chip on' : 'search-chip'} aria-expanded={open} onClick={onToggle}>
        {icon}
        <span className="search-chip-label">{label}</span>
        {!on && <Glyph d={CHEVRON} size={14} />}
      </button>
      {on && (
        <button type="button" className="search-chip-clear" aria-label={clearLabel} onClick={onClear}>
          <Glyph d={CROSS} size={14} />
        </button>
      )}
      {open && children}
    </span>
  );
}

function MenuChoice({
  children,
  on,
  onPick,
  depth = 0,
}: {
  children: ReactNode;
  on: boolean;
  onPick: () => void;
  depth?: number;
}) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className={on ? 'search-menu-choice on' : 'search-menu-choice'}
      style={{ paddingLeft: `calc(var(--s-4) + ${String(indentOf(depth))} * var(--s-5))` }}
      onClick={onPick}
    >
      {children}
    </button>
  );
}
