import { T } from './terms.js';

export type SettingsSection =
  | 'writing'
  | 'fields'
  | 'tags'
  | 'appearance'
  | 'pictures'
  | 'security'
  | 'keys'
  | 'privacy'
  | 'storage'
  | 'files'
  | 'versions'
  | 'trash'
  | 'backup'
  | 'import'
  | 'export'
  | 'advanced'
  | 'delete';

export interface SettingsPart {
  readonly id: string;
  readonly label: string;
}

export interface SettingsPageInfo {
  readonly id: SettingsSection;
  readonly label: string;
  readonly intro: string;
  readonly parent?: SettingsSection;
  readonly unlisted?: true;
  readonly parts: readonly SettingsPart[];
}

export const PAGES: readonly SettingsPageInfo[] = [
  {
    id: 'writing',
    label: 'Writing',
    intro: 'How entries save, check spelling and show formatting while you write.',
    parts: [
      { id: 'set-saving', label: 'Saving' },
      { id: 'set-spelling', label: 'Spelling' },
      { id: 'set-formatting', label: 'Formatting' },
    ],
  },
  { id: 'fields', parent: 'writing', label: `${T.Journal} Fields`, intro: 'Make fields to fill in on entries, like a mood, a place or the weather.', parts: [] },
  { id: 'tags', parent: 'writing', label: 'Tags', intro: 'Rename, colour and give icons to your tags, see what they are on, or delete them.', parts: [] },
  {
    id: 'appearance',
    label: 'Look & feel',
    intro: `How ${T.App} looks, and the keys that work it.`,
    parts: [
      { id: 'set-entry-list', label: 'Entry list' },
      { id: 'set-autoplay', label: 'Autoplay' },
      { id: 'set-theme', label: 'Theme' },
      { id: 'set-light-dark', label: 'Light or dark' },
      { id: 'set-date-time', label: 'Date and time' },
      { id: 'set-shortcuts', label: 'Shortcuts' },
    ],
  },
  {
    id: 'security',
    label: 'Password & locking',
    intro: `How you get into this ${T.journal}, and when it locks.`,
    parts: [
      { id: 'set-change-password', label: 'Password' },
      { id: 'set-auto-lock', label: 'Auto-lock' },
      { id: 'set-after-locking', label: 'After locking' },
    ],
  },
  {
    id: 'keys',
    label: 'Keys & recovery',
    intro: `Security keys and recovery words for this ${T.journal}.`,
    parts: [
      { id: 'set-security-keys', label: 'Security keys' },
      { id: 'set-recovery-words', label: 'Recovery words' },
    ],
  },
  {
    id: 'privacy',
    label: 'Privacy',
    intro: 'What other people, apps and websites can see.',
    parts: [
      { id: 'set-screen-hiding', label: 'Screen hiding' },
      { id: 'set-web-links', label: 'Web links' },
      { id: 'set-unencrypted-copies', label: 'Unencrypted copies' },
    ],
  },
  {
    id: 'storage',
    label: 'Storage',
    intro: `How full this ${T.journal} is, what takes the room, and making more.`,
    parts: [
      { id: 'set-space-used', label: 'Space used' },
      { id: 'set-journal-size', label: `${T.Journal} size` },
    ],
  },
  { id: 'files', parent: 'storage', label: 'Files', intro: `The files stored in this ${T.journal}.`, parts: [] },
  {
    id: 'pictures',
    parent: 'storage',
    label: 'Pictures',
    intro: 'What happens to pictures when you add them.',
    parts: [],
  },
  { id: 'versions', parent: 'storage', label: 'Versions', intro: 'Earlier versions of entries, and the room they take.', parts: [] },
  { id: 'trash', parent: 'storage', label: 'Trash', intro: 'How long deleted entries stay in the trash.', parts: [] },
  {
    id: 'backup',
    label: 'Backup',
    intro: `Keep a copy, check it for damage, and make sure it can always be opened.`,
    parts: [
      { id: 'set-backup', label: 'Backup' },
      { id: 'set-without-wrenmi', label: `Without ${T.App}` },
    ],
  },
  { id: 'import', label: 'Import', intro: `Bring entries in from another app or another ${T.journal}.`, parts: [] },
  {
    id: 'export',
    label: 'Export',
    intro: 'Take a copy of your writing with you.',
    parts: [
      { id: 'set-encrypted-copy', label: 'Encrypted copy' },
      { id: 'set-readable-copy', label: 'Readable copy' },
    ],
  },
  {
    id: 'advanced',
    label: 'Maintenance',
    intro: `Change the keys, clear what this computer keeps, or delete the ${T.journal}.`,
    parts: [
      { id: 'set-encryption-keys', label: 'Re-encryption' },
      { id: 'set-this-computer', label: 'This computer' },
      { id: 'set-delete', label: `Delete ${T.journal}` },
    ],
  },
  { id: 'delete', parent: 'advanced', unlisted: true, label: `Reset or delete this ${T.journal}`, intro: `Reset this ${T.journal}, or delete it completely.`, parts: [] },
];

export function pageOf(id: SettingsSection): SettingsPageInfo {
  return PAGES.find((page) => page.id === id) ?? PAGES[0]!;
}

