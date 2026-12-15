import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactNode } from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  ColourScheme,
  DateFormat,
  TimeFormat,
  EntryLayout,
  WritingView,
  AttachmentMetadataPolicy,
  ImageOptimisationPolicy,
  ImageQualityPreset,
  SettingsResponse,
  WebPictureDownload,
  UpdateSettingsRequest,
  VersionUsage,
} from '@wrenmi/api-contract';
import {
  AUTO_LOCK_BLUR_MAX_MS,
  AUTO_LOCK_BLUR_MIN_MS,
  AUTO_LOCK_IDLE_MAX_MS,
  AUTO_LOCK_IDLE_MIN_MS,
  DEFAULT_SHORTCUTS,
  QUALITY_PRESETS,
  RESERVED_SHORTCUTS,
  resolvedOptimisation,
  SOFT_EXPIRY_MAX_MS,
  ShortcutAction,
  ShortcutKey,
  SOFT_EXPIRY_MIN_MS,
  effectiveBlurGraceMs,
  KEEP_VERSIONS,
  KEEP_VERSIONS_DAYS,
  TRASH_DAYS_MAX,
  TRASH_DAYS_MIN,
  BACKUP_REMINDER_DAYS_MAX,
  BACKUP_REMINDER_DAYS_MIN,
} from '@wrenmi/api-contract';

import { count, duration, size } from './format.js';
import { dateText, timeText } from './dates.js';
import { call, type Transport } from './transport.js';
import { GroupIcon, Keys } from './ShortcutSheet.js';
import { SHORTCUT_DESCRIPTIONS, SHORTCUT_GROUPS, SHORTCUT_LABELS, isMac, keyFromEvent, sayKey, setRecording } from './shortcuts.js';
import { T } from './terms.js';
import { SPELLING_LANGUAGES } from './spell.js';
import { accentsFor, styleFor, themeFor, themesOffered, typefaceFor, type Look } from './appearance.js';
import { BinIcon } from './BinIcon.js';

const UNITS = { seconds: 1000, minutes: 60_000, hours: 3_600_000 } as const;
type Unit = keyof typeof UNITS;

function unitFor(ms: number): Unit {
  if (ms % UNITS.hours === 0) return 'hours';
  if (ms % UNITS.minutes === 0) return 'minutes';
  return 'seconds';
}

function Deadline({
  label,
  hint,
  ms,
  min,
  max,
  onCommit,
}: {
  label: string;
  hint?: string | undefined;
  ms: number;
  min: number;
  max: number;
  onCommit: (ms: number) => void;
}) {
  const [unit, setUnit] = useState<Unit>(() => unitFor(ms));
  const [text, setText] = useState(() => String(ms / UNITS[unitFor(ms)]));

  useEffect(() => {
    const next = unitFor(ms);
    setUnit(next);
    setText(String(ms / UNITS[next]));
  }, [ms]);

  const typed = Number(text);
  const proposed = Number.isFinite(typed) && text.trim() !== '' ? typed * UNITS[unit] : null;
  const outOfRange =
    proposed === null || !Number.isInteger(proposed) || proposed < min || proposed > max;

  const commit = (): void => {
    if (proposed === null || outOfRange || proposed === ms) return;
    onCommit(proposed);
  };

  return (
    <div className="deadline">
      <label>
        <span className="choice-label">{label}</span>
        <span
          className="deadline-input"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) commit();
          }}
        >
          <input
            type="number"
            inputMode="numeric"
            aria-label={label}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commit();
              }
            }}
          />
          <select
            aria-label={`${label}, unit`}
            value={unit}
            onChange={(e) => {
              const next = e.target.value as Unit;
              setUnit(next);
              const value = Number(text);
              if (!Number.isFinite(value) || text.trim() === '') return;
              const asMs = value * UNITS[next];
              if (Number.isInteger(asMs) && asMs >= min && asMs <= max && asMs !== ms) {
                onCommit(asMs);
              }
            }}
          >
            <option value="seconds">seconds</option>
            <option value="minutes">minutes</option>
            <option value="hours">hours</option>
          </select>
        </span>
      </label>
      {hint !== undefined && <span className="hint">{hint}</span>}
      {outOfRange && (
        <span className="hint caveat" role="status">
          Not saved. This has to be between {duration(min)} and {duration(max)}.
        </span>
      )}
    </div>
  );
}

export function Disclosure({ summary, children }: { summary: string; children: ReactNode }) {
  return (
    <details className="worked">
      <summary>{summary}</summary>
      {children}
    </details>
  );
}

type Change = (patch: UpdateSettingsRequest) => void;

