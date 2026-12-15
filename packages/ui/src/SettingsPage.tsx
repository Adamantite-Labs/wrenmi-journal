import type { ReactNode } from 'react';
import { useEffect, useRef, useState } from 'react';

import type { ImportSourceApp, SettingsResponse } from '@wrenmi/api-contract';

import {
  AfterLockingPreferences,
  AutoLockPreferences,
  PhotoMetadataPreference,
  VersionHistoryPreference,
  PhotoSizePreference,
  WebPicturesPreference,
  PreviousContainerPreference,
  EntryLayoutPreference,
  ColourSchemePreference,
  DateTimePreference,
  ThemePreference,
  SavingPreference,
  TrashPreference,
  BackupReminder,
  DocumentExportPreference,
  WritingViewPreference,
  MainAudioPreference,
  SpellingPreference,
  ShortcutsPreference,
  ScreenPrivacyPreference,
  LinkQuestionPreference,
} from './Settings.js';
import { DeleteJournalPage, DestroyJournal, PasswordAndEncryption, RecentFilesHistory } from './Security.js';
import { SecurityKeys } from './SecurityKeys.js';
import { RecoveryWords } from './RecoveryWords.js';
import { ContainerSize, UsageBar } from './Usage.js';
import { EntryHistoryList, StorageOverview } from './Storage.js';
import { FreeUpSpace } from './FreeUpSpace.js';
import type { AttachmentFilter } from './ManageAttachments.js';
import { BackUpContainer, EncryptedArchive, ReadableExport } from './Export.js';
import { FieldsSettings } from './FieldsSettings.js';
import { TagsSettings } from './TagsSettings.js';
import { Import } from './Import.js';
import { LocalData } from './LeaveMachine.js';
import { AttachmentsOverview, ManageAttachments } from './ManageAttachments.js';
import { LongTermAccess, WhatOpensIt } from './LongTermAccess.js';
import { RECOVERY_FORMAT_VERSION } from './recovery-card.js';
import { useHostFacts, useOsRecents } from './host-state.js';
import { useVaultSettings } from './settings-state.js';
import type { ScreenNotice } from './notice.js';
import type { Transport } from './transport.js';
import { T } from './terms.js';
import { DoneMark, FailMark, Toast } from './Toast.js';
import { describeSettingsChange, settingFailure } from './settings-words.js';
import { isRecording } from './shortcuts.js';
import {
  CATEGORIES,
  PAGES,
  categoryOf,
  findSettings,
  pageOf,
  type FindResult,
  type SettingsCategoryId,
  type SettingsPageInfo,
  type SettingsSection,
} from './settings-index.js';

export type { SettingsSection };

function Group({ title, id, bare, children }: { title: string; id?: string; bare?: boolean; children: ReactNode }) {
  return (
    <section className="settings-group" aria-label={title} id={id}>
      {bare !== true && <h3>{title}</h3>}
      {children}
    </section>
  );
}

function light(id: string): () => void {
  let off: ReturnType<typeof setTimeout> | undefined;
  const frame = requestAnimationFrame(() => {
    const group = document.getElementById(id);
    if (group === null) return;
    group.scrollIntoView?.({ block: 'start' });
    group.classList.remove('attention');
    void group.offsetWidth;
    group.classList.add('attention');
    off = setTimeout(() => group.classList.remove('attention'), 2_100);
  });
  return () => {
    cancelAnimationFrame(frame);
    if (off !== undefined) clearTimeout(off);
  };
}