export type SettingsCategoryId = 'editor' | 'appearance' | 'security' | 'data' | 'advanced';

export const CATEGORIES: ReadonlyArray<{
  readonly id: SettingsCategoryId;
  readonly label: string;
  readonly pages: readonly SettingsSection[];
}> = [
  { id: 'appearance', label: 'Appearance', pages: ['appearance'] },
  { id: 'editor', label: 'Editor', pages: ['writing'] },
  { id: 'security', label: 'Security & Privacy', pages: ['security', 'keys', 'privacy'] },
  { id: 'data', label: 'Storage & Data', pages: ['storage', 'backup', 'import', 'export'] },
  { id: 'advanced', label: 'Advanced', pages: ['advanced'] },
];

export function categoryOf(id: SettingsSection): SettingsCategoryId {
  const top = pageOf(id).parent ?? id;
  return CATEGORIES.find((category) => category.pages.includes(top))?.id ?? 'editor';
}

export interface FindEntry {
  readonly section: SettingsSection;
  readonly target?: string;
  readonly title: string;
  readonly words: string;
  readonly answer?: string;
}

export const FIND_INDEX: readonly FindEntry[] = [
  { section: 'writing', target: 'set-saving', title: 'Saving', words: 'save automatically autosave auto manual button keep writing lose lost unsaved' },
  { section: 'writing', target: 'set-spelling', title: 'Spelling', words: 'spellcheck spell checker check typo typos dictionary language words add word red underline grammar' },
  { section: 'writing', target: 'set-formatting', title: 'Formatting', words: 'markdown normal rich text editor writing view mode plain format bold' },
  { section: 'fields', title: `${T.Journal} Fields`, words: `${T.journal} fields custom fields mood place location weather rating number tag properties form` },
  { section: 'tags', title: 'Tags', words: 'tags tag labels rename colour color icon merge delete shared ask before changing manage' },
  { section: 'appearance', target: 'set-entry-list', title: 'Entry list', words: 'list layout compact detailed density preview rows sidebar look' },
  { section: 'appearance', target: 'set-autoplay', title: 'Autoplay', words: 'audio sound play recording voice music mic microphone main' },
  { section: 'appearance', target: 'set-theme', title: 'Theme', words: 'theme look skin classic dusk font fonts typography typeface letters inter bricolage gabarito national park petrona serif style styles colour color colours colors accent graphite gunmetal grey gray monochrome tide fern orchid blue green appearance', answer: `Choose how ${T.App} looks: its fonts, shapes and colours.` },
  { section: 'appearance', target: 'set-light-dark', title: 'Light or dark', words: 'dark light mode night system mixed sidebar black white', answer: 'Choose light or dark, a dark sidebar with the rest light, or match your system.' },
  { section: 'appearance', target: 'set-date-time', title: 'Date and time', words: 'date time dates times format clock 12-hour 24-hour hour am pm day month year order calendar', answer: `Choose how dates and times are written everywhere in ${T.App}.` },
  { section: 'appearance', target: 'set-shortcuts', title: 'Shortcuts', words: 'keyboard keys hotkeys shortcut key binding bindings ctrl cmd command' },
  { section: 'pictures', target: 'set-picture-size', title: 'Size', words: 'image images photo photos picture size quality compress compression smaller resize optimise optimize original resolution jpeg png' },
  { section: 'pictures', target: 'set-web-pictures', title: 'Web pictures', words: 'web internet download images pasted paste online remote ip address websites pages' },
  { section: 'pictures', target: 'set-image-metadata', title: 'Image metadata', words: 'metadata exif gps location where taken camera phone device date details strip remove photo picture' },
  { section: 'security', target: 'set-change-password', title: 'Password', words: 'passphrase change new reset leaked breach somebody knows login unlock' },
  { section: 'keys', target: 'set-security-keys', title: 'Security keys', words: 'security key keys fido fido2 yubikey token hardware usb nfc two factor second factor 2fa touch pin', answer: `Open this ${T.journal} with your password and a security key you plug in and touch.` },
  { section: 'keys', target: 'set-recovery-words', title: 'Recovery words', words: 'recovery words phrase seed backup forgot forgotten lost password key 24 bip39 paper', answer: `Open this ${T.journal} with 24 words if you forget your password or lose your security key.` },
  { section: 'security', title: 'Forgotten password', words: 'forgot forgotten lost recover recovery reset', answer: `A lost password cannot be recovered by ${T.App}. Recovery words you made before open the ${T.journal} without it.` },
  { section: 'security', target: 'set-auto-lock', title: 'Auto-lock', words: 'lock after locking timeout inactivity idle away minutes timer sleep switch apps automatically' },
  { section: 'security', target: 'set-after-locking', title: 'After locking', words: `quit close remember forget recent ${T.container} file name limited time after lock` },
  { section: 'privacy', target: 'set-screen-hiding', title: 'Screen hiding', words: 'screen privacy screenshot screenshots capture recording sharing cover blur hide window preview alt tab switch apps' },
  { section: 'privacy', target: 'set-web-links', title: 'Web links', words: 'links url browser open ask confirm click' },
  { section: 'privacy', target: 'set-unencrypted-copies', title: 'Unencrypted copies', words: 'unencrypted plain document save warn ask confirm file' },
  { section: 'storage', target: 'set-space-used', title: 'Space used', words: 'storage room full usage disk quota free up attachments how many' },
  { section: 'storage', target: 'set-journal-size', title: `${T.Journal} size`, words: `${T.container} bigger larger grow resize make room more space previous` },
  { section: 'files', title: 'Files', words: 'files attachments attached images audio documents manage delete list existing missing' },
  { section: 'versions', target: 'set-versions', title: 'Earlier versions', words: 'history versions version revisions undo previous old forget keep largest biggest heaviest room size entries' },
  { section: 'trash', target: 'set-trash', title: 'Emptying the trash', words: 'bin recycle deleted delete restore days empty automatically' },
  { section: 'backup', target: 'set-backup', title: 'Backup', words: 'backups back up copy save safe restore usb drive cloud duplicate check verify damage corrupt corruption integrity broken remind reminder' },
  { section: 'backup', target: 'set-without-wrenmi', title: `Without ${T.App}`, words: 'long term format documentation recovery card future open specification disappears' },
  { section: 'import', title: 'Import', words: 'bring in migrate move day one dayone obsidian joplin markdown json transfer notes other app' },
  { section: 'export', target: 'set-encrypted-copy', title: 'Encrypted copy', words: `export move copy transfer file archive another ${T.journal} computer merge private` },
  { section: 'export', target: 'set-readable-copy', title: 'Readable copy', words: 'export pdf markdown zip folder html text download other apps leave print' },
  { section: 'advanced', target: 'set-encryption-keys', title: 'Re-encryption', words: 'tidy compact compaction encryption keys rotate rotation reencrypt crypto key new' },
  { section: 'advanced', target: 'set-this-computer', title: 'This computer', words: 'local data recent files history clean up traces settings remove uninstall leave machine portable' },
  { section: 'advanced', target: 'set-delete', title: `Delete ${T.journal}`, words: `reset empty erase delete destroy wipe remove permanently danger` },
  { section: 'delete', title: `Delete ${T.journal} completely`, words: 'reset erase completely gone good wipe unrecoverable forget password opens nothing' },
];

