# Backup and recovery

Your journals live in one file, the container. If that file is lost or damaged and you have no copy,
the journals are gone. If you forget a password and have no recovery words, that journal is gone.
Nobody can recover either for you.

## 1. Back up the container

A copy of the file holds every journal in it, encrypted, and opens with the passwords, keys and
recovery words that were valid when the copy was made.

### 1.1 Save a backup from the application

Settings › Storage & Data › Backup › *Save backup*:

1. Checks the open journal for damage. If it finds a problem, it tells you, and you should keep every
   backup you already have: one made before the damage may still be whole.
2. Copies the whole container to the place you choose and flushes it to disk.
3. Reads the copy back and compares it with the original byte for byte.

A copy that does not match, cannot be read back or is interrupted is deleted, so a failed backup never
looks like a good one. The copy is never opened as a container, so checking it does not change it.
Locking the journal stops the backup; the container is not changed either way.

Settings › Storage & Data › Backup also shows when you last saved a backup and can remind you after
a number of days (30 by default).

### 1.2 Copy the file yourself

You can also copy the container with any file manager or backup tool. Copy it while Wrenmi Journal is
closed, or while no journal in it is open, so the copy is not taken in the middle of a write.

### 1.3 Where to keep backups

Keep backups on a different device from the computer. What else to do depends on whether you rely on
hidden journals.

If you do not, keep several backups from different dates. An external drive, a USB stick or cloud
storage all work. The file is encrypted, so cloud storage sees random data and the file's size and
dates.

If you do, keep one backup and replace it each time, on a drive that the people you are concerned
about cannot reach. Someone who has two copies of the container from different times can see which
journals were written to in between (see
[comparing two copies](threat-model.md#o5-two-copies-of-the-container-taken-at-different-times)),
and a backup and the live container are two copies. Do not use cloud storage for it, because many
services keep earlier versions of a file. Save the new backup and wait until it has been checked
before you delete the old one.

A backup opens with the passwords and recovery words that were valid when it was made, even after
you change them (see
[old copies and recovery words](threat-model.md#o32-a-copy-keeps-the-recovery-words-that-were-valid-when-it-was-made)).

### 1.4 Restore from a backup

Open the backup file in Wrenmi Journal like any container, with the password that was valid when the
backup was made. To use it as your main container, copy it to where you keep your container.

## 2. Passwords, keys and recovery words

| You have lost | What still opens the journal |
|---|---|
| The password | The recovery words, if you made them |
| A security key | Another key added to the journal, or the recovery words |
| The password and every key | The recovery words |
| The recovery words | Nothing is lost; make new ones in Settings › Security & Privacy › Keys & recovery |
| All of them | Nothing. The journal cannot be opened by anyone. |

Make recovery words in Settings › Security & Privacy › Keys & recovery before you need them. Write
the 24 words on paper, check them, and keep the paper away from the computer and from your security
keys. Anyone with the words can open the journal without its password or key.

After you have used the recovery words to get in, the application offers new words. The old ones have
been typed on a computer, so replacing them is the safer choice.

## 3. Exports

An export is a copy of a journal's content in another form. It is not a replacement for a backup of
the container: it holds one journal, and most forms are unencrypted.

| Export | Where | Encrypted | Use |
|---|---|---|---|
| Transfer file | Settings › Storage & Data › Export › Encrypted copy | Yes, with the journal's password | Moving a journal or a notebook into another journal, on this or another computer |
| Readable copy | Settings › Storage & Data › Export › Readable copy | Markdown or JSON, as a ZIP with a password by default, or unencrypted | Reading your entries in other applications, leaving the application |
| One entry as a document | *Export as…* on the open entry | No | Sharing or printing one entry |

- A transfer file is encrypted with the journal's password, stretched with Argon2id as for the
  container. It identifies itself as a Wrenmi Journal file in its first 16 bytes, so it shows that
  the application is used and that a journal exists (see
  [exports](threat-model.md#o24-an-export-is-easy-to-find)).
- A readable copy is plain text and files. Whoever has it can read it. A ZIP with a password
  encrypts each file's contents but not the list of file names (see
  [exports](threat-model.md#o24-an-export-is-easy-to-find)).
- Exported photos keep their location and camera details unless they were removed when added (see
  [photo and audio metadata](threat-model.md#o20-attachments-can-keep-their-metadata)).

Delete readable copies when you no longer need them, and keep them off computers you do not control.
Deleting a file does not remove its data from the disk; full-disk encryption protects what is left
(see [guide.md](guide.md), section 6.1).

## 4. Opening a journal without Wrenmi Journal

If the application ever stops being available, your journals can still be read. The container format
is published in full in [container-format.md](container-format.md): with the container, a password
(or recovery words) and standard cryptographic libraries, a programmer can decrypt every entry and
attachment.

The same description is inside the application: Settings › Storage & Data › Backup › *Without Wrenmi
Journal*. You can save it as a plain text file. Keep that file with your backup, on the same drive
or printed with your papers, so it is available even if this repository is not.

## 5. Damage

- The data that opens each journal is stored twice. If one copy is damaged, for example by a power
  cut, the other still opens the journal, and the damaged copy is repaired the next time the journal
  is unlocked.
- Storage that loses written data (some USB sticks, SD cards and drives without power-loss
  protection) can damage both copies in a power cut (see
  [unreliable storage](threat-model.md#o25-storage-that-does-not-keep-its-promise-to-flush)). Eject
  removable drives before unplugging them.
- A container on a network drive or in a synced folder, opened on two computers at once, can be
  corrupted (see
  [opening one container twice](threat-model.md#o11-opening-one-container-from-two-computers-at-once)).
- If *Save backup* reports damage, keep every backup you have until you know which is whole, even if
  you normally keep one.