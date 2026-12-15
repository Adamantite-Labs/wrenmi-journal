import type { SettingsResponse, UpdateSettingsRequest } from '@wrenmi/api-contract';

import { THEMES, accentsFor, styleFor, themeFor } from './appearance.js';
import { PRESET_LABELS } from './AttachmentImage.js';
import { DATE_CHOICES, SCHEME_CHOICES, SIZE_CHOICES, TIME_CHOICES, VIEW_CHOICES } from './Settings.js';
import { T } from './terms.js';
import { ApiCallError } from './transport.js';

export const ERROR_CODES = {
  settingNotSaved: 'WJ-1001',
} as const;

const labelOf = <V extends string>(list: ReadonlyArray<{ readonly value: V; readonly label: string }>, value: V | undefined): string =>
  list.find((choice) => choice.value === value)?.label ?? String(value);

const onOff = (on: boolean | undefined): string => (on === true ? 'on' : 'off');

function duration(ms: number | undefined): string {
  if (ms === undefined) return '';
  const minutes = Math.round(ms / 60_000);
  if (ms < 60_000) return `${String(Math.round(ms / 1000))} seconds`;
  if (minutes < 60) return minutes === 1 ? '1 minute' : `${String(minutes)} minutes`;
  const hours = Math.round(minutes / 60);
  return hours === 1 ? '1 hour' : `${String(hours)} hours`;
}

const SORTS: Readonly<Record<string, string>> = {
  'created-desc': 'newest written first',
  'created-asc': 'oldest written first',
  'edited-desc': 'last edited first',
  'edited-asc': 'least recently edited first',
  'name-asc': 'name, A to Z',
  'name-desc': 'name, Z to A',
};

const LANGUAGES: Readonly<Record<string, string>> = { 'en-GB': 'British English', 'en-US': 'American English' };

const QUALITY: Readonly<Record<string, string>> = { ...PRESET_LABELS, custom: 'Custom' };