const STOP = new Set(
  'a an the i me my we our you your to do does did how can could is are am be it its of in on at for from where what when which why who should would want need please about with and or this that there settings setting option options wrenmi turn get set find up change make enable disable adjust modify edit use stop off on switch'.split(' '),
);

function fold(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/['’]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function stem(word: string): string {
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

function near(a: string, b: string, most: number): boolean {
  if (Math.abs(a.length - b.length) > most) return false;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      row[j] = Math.min(prev[j]! + 1, row[j - 1]! + 1, prev[j - 1]! + cost);
      best = Math.min(best, row[j]!);
    }
    if (best > most) return false;
    prev = row;
  }
  return prev[b.length]! <= most;
}

function tokens(text: string): string[] {
  return fold(text).split(' ').filter((word) => word !== '');
}

function joined(words: readonly string[]): string[] {
  return [...words, ...words.slice(1).map((word, i) => words[i]! + word)];
}

function weigh(typed: string, words: readonly string[], strong: number): number {
  const t = stem(typed);
  let best = 0;
  for (const word of words) {
    const w = stem(word);
    if (w === t) return strong + 2;
    if (typed.length >= 2 && (word.startsWith(typed) || w.startsWith(t))) best = Math.max(best, strong + 1);
    else if (t.length >= 4 && near(t, w, t.length >= 7 ? 2 : 1)) best = Math.max(best, strong);
  }
  return best;
}

export interface FindResult {
  readonly entry: FindEntry;
  readonly page: SettingsPageInfo;
}

export interface Found {
  readonly results: readonly FindResult[];
  readonly partial: boolean;
}

export function findSettings(query: string): Found {
  const all = tokens(query);
  const typed = all.filter((word) => !STOP.has(word) && !/^\d+$/.test(word));
  const asked = typed.length > 0 ? typed : all;
  if (asked.length === 0) return { results: [], partial: false };
  const scored = FIND_INDEX.map((entry, order) => {
    const page = pageOf(entry.section);
    const title = joined(tokens(entry.title));
    const place = tokens(`${page.label} ${page.parent ? pageOf(page.parent).label : ''}`);
    const words = joined(tokens(entry.words));
    let hits = 0;
    let score = 0;
    for (const word of asked) {
      const got = Math.max(weigh(word, title, 6), weigh(word, place, 3), weigh(word, words, 2));
      if (got > 0) hits++;
      score += got;
    }
    return { entry, page, hits, score, order };
  }).filter((row) => row.hits > 0);
  const whole = scored.filter((row) => row.hits === asked.length);
  const pick = whole.length > 0 ? whole : scored;
  pick.sort((a, b) => b.hits - a.hits || b.score - a.score || a.order - b.order);
  return {
    results: pick.slice(0, 8).map(({ entry, page }) => ({ entry, page })),
    partial: whole.length === 0 && pick.length > 0,
  };
}