const CATEGORY_MARKS: Readonly<Record<SettingsCategoryId, readonly string[]>> = {
  editor: ['M12 20h9', 'M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z'],
  appearance: [
    'M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8Z',
    'M13.5 6.5h.01',
    'M17.5 10.5h.01',
    'M8.5 7.5h.01',
    'M6.5 12.5h.01',
  ],
  security: [
    'M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1Z',
  ],
  data: [
    'M22 12H2',
    'M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11Z',
    'M6 16h.01',
    'M10 16h.01',
  ],
  advanced: ['M21 4h-7', 'M10 4H3', 'M21 12h-9', 'M8 12H3', 'M21 20h-5', 'M12 20H3', 'M14 2v4', 'M8 10v4', 'M16 18v4'],
};
const CHEVRON = ['m9 18 6-6-6-6'];
const MAGNIFIER = ['M11 19a8 8 0 1 0 0-16 8 8 0 0 0 0 16Z', 'm21 21-4.3-4.3'];

interface Told {
  readonly n: number;
  readonly ok: boolean;
  readonly lines: readonly string[];
  readonly failure?: { readonly reason: string; readonly code: string };
}

const GEAR = [
  'M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z',
  'M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0z',
];

function reachedFrom(page: SettingsPageInfo): SettingsPageInfo | null {
  return page.parent === undefined || page.unlisted !== true ? null : pageOf(page.parent);
}

function Crumbs({ section, onGo }: { section: SettingsSection; onGo: (to: SettingsSection) => void }) {
  const page = pageOf(section);
  const parent = reachedFrom(page);
  const category = CATEGORIES.find((c) => c.id === categoryOf(section));
  const steps: { readonly label: string; readonly to: SettingsSection }[] = [];
  if (category !== undefined && category.label !== (parent ?? page).label) steps.push({ label: category.label, to: category.pages[0]! });
  if (parent !== null) steps.push({ label: parent.label, to: parent.id });
  return (
    <nav className="settings-crumbs" aria-label="Where this page is">
      <ol>
        {steps.map((step) => (
          <li key={step.label}>
            <button type="button" className="settings-crumb" onClick={() => onGo(step.to)}>
              {step.label}
            </button>
            <span className="settings-crumb-sep" aria-hidden="true">
              ›
            </span>
          </li>
        ))}
        <li>
          <span aria-current="page">{page.label}</span>
        </li>
      </ol>
    </nav>
  );
}

function RailMark({ d, className }: { d: readonly string[]; className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 24 24"
      width="16"
      height="16"
      aria-hidden="true"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      {d.map((path) => (
        <path key={path} d={path} />
      ))}
    </svg>
  );
}

const HERE_LINE = 96;

function placeOf(result: FindResult): string | null {
  const page = result.page;
  const from = reachedFrom(page);
  const where = from === null ? page.label : `${from.label} › ${page.label}`;
  return where === result.entry.title ? null : where;
}

export const FILTER_ID = 'settings-filter';

