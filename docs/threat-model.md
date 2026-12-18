# Threat model

This document says what Wrenmi Journal protects against (section 1) and what it does not (section
2). Read the second list before you rely on the first.

Every item has a permanent number, so that other documents can refer to it: T for a threat the
application protects against, O for something outside its protection. The items are grouped by subject
and not in number order, and some numbers are not used (section 4).

How the file is built is specified in [container-format.md](container-format.md). Practical advice
for the limits below is in [guide.md](guide.md).

This describes Wrenmi Journal 1.0 on Linux, macOS and Windows.

## 1. What it protects against

| # | Threat | Protection |
|---|---|---|
| T1 | Someone takes the computer or a copy of the container while it is locked | The whole container is encrypted. Its keys come from your password through Argon2id; the password is never stored. |
| T2 | Another program or user reads the container file while a journal is open | Decrypted content exists only in the application's memory. Everything written to the container is ciphertext. |
| T4 | Someone watching or tampering with the network | The application makes network requests in three cases only, described in [O27](#o27-downloading-pictures-or-a-web-page-contacts-the-websites-involved) and [O36](#o36-checking-for-updates-contacts-github), and only when you ask. |
| T5 | You are forced to give up a password | One container holds up to three journals. You can give up the password to one of them. Nothing in the file shows whether the others exist. |
| T5b | You are forced to give up every password you know | A journal with a security key cannot be opened with any password alone; it needs the key. If the journal has recovery words, the words open it without the key, so they must be kept where they cannot be demanded with the password. |
| T6 | Casual inspection: a file manager, a database browser, a look through backups | No readable file names, table names or values anywhere in the container. |
| T7 | Someone with one copy of the container, taken at one moment | Used and unused slots are indistinguishable. Nothing shows how many journals the file holds. |
| T8 | Someone trying to identify the file as a Wrenmi Journal container | The file has no header, magic number, fixed extension or fixed size. Its contents are indistinguishable from random data. The operating system can still record which program wrote it ([O31](#o31-the-containers-modification-time-shows-when-a-journal-in-it-was-last-open), section 3). |
| T9 | Someone inspecting your security key | Credentials are not stored on the key (non-resident), so the key's management tools list nothing for Wrenmi Journal. |
| T10 | Recovery of text from caches, dictionaries or crash dumps | The browser engine runs with an in-memory session and no disk cache. Its spellcheck, crash reporting and core dumps are off. Words you add to the spellcheck dictionary are stored inside the journal. |

## 2. What it does not protect against

### Your computer

#### O1. Malware or anything running as you

Malware, a malicious dependency or a compromised update can read an open journal from the
application's memory and record the password as you type it.

#### O2. Memory inspection while a journal is open

The database is decrypted page by page in the application's memory. A debugger attached to the
running application can read it. [T2](#1-what-it-protects-against) covers programs that read the
file, not the process.

#### O3. A compromised operating system kernel, hypervisor or firmware

#### O4. Hardware keyloggers and people watching your screen or keyboard

#### O6. Records the operating system keeps

File system snapshots, Windows shadow copies, Time Machine, swap, hibernation files, crash dumps and
search indexers can keep copies or traces of what was on screen or in memory. The operating system
also records that the application ran: Windows Prefetch, Amcache, ShimCache, UserAssist and SRUM;
macOS Gatekeeper and app-usage databases; Linux AppImage mount points. Section 3 lists what was
measured. The container stays encrypted. The fact that you used the application does not stay
hidden.

#### O9. Recent-file lists

The operating system's file dialog can record which container you opened and when:
`recently-used.xbel` on Linux, the recent-items lists on macOS and Windows. See
[O21](#o21-the-linux-file-dialog-records-the-container) for Linux.

#### O19. Screen capture on Linux

On macOS and Windows the window is excluded from screen capture. Measured on macOS: screenshots and
the built-in screen recording came back without the window. On Windows: Print Screen, the Snipping
Tool and a full-screen capture came back without it; video capture was not tested. Third-party
capture tools and screen sharing were not tested on either. On Linux, X11 and Wayland have no way
for an application to exclude its window: screenshots, recordings, thumbnails and remote desktop
capture it as it appears. The window is blurred while it does not have focus, which does not help
while it has focus. On Linux, treat an open journal as visible to anything running on that desktop.

#### O10. Screen capture on X11

Covered by [O19](#o19-screen-capture-on-linux).

#### O21. The Linux file dialog records the container

On GNOME the file dialog is run by `xdg-desktop-portal-gnome`, a separate system service. It records
the chosen file in `~/.local/share/recently-used.xbel` under its own name, so the entry gives the
container's path and time and does not name Wrenmi Journal. The application removes the entries for
every journal chosen or opened in a run when the journal locks and when it quits. The entry exists
until then, the removal does not reach older copies of that file on disk, it does not run after a
crash or power cut, and other programs write the same file. There is no way to open a container
without the dialog.

#### O33. A run that does not quit normally leaves its folder

Each run keeps its working files in a `wrenmi-XXXXXX` folder in your temporary folder and removes it
when the application quits (closing the window, Cmd+Q, logging out or shutting down). After a crash,
a forced kill or a power cut the folder stays until the application runs again under the same
account. On a computer where it never runs again, only the system's own cleaning removes it: about
three days on macOS, at reboot or after about ten days on most Linux systems, possibly never on
Windows. The folder holds no journal content. Its name and dates show that the application ran and
when. On a borrowed computer, quit before you leave it.

#### O34. Security keys on Windows need administrator permission

Windows gives security keys only to programs running as administrator. The first time a key is used
in a run, Wrenmi Journal asks Windows to start its key helper, `Wrenmi Journal Security Key.exe`,
with administrator rights, through Windows' own prompt, once per run. On a computer where you are
not an administrator, the prompt asks for an administrator's password; without it, no key can be
used there. A journal that opens with its password alone is not affected. Measured: Windows keeps a
Prefetch file for the helper and the time of the last administrator prompt. ShimCache, Amcache and
SRUM name the helper too. No event log named the application.

#### O35. The Linux AppImage can run without Chromium's sandbox

The AppImage's launcher turns off Chromium's process sandbox when the system blocks unprivileged
user namespaces, which Ubuntu 24.04 and 26.04 do by default. The application still runs, with every
process unsandboxed, and the start screen says so. The fix is an AppArmor profile for the
application, which needs administrator rights and leaves a file on the computer that names it. The
[guide](guide.md) has the steps.

### The container file over time

#### O5. Two copies of the container taken at different times

Someone who has a copy from before and a copy from after a session, and the password to one journal,
knows which part of the file that journal uses. Changes elsewhere show that another journal was
written to. There is no protection against this in the format. Do not let anyone obtain two copies.

A session that only reads changes no byte of the file. Unlocking, opening entries, searching and
locking leave it identical, so the copies show the slots that were written and not the ones that
were only opened (measured on Linux and Windows; the file's date still moves, [O31](#o31-the-containers-modification-time-shows-when-a-journal-in-it-was-last-open)). Anything the journal stores
is a write: an entry, an attached file, a setting, a choice of view such as the size of the window.
The first time a journal that has no recovery words is unlocked, the application asks once whether
to make them. It stores the answer, whichever it is, so that session writes. The first time a newer
version of the application opens a journal, it can also write.

File system snapshots can show more. Unlocking and locking write the first page of the opened slot
back with the same bytes ([O31](#o31-the-containers-modification-time-shows-when-a-journal-in-it-was-last-open)). A file system that keeps old blocks can keep the block that was
replaced, so two snapshots compared block by block can show which slot was opened although no byte
differs. This was not measured.

The application shows a line on the start screen, and where a new container is about to be saved,
when it recognises a folder that keeps earlier versions of its files. It recognises some sync
folders and some snapshot arrangements, and many it does not; the [guide](guide.md), section 6.2,
lists them.

#### O14. A container that has grown is no longer explained by its size

A container's size is chosen when it is made, and the same size applies to every slot, so "I chose
this size" explains it for every journal. After the container is grown, its size reflects that some
journal needed more room. A journal that uses a small fraction of its space then suggests that
another journal used the rest. On the disk where it grew, the file's creation time also shows that
it grew, and when ([O37](#o37-the-file-system-can-record-when-the-container-file-was-created)). Make
the container large enough at the start, and give up a journal you actually write in.

The length of the file does not show a growth. Growing draws the new size the way creating does, and
every size offered for growing, up to 16 GB, is offered for a new container. Above 16 GB a container
can only have grown. Whether added images are made smaller starts from the size the container has now
and is stored only when you change it, so it does not record the size the container was made at. A
container grown past about 600 MB therefore keeps added images at their original size from then on,
unless you chose this setting yourself. The application says so before it grows the container.

#### O22. A container never gets smaller

Every slot has the same size, computed from the file's length. Shrinking the file would shrink every
journal's space, and the application can measure only the journal that is open. A container made or
grown to 4 GB stays 4 GB on every disk it is copied to.

#### O31. The container's modification time shows when a journal in it was last open

It does not show which journal. Every unlock and every lock writes the first page of the opened slot
back with the same bytes, so the date is the end of the last session whether or not anything was
written. Measured on Linux (ext4) and Windows (NTFS). On NTFS the change journal records the start
and the end of every session, the same way whether or not anything was written. On macOS (APFS) the
dates were measured with an earlier build and not with this version. Windows also keeps a record
outside the file of how much the application wrote (SRUM, section 3), which can show that a session
wrote. A crash or kill skips the write at lock, and the date stays at the last write of that
session. The file's dates are not forged: the inode change time cannot be set, file systems keep
their own records, and a forged date is itself a sign.

macOS also links the container to the application outside the file:

- `com.apple.provenance`, on every file a program writes, points to a row in a system database
  (readable by root) holding the application's path, bundle ID `dev.wrenmi.journal`, code hash and first
  launch time. The row stays after the application is deleted.
- `com.apple.macl`, on a file chosen in a system file dialog, identifies the application it was given
  to. System Integrity Protection keeps it on the file.
- The privacy database (`TCC.db`) records access you grant to folders such as Documents, by
  application name, after the application is deleted.

These show that Wrenmi Journal ran and wrote or opened the file. They do not show what a journal
contains or how many journals there are.

#### O37. The file system can record when the container file was created

ext4, btrfs, APFS and NTFS keep a creation time for every file; Wrenmi Journal never sets it.
Growing a container writes a new file and renames it over the old one, so on ext4 the creation time
becomes the time it last grew (measured). On NTFS the creation time Windows shows stays that of the
first file, unless the previous container was kept, but the disk holds a second creation time for
the file, which an examiner can read and which is the time it last grew; the change journal also
records the replacement (measured). btrfs and APFS were not measured. Someone with the disk the
container is on and one journal's password can compare that time with the dates inside the journal:
entries older than the file show that it grew, or was copied or restored there. It does not show how
many journals the file holds. Every journal made with a container records the same creation time, so
none shows that it was made after another.

Until a journal is first opened, the file's modification time is when its creation ended, and NTFS's
change journal records each step of the creation ([O31](#o31-the-containers-modification-time-shows-when-a-journal-in-it-was-last-open)). Creating a container therefore does the same
work for every slot, whatever the count: each slot gets a journal, under a random password nobody
keeps where none was given, and the steps that add recovery words and a security key run for every
slot, changing nothing where none was asked for (container-format.md, section 13.5). Measured on Linux
(ext4): one, two or three journals, with or without recovery words or a security key, made the same
file operations in the same order, and took as long from the file's creation to its last change,
within the variation between runs. The same was measured on Windows (NTFS), where the change journal
also kept the same records for each. Not measured on macOS.

#### O32. A copy keeps the recovery words that were valid when it was made

Replacing or removing recovery words changes the live file only. A backup or any other copy taken
earlier still opens with the old words. If a paper with recovery words is found, replace the words
and treat every copy made before as opened.

### Deleting and destroying

#### O12. A permanent delete is not a secure wipe, and it does not reach copies made earlier

Deleting an entry permanently removes its row from the journal's database, with its tags, earlier
versions, search-index terms and links to attached files, and removes a file that no other entry
uses. A notebook or a custom field that is deleted permanently is removed in the same way. The bytes
they occupied in the database are overwritten with zeros. When *Tidy up* makes the database shorter,
the part it no longer uses is overwritten with random bytes.

Someone who can open the journal can still see that something was deleted, but not what it was. Row
numbers skip the deleted rows, and a skipped number lies between two entries whose dates show
roughly when the deleted entry was first written. Counters in the database rise each time it is
tidied, each time its master key is replaced, and as the search index is written. An entry that
linked to a deleted entry keeps the link, which holds the deleted entry's identifier and none of
its text.

A permanent delete changes this file only. Backups, versions kept by a sync service, snapshots and
copies someone took earlier still hold what was deleted ([O5](#o5-two-copies-of-the-container-taken-at-different-times), [O6](#o6-records-the-operating-system-keeps)). Earlier versions of changed pages
stay in the journal's write-ahead log area until the journal is locked; if the application is killed
first, they stay until the end of the next session. The disk's own sectors can keep old bytes too.
All of it is encrypted with the journal's keys.

Two cases leave more. If the application is killed or the power fails while *Tidy up* is running,
the next unlock overwrites the pages left past the end of the shortened database, up to the length
the database had when it was last locked. Pages beyond that length, written earlier in the
interrupted session, stay until the database grows over them again.

An entry's row and its links to files are removed together, and the files themselves after them.
If the application is killed in between, a file that only that entry used stays in the journal,
used by no entry. Settings › Storage & Data › Files lists it under *Not used in any entry*, and it
can be deleted there.

#### O23. Destroying a journal affects this copy of the container only

Destroying a journal replaces its slot with a new, empty journal under new keys. Inside this file
nothing of the old journal can be read afterwards. Backups, other copies and copies someone took
earlier still hold it, and two copies show that the slot changed
([O5](#o5-two-copies-of-the-container-taken-at-different-times)). The old blocks on the disk can
also remain: copy-on- write file systems write new data to new blocks, snapshots and clones keep old
blocks, and solid- state drives remap blocks internally. On btrfs the application turns
copy-on-write off for the container when it creates or resizes it. APFS overwrites a file in place
except where a clone or a snapshot shares its blocks. Full-disk encryption is what makes old blocks
unreadable.

### Decoy journals

#### O7. Deniability is a technical property

Whether it helps you in a given country, court or situation is not something software can decide.
Nothing here says it will.

#### O13. Example content does not pass as real writing

Starter content is written by the application from text that is public in its source code. A careful
reader, or someone comparing it with the source, can tell. A journal you surrender should contain
your own writing.

#### O18. A journal you never write in looks unused

A surrendered journal shows what you put in it. If it holds a few entries from the day the container
was made, it looks like a journal made once and abandoned. Write in the journal you would surrender
from time to time.

#### O38. A journal shows which of its entries were written in the same run of the application

Each time it starts, the application draws a random 16-byte identifier. It stores that identifier
with every entry, notebook and custom field it writes, and with the list of pinned entries. Someone
with a journal's password reads it, and can tell which entries were last written in the same run,
whatever dates the entries carry. The identifier is inside the encryption and is different in every
run. It shows nothing of a journal whose password is not known.

Started with `--installed` or `--user-data-dir`, the application keeps a folder between runs, with
one identifier in it that every run uses. Every journal written that way carries the same identifier,
and it matches the one in that folder.

#### O39. An entry's record shows how it was edited

The text of an entry is stored as a record of the changes that made it. Each time you open an entry
and write in it, the words you add are stored under a random number drawn for that sitting. Changes
to custom fields, and saves from the Markdown view, can add numbers of their own. Someone with the
journal's password can read from this roughly how many sittings wrote the entry, which words were
added in which, and where something was deleted and about how much. The deleted text is not in the
record, and the record holds no times. Opening an entry and only reading it adds nothing.

This stays after you forget the entry's earlier versions. While those are kept they show more: the
earlier text itself, and when each version was kept. A transfer file carries the record too. It shows
nothing of a journal whose password is not known.

#### O26. Using the application shows you could have hidden a journal

Anyone who knows what the application does knows that its user could have more than one journal. No
property of the file answers why you use it.

### Passwords and keys

#### O8. Weak passwords

Argon2id makes each guess expensive. It does not protect a password that is in a leaked password
list or is easy to guess.

Opening a journal starts with one Argon2id calculation: 1 GiB of memory and 5 passes, the same for
every password. Its result is what opens the journal, so a program written to guess passwords has to do
the same calculation for every guess as the application does for one unlock. Someone with many or
faster computers makes more guesses in the same time, not cheaper ones. A password among the first
million guesses is found whatever the cost of each; several words chosen at random are not.

### Storage

#### O11. Opening one container from two computers at once

Only one program may have a container open at a time, enforced by an operating-system lock. Network
file systems (NFS, SMB) and folders synchronised by other software can let two computers each take
the lock, and the journal is then corrupted. Open a container on shared or synchronised storage from
one computer at a time.

#### O25. Storage that does not keep its promise to flush

The data needed to open a journal is kept twice and written one copy at a time, each flushed to disk
before the next, so a power cut during a write leaves one good copy. This depends on the drive
writing data when it reports it written. Some storage does not: drives without power-loss
protection, some USB adapters, SD cards and cheap flash, virtual disks set to ignore flushes. On
such storage a power cut can lose both copies. Eject removable drives before unplugging them and
keep backups elsewhere.

### What leaves the journal

#### O20. Attachments can keep their metadata

Photos can contain GPS location, the time taken, the camera model and its serial number. Audio can
contain the recording time, the device and a location. Inside the container this is encrypted like
everything else. When a file leaves the journal (an export, a download, a journal you surrender) the
metadata goes with it.

By default the application removes it when you add a file. It can do this for JPEG, PNG and WebP
pictures, MP3, M4A, WAV and FLAC audio, and Word, Excel, PowerPoint and OpenDocument files. The setting
can be changed, and a change applies to files added afterwards, not to files already in the journal.

Every other format is stored as it is, with its metadata, whatever the setting says. This includes
HEIC, the format iPhones take photos in unless told otherwise, and TIFF, AVIF, PDF, Ogg and WebM. The
application says so when you add a picture it could not clean. To keep the location out, convert the
photo to JPEG before you add it, so that the application can clean it.

#### O40. Copied text leaves the journal

Text you copy goes to the system clipboard, where any program running as you can read it. The
application clears it after 30 seconds, when the journal locks and when it quits, if the clipboard
still holds that copy. After a crash or a forced kill it is not cleared.

A copy that other software took in the meantime is out of its reach: the clipboard history in
Windows and in some Linux desktops, a clipboard manager, or a clipboard shared between devices. On
macOS the copy carries a marker that asks clipboard managers not to record it, which they can
ignore. There is no such marker on Linux or Windows. On Wayland, clearing was tested on GNOME only;
where the desktop has no X11 server it works only while the window is in front.

#### O24. An export is easy to find

The container is unrecognisable. An export is a file you made to find again:

- An encrypted export archive identifies itself in its first 16 bytes. It shows that the application
  is used and that a journal exists. It does not show the contents, which journal it came from or how
  many journals the container holds.
- A readable export (Markdown, documents) contains everything in plain text.
- A locked readable ZIP encrypts each file's contents but not the list of file names, so it shows how
  many entries there are, roughly their sizes, and file names that come from entry titles.
- One entry exported as a PDF, OpenDocument, Word or HTML file contains that entry in plain text.
  A PDF's metadata holds the entry's title.

#### O27. Downloading pictures or a web page contacts the websites involved

When you paste content from a web page, its pictures are often only addresses. If you agree to
download them, each website sees your IP address, the time and which picture. When you add a web
page by its address, that site and the sites serving its styles, pictures and fonts see the same.
These requests send no referrer, no cookies and a plain Chromium user agent that does not name the
application. They go through the system's proxy, and where the system is set to find one by itself,
the network is first asked for it (a lookup of the name `wpad`). On Windows and Linux that search is
made only when you ask for something; left alone, the application looks nothing up (measured).
On macOS, left alone for a minute with automatic proxy discovery off and then on, it asked the
network for no proxy and held no connection (measured on Apple silicon).
Downloading pasted pictures is set to *ask* by default; the setting *never* keeps them as addresses
and contacts nothing. Someone watching the network sees the connections, and a site can use a unique
picture address to track the request.

#### O36. Checking for updates contacts GitHub

*Check for updates* on the start screen makes one request to GitHub, only when you press it. GitHub
sees your IP address, the time and that the request is about this application. Someone watching the
network sees a connection to GitHub, not what was asked. The request sends no cookies and no
identifier, says nothing about your journals, and nothing is stored. *Open download page*, and
*Update Wrenmi Journal* over a journal that a newer version changed, open your browser, which
contacts GitHub and keeps the page in its history. The answer is not signed: someone who controls
the project's GitHub account could hide an update or announce a false one. Nothing is downloaded or
installed by the check. If that contact matters to you, do not press the button, and look for new
versions from another computer.

#### O28. A malicious PDF that escapes two sandboxes

PDFs are previewed only when you ask, in a separate process with no access to the journal, no
network and no scripts. A PDF that breaks the PDF viewer gets that process. A PDF that breaks the
viewer and then escapes Chromium's sandbox runs as you on the computer. That is the same risk as
opening the PDF in a browser. It is reduced only by running a release with a current Electron.

#### O29. A file you open in another program

To edit a file kept on an entry, you download it, edit it elsewhere and replace it. Once downloaded,
the file is unencrypted wherever you saved it, and the other program may keep recent-file lists,
lock files, autosaves and thumbnails.

## 3. What the computer records

The operating system writes these records. The application cannot prevent them, and they stay after
it quits. They were measured with the packaged application running from a USB stick, except where
noted. The container stays encrypted on any computer.

### Windows

Windows records the most of the three.

- Prefetch files for `Wrenmi Journal.exe` and, when a security key is used, for `Wrenmi Journal
  Security Key.exe`. Prefetch also lists files a program opens in about its first ten seconds, so it
  can name the journal's file and folder when it is opened soon after the start. No other record
  here named the journal.
- The Program Compatibility Assistant's record of the program's path on the stick, with the stick's
  volume ID.
- The time of the last administrator prompt.
- The program's path in a DirectX cache file in `AppData\Local\D3DSCache`, in the registry's list of
  program names (`MuiCache`), and, where Windows audits account management, in the Security event
  log with the time (event 4798).
- ShimCache and Amcache name the application and the key helper. ShimCache and the Compatibility
  Assistant's launch list give the path. Measured from the internal disk, not from a stick.
- SRUM keeps, for each period of about an hour or less, how many bytes the application read and
  wrote, how long it was used and how many seconds of typing there were. It does not name a journal
  or a file. It can show that much was written on a day for which a surrendered journal has no
  entry. Measured from the internal disk, not from a stick.
- SmartScreen checks the first start of a downloaded copy. According to Microsoft it sends Microsoft
  the download address and a hash of the program, so Microsoft can learn that it was run.
- UserAssist is known to exist and was not measured.

Nothing in the user's temporary folder, recent files, Jump Lists or file-dialog history named the
application.

### macOS

- The system policy database's record of the application, app-usage records and the unified log.
- The quarantine attribute on a downloaded copy.
- A preferences file, `~/Library/Preferences/dev.wrenmi.journal.plist`, and the GPU shader cache.
- Launch Services' record of each place the application was opened from.
- On the stick: a Spotlight index, the file-event log macOS creates on every volume it mounts, and,
  on exFAT, a `._` file holding the container's attributes.

The container's own tags are described in [O31](#o31-the-containers-modification-time-shows-when-a-journal-in-it-was-last-open).

### Linux

Linux records the least of the three.

- The AppImage's mount point under `/tmp/.mount_*` while it runs.
- `journald` entries when it is started from a desktop file.
- Shell history when it is started from a terminal.
- The AppImage's path in `recently-used.xbel` when it is opened from the Files application.

If nobody may learn that the application was used on a computer, do not run it there. This applies
to your own computer too: full-disk encryption makes the records unreadable while it is off, and
does not remove them. Wrenmi Journal has not been tested on an operating system that runs from a USB
stick and forgets everything at shutdown.

## 4. Numbering

T3, T11, O15, O16, O17 and O30 are not used in this version.
