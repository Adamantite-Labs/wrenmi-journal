# Wrenmi Journal

A private journal for Linux, macOS (13 or newer) and Windows. Everything you write is kept in one encrypted file on
your own computer. There is no account, no server and nothing to install.

The application calls that file your *Journal Vault*. These documents call it the container, because
it can hold up to three journals, each with its own password.

- Entries, attachments, search index and settings are encrypted with keys derived from your password
  (Argon2id, XChaCha20-Poly1305, AES-256).
- Nothing in the file shows how many journals it holds, so you can give up the password to one
  without revealing the others.
- A journal can require a FIDO2 security key as well as its password.
- 24 recovery words can open a journal if you lose its password or key. You choose whether to make
  them.
- It runs from a folder or a USB stick. Its working files are in a temporary folder and are deleted
  when it quits.
- It makes no network connection unless you ask it to download pictures from pasted web content,
  save a web page or check for updates.

## What you can do with it

- Write entries with formatting, or in Markdown, with tables, maths, to-dos and links between entries.
- Organise entries in nested notebooks, with tags, pins and custom fields.
- Search the titles and text of every entry.
- Attach photos, audio, PDFs and other files, and save web pages as PDFs.
- Keep earlier versions of each entry.
- Import from Day One, Obsidian, Joplin and Markdown folders.
- Export a journal or a notebook as an encrypted transfer file, or as readable Markdown or JSON;
  export single entries as PDF, OpenDocument, Word or HTML.
- Spellcheck in British and American English, with your added words kept inside the journal.
- Light and dark themes, and full keyboard operation.

## Download

Download the newest version from the [releases page](https://github.com/Adamantite-Labs/wrenmi-journal/releases/latest).

| System | File | First start |
|---|---|---|
| Linux, x86-64 | `Wrenmi-Journal-x86_64.AppImage` | Allow the file to run: in its properties, or with `chmod +x`. Then open it. |
| macOS 13 or newer, Intel and Apple silicon | `Wrenmi-Journal-universal-mac.zip` | Unpack it and open the application. macOS refuses the first time. Go to System Settings › Privacy & Security and choose *Open Anyway*. |
| Windows, x64 | `Wrenmi-Journal-win.zip` | Choose *Extract all*, then open `Wrenmi Journal.exe`. If Windows shows *Windows protected your PC*, choose *More info*, then *Run anyway*. |

macOS and Windows show these messages because the application is not notarised by Apple and not signed with
a Windows certificate. Where Smart App Control is on, Windows can block the application without offering
a way to run it.

If Smart App Control blocks it, the only way to run the application is to turn Smart App Control
off, in *Windows Security › App & browser control*. This lowers protection for the whole computer,
and on some versions of Windows it cannot be turned on again without reinstalling. If you prefer to
keep it on, do not use the application on that computer.

### Check your download

Each release includes `SHA256SUMS`, which lists the SHA-256 of every file. Compare it with the one your
computer calculates:

| System | Command |
|---|---|
| Linux | `sha256sum <file>` |
| macOS | `shasum -a 256 <file>` |
| Windows (PowerShell) | `Get-FileHash <file>` |

If they differ, do not open the file. If they match, the file is the one on the releases page. That does not
prove who put it there. The signature does.

### Check the signature

`SHA256SUMS` is signed with the release key. Its public key is:

```
RWSYmLNKzBR8dwNk+GOFiP359ri4kuFyhG7Pvl3KK+qxmFMkxxniJg/f
```

Install [minisign](https://jedisct1.github.io/minisign/), download `SHA256SUMS` and `SHA256SUMS.minisig` from the
release, and run:

```
minisign -Vm SHA256SUMS -P RWSYmLNKzBR8dwNk+GOFiP359ri4kuFyhG7Pvl3KK+qxmFMkxxniJg/f
```

It should print `Signature and comment signature verified`. Anything else means the list was not signed with this
key: do not use the files. Keep a note of the key. A release signed with a different one is not ours, even if
this page shows the new key.

## Read before you rely on it

Wrenmi Journal protects a journal file from someone who takes it or copies it. It does not protect you
from malware on your computer, from someone who watches you type, or from records the operating system
keeps about which programs ran. Deniability has limits that depend on how you use it.

| Document | Contents |
|---|---|
| [Threat model](docs/threat-model.md) | What it protects against, what it does not, and what each operating system records |
| [Using it safely](docs/guide.md) | Container size, hidden journals, security keys, USB sticks, full-disk encryption |
| [Backup and recovery](docs/backup-and-recovery.md) | Backups, lost passwords, exports, damage |
| [Building](docs/building.md) | Building and testing it yourself, and what each build is made from |
| [Container format](docs/container-format.md) | The complete file format, enough to read a journal without this application |
| [Security policy](SECURITY.md) | How to report a vulnerability |

**There is no password reset.** If you lose a journal's password and have no recovery words, nobody
can open it.

## Licence

[GNU General Public License, version 3](LICENSE), with [permission to link with LibreSSL](LICENSE-EXCEPTION).
What it is built from is listed in [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt). The licence covers
the code. It does not give permission to use the name *Wrenmi Journal* or its logo for another product.