export function SettingsPage({
  transport,
  containerPath,
  section,
  onSection,
  importAsked,
  onOpenEntry,
  tagsQuery = '',
  onClose,
  banner,
  onLock,
  onLocked,
  onChanged,
  onSettings,
  onOpenTrash,
  attachmentFilter,
  resizeAsked,
  onResizeTaken,
  freeUpAsked,
  onFreeUpTaken,
  partAsked,
}: {
  transport: Transport;
  containerPath?: string | undefined;
  section: SettingsSection;
  onSection: (next: SettingsSection) => void;
  importAsked?: { readonly app: ImportSourceApp; readonly nonce: number } | null | undefined;
  onOpenEntry: (docId: string) => void;
  tagsQuery?: string | undefined;
  onClose: () => void;
  banner?: ReactNode;
  onLock?: (() => void) | undefined;
  onLocked: (notice?: ScreenNotice) => void;
  onChanged: () => void;
  onSettings?: ((settings: SettingsResponse) => void) | undefined;
  onOpenTrash?: (() => void) | undefined;
  attachmentFilter?: AttachmentFilter | undefined;
  resizeAsked?: number | undefined;
  freeUpAsked?: number | undefined;
  onFreeUpTaken?: (() => void) | undefined;
  onResizeTaken?: (() => void) | undefined;
  partAsked?: { readonly id: string; readonly n: number } | undefined;
}) {
  const [told, setTold] = useState<readonly Told[]>([]);
  const toldN = useRef(0);
  const { settings, failed, change, reload } = useVaultSettings(transport, (write) => {
    toldN.current += 1;
    const next: Told =
      'saved' in write
        ? { n: toldN.current, ok: true, lines: describeSettingsChange(write.patch, write.saved) }
        : { n: toldN.current, ok: false, lines: describeSettingsChange(write.patch, null), failure: settingFailure(write.error) };
    setTold((was) => [...was, next].slice(-8));
  });
  useEffect(() => {
    if (settings !== null) onSettings?.(settings);
  }, [settings, onSettings]);
  const facts = useHostFacts();
  const [recents] = useOsRecents(containerPath);
  const [revision, setRevision] = useState(0);
  const [filterAsked, setFilterAsked] = useState<{ readonly filter: AttachmentFilter; readonly n: number }>({
    filter: attachmentFilter ?? 'all',
    n: 0,
  });
  useEffect(() => {
    if (attachmentFilter !== undefined) setFilterAsked((was) => ({ filter: attachmentFilter, n: was.n + 1 }));
  }, [attachmentFilter]);
  const [historyAsked, setHistoryAsked] = useState(false);
  const [freeingUp, setFreeingUp] = useState(false);
  useEffect(() => {
    if (freeUpAsked === undefined || freeUpAsked === 0) return;
    setFreeingUp(true);
    onFreeUpTaken?.();
  }, [freeUpAsked, onFreeUpTaken]);
  const [resizeNonce, setResizeNonce] = useState(0);
  useEffect(() => {
    if (resizeAsked === undefined || resizeAsked === 0) return;
    setResizeNonce((n) => n + 1);
    onResizeTaken?.();
  }, [resizeAsked, onResizeTaken]);
  useEffect(() => {
    if (resizeNonce === 0) return;
    return light('set-journal-size');
  }, [resizeNonce]);
  const page = pageOf(section);
  const [query, setQuery] = useState('');
  const found = findSettings(query);
  const results = useRef<HTMLUListElement>(null);
  const [pending, setPending] = useState<{ readonly id: string; readonly n: number } | null>(null);
  const loaded = settings !== null;
  useEffect(() => {
    if (pending === null || !loaded) return;
    return light(pending.id);
  }, [pending, loaded, section]);
  const [open, setOpen] = useState<SettingsCategoryId | null>(() => categoryOf(section));
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current) setOpen(categoryOf(section));
    opened.current = true;
  }, [section]);
  const go = (to: SettingsSection, part?: string): void => {
    setOpen(categoryOf(to));
    onSection(to);
    if (part !== undefined) {
      setHere(part);
      setPending((was) => ({ id: part, n: (was?.n ?? 0) + 1 }));
    } else {
      scroller.current?.scrollTo?.({ top: 0 });
    }
  };
  const choose = (result: FindResult): void => {
    setQuery('');
    go(result.entry.section, result.entry.target);
  };
  useEffect(() => {
    if (partAsked !== undefined) setPending({ id: partAsked.id, n: partAsked.n });
  }, [partAsked]);

  const scroller = useRef<HTMLDivElement>(null);
  const [here, setHere] = useState<string | null>(null);
  const partIds = page.parts.map((part) => part.id).join(' ');
  useEffect(() => {
    const box = scroller.current;
    const ids = partIds === '' ? [] : partIds.split(' ');
    if (box === null || ids.length === 0 || settings === null) {
      setHere(null);
      return;
    }
    const look = (): void => {
      const top = box.getBoundingClientRect().top;
      let found = ids[0]!;
      for (const id of ids) {
        const group = document.getElementById(id);
        if (group !== null && group.getBoundingClientRect().top - top <= HERE_LINE) found = id;
      }
      if (box.scrollHeight > box.clientHeight && box.scrollTop + box.clientHeight >= box.scrollHeight - 2) {
        found = ids[ids.length - 1]!;
      }
      setHere(found);
    };
    look();
    box.addEventListener('scroll', look, { passive: true });
    return () => box.removeEventListener('scroll', look);
  }, [partIds, settings]);

  const pageButton = (entry: SettingsPageInfo, className: string) => (
    <button
      key={entry.id}
      type="button"
      className={[className, section === entry.id ? 'on' : ''].join(' ').trim()}
      aria-current={section === entry.id ? 'true' : undefined}
      onClick={() => go(entry.id)}
    >
      {entry.label}
    </button>
  );

  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || isRecording()) return;
      if (document.querySelector('[role="dialog"], [role="alertdialog"], [role="menu"]') !== null) return;
      onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  return (
    <div className="settings-page">
      {told.length > 0 && (
        <>
          {told.map((one) => (
            <Toast
              key={one.n}
              tone={one.ok ? 'good' : 'bad'}
              mark={one.ok ? <DoneMark /> : <FailMark />}
              title={one.ok ? 'Settings updated' : 'Settings not updated'}
              lifeMs={10_000}
              corner
              onClose={() => setTold((was) => was.filter((other) => other.n !== one.n))}
            >
              {one.lines.map((line) => (
                <span key={line} className="toast-line">
                  {one.ok ? line : `Not changed: ${line.charAt(0).toLowerCase()}${line.slice(1)}`}
                </span>
              ))}
              {one.failure !== undefined && (
                <>
                  <span className="toast-line">{one.failure.reason} It was put back as it was.</span>
                  <span className="toast-line toast-code">Error {one.failure.code}</span>
                </>
              )}
            </Toast>
          ))}
        </>
      )}
      <header className="settings-page-head">
        <div className="settings-title">
          <h1>
            <RailMark d={GEAR} className="settings-title-mark" />
            Settings
          </h1>
          <Crumbs section={section} onGo={go} />
        </div>
        <button type="button" className="secondary" onClick={onClose}>
          Back to the {T.journal}
        </button>
      </header>
      {banner}

      <div className="settings-body">
        <nav className="settings-rail" aria-label="Settings sections">
          <div className="settings-filter-box">
            <RailMark d={MAGNIFIER} className="settings-filter-mark" />
            <input
              id={FILTER_ID}
              type="search"
              className="settings-filter"
              placeholder="Find a setting…"
              aria-label="Find a setting"
              aria-controls="settings-found"
              autoComplete="off"
              spellCheck={false}
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && query !== '') {
                  event.preventDefault();
                  setQuery('');
                } else if (event.key === 'Enter') {
                  event.preventDefault();
                  const first = found.results[0];
                  if (first !== undefined) choose(first);
                } else if (event.key === 'ArrowDown') {
                  event.preventDefault();
                  results.current?.querySelector<HTMLButtonElement>('button')?.focus();
                }
              }}
            />
          </div>
          <div className="settings-rail-list">
          {query.trim() !== '' ? (
            <div className="settings-found" id="settings-found">
              {found.results.length === 0 ? (
                <p className="hint" role="status">
                  No setting matches “{query.trim()}”.
                </p>
              ) : (
                <>
                  <p className="hint" role="status">
                    {found.partial ? 'Nothing matches every word. Closest:' : `${String(found.results.length)} found`}
                  </p>
                  <ul
                    ref={results}
                    aria-label="Settings found"
                    onKeyDown={(event) => {
                      const buttons = [...(results.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
                      const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
                      if (event.key === 'ArrowDown') {
                        event.preventDefault();
                        buttons[Math.min(at + 1, buttons.length - 1)]?.focus();
                      } else if (event.key === 'ArrowUp') {
                        event.preventDefault();
                        if (at <= 0) document.getElementById(FILTER_ID)?.focus();
                        else buttons[at - 1]?.focus();
                      } else if (event.key === 'Escape') {
                        event.preventDefault();
                        setQuery('');
                        document.getElementById(FILTER_ID)?.focus();
                      }
                    }}
                  >
                    {found.results.map((result) => {
                      const where = placeOf(result);
                      const said = (
                        <>
                          <span className="found-title">{result.entry.title}</span>
                          {where !== null && <span className="found-where">{where}</span>}
                          {result.entry.answer !== undefined && (
                            <span className="found-answer">{result.entry.answer}</span>
                          )}
                        </>
                      );
                      return (
                        <li key={`${result.entry.section}:${result.entry.title}`}>
                          <button type="button" onClick={() => choose(result)}>
                            {said}
                          </button>
                        </li>
                      );
                    })}
                  </ul>
                </>
              )}
            </div>
          ) : (
            CATEGORIES.map((category) => {
              const isOpen = open === category.id;
              const flat = category.pages.length === 1 && pageOf(category.pages[0]!).label === category.label;
              return (
                <div key={category.id} className={isOpen ? 'rail-category open' : 'rail-category'}>
                  <button
                    type="button"
                    className={categoryOf(section) === category.id ? 'rail-head holds' : 'rail-head'}
                    aria-expanded={isOpen}
                    aria-controls={`rail-${category.id}`}
                    onClick={() => setOpen(isOpen ? null : category.id)}
                  >
                    <RailMark d={CATEGORY_MARKS[category.id]} className="rail-mark" />
                    <span className="rail-head-label">{category.label}</span>
                    <RailMark d={CHEVRON} className="rail-chevron" />
                  </button>
                  {isOpen && (
                    <div className="rail-pages" id={`rail-${category.id}`}>
                      {category.pages
                        .flatMap((top) => [pageOf(top), ...PAGES.filter((sub) => sub.parent === top && sub.unlisted !== true)])
                        .map((entry) => {
                        const id = entry.id;
                        return (
                          <div key={id} className={flat ? 'rail-page flat' : 'rail-page'}>
                            {!flat && pageButton(entry, 'rail-page-name')}
                            {entry.parts.map((part) => (
                              <a
                                key={part.id}
                                href={`#${part.id}`}
                                className={[
                                  'part',
                                  section === entry.id && here === part.id ? 'here' : '',
                                  part.id === 'set-delete' ? 'danger-link' : '',
                                ]
                                  .join(' ')
                                  .trim()}
                                onClick={(event) => {
                                  event.preventDefault();
                                  go(entry.id, part.id);
                                }}
                              >
                                {part.label}
                              </a>
                            ))}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              );
            })
          )}
          </div>
          <div className="sidebar-foot settings-foot">
            <UsageBar
              transport={transport}
              revision={revision}
              onMakeBigger={() => {
                go('storage');
                setResizeNonce((n) => n + 1);
              }}
              onOpenStorage={() => go('storage')}
            />
            <div className="row">
              {onLock !== undefined && (
                <button type="button" className="way-out settings-lock" onClick={onLock}>
                  <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="4.5" y="10.5" width="15" height="9.5" rx="2" />
                    <path d="M8 10.5V7a4 4 0 0 1 8 0v3.5" />
                  </svg>
                  Lock
                </button>
              )}
              <button type="button" className="way-out emphasis" onClick={onClose}>
                <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M9 14 4 9l5-5" />
                  <path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />
                </svg>
                {T.Journal}
              </button>
            </div>
          </div>
        </nav>

        <div className="settings-content" ref={scroller}>
          {settings === null ? (
            <p className="hint">
              {failed ? `Could not read this ${T.journal}’s settings.` : 'Loading…'}
            </p>
          ) : (
            <section
              className={section === 'advanced' ? 'settings-section advanced' : 'settings-section'}
              aria-label={page.label}
            >
              <h2>{page.label}</h2>
              <p className="settings-intro">{page.intro}</p>

              {section === 'writing' && (
                <>
                  <Group title="Saving" id="set-saving">
                    <SavingPreference settings={settings} change={change} />
                  </Group>
                  <Group title="Spelling" id="set-spelling">
                    <SpellingPreference settings={settings} change={change} transport={transport} />
                  </Group>
                  <Group title="Formatting" id="set-formatting">
                    <WritingViewPreference settings={settings} change={change} />
                  </Group>
                </>
              )}

              {section === 'fields' && <FieldsSettings transport={transport} />}
              {section === 'tags' && (
                <TagsSettings transport={transport} initialQuery={tagsQuery} onChanged={onChanged} onOpenEntry={onOpenEntry} />
              )}

              {section === 'appearance' && (
                <>
                  <Group title="Entry list" id="set-entry-list">
                    <EntryLayoutPreference settings={settings} change={change} />
                  </Group>
                  <Group title="Autoplay" id="set-autoplay">
                    <MainAudioPreference settings={settings} change={change} />
                  </Group>
                  <Group title="Theme" id="set-theme">
                    <ThemePreference settings={settings} change={change} />
                  </Group>
                  <Group title="Light or dark" id="set-light-dark">
                    <ColourSchemePreference settings={settings} change={change} />
                  </Group>
                  <Group title="Date and time" id="set-date-time">
                    <DateTimePreference settings={settings} change={change} />
                  </Group>
                  <Group title="Shortcuts" id="set-shortcuts">
                    <ShortcutsPreference settings={settings} change={change} />
                  </Group>
                </>
              )}

              {section === 'pictures' && (
                <>
                  <Group title="Size" id="set-picture-size">
                    <PhotoSizePreference settings={settings} change={change} />
                  </Group>
                  <Group title="Web pictures" id="set-web-pictures">
                    <WebPicturesPreference settings={settings} change={change} />
                  </Group>
                  <Group title="Image metadata" id="set-image-metadata">
                    <PhotoMetadataPreference settings={settings} change={change} />
                  </Group>
                </>
              )}

              {section === 'security' && (
                <>
                  <PasswordAndEncryption part="password" transport={transport} onLocked={onLocked} />
                  <Group title="Auto-lock" id="set-auto-lock">
                    <AutoLockPreferences settings={settings} change={change} />
                  </Group>
                  <Group title="After locking" id="set-after-locking">
                    <AfterLockingPreferences settings={settings} change={change} />
                  </Group>
                </>
              )}

              {section === 'keys' && (
                <>
                  <SecurityKeys transport={transport} />
                  <RecoveryWords transport={transport} />
                </>
              )}

              {section === 'privacy' && (
                <>
                  <Group title="Screen hiding" id="set-screen-hiding">
                    <ScreenPrivacyPreference
                      settings={settings}
                      change={change}
                      captureProtection={facts?.captureProtection}
                    />
                  </Group>
                  <Group title="Web links" id="set-web-links">
                    <LinkQuestionPreference settings={settings} change={change} />
                  </Group>
                  <Group title="Unencrypted copies" id="set-unencrypted-copies">
                    <DocumentExportPreference settings={settings} change={change} />
                  </Group>
                </>
              )}

              {section === 'storage' && (
                <>
                  <Group title="Space used" id="set-space-used">
                    <StorageOverview
                      transport={transport}
                      revision={revision}
                      onGo={(next) => {
                        if (next.to === 'trash') onOpenTrash?.();
                        else if (next.to === 'history') {
                          setHistoryAsked(true);
                          go('versions');
                        }
                        else {
                          setFilterAsked((was) => ({ filter: next.filter, n: was.n + 1 }));
                          go('files');
                        }
                      }}
                      onFreeUp={() => setFreeingUp(true)}
                    />
                    {freeingUp && (
                      <FreeUpSpace
                        transport={transport}
                        onClose={() => setFreeingUp(false)}
                        onMakeBigger={() => {
                          setFreeingUp(false);
                          setResizeNonce((n) => n + 1);
                        }}
                        onDone={() => {
                          setRevision((n) => n + 1);
                          onChanged();
                        }}
                      />
                    )}
                    <article className="card">
                      <AttachmentsOverview
                        transport={transport}
                        onManage={() => {
                          setFilterAsked((was) => ({ filter: 'all', n: was.n + 1 }));
                          go('files');
                        }}
                      />
                    </article>
                  </Group>
                  <Group title={`${T.Journal} size`} id="set-journal-size">
                    <article className="card">
                      <ContainerSize
                        transport={transport}
                        revision={revision}
                        askNonce={resizeNonce}
                        onResized={onLocked}
                      />
                      <PreviousContainerPreference settings={settings} change={change} />
                    </article>
                  </Group>
                </>
              )}

              {section === 'files' && (
                <ManageAttachments
                  key={filterAsked.n}
                  initialFilter={filterAsked.filter}
                  transport={transport}
                  onChanged={() => {
                    setRevision((n) => n + 1);
                    onChanged();
                  }}
                  onOpenEntry={onOpenEntry}
                />
              )}

              {section === 'versions' && (
                <>
                  <Group title="Earlier versions" id="set-versions">
                    <VersionHistoryPreference
                      settings={settings}
                      change={change}
                      transport={transport}
                      revision={revision}
                      byEntryOpen={historyAsked}
                      byEntry={
                        <EntryHistoryList transport={transport} onOpenEntry={onOpenEntry} onChanged={() => setRevision((n) => n + 1)} />
                      }
                    />
                  </Group>
                </>
              )}

              {section === 'trash' && (
                <Group title="Emptying the trash" id="set-trash">
                  <TrashPreference settings={settings} change={change} />
                  {onOpenTrash !== undefined && (
                    <div className="row">
                      <button type="button" className="secondary" onClick={onOpenTrash}>
                        Open the trash
                      </button>
                    </div>
                  )}
                </Group>
              )}

              {section === 'backup' && (
                <>
                  <Group title="Backup" id="set-backup">
                    <BackUpContainer transport={transport} onSaved={reload} />
                    <BackupReminder settings={settings} change={change} />
                  </Group>
                  <Group title={`Without ${T.App}`} id="set-without-wrenmi">
                    <LongTermAccess>
                      <p className="hint">
                        {T.App} uses a documented file format (version {RECOVERY_FORMAT_VERSION}), allowing{' '}
                        {T.journals} to remain accessible independently of the app.
                      </p>
                      <WhatOpensIt transport={transport} />
                    </LongTermAccess>
                  </Group>
                </>
              )}

              {section === 'import' && (
                <Import
                  key={importAsked?.nonce ?? 0}
                  initialApp={importAsked?.app}
                  transport={transport}
                  onImported={() => {
                    setRevision((n) => n + 1);
                    onChanged();
                  }}
                />
              )}

              {section === 'export' && (
                <>
                  <Group title="Encrypted copy" id="set-encrypted-copy">
                    <EncryptedArchive transport={transport} />
                  </Group>
                  <Group title="Readable copy" id="set-readable-copy">
                    <ReadableExport transport={transport} />
                  </Group>
                </>
              )}

              {section === 'advanced' && (
                <>
                  <PasswordAndEncryption part="keys" transport={transport} onLocked={onLocked} />
                  <Group title="This computer" id="set-this-computer">
                    <LocalData containerPath={containerPath} refresh={recents}>
                      {recents !== undefined && <RecentFilesHistory recents={recents} />}
                    </LocalData>
                  </Group>
                  <section className="settings-group danger-zone-group" aria-label={`Delete ${T.journal}`} id="set-delete">
                    <h3>Delete {T.journal}</h3>
                    <DestroyJournal onOpen={() => go('delete')} />
                  </section>
                </>
              )}

              {section === 'delete' && (
                <DeleteJournalPage transport={transport} onLocked={onLocked} onCancel={() => go('advanced')} />
              )}

              {failed && <p className="failed">That did not save. The setting is unchanged.</p>}
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