export function SavingPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Save automatically</span>
          <span className="hint">Saves your changes as you write.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.writing.autosave}
          onChange={(e) => change({ writing: { autosave: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">
        <strong>When off:</strong> Changes are saved when you click Save, leave the entry, close it,
        or lock the {T.journal}.
      </p>
    </article>
  );
}

export function SpellingPreference({ settings, change, transport }: { settings: SettingsResponse; change: Change; transport: Transport }) {
  const [words, setWords] = useState<readonly string[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    call<{ words: string[] }>(transport, 'GET', '/spelling').then(
      (got) => live && setWords(got.words),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [transport]);
  const remove = (word: string): void => {
    call<{ words: string[] }>(transport, 'PATCH', '/spelling', { remove: [word] }).then(
      (got) => setWords(got.words),
      () => setFailed(true),
    );
  };
  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Check spelling</span>
          <span className="hint">Underlines misspelled words as you write, with corrections on the right-click.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.writing.spellcheck}
          onChange={(e) => change({ writing: { spellcheck: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">
        Spellcheck runs inside {T.App}: nothing is sent anywhere. Words you add are kept in this{' '}
        {T.journal}, not on this computer.
      </p>
      <label className="spelling-language">
        <span className="choice-label">Language</span>
        <select
          value={settings.writing.spellingLanguage}
          onChange={(e) => change({ writing: { spellingLanguage: e.currentTarget.value as 'en-GB' | 'en-US' } })}
        >
          {SPELLING_LANGUAGES.map((option) => (
            <option key={option.language} value={option.language}>
              {option.name}
            </option>
          ))}
        </select>
      </label>
      <section aria-label="Words you added">
        <h5>Words you added</h5>
        {failed ? (
          <p className="failed" role="alert">
            The words you added could not be read.
          </p>
        ) : words === null ? null : words.length === 0 ? (
          <p className="hint">None yet. Right-click an underlined word and choose Add to dictionary.</p>
        ) : (
          <ul className="spelling-words">
            {words.map((word) => (
              <li key={word}>
                <span>{word}</span>
                <button type="button" className="link" aria-label={`Remove ${word}`} onClick={() => remove(word)}>
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}

export function MainAudioPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Play main audio when an entry opens</span>
          <span className="hint">Starts the entry&apos;s main audio when you open it.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.writing.autoplayMainAudio}
          onChange={(e) => change({ writing: { autoplayMainAudio: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">
        <strong>When off:</strong> Press ▶ beside the title to play it.
      </p>
    </article>
  );
}

export function DocumentExportPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Ask before saving an unencrypted file</span>
          <span className="hint">Reminds you that an exported entry, or a copy of an attachment, is not encrypted, before it is saved.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.documentExport.ask}
          onChange={(e) => change({ documentExport: { ask: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">
        <strong>When off:</strong> The file is saved without asking.
      </p>
    </article>
  );
}

export function LinkQuestionPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Ask before opening web links</span>
          <span className="hint">Shows the address and asks before a link in your writing opens in your browser.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.guidance.askBeforeOpeningLinks}
          onChange={(e) => change({ guidance: { askBeforeOpeningLinks: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">
        <strong>When off:</strong> A click on a link opens it at once.
      </p>
    </article>
  );
}

export function TrashPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const { trash } = settings;
  const [text, setText] = useState(String(trash.days));
  useEffect(() => setText(String(trash.days)), [trash.days]);

  const typed = Number(text);
  const valid =
    text.trim() !== '' && Number.isInteger(typed) && typed >= TRASH_DAYS_MIN && typed <= TRASH_DAYS_MAX;
  const commit = () => {
    if (valid && typed !== trash.days) change({ trash: { days: typed } });
  };

  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Empty the trash automatically</span>
          <span className="hint">Deletes entries and notebooks for good once they have been in the trash for the number of days below.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={trash.autoEmpty}
          onChange={(e) => change({ trash: { autoEmpty: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">
        <strong>When off:</strong> Nothing leaves the trash unless you delete it yourself.
      </p>
      {trash.autoEmpty && (
        <div className="deadline">
          <label>
            <span className="choice-label">Days in the trash</span>
            <span className="deadline-input">
              <input
                type="number"
                inputMode="numeric"
                aria-label="Days in the trash"
                min={TRASH_DAYS_MIN}
                max={TRASH_DAYS_MAX}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commit();
                  }
                }}
              />
              <span className="hint">days</span>
            </span>
          </label>
          {!valid && (
            <span className="hint caveat" role="status">
              Not saved. This has to be between {TRASH_DAYS_MIN} and {TRASH_DAYS_MAX} days.
            </span>
          )}
        </div>
      )}
      <Disclosure summary="When the trash is emptied">
        <p className="hint">
          Once each time you open the {T.journal}, straight after the first change you make. Opening the{' '}
          {T.journal} and reading it never deletes anything.
        </p>
        <p className="hint">
          Days are counted from when each item went into the trash. An item deleted this way is gone for good,
          as with Delete forever.
        </p>
      </Disclosure>
    </article>
  );
}

const DAY_MS = 86_400_000;

export function backupAgeDays(lastAt: number | null, now = Date.now()): number | null {
  return lastAt === null ? null : Math.max(0, Math.floor((now - lastAt) / DAY_MS));
}

export function backupDue(backup: SettingsResponse['backup'], now = Date.now()): boolean {
  return backup.reminderDays !== null && backup.since !== null && now - backup.since > backup.reminderDays * DAY_MS;
}

export function BackupReminder({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const { backup } = settings;
  const days = backup.reminderDays ?? 30;
  const [text, setText] = useState(String(days));
  useEffect(() => setText(String(days)), [days]);
  const typed = Number(text);
  const valid =
    text.trim() !== '' && Number.isInteger(typed) && typed >= BACKUP_REMINDER_DAYS_MIN && typed <= BACKUP_REMINDER_DAYS_MAX;
  const commit = () => {
    if (valid && typed !== backup.reminderDays) change({ backup: { reminderDays: typed } });
  };
  const age = backupAgeDays(backup.lastAt);
  return (
    <article className="card">
      <p className="hint">
        {age === null
          ? 'Not backed up yet.'
          : age === 0
            ? 'Last backed up today.'
            : `Last backed up ${count(age)} ${age === 1 ? 'day' : 'days'} ago.`}
      </p>
      {backup.recent.length > 0 && (
        <table className="backup-history">
          <caption className="hint">Recent backups</caption>
          <thead>
            <tr>
              <th scope="col">Date</th>
              <th scope="col">Time</th>
              <th scope="col">Fingerprint</th>
            </tr>
          </thead>
          <tbody>
            {backup.recent.map(({ at, fingerprint }) => (
              <tr key={at}>
                <td>{dateText(at)}</td>
                <td>{timeText(at)}</td>
                <td className="fingerprint" title={fingerprint === null ? undefined : `SHA-256 ${fingerprint}`}>
                  {fingerprint === null ? '—' : fingerprint.slice(0, 12)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <label className="setting-switch">
        <span>
          <span className="choice-label">Remind me to back up</span>
          <span className="hint">Says so once when you open the {T.journal}, if the last backup is older than the days below.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={backup.reminderDays !== null}
          onChange={(e) => change({ backup: { reminderDays: e.currentTarget.checked ? days : null } })}
        />
      </label>
      {backup.reminderDays !== null && (
        <div className="deadline">
          <label>
            <span className="choice-label">Days between backups</span>
            <span className="deadline-input">
              <input
                type="number"
                inputMode="numeric"
                aria-label="Days between backups"
                min={BACKUP_REMINDER_DAYS_MIN}
                max={BACKUP_REMINDER_DAYS_MAX}
                value={text}
                onChange={(e) => setText(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    commit();
                  }
                }}
              />
              <span className="hint">days</span>
            </span>
          </label>
          {!valid && (
            <span className="hint caveat" role="status">
              Not saved. This has to be between {BACKUP_REMINDER_DAYS_MIN} and {BACKUP_REMINDER_DAYS_MAX} days.
            </span>
          )}
        </div>
      )}
    </article>
  );
}

export const VIEW_CHOICES: ReadonlyArray<{ readonly value: WritingView; readonly label: string; readonly detail: string }> = [
  {
    value: 'normal',
    label: 'Normal',
    detail: 'Shows formatting as it will look. Markdown you type, like **bold** or # at the start of a line, formats as you type.',
  },
  {
    value: 'markdown',
    label: 'Markdown',
    detail: 'Shows each entry as Markdown, in an editor that colours it.',
  },
];

export function WritingViewPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  return (
    <article className="card">
      <p className="hint">Choose how entries open. Aa and M↓ on an entry switch it while it is open.</p>
      <div className="choices" role="radiogroup" aria-label="Formatting">
        {VIEW_CHOICES.map((choice) => (
          <label key={choice.value} className="choice">
            <input
              type="radio"
              name="writing-view"
              value={choice.value}
              checked={settings.writing.view === choice.value}
              onChange={() => change({ writing: { view: choice.value } })}
            />
            <span>
              <span className="choice-label">{choice.label}</span>
              <span className="hint">{choice.detail}</span>
            </span>
          </label>
        ))}
      </div>
    </article>
  );
}

export const SCHEME_CHOICES: ReadonlyArray<{ readonly value: ColourScheme; readonly label: string }> = [
  { value: 'system', label: 'System' },
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'mixed', label: 'Mixed' },
];

function SchemeWindow({ scheme }: { scheme: 'light' | 'dark' | 'mixed' }) {
  return (
    <span className={`scheme-window ${scheme}`}>
      <span className="scheme-side">
        <span className="scheme-bar strong" />
        <span className="scheme-bar" />
        <span className="scheme-bar" />
        <span className="scheme-bar short" />
      </span>
      <span className="scheme-page">
        <span className="scheme-bar strong" />
        <span className="scheme-bar" />
        <span className="scheme-bar" />
        <span className="scheme-bar short" />
      </span>
    </span>
  );
}

const TICK = (
  <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round">
    <path d="M5.5 12.5l4.2 4.2L18.5 8" />
  </svg>
);

function LookWindow({ light, dark, font, radius }: { light: Look; dark: Look; font?: string; radius?: string }) {
  const both = (key: keyof Look) => `light-dark(${light[key]}, ${dark[key]})`;
  const style = {
    '--g': both('ground'),
    '--p': both('pane'),
    '--pg': both('page'),
    '--l': both('line'),
    '--look-text': both('text'),
    '--look-accent': both('accent'),
    ...(font === undefined ? {} : { '--look-font': font }),
    ...(radius === undefined ? {} : { '--look-radius': radius }),
  } as CSSProperties;
  return (
    <span className="scheme-window look-window" style={style}>
      <span className="scheme-side">
        <span className="scheme-bar strong look-chosen" />
        <span className="scheme-bar" />
        <span className="scheme-bar" />
        <span className="scheme-bar short" />
      </span>
      <span className="scheme-page">
        {font !== undefined && <span className="look-aa">Aa</span>}
        <span className="scheme-bar" />
        <span className="scheme-bar short" />
        <span className="look-button" />
      </span>
    </span>
  );
}

export function ThemePreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const offered = themesOffered();
  const theme = themeFor(settings.view.theme);
  const style = styleFor(theme, settings.view.tint);
  const accents = accentsFor(theme, settings.view.tint);
  const accent = accents.find((choice) => choice.value === settings.view.accent) ?? accents[0];
  const typeface = typefaceFor(theme, settings.view.typeface);
  return (
    <>
      <p className="hint">Choose how {T.App} looks: its fonts, shapes and colours.</p>
      <div className="scheme-choices" role="radiogroup" aria-label="Theme">
        {offered.map((choice) => (
          <label key={choice.value} className="scheme-choice">
            <input
              type="radio"
              className="sr-only"
              name="theme"
              value={choice.value}
              checked={theme.value === choice.value}
              onChange={() => change({ view: { theme: choice.value } })}
            />
            <span className="scheme-picture" aria-hidden="true">
              <LookWindow light={choice.light} dark={choice.dark} font={choice.font} radius={choice.radius} />
              <span className="scheme-tick">{TICK}</span>
            </span>
            <span className="scheme-name">{choice.label}</span>
          </label>
        ))}
      </div>
      {theme.styles.length > 1 && (
        <div className="look-row">
          <span className="choice-label">Style</span>
          <span className="hint">Colours the backgrounds, panels and text.</span>
          <div className="scheme-choices small" role="radiogroup" aria-label="Style">
            {theme.styles.map((choice) => (
              <label key={choice.value} className="scheme-choice">
                <input
                  type="radio"
                  className="sr-only"
                  name="style"
                  value={choice.value}
                  checked={style?.value === choice.value}
                  onChange={() => change({ view: { tint: choice.value } })}
                />
                <span className="scheme-picture" aria-hidden="true">
                  <LookWindow light={choice.light} dark={choice.dark} />
                  <span className="scheme-tick">{TICK}</span>
                </span>
                <span className="scheme-name">{choice.label}</span>
              </label>
            ))}
          </div>
        </div>
      )}
      {accents.length > 1 && (
        <div className="look-row">
          <span className="choice-label">Accent colour</span>
          <span className="hint">Colours buttons, links and what is selected.</span>
          <span className="accent-pick">
            <span className="accent-swatches" role="radiogroup" aria-label="Accent colour">
              {accents.map((choice) => (
                <label key={choice.value} className="accent-swatch" title={choice.label}>
                  <input
                    type="radio"
                    className="sr-only"
                    name="accent"
                    value={choice.value}
                    aria-label={choice.label}
                    checked={accent?.value === choice.value}
                    onChange={() => change({ view: { accent: choice.value } })}
                  />
                  <span
                    className="accent-dot"
                    aria-hidden="true"
                    style={{ '--swatch-light': choice.light, '--swatch-dark': choice.dark } as CSSProperties}
                  >
                    {TICK}
                  </span>
                </label>
              ))}
            </span>
            <span className="accent-name" aria-hidden="true">{accent?.label}</span>
          </span>
        </div>
      )}
      {theme.typefaces.length > 1 && (
        <div className="look-row">
          <span className="choice-label">Typography</span>
          <span className="hint">Sets the font for your writing and the app.</span>
          <div className="scheme-choices type-choices" role="radiogroup" aria-label="Typography">
            {theme.typefaces.map((choice) => (
              <label key={choice.value} className="scheme-choice">
                <input
                  type="radio"
                  className="sr-only"
                  name="typeface"
                  value={choice.value}
                  checked={typeface?.value === choice.value}
                  onChange={() => change({ view: { typeface: choice.value } })}
                />
                <span className="scheme-picture type-picture" aria-hidden="true" style={{ '--look-font': choice.family } as CSSProperties}>
                  <span className="type-aa">Ag</span>
                  <span className="type-line">The quick brown fox jumps over the lazy dog.</span>
                  <span className="scheme-tick">{TICK}</span>
                </span>
                <span className="scheme-name" style={{ fontFamily: choice.family }}>
                  {choice.label}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </>
  );
}

export function ColourSchemePreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  return (
    <>
      <p className="hint">Choose light or dark, a dark sidebar with the rest light, or match your system.</p>
      <div className="scheme-choices" role="radiogroup" aria-label="Light or dark">
        {SCHEME_CHOICES.map((choice) => (
          <label key={choice.value} className="scheme-choice">
            <input
              type="radio"
              className="sr-only"
              name="colour-scheme"
              value={choice.value}
              checked={settings.view.colourScheme === choice.value}
              onChange={() => change({ view: { colourScheme: choice.value } })}
            />
            <span className="scheme-picture" aria-hidden="true">
              <SchemeWindow scheme={choice.value === 'system' ? 'light' : choice.value} />
              {choice.value === 'system' && <SchemeWindow scheme="dark" />}
              <span className="scheme-tick">{TICK}</span>
            </span>
            <span className="scheme-name">{choice.label}</span>
          </label>
        ))}
      </div>
    </>
  );
}

export const DATE_CHOICES: ReadonlyArray<{ readonly value: DateFormat; readonly label: string }> = [
  { value: 'auto', label: 'Automatic' },
  { value: 'dmy', label: 'Day first' },
  { value: 'mdy', label: 'Month first' },
  { value: 'ymd', label: 'Year first' },
  { value: 'd-mon', label: 'Day, then month' },
  { value: 'mon-d', label: 'Month, then day' },
];

export const TIME_CHOICES: ReadonlyArray<{ readonly value: TimeFormat; readonly label: string }> = [
  { value: 'auto', label: 'Automatic' },
  { value: 'h12', label: '12-hour' },
  { value: 'h23', label: '24-hour' },
];

export function DateTimePreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const sample = new Date(new Date().getFullYear(), 8, 28, 14, 18).getTime();
  return (
    <>
      <p className="hint">Choose how dates and times are written everywhere in {T.App}.</p>
      <div className="look-row first">
        <span className="choice-label">Date</span>
        <span className="hint">Automatic writes them the way your computer does.</span>
        <div className="scheme-choices format-choices" role="radiogroup" aria-label="Date">
          {DATE_CHOICES.map((choice) => (
            <label key={choice.value} className="scheme-choice">
              <input
                type="radio"
                className="sr-only"
                name="date-format"
                value={choice.value}
                checked={settings.view.dateFormat === choice.value}
                onChange={() => change({ view: { dateFormat: choice.value } })}
              />
              <span className="scheme-picture format-picture" aria-hidden="true">
                <span className="format-sample">{dateText(sample, { format: choice.value })}</span>
                <span className="scheme-tick">{TICK}</span>
              </span>
              <span className="scheme-name">{choice.label}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="look-row">
        <span className="choice-label">Time</span>
        <div className="scheme-choices format-choices" role="radiogroup" aria-label="Time">
          {TIME_CHOICES.map((choice) => (
            <label key={choice.value} className="scheme-choice">
              <input
                type="radio"
                className="sr-only"
                name="time-format"
                value={choice.value}
                checked={settings.view.timeFormat === choice.value}
                onChange={() => change({ view: { timeFormat: choice.value } })}
              />
              <span className="scheme-picture format-picture" aria-hidden="true">
                <span className="format-sample">{timeText(sample, { format: choice.value })}</span>
                <span className="scheme-tick">{TICK}</span>
              </span>
              <span className="scheme-name">{choice.label}</span>
            </label>
          ))}
        </div>
      </div>
    </>
  );
}

const LAYOUT_CHOICES: ReadonlyArray<{
  readonly value: EntryLayout;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: 'detailed',
    label: 'Detailed',
    detail: 'Shows each entry’s title, its first lines and a picture, beside the date.',
  },
  {
    value: 'compact',
    label: 'Compact',
    detail: 'Shows each entry’s title, with its date and time underneath.',
  },
];

export function EntryLayoutPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const now = new Date();
  const month = now.toLocaleString(undefined, { month: 'short' }).toUpperCase();
  const day = now.toLocaleString(undefined, { day: '2-digit' });
  const year = String(now.getFullYear());
  const time = timeText(now.getTime());
  return (
    <>
      <p className="hint">Choose how entries are shown in the list.</p>
      <div className="layout-choices" role="radiogroup" aria-label="Entry list">
        {LAYOUT_CHOICES.map((choice) => (
          <label key={choice.value} className="layout-choice">
            <input
              type="radio"
              className="sr-only"
              name="entry-layout"
              value={choice.value}
              checked={settings.view.entryLayout === choice.value}
              onChange={() => change({ view: { entryLayout: choice.value } })}
            />
            <span className="layout-head">
              <span>
                <span className="choice-label">{choice.label}</span>
                <span className="hint">{choice.detail}</span>
              </span>
              <span className="layout-tick" aria-hidden="true">
                <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M5.5 12.5l4.2 4.2L18.5 8" />
                </svg>
              </span>
            </span>
            <span className={`layout-preview ${choice.value}`} aria-hidden="true">
              {choice.value === 'detailed' ? (
                <>
                  <span className="preview-date">
                    <span>{month}</span>
                    <span className="preview-day">{day}</span>
                    <span>{year}</span>
                  </span>
                  <span className="preview-text">
                    <span className="preview-bar title" />
                    <span className="preview-bar line" />
                    <span className="preview-bar line short" />
                    <span className="preview-meta">
                      <span>{time}</span>
                    </span>
                  </span>
                  <span className="preview-picture">
                    <svg viewBox="0 0 48 40" width="44" height="36" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round">
                      <circle cx="33" cy="12" r="4" />
                      <path d="M4 34l12-14 9 10 6-6 13 10" />
                    </svg>
                  </span>
                </>
              ) : (
                <span className="preview-text">
                  <span className="preview-bar title" />
                  <span className="preview-meta">
                    <span>{dateText(now.getTime())}</span>
                    <span>•</span>
                    <span>{time}</span>
                  </span>
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
    </>
  );
}

export function refusalFor(
  action: ShortcutAction,
  key: string,
  bindings: Readonly<Record<ShortcutAction, string>>,
): string | null {
  const said = sayKey(key);
  const mod = isMac() ? '⌘' : 'Ctrl';
  const alt = isMac() ? '⌥' : 'Alt';
  if (!ShortcutKey.safeParse(key).success) {
    return `${said} can’t be used. Hold ${mod} or ${alt} and press a letter, number or arrow key.`;
  }
  const use = RESERVED_SHORTCUTS[key];
  if (use !== undefined) return `${said} is kept for ${use}.`;
  for (const other of ShortcutAction.options) {
    if (other !== action && bindings[other] === key) {
      return `${said} is already used for ${SHORTCUT_LABELS[other]}. Change that one first.`;
    }
  }
  return null;
}

function ShortcutRow({
  action,
  bindings,
  change,
}: {
  action: ShortcutAction;
  bindings: Readonly<Record<ShortcutAction, string>>;
  change: Change;
}) {
  const [listening, setListening] = useState(false);
  const [refusal, setRefusal] = useState<string | null>(null);
  const button = useRef<HTMLButtonElement>(null);
  const key = bindings[action];
  const isDefault = key === DEFAULT_SHORTCUTS[action];
  const label = SHORTCUT_LABELS[action];

  useEffect(() => {
    if (!listening) return;
    setRecording(true);
    const onKey = (event: KeyboardEvent): void => {
      event.preventDefault();
      event.stopImmediatePropagation();
      if (event.key === 'Escape') {
        setListening(false);
        return;
      }
      const pressed = keyFromEvent(event);
      if (pressed === null) return;
      setListening(false);
      if (pressed === key) return;
      const refused = refusalFor(action, pressed, bindings);
      setRefusal(refused);
      if (refused === null) change({ shortcuts: { [action]: pressed } });
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      setRecording(false);
    };
  }, [listening, action, bindings, change, key]);

  const recorded = useRef(false);
  useEffect(() => {
    if (listening) recorded.current = true;
    else if (recorded.current) button.current?.focus();
  }, [listening]);

  return (
    <li className="shortcut-row" aria-label={label}>
      <span className="shortcut-name">{label}</span>
      <span className="shortcut-what">{SHORTCUT_DESCRIPTIONS[action]}</span>
      <span className="shortcut-actions">
        {action !== 'shortcuts' && key !== '' && !listening && (
          <button
            type="button"
            className="link shortcut-remove"
            aria-label={`Remove the key for ${label}`}
            onClick={() => {
              setRefusal(null);
              change({ shortcuts: { [action]: '' } });
            }}
          >
            Remove
          </button>
        )}
        {!isDefault && !listening && (
          <button
            type="button"
            className="link"
            aria-label={`Put back the default key for ${label}`}
            onClick={() => {
              const back = refusalFor(action, DEFAULT_SHORTCUTS[action], bindings);
              setRefusal(back);
              if (back === null) change({ shortcuts: { [action]: null } });
            }}
          >
            Reset
          </button>
        )}
      </span>
      <button
        type="button"
        className="shortcut-cap"
        ref={button}
        aria-label={`Change the key for ${label}`}
        aria-pressed={listening}
        title={listening ? undefined : 'Change'}
        onClick={() => {
          setRefusal(null);
          setListening((on) => !on);
        }}
      >
        <span aria-live="polite">
          {listening ? <span className="hint">Press the new keys… Esc to cancel</span> : <Keys binding={key} />}
        </span>
      </button>
      {refusal !== null && (
        <p className="failed shortcut-refusal" role="alert">
          {refusal}
        </p>
      )}
    </li>
  );
}

export function ShortcutsPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const bindings = settings.shortcuts;
  const changed = ShortcutAction.options.filter((action) => bindings[action] !== DEFAULT_SHORTCUTS[action]);
  return (
    <>
      <p className="hint shortcut-intro">
        Use these keys anywhere in {T.App}. Click a key to change it, and press{' '}
        {sayKey(bindings.shortcuts) || 'the help key'} to see the full list.
      </p>
      <article className="card shortcut-card">
      {SHORTCUT_GROUPS.map((group) => (
        <section key={group.title} className="shortcut-group" aria-label={group.title}>
          <h4>
            <GroupIcon icon={group.icon} />
            {group.title}
          </h4>
          <ul className="shortcut-list">
            {group.actions.map((action) => (
              <ShortcutRow key={action} action={action} bindings={bindings} change={change} />
            ))}
          </ul>
        </section>
      ))}
      {changed.length > 0 && (
        <button
          type="button"
          className="secondary"
          onClick={() =>
            change({ shortcuts: Object.fromEntries(ShortcutAction.options.map((action) => [action, null])) })
          }
        >
          Reset all to defaults
        </button>
      )}
      <Disclosure summary="Before you unlock">
        <p>
          Your own keys are saved inside this {T.journal}, so they apply once it is unlocked. Before
          that, the default keys work: {sayKey(DEFAULT_SHORTCUTS.quit)} quits and{' '}
          {sayKey(DEFAULT_SHORTCUTS.shortcuts)} shows the list.
        </p>
      </Disclosure>
      </article>
    </>
  );
}

export function AutoLockPreferences({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const { autoLock } = settings;
  const blurApplies = effectiveBlurGraceMs(autoLock);
  return (
    <article className="card">
      <Deadline
        label="Lock after inactivity"
        hint={`Locks the ${T.journal} after you have not used ${T.App} for this long.`}
        ms={autoLock.idleMs}
        min={AUTO_LOCK_IDLE_MIN_MS}
        max={AUTO_LOCK_IDLE_MAX_MS}
        onCommit={(idleMs) => change({ autoLock: { idleMs } })}
      />
      <Deadline
        label="Lock after switching to another app"
        hint="Locks sooner when you switch to another app."
        ms={autoLock.blurGraceMs}
        min={AUTO_LOCK_BLUR_MIN_MS}
        max={AUTO_LOCK_BLUR_MAX_MS}
        onCommit={(blurGraceMs) => change({ autoLock: { blurGraceMs } })}
      />

      {blurApplies !== autoLock.blurGraceMs && (
        <p className="hint caveat">
          The second timeout is longer than the first, so {duration(blurApplies)} applies to both.
        </p>
      )}

      <Disclosure summary="How auto-lock works">
        <p className="hint">
          The shorter timeout applies when {T.App} is not the active app, and whichever reaches its
          deadline first locks the {T.journal}.
        </p>
        <p className="hint">
          Typing and moving around the {T.journal} count as using it. Reading an entry without touching
          anything does not.
        </p>
        <p className="hint">Putting the computer to sleep or locking the operating system locks it at once.</p>
      </Disclosure>
    </article>
  );
}

type Memory = 'remember' | 'limited' | 'forget';

const MEMORY_CHOICES: ReadonlyArray<{
  readonly value: Memory;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: 'remember',
    label: `Remember this ${T.container}`,
    detail: `Returns to the password screen for this ${T.container} after locking.`,
  },
  {
    value: 'limited',
    label: 'Remember for a limited time',
    detail: `Returns to this ${T.container} at first, then forgets it after the selected time.`,
  },
  {
    value: 'forget',
    label: `Forget this ${T.container} immediately`,
    detail: 'Returns to the start screen after locking.',
  },
];

function memoryOf(settings: SettingsResponse): Memory {
  if (settings.autoLock.mode === 'hard') return 'forget';
  return settings.autoLock.softExpiry === 'hard' ? 'limited' : 'remember';
}

const MEMORY_PATCH: Readonly<Record<Memory, UpdateSettingsRequest['autoLock']>> = {
  remember: { mode: 'soft', softExpiry: 'stay' },
  limited: { mode: 'soft', softExpiry: 'hard' },
  forget: { mode: 'hard' },
};

export function AfterLockingPreferences({
  settings,
  change,
}: {
  settings: SettingsResponse;
  change: Change;
}) {
  const { autoLock } = settings;
  const memory = memoryOf(settings);
  return (
    <article className="card">
      <p className="hint">Choose what {T.App} shows after locking.</p>

      <div className="choices" role="radiogroup" aria-label="After locking">
        {MEMORY_CHOICES.map((choice) => (
          <div key={choice.value}>
            <label className="choice">
              <input
                type="radio"
                name="after-locking"
                value={choice.value}
                checked={memory === choice.value}
                onChange={() => change({ autoLock: MEMORY_PATCH[choice.value] })}
              />
              <span>
                <span className="choice-label">{choice.label}</span>
                <span className="hint">{choice.detail}</span>
              </span>
            </label>
            {choice.value === 'limited' && memory === 'limited' && (
              <div className="choices nested">
                <Deadline
                  label="Forget after"
                  ms={autoLock.softExpiryMs}
                  min={SOFT_EXPIRY_MIN_MS}
                  max={SOFT_EXPIRY_MAX_MS}
                  onCommit={(softExpiryMs) => change({ autoLock: { softExpiryMs } })}
                />
              </div>
            )}
          </div>
        ))}
      </div>

      <Disclosure summary={`What a remembered ${T.container} shows`}>
        <p className="hint">
          Remembering {T.aContainer} lets anyone using this computer see its file name, but not where
          it is kept or what is inside.
        </p>
        <p className="hint">
          {T.App} forgets it when you quit, when the computer sleeps or locks, or when you choose
          another {T.container}.
        </p>
        <p className="hint">This is kept only while {T.App} is running and is never saved.</p>
      </Disclosure>

      <label className="setting-switch">
        <span>
          <span className="choice-label">Quit {T.App} while locked</span>
          <span className="hint">
            Automatically closes {T.App} if the {T.journal} stays locked for the selected time.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={autoLock.quitWhenLocked}
          onChange={(e) => change({ autoLock: { quitWhenLocked: e.currentTarget.checked } })}
        />
      </label>
      {autoLock.quitWhenLocked && (
        <div className="choices nested">
          <Deadline
            label="Quit after"
            ms={autoLock.quitAfterMs}
            min={SOFT_EXPIRY_MIN_MS}
            max={SOFT_EXPIRY_MAX_MS}
            onCommit={(quitAfterMs) => change({ autoLock: { quitAfterMs } })}
          />
        </div>
      )}
    </article>
  );
}

export function ScreenPrivacyPreference({
  settings,
  change,
  captureProtection,
}: {
  settings: SettingsResponse;
  change: Change;
  captureProtection: 'enforced' | 'unavailable' | undefined;
}) {
  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Hide {T.journal} when I switch apps</span>
          <span className="hint">Covers the {T.journal} when you switch to another app.</span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.guidance.coverOnBlur}
          onChange={(e) => change({ guidance: { coverOnBlur: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">Helps prevent {T.journal} contents appearing in window previews.</p>
      <p className="hint caveat">
        <strong>Note:</strong> Dragging files into {T.App} from another app is disabled while this
        is on.
      </p>

      <Disclosure summary="Screen capture limitations">
        <p className="hint">
          {T.App} can hide its own window, but it cannot block every type of screenshot or screen
          recording.
        </p>
        <p className="hint">
          On supported systems, {T.App} also asks the operating system to exclude its window from
          screen capture.
        </p>
        <p className="hint">
          <strong>On this computer:</strong>{' '}
          {captureProtection === 'enforced'
            ? 'The window is excluded from screen capture, whether or not this is on.'
            : 'Screen-capture exclusion is not supported on this system.'}
        </p>
      </Disclosure>
    </article>
  );
}

export function VersionHistoryPreference({
  settings,
  change,
  transport,
  revision = 0,
  byEntry,
  byEntryOpen = false,
}: {
  settings: SettingsResponse;
  change: Change;
  transport: Transport;
  revision?: number;
  byEntry?: ReactNode;
  byEntryOpen?: boolean;
}) {
  const [usage, setUsage] = useState<VersionUsage | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [failed, setFailed] = useState(false);

  const load = useCallback(() => {
    call<VersionUsage>(transport, 'GET', '/entries/versions')
      .then(setUsage)
      .catch(() => setUsage(null));
  }, [transport]);
  useEffect(load, [load, revision]);

  const forget = async (): Promise<void> => {
    try {
      await call(transport, 'DELETE', '/entries/versions');
      setConfirming(false);
      setFailed(false);
      load();
    } catch {
      setFailed(true);
    }
  };

  return (
    <article className="card">
      <label className="setting-switch">
        <span>
          <span className="choice-label">Keep earlier versions</span>
          <span className="hint">
            Keeps each entry as it was before you wrote in it: the last {KEEP_VERSIONS}, or every one from
            the last {KEEP_VERSIONS_DAYS} days if that is more.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.writing.keepVersions}
          onChange={(e) => change({ writing: { keepVersions: e.currentTarget.checked } })}
        />
      </label>
      <p className="hint">
        <strong>When off:</strong> No new versions are kept. Versions already kept stay until you forget them.
      </p>
      <p className="version-usage">
        {usage === null
          ? 'Reading…'
          : usage.count === 0
            ? 'No earlier versions are kept.'
            : `Earlier versions use ${size(usage.byteLength)} of this ${T.journal} (${count(usage.count)} ${usage.count === 1 ? 'version' : 'versions'}).`}
      </p>
      {failed && (
        <p className="save-state failed" role="alert">
          The earlier versions could not be forgotten.
        </p>
      )}
      {usage !== null && usage.count > 0 && (
        confirming ? (
          <div className="row" role="group" aria-label="Forget all earlier versions">
            <p className="hint">
              Forget every earlier version of every entry? Your entries stay as they are now. This cannot be undone.
            </p>
            <button type="button" className="secondary" onClick={() => setConfirming(false)}>
              Cancel
            </button>
            <button type="button" className="danger" onClick={() => void forget()}>
              <BinIcon />
              Forget them
            </button>
          </div>
        ) : (
          <button type="button" className="secondary" onClick={() => setConfirming(true)}>
            Forget all earlier versions
          </button>
        )
      )}
      {byEntry !== undefined && usage !== null && usage.count > 0 && (
        <details className="worked" open={byEntryOpen}>
          <summary>Earlier versions of each entry</summary>
          {byEntry}
        </details>
      )}
    </article>
  );
}

const METADATA_CHOICES: ReadonlyArray<{
  readonly value: AttachmentMetadataPolicy;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: 'keep',
    label: 'Keep metadata',
    detail: 'Keep the image and its metadata unchanged.',
  },
  {
    value: 'remove',
    label: 'Remove metadata',
    detail:
      `Remove metadata from the copy stored in the ${T.journal}, where the format allows it. ` +
      'The original file on your computer is not changed.',
  },
  {
    value: 'ask',
    label: 'Ask each time',
    detail: 'Choose whether to keep or remove metadata when you add an image.',
  },
];

export function PhotoMetadataPreference({
  settings,
  change,
}: {
  settings: SettingsResponse;
  change: Change;
}) {
  const policy = settings.attachmentMetadataPolicy;
  return (
    <article className="card">
      <p className="hint">
        Photos can carry extra details, such as when and where they were taken and which camera or phone took them.
      </p>
      <div className="choices">
        {METADATA_CHOICES.map((choice) => (
          <label key={choice.value} className="choice">
            <input
              type="radio"
              name="attachment-metadata"
              value={choice.value}
              checked={policy === choice.value}
              onChange={() => change({ attachmentMetadataPolicy: choice.value })}
            />
            <span>
              <span className="choice-label">{choice.label}</span>
              <span className="hint">{choice.detail}</span>
            </span>
          </label>
        ))}
      </div>
      <Disclosure summary="What image metadata can contain">
        <p className="hint">
          Metadata can include the date and time, location, device model, orientation and other
          technical details.
        </p>
        <p className="hint">
          Some image formats may be kept unchanged if {T.App} cannot safely remove their metadata.
        </p>
      </Disclosure>
    </article>
  );
}

export const SIZE_CHOICES: ReadonlyArray<{ readonly value: ImageOptimisationPolicy; readonly label: string }> = [
  { value: 'optimise', label: 'Optimise images' },
  { value: 'original', label: 'Keep original quality' },
  { value: 'ask', label: 'Ask each time' },
];

const PRESET_CHOICES: ReadonlyArray<{
  readonly value: ImageQualityPreset;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: 'high',
    label: 'High quality',
    detail: `Up to ${String(QUALITY_PRESETS.high.maxEdge)} px`,
  },
  {
    value: 'balanced',
    label: 'Balanced',
    detail: `Up to ${String(QUALITY_PRESETS.balanced.maxEdge)} px`,
  },
  {
    value: 'maximum',
    label: 'Maximum saving',
    detail: `Up to ${String(QUALITY_PRESETS.maximum.maxEdge)} px`,
  },
];

type Quality = Pick<SettingsResponse['imageOptimisation'], 'preset' | 'quality' | 'maxEdge'>;

const QUALITY_MIN_PERCENT = 30;
const EDGE_MIN_PX = 200;
const EDGE_MAX_PX = 20000;

export function QualityChoices({
  name,
  quality,
  onChange,
  presets = PRESET_CHOICES,
}: {
  name: string;
  quality: Quality;
  onChange: (next: Partial<Quality>) => void;
  presets?: typeof PRESET_CHOICES;
}) {
  const resolved = resolvedOptimisation(quality);
  return (
    <div className="presets">
      <div className="preset-choices" role="radiogroup" aria-label="Image quality">
        {presets.map((preset) => (
          <label key={preset.value} className="choice">
            <input
              type="radio"
              name={name}
              value={preset.value}
              checked={quality.preset === preset.value}
              onChange={() => onChange({ preset: preset.value })}
            />
            <span>
              <span className="choice-label">{preset.label}</span>
              <span className="hint">{preset.detail}</span>
            </span>
          </label>
        ))}
        <label className="choice preset-custom" title="Choose the quality and the largest size yourself.">
          <input
            type="radio"
            name={name}
            value="custom"
            checked={quality.preset === 'custom'}
            onChange={() => onChange({ preset: 'custom', quality: resolved.quality, maxEdge: resolved.maxEdge })}
          />
          <span>
            <span className="choice-label">Custom</span>
          </span>
        </label>
      </div>
      {quality.preset === 'custom' && (
        <CustomQuality
          key={`${String(quality.quality)}:${String(quality.maxEdge)}`}
          quality={quality.quality}
          maxEdge={quality.maxEdge}
          onChange={onChange}
        />
      )}
    </div>
  );
}

function CustomQuality({
  quality,
  maxEdge,
  onChange,
}: {
  quality: number;
  maxEdge: number;
  onChange: (next: Partial<Quality>) => void;
}) {
  const [percent, setPercent] = useState(String(Math.round(quality * 100)));
  const [edge, setEdge] = useState(maxEdge === 0 ? '' : String(maxEdge));
  const [problem, setProblem] = useState<string | null>(null);

  const commitQuality = (): void => {
    const value = Number(percent);
    if (!Number.isInteger(value) || value < QUALITY_MIN_PERCENT || value > 100) {
      setProblem(`Quality must be a whole number from ${String(QUALITY_MIN_PERCENT)} to 100.`);
      return;
    }
    setProblem(null);
    if (value / 100 !== quality) onChange({ quality: value / 100 });
  };
  const commitEdge = (): void => {
    if (edge.trim() === '') {
      setProblem(null);
      if (maxEdge !== 0) onChange({ maxEdge: 0 });
      return;
    }
    const value = Number(edge);
    if (!Number.isInteger(value) || value < EDGE_MIN_PX || value > EDGE_MAX_PX) {
      setProblem(
        `The longest edge must be from ${String(EDGE_MIN_PX)} to ${String(EDGE_MAX_PX)} pixels, or empty to keep the size.`,
      );
      return;
    }
    setProblem(null);
    if (value !== maxEdge) onChange({ maxEdge: value });
  };
  const onEnter = (commit: () => void) => (event: ReactKeyboardEvent) => {
    if (event.key === 'Enter') commit();
  };

  return (
    <div className="custom-quality">
      <label className="field">
        <span className="choice-label">Quality (%)</span>
        <input
          type="number"
          inputMode="numeric"
          min={QUALITY_MIN_PERCENT}
          max={100}
          step={5}
          value={percent}
          onChange={(e) => setPercent(e.currentTarget.value)}
          onBlur={commitQuality}
          onKeyDown={onEnter(commitQuality)}
        />
      </label>
      <label className="field">
        <span className="choice-label">Longest edge (px)</span>
        <input
          type="number"
          inputMode="numeric"
          min={EDGE_MIN_PX}
          max={EDGE_MAX_PX}
          step={100}
          placeholder="Keep size"
          value={edge}
          onChange={(e) => setEdge(e.currentTarget.value)}
          onBlur={commitEdge}
          onKeyDown={onEnter(commitEdge)}
        />
      </label>
      {problem === null ? (
        <p className="hint">
          Smaller images use less storage but lose detail. Applies only to images added from now on.
        </p>
      ) : (
        <p className="hint caveat" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

export function PhotoSizePreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const { attachmentMetadataPolicy: policy, imageOptimisation: size } = settings;
  return (
    <article className="card">
      <p className="hint">
        Choose whether added images are made smaller to save space.
      </p>
      <div className="choices">
        {SIZE_CHOICES.map((choice) => {
          const radio = (
            <label className="choice">
              <input
                type="radio"
                name="image-optimisation"
                value={choice.value}
                checked={size.policy === choice.value}
                onChange={() => change({ imageOptimisation: { policy: choice.value } })}
              />
              <span>
                <span className="choice-label">{choice.label}</span>
              </span>
            </label>
          );
          if (choice.value !== 'optimise') return <div key={choice.value}>{radio}</div>;
          return (
            <div key={choice.value} className="choice-card">
              {radio}
              {size.policy === 'optimise' && (
                <div className="choice-body">
                  <p className="preset-head">Quality</p>
                  <QualityChoices
                    name="image-preset"
                    quality={size}
                    onChange={(next) => change({ imageOptimisation: next })}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>
      {policy === 'keep' && size.policy !== 'original' && (
        <p className="hint caveat">
          Keeping metadata also keeps images at their original size: making an image smaller
          rewrites the file, and its metadata does not survive that.
        </p>
      )}
    </article>
  );
}

const DOWNLOAD_CHOICES: ReadonlyArray<{
  readonly value: WebPictureDownload;
  readonly label: string;
  readonly detail: string;
}> = [
  {
    value: 'ask',
    label: 'Ask each time',
    detail: 'Choose before downloading, and see how many pictures and from which sites.',
  },
  {
    value: 'always',
    label: 'Always download',
    detail: 'Download the pictures without asking.',
  },
  {
    value: 'never',
    label: 'Never download',
    detail: 'Keep each picture as a link, with a button to download it later.',
  },
];

export function WebPicturesPreference({ settings, change }: { settings: SettingsResponse; change: Change }) {
  const web = settings.webPictures;
  return (
    <article className="card">
      <p className="hint">
        What happens to the pictures when you paste from a website.
      </p>
      <div className="choices">
        {DOWNLOAD_CHOICES.map((choice) => (
          <label key={choice.value} className="choice">
            <input
              type="radio"
              name="web-picture-download"
              value={choice.value}
              checked={web.download === choice.value}
              onChange={() => change({ webPictures: { download: choice.value } })}
            />
            <span>
              <span className="choice-label">{choice.label}</span>
              <span className="hint">{choice.detail}</span>
            </span>
          </label>
        ))}
      </div>
      <p className="hint note-line">
        <span className="note-mark" aria-hidden="true">i</span>
        <span>
          <strong>When downloading:</strong> Each website sees your internet address and the time, as it
          would if you opened the page.
        </span>
      </p>
      <p className="preset-head">Size of web pictures</p>
      <QualityChoices
        name="web-picture-preset"
        quality={web}
        onChange={(next) => change({ webPictures: next })}
      />
      <Disclosure summary="How web pictures are kept">
        <p className="hint">
          Pictures that are part of what you copied are kept without contacting anyone and without
          asking. Downloaded pictures have their metadata removed and are stored at the size above.
          A picture that is not downloaded keeps its web address, so you can download it later.
        </p>
        <p className="hint">
          Downloads use a secure connection only, send no cookies, and do not say which page you
          copied from.
        </p>
      </Disclosure>
    </article>
  );
}

export function PreviousContainerPreference({
  settings,
  change,
}: {
  settings: SettingsResponse;
  change: Change;
}) {
  return (
    <>
      <label className="setting-switch">
        <span>
          <span className="choice-label">Keep the previous {T.container} after resizing</span>
          <span className="hint">
            Keeps the previous {T.container} as a fallback copy after a successful resize.
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          className="switch"
          checked={settings.guidance.keepPreviousContainer}
          onChange={(e) => change({ guidance: { keepPreviousContainer: e.currentTarget.checked } })}
        />
      </label>
    </>
  );
}
