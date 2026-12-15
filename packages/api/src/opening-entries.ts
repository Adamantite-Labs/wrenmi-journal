import { deriveFromMasterKey, hex, markdown, type RandomBytesFn } from '@wrenmi/core';
import { BlobRepository, VaultFullError, type EntryRepository, type SqlDriver } from '@wrenmi/db';

import { attachmentMetadataStateOf } from './office-scrub.js';
import { OPENING_PICTURE_BASE64, OPENING_PICTURE_NAME } from './opening-picture.js';

export const OPENING_TAG = 'welcome';

export const OPENING_TITLES = {
  around: 'Finding your way around',
  password: 'Your password and recovery words',
  welcome: 'Welcome to Wrenmi Journal',
} as const;

const AROUND = `Every entry is in a notebook. These three are in **Journal**, the first one. Rename it, or make more with **Ctrl+Shift+N**. Notebooks can hold other notebooks. To move an entry, right-click it in the sidebar and choose **Move to…**.

### Writing

Start a new entry with **Ctrl+N**. It is saved as you type. Format with the toolbar, by selecting text, or by typing Markdown: \`# \` starts a heading, \`- \` a list, \`**bold**\` makes text bold. A checklist:

- [x] Read the welcome entry
- [ ] Make recovery words
- [ ] Write the first entry of your own

### Pictures and files

Paste or drop a picture, a recording, a PDF or any other file into an entry. It is stored inside the journal, encrypted with everything else. Settings › Storage shows how much room is used and what takes it.

### Links between entries

Right-click an entry in the sidebar, choose **Copy link to entry**, and paste it into another entry. The welcome entry links to this one that way.

### Search, tags and history

**Ctrl+F** searches the titles and text of every entry. These entries carry the tag *welcome*: tags group entries across notebooks. **History**, on an open entry, shows its earlier versions and can restore one.

### Trash

Deleted entries go to the trash and can be restored from there. The trash empties itself after 30 days; change that in Settings › Storage › Trash.

### Bringing entries in and out

Settings › Import reads Day One, Obsidian, Joplin and Markdown files. Settings › Export makes an encrypted copy of the journal or a readable one.`;

const PASSWORD = `**There is no password reset.** If this journal's password is forgotten, nobody can open it, including the people who make Wrenmi Journal.

### Make recovery words now

Recovery words are 24 words that open this journal without its password or security key. Make them in Settings › Keys & recovery › Recovery words. Write them on paper and keep the paper away from this computer: anyone who has the words can open the journal.

### A security key, if you want one

A FIDO2 security key makes this journal open only with its password and the key. Add one in Settings › Keys & recovery › Security keys. Add a second key, or make recovery words, in case one is lost.

### Locking

**Ctrl+L** locks the journal. It also locks itself after 5 minutes without use, or 5 minutes after you switch to another app; change both in Settings › Password & locking › Auto-lock.

### Back up the file

Every journal is kept in one file. If that file is lost and there is no copy, the journals in it are lost. To back it up, copy the file to a USB stick, another drive or anywhere you like, while Wrenmi Journal is closed. Or use Settings › Backup, which saves the copy for you and checks it.`;

function welcome(passwordId: string, aroundId: string, pictureId: string): string {
  return `![Wrenmi Journal](wrenmi:${pictureId})

This journal is stored in one encrypted file on this computer, and opens with its password. There is no account and no server.

Wrenmi Journal wrote these three entries, and every new journal starts with the same three. Keep them, or delete them: right-click an entry in the sidebar and choose **Move to trash**.

### Read next

- <wrenmi:entry/${passwordId}>
- <wrenmi:entry/${aroundId}>

### Keys

- **Ctrl+N** new entry
- **Ctrl+F** search
- **Ctrl+L** lock
- **Ctrl+,** settings
- **Ctrl+/** every shortcut

On a Mac, press ⌘ instead of Ctrl. Change the keys in Settings › Look & feel › Shortcuts.`;
}

export interface OpeningContext {
  readonly db: SqlDriver;
  readonly masterKey: Uint8Array;
  readonly vaultId: Uint8Array;
  readonly randomBytes: RandomBytesFn;
  readonly nowMs: () => number;
  readonly entries: EntryRepository;
  readonly notebookId: Uint8Array;
}

export function openingBody(source: string): Uint8Array {
  const converted = markdown.markdownToState(source);
  const kept = Object.values(converted.report.kept).reduce((sum, n) => sum + (n ?? 0), 0);
  if (kept > 0) throw new Error('opening entry has Markdown the editor would not read');
  return converted.state;
}

export function openingSources(ids: { password: string; around: string; picture: string }): Record<keyof typeof OPENING_TITLES, string> {
  return { around: AROUND, password: PASSWORD, welcome: welcome(ids.password, ids.around, ids.picture) };
}

export function writeOpeningEntries(context: OpeningContext): void {
  const { entries, notebookId } = context;
  const blobs = new BlobRepository({
    db: context.db,
    blobKey: deriveFromMasterKey(context.masterKey, 'blob'),
    vaultId: context.vaultId,
    randomBytes: context.randomBytes,
    nowMs: context.nowMs,
    measureMetadata: attachmentMetadataStateOf,
  });
  const write = (title: string, source: string): Uint8Array =>
    entries.create({ title, bodyState: openingBody(source), tags: [OPENING_TAG], notebookId });
  try {
    const around = write(OPENING_TITLES.around, AROUND);
    const password = write(OPENING_TITLES.password, PASSWORD);
    const picture = blobs.put(Buffer.from(OPENING_PICTURE_BASE64, 'base64'), 'image/png', undefined, OPENING_PICTURE_NAME);
    const sources = openingSources({ password: hex(password), around: hex(around), picture: hex(picture.blobId) });
    const welcomeId = write(OPENING_TITLES.welcome, sources.welcome);
    blobs.link(welcomeId, picture.blobId);
  } catch (error) {
    if (!(error instanceof VaultFullError)) throw error;
  }
}