export function describeSettingsChange(patch: UpdateSettingsRequest, now: SettingsResponse | null): string[] {
  const said: string[] = [];
  const view = patch.view;
  if (view !== undefined) {
    const theme = themeFor(view.theme ?? now?.view.theme ?? 'dusk');
    if (view.theme !== undefined) said.push(`Theme changed to ${theme.label}.`);
    if (view.tint !== undefined) {
      const style = styleFor(theme, view.tint);
      said.push(`Style changed to ${style?.label ?? (THEMES.find((t) => t.value === theme.value)?.label ?? 'its own')}.`);
    }
    if (view.accent !== undefined) {
      const accents = accentsFor(theme, view.tint ?? now?.view.tint ?? 'none');
      const accent = accents.find((choice) => choice.value === view.accent) ?? accents[0];
      said.push(`Accent colour changed to ${accent?.label ?? 'the style’s own'}.`);
    }
    if (view.typeface !== undefined) {
      const face = theme.typefaces.find((choice) => choice.value === view.typeface);
      said.push(`Typography changed to ${face?.label ?? 'the theme’s own'}.`);
    }
    if (view.colourScheme !== undefined) said.push(`Light or dark changed to ${labelOf(SCHEME_CHOICES, view.colourScheme)}.`);
    if (view.dateFormat !== undefined) said.push(`Dates are now written ${labelOf(DATE_CHOICES, view.dateFormat).toLowerCase()}.`);
    if (view.timeFormat !== undefined) said.push(`Time format changed to ${labelOf(TIME_CHOICES, view.timeFormat)}.`);
    if (view.entryLayout !== undefined) said.push(`Entry list changed to ${view.entryLayout === 'compact' ? 'Compact' : 'Detailed'}.`);
    if (view.entrySort !== undefined) said.push(`Entries sorted by ${SORTS[view.entrySort] ?? view.entrySort}.`);
    if (view.sidebarWidth !== undefined) said.push('Sidebar width changed.');
  }

  const writing = patch.writing;
  if (writing !== undefined) {
    if (writing.autosave !== undefined) said.push(`Saving as you write turned ${onOff(writing.autosave)}.`);
    if (writing.view !== undefined) said.push(`Writing view changed to ${labelOf(VIEW_CHOICES, writing.view)}.`);
    if (writing.spellcheck !== undefined) said.push(`Spelling check turned ${onOff(writing.spellcheck)}.`);
    if (writing.spellingLanguage !== undefined) said.push(`Spelling language changed to ${LANGUAGES[writing.spellingLanguage] ?? writing.spellingLanguage}.`);
    if (writing.autoplayMainAudio !== undefined) said.push(`Playing an entry’s main audio when it opens turned ${onOff(writing.autoplayMainAudio)}.`);
    if (writing.keepVersions !== undefined) said.push(`Keeping earlier versions of entries turned ${onOff(writing.keepVersions)}.`);
  }

  if (patch.attachmentMetadataPolicy !== undefined) {
    said.push(
      patch.attachmentMetadataPolicy === 'keep'
        ? 'Picture details are now kept.'
        : patch.attachmentMetadataPolicy === 'remove'
          ? 'Picture details are now removed.'
          : `${T.App} now asks about picture details each time.`,
    );
  }
  const pictures = patch.imageOptimisation;
  if (pictures !== undefined) {
    if (pictures.policy !== undefined) said.push(`Pictures: ${labelOf(SIZE_CHOICES, pictures.policy)}.`);
    if (pictures.preset !== undefined) said.push(`Picture quality changed to ${QUALITY[pictures.preset] ?? pictures.preset}.`);
    else if (pictures.quality !== undefined || pictures.maxEdge !== undefined) said.push('Custom picture quality changed.');
  }
  const web = patch.webPictures;
  if (web !== undefined) {
    if (web.download !== undefined) {
      said.push(
        web.download === 'always'
          ? 'Pictures from web pages are now always downloaded.'
          : web.download === 'never'
            ? 'Pictures from web pages are now never downloaded.'
            : `${T.App} now asks before downloading pictures from web pages.`,
      );
    }
    if (web.preset !== undefined) said.push(`Web picture quality changed to ${QUALITY[web.preset] ?? web.preset}.`);
    else if (web.quality !== undefined || web.maxEdge !== undefined) said.push('Custom web picture quality changed.');
  }

  const guidance = patch.guidance;
  if (guidance !== undefined) {
    if (guidance.coverOnBlur !== undefined) said.push(`Hiding the screen when ${T.App} is in the background turned ${onOff(guidance.coverOnBlur)}.`);
    if (guidance.askBeforeOpeningLinks !== undefined) said.push(`Asking before opening a web link turned ${onOff(guidance.askBeforeOpeningLinks)}.`);
    if (guidance.keepPreviousContainer !== undefined) said.push(`Keeping the previous ${T.container} turned ${onOff(guidance.keepPreviousContainer)}.`);
  }

  const lock = patch.autoLock;
  if (lock !== undefined) {
    if (lock.idleMs !== undefined) said.push(`Locks after ${duration(lock.idleMs)} without use.`);
    if (lock.blurGraceMs !== undefined) said.push(`Locks ${duration(lock.blurGraceMs)} after ${T.App} goes to the background.`);
    if (lock.softExpiryMs !== undefined) said.push(`Forgets the ${T.container} ${duration(lock.softExpiryMs)} after locking.`);
    if (lock.quitAfterMs !== undefined) said.push(`Quits ${duration(lock.quitAfterMs)} after locking.`);
    if (lock.quitWhenLocked !== undefined) said.push(`Quitting when it locks turned ${onOff(lock.quitWhenLocked)}.`);
    if (lock.mode !== undefined && lock.idleMs === undefined) said.push('What the unlock screen remembers changed.');
  }

  if (patch.trash !== undefined) {
    if (patch.trash.autoEmpty !== undefined) said.push(`Emptying the trash by itself turned ${onOff(patch.trash.autoEmpty)}.`);
    if (patch.trash.days !== undefined) said.push(`The trash now empties after ${String(patch.trash.days)} days.`);
  }
  if (patch.documentExport?.ask !== undefined) said.push(`Asking before exporting an entry turned ${onOff(patch.documentExport.ask)}.`);
  if (patch.shortcuts !== undefined) {
    const keys = Object.values(patch.shortcuts);
    said.push(keys.length > 1 ? 'Keyboard shortcuts reset.' : keys[0] === null ? 'A keyboard shortcut put back to its default.' : 'A keyboard shortcut changed.');
  }

  return said.length === 0 ? ['A setting changed.'] : said;
}

export function settingFailure(error: unknown): { readonly reason: string; readonly code: string } {
  const ours = ERROR_CODES.settingNotSaved;
  if (!(error instanceof ApiCallError)) {
    return { reason: `${T.App}’s service did not answer.`, code: `${ours} · NO_REPLY` };
  }
  const code = `${ours} · ${error.code} · ${String(error.status)}`;
  switch (error.code) {
    case 'VAULT_LOCKED':
      return { reason: `The ${T.journal} locked before it could be saved.`, code };
    case 'INVALID_REQUEST':
      return { reason: 'That is not a value this setting takes.', code };
    case 'INSUFFICIENT_SPACE':
      return { reason: `This ${T.journal} is full.`, code };
    default:
      return { reason: `Something went wrong inside ${T.App}.`, code };
  }
}
