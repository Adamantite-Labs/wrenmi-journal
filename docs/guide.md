# Using Wrenmi Journal safely

Links in brackets lead to the full explanation in the [threat model](threat-model.md). Backups are
covered in [backup-and-recovery.md](backup-and-recovery.md).

## 1. Before you start

- There is no password reset. Nobody, including the developers, can open a journal whose password is
  lost. Recovery words (section 4.3) are the only way back in, and only if you make them before you
  need them.
- Everything is in one file, which the application calls your *Journal Vault* and this guide calls
  the container. It holds one to three journals. Copy that file and you have copied everything in
  it.
- Wrenmi Journal does not install anything. Every time it starts, it keeps its working files in a
  new folder in your temporary folder and deletes that folder when it quits. Your settings are
  stored inside each journal.
- Wrenmi Journal never looks for updates by itself. Press *Check for updates* on the start screen
  from time to time: new versions fix security problems. It contacts GitHub (see
  [what GitHub learns](threat-model.md#o36-checking-for-updates-contacts-github)).

## 2. Creating a container

### 2.1 Choose the size once, generously

| Size | Suggested for |
|---|---|
| Simple, about 100 MB | Mostly writing |
| Everyday, about 500 MB | Writing, photos and documents |
| Archive, about 4 GB | Many photos and files |

Every journal in the container gets the same share of space. The exact size is varied by up to 5% at
random so that it does not reveal which option you picked.

Choose a size you will not outgrow. You can make a container bigger later (Settings › Storage & Data
› Storage › Journal size), but:

- A container can never be made smaller again (see
  [why it never shrinks](threat-model.md#o22-a-container-never-gets-smaller)).
- A container that has grown is evidence that some journal needed the room. If you rely on hidden
  journals, a grown container weakens your explanation for its size (see
  [growing a container](threat-model.md#o14-a-container-that-has-grown-is-no-longer-explained-by-its-size)).

### 2.2 Decide how many journals now

The number of journals is set when you create the container. You cannot add a journal to an existing
container later.

Nothing in the file shows how many journals it holds. A container with one journal and a container
with three look the same.

### 2.3 Name the file anything

The container needs no file extension. A name that claims to be something else, such as
`holiday.mp4`, is a worse choice than a plain name: a file whose name and contents disagree attracts
attention.

## 3. Using more than one journal

If you might be forced to open your journal, you can keep a second journal in the same container and
give up its password instead. This only protects you if the journal you give up looks real.

1. Write in the journal you would give up, from time to time, about ordinary things. A journal with
   a few entries from the day it was made looks unused (see
   [unused journals](threat-model.md#o18-a-journal-you-never-write-in-looks-unused)). The starter
   content the application writes is not enough: it is generated from text that is public in the
   source code (see
   [example content](threat-model.md#o13-example-content-does-not-pass-as-real-writing)).
2. Open it regularly. The container's modification date shows when some journal in it was last open
   (see
   [the file's modification date](threat-model.md#o31-the-containers-modification-time-shows-when-a-journal-in-it-was-last-open)).
   If you open the journal you would give up often, that date has an ordinary explanation.
3. Never let anyone get two copies of the container from different times. Comparing them shows which
   journals were written to in between (see
   [comparing two copies](threat-model.md#o5-two-copies-of-the-container-taken-at-different-times)).
   Keep the container out of automatic snapshots and versioned backups (section 6.2), and do not
   leave old copies around.
4. Size the container generously at the start, so it never has to grow (see
   [growing a container](threat-model.md#o14-a-container-that-has-grown-is-no-longer-explained-by-its-size)).
5. Give each journal a different password. The application does not accept the same password for two
   journals in one container; the same password with a security key counts as different.

The limits:

- Using the application at all shows that you could have a hidden journal (see
  [what using the application shows](threat-model.md#o26-using-the-application-shows-you-could-have-hidden-a-journal)).
- Whether this helps in any real situation depends on the law and the people involved, not on the
  software (see [what deniability covers](threat-model.md#o7-deniability-is-a-technical-property)).
- Exports, downloaded files and readable copies do not have the container's protections (see
  [exports](threat-model.md#o24-an-export-is-easy-to-find),
  [files opened in other programs](threat-model.md#o29-a-file-you-open-in-another-program)).

## 4. Passwords, security keys and recovery words

### 4.1 Passwords

Use a long password that you do not use anywhere else, ideally five or more words picked at
random, with dice or a generator. A quotation or a sentence you made up is much easier to guess.
When you create a container the application says if a password looks easy to guess, and lets you use
it anyway: the choice is yours.

Unlocking takes a moment because of how the password is used. Your password is not compared with a
stored copy, because none is stored. It goes through a calculation, Argon2id, that is slow on
purpose and uses 1 GiB of memory, and the result is the key. You wait for it once per unlock.
Someone guessing passwords has to do it for every guess, with any program, because without the
result there is no key.

| Computer | Time for the calculation |
|---|---|
| Desktop, 6 cores (AMD Ryzen 5 2600X) | about 1.5 seconds |
| The same computer limited to two cores | about 2.3 seconds |

Opening the journal afterwards adds a little. The calculation takes as long for a wrong password as
for a right one. It needs 1 GiB of free memory, so use a computer with at least 4 GB.

This does not protect a password that appears in a leaked list or is easy to guess. Those are tried
first (see [weak passwords](threat-model.md#o8-weak-passwords)).

Changing a password (Settings › Security & Privacy › Password & locking) takes effect immediately.
Copies of the container made before the change still open with the old password.

### 4.2 Security keys

A FIDO2 security key adds a second factor: the journal then opens only with the password **and** the
key. Someone who learns your password, or forces you to say it, cannot open the journal without the
key (see [being forced to give up passwords](threat-model.md#1-what-it-protects-against)).

- You need a FIDO2 security key that supports the `hmac-secret` extension. It was tested with a key
  made by Token2; keys from other makers were not tested.
- Add keys in Settings › Security & Privacy › Keys & recovery, or when you create the container. A
  journal can have up to three keys. Add a second key and keep it somewhere else, or make recovery
  words.
- The password alone stops working as soon as the first key is added.
- Nothing is stored on the key. Its management tools list no entry for Wrenmi Journal (see
  [inspecting a security key](threat-model.md#1-what-it-protects-against)).
- By default the key's PIN is asked. On a key that allows it, you can choose to open with a touch
  alone.
- When you change the password, plug in each key when asked. A key that is not present during the
  change is removed from the journal.

A journal that needs a key can only be opened on a computer where the key works:

- Linux: current distributions give the logged-in user access to security keys automatically. Older
  ones need a udev rule installed by an administrator.
- macOS: works without extra setup.
- Windows: Windows only lets programs running as administrator use security keys. The first time a
  key is used in a run, Windows asks for administrator permission. On a computer where you are not
  an administrator, you need an administrator's password, or the key cannot be used there (see
  [security keys on Windows](threat-model.md#o34-security-keys-on-windows-need-administrator-permission)).

If you need to open the journal on computers you do not control, use a password and recovery words
without a key, or accept that the key will not work everywhere.

### 4.3 Recovery words

Recovery words are 24 words that open a journal without its password or key. Make them in Settings ›
Security & Privacy › Keys & recovery or when you create the container.

- Write them on paper and keep the paper somewhere safe, away from the computer and from your
  security keys. Anyone who has the words can open the journal.
- The words defeat the security key's protection against being forced to reveal your password. If
  someone can make you hand over the paper, a key no longer protects that journal (see
  [being forced to give up passwords](threat-model.md#1-what-it-protects-against)).
- Replacing or removing the words changes the live container only. Backups and copies made earlier
  still open with the old words (see
  [old copies and recovery words](threat-model.md#o32-a-copy-keeps-the-recovery-words-that-were-valid-when-it-was-made)).
  If the paper is found, replace the words and treat every older copy as exposed.

## 5. Carrying a journal on a USB stick

You can put the application and the container on a USB stick and run it on another computer. The
journal stays encrypted. The computer still records that the application ran.

- Use a fast USB 3 stick. Measured on Windows: the first start after plugging in took about 80
  seconds from a stick that reads at 14 MB/s, and about 10 seconds from a current USB 3 stick.
  Starting again while it stays plugged in took under 3 seconds. Windows reads about 290 MB of the
  application and scans it before the first start.
- Quit the application before you unplug the stick or leave the computer. Quitting removes its
  working folder; a crash or forced kill leaves it until the application runs there again (see
  [after a crash](threat-model.md#o33-a-run-that-does-not-quit-normally-leaves-its-folder)).
- Eject the stick before unplugging it. Cheap flash storage can lose data that was not finished
  writing (see
  [unreliable storage](threat-model.md#o25-storage-that-does-not-keep-its-promise-to-flush)).
- Use Settings › Advanced › Maintenance › This computer before leaving a computer that is not yours.
  It shows and removes what Wrenmi Journal itself left, such as recent-file entries for the
  container.

What a stick does not hide:

- The computer records that the application ran: Prefetch and compatibility records on Windows,
  several databases and caches on macOS, and fewer records on Linux. The full list is in
  [threat-model.md](threat-model.md), section 3. The application cannot remove them because it does
  not write them.
- On macOS, the stick also receives a Spotlight index, a file-event log and, on exFAT, a `._` file
  holding the container's attributes.
- Flash memory keeps old data in blocks it has remapped. A laboratory can read them.
- Memory from the session can reach the computer's swap or hibernation file (see
  [what the system keeps](threat-model.md#o6-records-the-operating-system-keeps)).

If nobody may learn that the application was used on a computer, do not run it there. Your own
computer keeps the same records; full-disk encryption makes them unreadable while it is off (section
6.1). Wrenmi Journal has not been tested on an operating system that runs from a USB stick and
forgets everything at shutdown.

### 5.1 A container inside VeraCrypt

You can keep the container inside a VeraCrypt volume. While the volume is closed, its contents are
random data, so the container's size and dates cannot be examined. VeraCrypt's own limits apply: two
copies of a VeraCrypt volume taken at different times reveal changes in the same way as
[two copies of a container](threat-model.md#o5-two-copies-of-the-container-taken-at-different-times);
writing to an outer volume can destroy a hidden volume unless it is mounted with hidden volume
protection; and VeraCrypt being installed or mounted is visible on the computer.

## 6. The computer the container lives on

### 6.1 Use full-disk encryption

Turn on your operating system's disk encryption: BitLocker or Device Encryption on Windows, FileVault
on macOS, LUKS on Linux.

The container is encrypted on its own, but the disk can hold things outside it: old copies of the
container's blocks after a journal is deleted or destroyed (see
[what deleting leaves behind](threat-model.md#o12-a-permanent-delete-is-not-a-secure-wipe-and-it-does-not-reach-copies-made-earlier),
[destroying a journal](threat-model.md#o23-destroying-a-journal-affects-this-copy-of-the-container-only)),
swap and hibernation files with memory from a session (see
[what the system keeps](threat-model.md#o6-records-the-operating-system-keeps)), and files you
downloaded or exported (see [exports](threat-model.md#o24-an-export-is-easy-to-find),
[files opened in other programs](threat-model.md#o29-a-file-you-open-in-another-program)). Full-disk
encryption makes all of these unreadable while the computer is off.

### 6.2 Keep the container out of snapshots

File system snapshots keep old versions of files without anyone copying them: Snapper and Timeshift
on Linux, Time Machine and APFS local snapshots on macOS, shadow copies and File History on Windows.
Folders that a sync service keeps on other computers do the same. An old version can be compared
with the current one (see
[comparing two copies](threat-model.md#o5-two-copies-of-the-container-taken-at-different-times)),
and it still opens with passwords and recovery words that were valid then (see
[old copies and recovery words](threat-model.md#o32-a-copy-keeps-the-recovery-words-that-were-valid-when-it-was-made)).

Keep the container in a folder that snapshots and versioned backups do not cover, and make backups
yourself as described in [backup-and-recovery.md](backup-and-recovery.md).

Wrenmi Journal shows one line under the file's name, on the start screen and where you choose the
place for a new container, when it recognises such a folder. The line is information: nothing is
blocked, and a backup is a good thing to have. It is decided from the folder alone, before any
password is typed, so it is the same for every journal in the file. The check reads folder names
and one settings file of Dropbox. It writes nothing and sends nothing.

| System | Recognised |
|---|---|
| Linux | A Dropbox folder, a Nextcloud or ownCloud folder, a Syncthing folder, a folder Snapper takes snapshots of, a ZFS dataset that has snapshots |
| Windows | A OneDrive folder, a Dropbox folder, a Nextcloud or ownCloud folder, a Syncthing folder |
| macOS | iCloud Drive, a folder under `~/Library/CloudStorage` (Dropbox, Google Drive, OneDrive, Box, Proton Drive, Nextcloud and others), a Dropbox folder in its older place |

No line does not mean no copies. Time Machine, APFS local snapshots, File History, shadow copies,
Timeshift, backup programs and network drives are not recognised. The Linux checks were run on
Linux, including against an installed Dropbox. The Windows and macOS checks follow the folder
layouts those services document and were not tested on those systems.

On btrfs, Wrenmi Journal turns copy-on-write off for the container when it creates or resizes it, so
an overwrite replaces the old data in place. Snapshots still keep their own copies.

### 6.3 Do not open one container from two computers

Do not open a container stored on a network drive or in a synced folder (Dropbox, OneDrive, iCloud
Drive, Syncthing) from two computers at the same time. The lock that stops two programs from writing
to it does not work across computers, and the journal can be corrupted (see
[opening one container twice](threat-model.md#o11-opening-one-container-from-two-computers-at-once)).

## 7. Notes for each operating system

### Linux

- On X11 and Wayland, the window cannot be hidden from screenshots, screen recording or remote
  desktop. Treat an open journal as visible to anything running on the desktop (see
  [screen capture on Linux](threat-model.md#o19-screen-capture-on-linux)).
- On GNOME, the file dialog records the container's path in the recent-files list under the name of
  a system service. Wrenmi Journal removes those entries when a journal locks and when it quits (see
  [the Linux file dialog](threat-model.md#o21-the-linux-file-dialog-records-the-container)).
- On Ubuntu 24.04, Ubuntu 26.04 and other systems that block unprivileged user namespaces, the
  AppImage runs without Chromium's sandbox, and the start screen says so (see
  [running without the sandbox](threat-model.md#o35-the-linux-appimage-can-run-without-chromiums-sandbox)).
  On Ubuntu, an administrator can allow the sandbox with an AppArmor profile. Save this as
  `/etc/apparmor.d/wrenmi-journal`, with the full path of your AppImage in the quotes:

  ```
  abi <abi/4.0>,
  include <tunables/global>

  profile wrenmi-journal "/home/you/Wrenmi-Journal-x86_64.AppImage" flags=(unconfined) {
    userns,
  }
  ```

  Then run `sudo apparmor_parser -r /etc/apparmor.d/wrenmi-journal` and start the application again.
  The profile stays on the computer and names the application and where it is kept. Do not add it on
  a computer that should hold no record of either.
- Copied text is cleared from the clipboard after 30 seconds. On Wayland this was tested on GNOME
  only (see [copied text](threat-model.md#o40-copied-text-leaves-the-journal)).

### macOS

- Needs macOS 13 or newer.
- The window is hidden from screenshots and the built-in screen recording.
- macOS tags every file a program writes with an identifier that leads to the application, and keeps
  records of the application after it is deleted (see
  [the file's modification date](threat-model.md#o31-the-containers-modification-time-shows-when-a-journal-in-it-was-last-open)).
- The application's file dialogs open beside the application or in your home folder, so macOS does
  not ask for access to Documents. Choosing Documents, Desktop or Downloads yourself creates that
  record.

### Windows

- The window is hidden from Print Screen, the Snipping Tool and screen capture. Video recording was
  not tested.
- If clipboard history (Windows key + V) is on, it can keep text you copy from a journal after the
  application has cleared the clipboard. You can turn it off in Windows' settings (see
  [copied text](threat-model.md#o40-copied-text-leaves-the-journal)).
- Security keys need administrator permission once per run (see
  [security keys on Windows](threat-model.md#o34-security-keys-on-windows-need-administrator-permission)).
- From a slow USB stick, the first start can take more than a minute (section 5).

## 8. Settings that protect you

| Setting | Where | What it does |
|---|---|---|
| Auto-lock | Settings › Security & Privacy › Password & locking | Locks the journal after a period of inactivity, or after a time in another application. It also locks at once when the screen locks or the computer goes to sleep, whatever you set here. On Linux this depends on the desktop announcing it |
| After locking | Settings › Security & Privacy › Password & locking | Whether the container's file name is remembered after locking, and for how long (in memory only, never saved), and whether the application closes if the journal stays locked |
| Screen hiding | Settings › Security & Privacy › Privacy | Covers the window when you switch to another application. Exclusion from screen capture is always on where the system supports it; this page says whether it does on your computer |
| Web pictures | Settings › Storage & Data › Pictures | Whether pictures in pasted web content are downloaded: ask, always or never (see [downloading web content](threat-model.md#o27-downloading-pictures-or-a-web-page-contacts-the-websites-involved)) |
| Image metadata | Settings › Storage & Data › Pictures | Whether location, camera and time details are removed from photos and audio when added (see [photo and audio metadata](threat-model.md#o20-attachments-can-keep-their-metadata)). They are removed unless you change this, except from formats the application cannot clean, such as the HEIC photos iPhones take |
| Unencrypted copies | Settings › Security & Privacy › Privacy | Whether you are asked before a file is saved outside the journal unencrypted |
| This computer | Settings › Advanced › Maintenance | Shows and removes what the application left on this computer |
