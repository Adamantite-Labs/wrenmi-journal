# Container format

Wrenmi Journal keeps everything in one file, the **container**. A container holds up to three
**journals**. Each journal has its own password and its own keys, and nothing in the file shows how
many journals it holds.

This document specifies the file completely. It is written so that someone with a container, its
password and standard cryptographic libraries can open it and read every entry and attachment without
Wrenmi Journal. Keep a copy of it beside your backups.

If you only want to know what the format protects and what it does not, read
[threat-model.md](threat-model.md). This document is the reference behind it.

This is container format 2. The format version is not stored anywhere in clear; it is the magic
`WJSLOT02` inside each journal's encrypted header (section 9).

## 1. Summary

- Every byte of a new container is random. A container in use contains only random bytes and
  ciphertext. There is no magic number, version field, parameter block or length field in clear.
- The file is a 64 KiB header followed by three equal **slot regions** and a short random tail. Their
  sizes are computed from the file length alone.
- A journal occupies one slot. Its master key is sealed in the slot's header, which opens with a key
  derived from the password by Argon2id, optionally combined with a FIDO2 security key, or from the
  24 recovery words.
- Inside a slot is an SQLite database encrypted page by page (SQLite3MultipleCiphers, `sqlcipher`
  scheme). Its write-ahead log and rollback journal are encrypted again with AES-256-XTS.
- Inside the database, entry text, names, tags and attachment keys are encrypted again as **record
  envelopes** (XChaCha20-Poly1305) under keys derived from the master key. The search index holds
  entry titles and bodies without this second layer (section 12.2).

### Notation

| Notation | Meaning |
|---|---|
| `‖` | Byte concatenation |
| `u16be(x)` | 2-byte big-endian unsigned integer |
| `u32le(x)`, `u64le(x)` | 4- or 8-byte little-endian unsigned integer |
| `alignDown(v, a)` | `v − (v mod a)` |
| `HKDF(ikm, info)` | HKDF-SHA-512 with an empty salt, 32-byte output unless stated |
| `"text"` | ASCII bytes, no terminator |
| KiB, MiB | 1024 and 1048576 bytes |

## 2. What a reader without a password can determine

- **Whether a file is a container: no.** Every file length produces a valid geometry (section 3).
  A container and a file of random bytes are indistinguishable.
- **How many journals a container holds, and which slots they use: no.** Creating a container makes
  a journal in every slot: one for each password given, and in each other slot one sealed under a
  random password that is not kept, so it never opens. Every slot goes through the same steps, so
  creating a container takes as long and writes as much whatever the count (section 13.5). Unused
  key positions and unused fields are filled with random bytes from a CSPRNG.
- **Whether a password was wrong or the file is not a container: no.** An implementation has one
  failure result for every unsuccessful unlock.
- **Which slot is free: no.** Creating a journal in a slot destroys whatever was in that slot.

What the file's size and modification time still reveal, and what the operating system records about
it, is listed in [threat-model.md](threat-model.md).

## 3. Geometry

All offsets come from these constants and the file length.

| Constant | Value |
|---|---|
| `SLOT_COUNT` | 3 |
| `FILE_HEADER_BYTES` | 65536 |
| `FILE_SALT_BYTES` | 32 |
| `SLOT_META_BYTES` | 4096 |
| `REGION_ALIGNMENT` | 4096 |
| `QUANTUM_BYTES` | 524288 (512 KiB) |
| `AUTH_WRAPS_PER_SLOT` | 8 |
| `KEY_RECORD_BLOCKS` | 4 per slot |

```
R        = alignDown(floor(max(0, file_size − 65536) / 3), 4096)
slot[i]  = [65536 + i·R, 65536 + (i+1)·R)        i = 0, 1, 2
tail     = [65536 + 3R, file_size)                 0 … 12287 bytes
```

`R` is the size of each slot region. It is defined for every length, including 0. A file too short
to hold a journal yields a geometry whose slots cannot open; it is not an error.

The tail is 0 to 12287 bytes of random data. Its length is chosen at creation from 48 random bits
reduced modulo 12288, so that container lengths have no fixed remainder modulo 3. A writer must keep
the tail below 12288 bytes: a longer tail changes `R` and the container no longer opens.

The application creates containers with `R` of at least 1 MiB (two quanta). Growth adds at least
one quantum to `R` (section 13.3).

### 3.1 File header

```
Offset               Size    Content
0                    32      file_salt
32                   4064    random
4096·(1 + i)         4096    second copy of slot i's metadata, i = 0…2 (section 10)
4096·(4 + 4i + b)    4096    slot i's security-key record block b, b = 0…3 (section 8)
```

The header ends at 65536. Every byte of it is either `file_salt`, random fill, or one of the encrypted
structures above.

### 3.2 Slot region

Offsets are relative to the start of the slot, `65536 + i·R`.

```
Offset        Size    Field
0             576     auth-wrap array: 8 × 72 bytes (section 7)
576           24      slot header nonce
600           3496    slot header, sealed (section 9)
4096          D       database
4096 + D      W       write-ahead log (WAL)
4096 + D + W  J       rollback journal
```

with `U = R − 4096`:

```
D = alignDown(floor(U × 70 / 100), 4096)
W = alignDown(floor(U × 22 / 100), 4096)
J = U − D − W
```

The first 4096 bytes are the slot's **metadata**. The three areas after it are presented to SQLite as
three files (section 11).

## 4. Cryptographic primitives

| Use | Primitive |
|---|---|
| Password to key | Argon2id, output 32 bytes, salt `file_salt` (section 5.1) |
| Key derivation | HKDF-SHA-512, empty salt, ASCII label as `info` |
| Auth-wraps, slot header, record envelopes, attachment chunks | XChaCha20-Poly1305, 24-byte nonce, 16-byte tag |
| Security-key records | XChaCha20 (no authentication, section 8) |
| Database pages | SQLite3MultipleCiphers `sqlcipher` scheme at its defaults: AES-256-CBC, HMAC-SHA-512, 4096-byte pages |
| WAL and rollback journal | AES-256-XTS (IEEE 1619), 4096-byte data units, whole 16-byte blocks (section 11.4) |
| Recovery words | BIP39, English word list, 24 words = 256 bits of entropy |

Every nonce and every random field is drawn from a CSPRNG. The format's indistinguishability depends
on that.

## 5. Keys

```
Argon2id(password, file_salt)                          → K_pw         32 bytes
FIDO2 hmac-secret(credential, salt = file_salt)        → K_tok        32 bytes, optional
BIP39 entropy of the 24 recovery words                 → K_recovery   32 bytes, optional

HKDF(factor ‖ factor ‖ …, "wrenmi/kek/v1")           → KEK
HKDF(KEK, "wrenmi/auth-wrap/v1" ‖ u16be(slot) ‖ u16be(wrap))
                                                       → wrap key
wrap key opens an auth-wrap                            → K_hdr        32 bytes
K_hdr opens the slot header                            → MK           32 bytes (master key)

HKDF(MK, "wrenmi/db/v1")                             → K_db         database key
HKDF(MK, "wrenmi/record/v1")                         → K_record     record envelopes
HKDF(MK, "wrenmi/blob/v1")                           → K_blob       attachment keys
HKDF(MK, "wrenmi/sync/v1")                           → K_sync       reserved for sync
HKDF(MK, "wrenmi/device/v1")                         → K_dev        reserved, derived by nothing
HKDF(MK, "wrenmi/region/v1", 64 bytes)               → K_region     = K_data ‖ K_tweak
```

A KEK is derived from the concatenation of the factors present, always in the order
password, security key, recovery words. The sets in use are:

| Set | Used by |
|---|---|
| `K_pw` | A journal opened by its password alone |
| `K_pw ‖ K_tok` | A journal with a security key: password and key together |
| `K_recovery` | The recovery words, alone, with no Argon2id |

An unlock with recovery words also tries `K_pw ‖ K_recovery`. No journal is sealed under that set.

When a security key is added to a journal, the wraps that open with the password alone are removed in
the same write. From then on the journal opens with the password and a key, or with the recovery
words.

`K_recovery` is the BIP39 entropy of the recovery words, not the BIP39 seed: the 24 words are normalised
(trimmed, lower case, single spaces), their checksum is checked against the English list, and the 32
entropy bytes are the key. No PBKDF2 is applied.

### 5.1 Argon2id parameters

| Memory (KiB) | Iterations | Parallelism | Salt | Output |
|---|---|---|---|---|
| 1048576 (1 GiB) | 5 | 4 | `file_salt` | 32 bytes |

These are the same for every password in every container. They are part of the format and are not
stored in the file. The password is its UTF-8 bytes.

A program needs 1 GiB of free memory for the derivation, whichever journal it opens. Different
parameters would be a different format.

## 6. Unlocking

```
1. Take the exclusive lock on the container (section 13.4).
   Read file_salt = bytes [0, 32). Compute R from the file length.

2. K_pw = Argon2id(password, file_salt), with the parameters in section 5.1.

3. If a security key is offered:
     decode all 12 security-key records (3 slots × 4 blocks) under K_pw;
     ask the key, without user presence, which candidate credential is its own;
     for that candidate only, get K_tok with user presence (and PIN if its record says so).

4. sets = [K_pw]
          + [K_pw ‖ K_tok]               if step 3 found a key (tried first)
          + [K_pw ‖ K_recovery],
            [K_recovery]                 if recovery words were given
   For each set F:
     KEK = HKDF(F, "wrenmi/kek/v1")
     for each metadata copy (primary in the slot, second copy in the file header):
       for slot i in 0…2:
         for wrap j in 0…7:
           try to open wrap j of slot i with HKDF(KEK, "wrenmi/auth-wrap/v1" ‖ u16be(i) ‖ u16be(j))
     keep the first match; replace it only with a later match from a larger factor set,
     and only if a slot header opens under the matched K_hdr

5. No match: one failure, "did not open".
   A match: open both copies of that slot's header with K_hdr and use the newer (section 10).
```

Every attempt does the same work. Argon2id runs once, every wrap in both copies of every slot is
tried for every factor set (48 trials per set), and the loops never stop early. A truncated file is
read as if the missing bytes were zero and tried at the same cost. An implementation that returns
early reveals which slot a journal is in, and a failed attempt's duration would separate a wrong
password from an empty slot.

No attempt counter is stored in the container or anywhere else.

## 7. Auth-wraps

Each slot starts with eight wraps of 72 bytes.

```
Offset  Size  Field
0       24    nonce
24      48    XChaCha20-Poly1305(wrap key, nonce, K_hdr): 32-byte K_hdr + 16-byte tag
```

There is no associated data. The slot and wrap indices are in the wrap key, so a wrap copied to
another position does not open.

A wrap that is not in use is 72 random bytes. A new journal's password takes wrap 0 and the other
seven are random. In use, a journal has one wrap for its password, or one for each security key
(at most three), and one for its recovery words if it has them.

## 8. Security-key records

A FIDO2 security key does not store the credential that Wrenmi Journal registers on it
(non-resident credential), so the container stores the credential ID. Each slot has four record
blocks of 4096 bytes in the file header. A record uses the first 152 bytes of its block; the rest of
the block, and every unused block, is random.

```
Offset  Size  Field
0       24    nonce
24      128   body XOR XChaCha20 keystream(K_mask, nonce)

K_mask = HKDF(K_pw, "wrenmi/cred-id/v1" ‖ u16be(slot) ‖ u16be(block))

body:
0       1     mode: bit 7 = the key's PIN is used; bits 0–6 = credential ID length, 1…111
1       16    rp_seed
17      111   credential ID, then random bytes to the end of the body
```

The relying-party ID registered on the key is `base32(rp_seed)`, lower case, without padding
(alphabet `a–z2–7`). It is random per record, so the registration on the key does not name the
application.

The record is not authenticated, on purpose. Under any password it decodes to some bytes. Only the
security key can say whether those bytes are its own credential, so a record is indistinguishable
from an unused block and the password check stays inside the wraps. When the decoded length is out
of range, a reader uses 111.

`K_tok` is the FIDO2 `hmac-secret` output for that credential and relying-party ID, with `file_salt`
as the salt. A key gives a different secret with and without its PIN, so bit 7 records which one the
journal used.

A record is written to a free block and flushed before the wrap that needs it is sealed, and a wrap
is removed before its record. With four blocks, a journal has at most three security keys and one
block free for the next change.

## 9. Slot header

The header is at slot offset 576: a 24-byte nonce, then 3496 bytes of XChaCha20-Poly1305 ciphertext
and tag under `K_hdr`, with no associated data. The plaintext is 3480 bytes.

```
Offset  Size   Field
0       8      magic "WJSLOT02"
8       2      slot version, u16le: 2 (section 11.4)
10      32     MK
42      16     db_key_salt: the database salt, random per journal
58      8      db_size, u64le: 0 means no database yet; any other value means one exists
66      8      wal_size, u64le: informational only
74      4      flags, u32le
78      8      created_at, Unix milliseconds, u64le: when the container was created
86      1024   way-in table: 8 entries of 128 bytes, one per wrap
1110    4      key_epoch, u32le
1114    32     pending_master_key (section 13.2); random when unused
1146    8      generation, u64le (section 10)
1154    2326   zero
```

`576 + 24 + 3496 = 4096`: the sealed header ends exactly at the end of the metadata block.

`created_at` is the same in every journal created with the container. It is taken once, before the
file is written, and each journal's first entries, and a security key added as it is created, are
dated from it too. A journal stamped when it was itself made would show, against the file system's
creation time, that another journal was made before it. Destroying a journal replaces it with a new
one, whose `created_at` is the time it was destroyed.

**Flags**

| Bit | Meaning |
|---|---|
| 0, 1 | Not used. A writer must leave them 0 and a reader ignores them. A journal does not record whether it is a decoy. |
| 2 | Sync enabled (reserved; sync is not in this version) |
| 3 | Master-key rotation pending (section 13.2) |

In the way-in table, entry *j* describes wrap *j*:

| Entry starts with | Meaning |
|---|---|
| `"WJKEY002"` | Wrap *j* opens with the password and a security key. Byte 8: its record block (0–3). Bytes 9–16: when it was added, Unix ms, u64 big-endian. Byte 17, bit 0: opens with a touch alone, no PIN. The rest is random. |
| `"WJKEY001"` | As `WJKEY002` without byte 17 |
| `"WJRCV001"` | Wrap *j* opens with the recovery words. The rest is random. |
| anything else | Random: the password wrap, or an unused wrap |

The table is inside the encrypted header, so only someone who has opened the journal can see that it
has security keys or recovery words.

`db_key_salt` must be random for each journal. It is also written in clear as the first 16 bytes of
the database (section 11.1). It looks random only because it is random; two journals with the same
salt would show the same 16 bytes at the same offset in two slots and reveal that both are in use.

## 10. Two copies of the metadata

Each slot's 4096-byte metadata block (wraps, nonce, sealed header) has a second copy at
`4096·(1 + i)` in the file header, with the same layout.

- **The copies share no bytes.** Every wrap and the header are sealed separately for each copy, with
  fresh nonces. Identical blocks would let anyone count the slots in use.
- **Writes go one copy at a time,** each written and flushed before the next. The copy that would
  still open the journal on its own is written last. Each write sets `generation` one higher than the
  highest of the two copies before it.
- **Unlock** tries the wraps of both copies, opens both headers, and uses the valid one with the
  higher `generation`.
- **Repair.** After an unlock, a copy that is torn, older, or missing a wrap that opens the other copy
  is rewritten by the same rule. An interrupted password change therefore leaves a journal that opens
  with whichever password succeeds first afterwards.

## 11. The database

### 11.1 Encryption at rest

The database area holds an SQLite database encrypted with SQLite3MultipleCiphers' `sqlcipher`
scheme at its defaults (`legacy = 0`), using `K_db` as a raw key and `db_key_salt` as the salt. Pages
are 4096 bytes.

Per page, numbered from 1:

- The last 80 bytes are the page's IV (16 bytes) and HMAC (64 bytes).
- `K_hmac = PBKDF2-HMAC-SHA512(K_db, salt with every byte XOR 0x3a, 2 iterations, 32 bytes)`.
- `HMAC = HMAC-SHA512(K_hmac, encrypted bytes ‖ IV ‖ u32le(page number))`.
- Bytes 0–4015 are AES-256-CBC with key `K_db` and the page's IV.

Page 1 differs, and this is why the SQLCipher library itself does not open these databases:

- Bytes 0–15 are `db_key_salt` in clear. In plain SQLite they are `"SQLite format 3\0"`.
- Bytes 16–23 are not encrypted by the codec. In every database Wrenmi Journal writes they are
  `10 00 02 02 50 40 20 20`. On disk they are masked (section 11.5).
- Encryption covers bytes 24–4015: 3992 bytes, which end on half a block, completed with CBC
  ciphertext stealing (CS3: the last full ciphertext block and the 8-byte tail are swapped).
- Inside the encryption, bytes 24–27 (SQLite's change counter) and 92–95 (its version-valid-for
  number) are always 1, big-endian. SQLite adds 1 to both in every session that writes, so they would
  count the journal's write sessions. Wrenmi Journal builds SQLite with that increment replaced by the
  constant (`scripts/fetch-native-deps.sh`).

SQLCipher 4 encrypts page 1 from byte 16, which is the only difference.

Opening a copied database with SQLite3MultipleCiphers. Copy the pages out of the slot (the page
count is bytes 28–31 of decrypted page 1, big-endian), restore bytes 16–23 to the constants above,
and open it with:

```sql
PRAGMA cipher = 'sqlcipher';
PRAGMA key = "x'<K_db as 64 hex characters>'";
PRAGMA page_size = 4096;
```

### 11.2 Mounting in place

Wrenmi Journal mounts the three areas through its own SQLite VFS, with the ciphering shim above it:
`SQLite → SQLite3MultipleCiphers → container VFS → file`. The statements, in this order:

```sql
PRAGMA cipher = 'sqlcipher';
PRAGMA cipher_salt = '<db_key_salt as 32 hex characters>';
PRAGMA key = "x'<K_db as 64 hex characters>'";
PRAGMA page_size = 4096;
PRAGMA locking_mode = EXCLUSIVE;
PRAGMA journal_mode = WAL;
PRAGMA wal_autocheckpoint = <C>;
PRAGMA journal_size_limit = <W>;
```

- `cipher_salt` must come before `key`.
- `locking_mode = EXCLUSIVE` must come before `journal_mode = WAL`, and no page may be read before it.
  In exclusive mode SQLite keeps the WAL index in memory and never asks for a `-shm` file, which the
  container cannot provide.
- `C = max(1, min(floor(F / 2), F − 19))`, where `F = floor((W − 32) / 4120)` is the number of WAL
  frames the area holds. This leaves room for one 74 KiB transaction beyond the checkpoint threshold.
  SQLite's default of 1000 pages exceeds the WAL area of a small container.

### 11.3 File lengths

SQLite asks the VFS for the length of each of the three files. The answers:

| File | Length reported |
|---|---|
| Database, `db_size` = 0 | 0, so SQLite creates a new database |
| Database, after SQLite has read page 1 at this mount | the length SQLite set, then grows and shrinks with writes like a file |
| Database, before that, `db_size` ≠ 0 | the whole area `D` |
| WAL, `db_size` ≠ 0 | the whole area `W` |
| Rollback journal | the length stored for this mount, 0 at mount |

The lengths are never read from the header. After a crash, SQLite recovers the WAL by reading frames
until a checksum fails, and reads the database size from page 1. A header written at the last clean
close would describe a shorter WAL and drop every transaction committed since.

Deleting a file in the VFS overwrites the first 32 bytes of the database with random bytes, or the
whole used part of the WAL or rollback journal. Setting a length to zero is not enough: the WAL's
content would be recovered at the next mount.

The used part of the WAL is what this mount wrote, extended over any frames an earlier process left
when it was killed. Those frames follow one another from the start of the area. After the end of its
own writes, the VFS decrypts the first 8 bytes at each following frame position and continues while
they hold a page number from 1 to `D / 4096` and a database size of at most `D / 4096`. It then
overwrites everything up to the last such frame.

Shortening the database overwrites the bytes between its new length and its old length with random
bytes. At a mount, when the database is shorter than the `db_size` stored at the last clean close,
the bytes from its length up to `db_size` are overwritten in the same way: the process was stopped
after the database was rewritten shorter and before the old pages were overwritten.

One case writes nothing. When nothing was written to the WAL during this mount and its area does not
begin with the WAL magic, the area is left as it is. SQLite already reads such an area as an empty
log. A mount that only read therefore changes no byte of the file.

### 11.4 The WAL and rollback journal are encrypted

The codec encrypts page contents. It does not encrypt the 24-byte header SQLite writes before every
WAL frame or the rollback journal's header, which begins with the constant `d9 d5 05 f9 20 a1 63 d7`.
In clear, either would show which slots hold a journal. The VFS therefore encrypts both areas:

```
K_region = HKDF(MK, "wrenmi/region/v1", 64 bytes) = K_data ‖ K_tweak

for each 16-byte block P at offset o within the area:
    sector = floor(o / 4096)
    index  = floor((o mod 4096) / 16)
    T      = AES-256-Encrypt(K_tweak, u64le(sector) ‖ u8(kind) ‖ 7 zero bytes)
    T      = T multiplied by x, `index` times, in GF(2^128)
             (little-endian, carry out of the top bit XORs 0x87 into byte 0)
    C      = AES-256-Encrypt(K_data, P XOR T) XOR T
```

`kind` is 1 for the WAL and 2 for the rollback journal. The database area is not encrypted by this
layer.

This is AES-256-XTS as IEEE 1619 defines it. The key is `K_region`, a data unit is 4096 bytes, and
the unit numbered `sector` has the 16-byte tweak `u64le(sector) ‖ u8(kind) ‖ 7 zero bytes`. Every
length is a whole number of blocks, so ciphertext stealing is never used. A library's AES-256-XTS
with these parameters reads and writes the same bytes.

- **The offset is relative to the start of the area.** Growth moves areas without re-encrypting
  them; an absolute offset would change every tweak.
- **Each 4096-byte sector restarts its tweak,** so a block can be rewritten without its neighbours.
- **Writes smaller than a block are read, decrypted, patched and re-encrypted.** A WAL frame is 4120
  bytes, so frame boundaries fall inside blocks. The cipher is deterministic, so unchanged bytes
  encrypt to what is already on disk and a torn write damages nothing else.

After a crash the WAL can hold transactions committed since the last checkpoint. A reader decrypts
the area and applies it as SQLite does (the WAL format at sqlite.org/fileformat2.html): every frame
whose salt equals the header's and whose cumulative checksum is right, up to the last frame that
ends a commit, is written over its page of the copied database, in order, and the database then has
the page count that frame records. Each frame holds a page encrypted as in section 11.1. After a
clean close the area holds no frames.

Wrenmi Journal 1.0 writes slot version 2. A slot with slot version 1 has these areas in clear. It is
mounted with this layer off, and after a clean close with both areas empty they are filled with
random bytes and the header is resealed with version 2.

### 11.5 Page 1 mask

Bytes 16–23 of page 1 are the same in every database, so the VFS masks them on disk:

```
mask           = first 8 bytes of the section 11.4 cipher applied to 16 zero bytes,
                 with kind = 3, sector 0, index 0
disk[16 … 24)  = plain[16 … 24) XOR mask
```

The VFS returns the constants `10 00 02 02 50 40 20 20` for those bytes on every read of an existing
database. A reader copying the database out writes the constants there and does not need the mask.

## 12. Inside the database

The schema version is `PRAGMA user_version`. Tables can be added by later versions; the tables below
are the ones needed to read a journal's content.

### 12.1 Record envelopes

Titles, bodies, notebook names, tags, attachment keys and the other columns in the table below are
stored as record envelopes:

```
Offset  Size  Field
0       4     magic "WJR1"
4       1     algorithm: 1 = XChaCha20-Poly1305
5       4     key_epoch, u32le
9       24    nonce
33      …     ciphertext and 16-byte tag

aad = "WJR1" ‖ u8(1) ‖ u32le(key_epoch) ‖ vault_id ‖ doc_id
```

`vault_id` is 16 bytes: `SELECT value FROM meta WHERE key = 'vault_id'`. `doc_id` is the 16-byte
identifier of the row the envelope belongs to.

The plaintext is padded: `u32le(length) ‖ content ‖ zero bytes`, to the smallest of 256, 1024, 4096,
16384, 65536, 262144 or 1048576 bytes that holds it. A reader rejects non-zero padding.

| What | Column | Key | `doc_id` |
|---|---|---|---|
| Entry title (UTF-8) | `entries.title_enc` | `K_record` | the entry's `doc_id` |
| Entry body | `entries.body_state_enc` | `K_record` | the entry's `doc_id` |
| Tag (UTF-8) | `entry_tags.tag_enc` | `K_record` | the entry's `doc_id` |
| Notebook name (UTF-8) | `notebooks.title_enc` | `K_record` | the notebook's `doc_id` |
| Notebook's place among its siblings (a number as text, or NULL) | `notebooks.position_enc` | `K_record` | the notebook's `doc_id` |
| Earlier version of an entry: title and body | `entry_versions.title_enc`, `entry_versions.body_state_enc` | `K_record` | the row's `doc_id`, which is the entry's |
| Custom field definition (JSON: name, type, options) | `fields.definition_enc` | `K_record` | the row's `field_id` |
| Pinned entries (JSON, `doc_id`s as 32 hex digits) | `pins.list_enc` | `K_record` | the row's `list_id` |
| Attachment key (32 bytes) | `blobs.wrapped_key` | `K_blob` | the `blob_id` |
| Attachment media type (UTF-8) | `blobs.media_type_enc` | `K_blob` | the `blob_id` |
| Attachment file name (UTF-8, or NULL) | `blobs.name_enc` | `K_blob` | the `blob_id` |
| What was written about an attachment (JSON: description, tags, the web address it was saved from; or NULL) | `blobs.details_enc` | `K_blob` | the `blob_id` |
| How an attachment was stored, and whether it still carries embedded metadata (UTF-8, or NULL) | `blobs.stored_as_enc`, `blobs.metadata_enc` | `K_blob` | the `blob_id` |

An entry body is a Yjs document update in update format 1. Applied to an empty Yjs document it gives:

| Root | Type | Holds |
|---|---|---|
| `body` | XML fragment | The text. Read in document order, taking each text node and ending a line after each `paragraph`, `heading`, `blockquote`, `codeBlock`, `listItem`, `bulletList`, `orderedList` and `horizontalRule` element, it is the entry as plain text. An element with a `blobId` attribute is an attachment: its `blob_id` as 32 hex digits. |
| `entry` | map | `icon`, `thumbnail`, `mainAudio`: how the entry is shown. |
| `fields` | map | The entry's custom field values, keyed by `field_id` as 32 hex digits. |

If the root `body` holds plain text in place of elements, read it as a Yjs text.

`entries.notebook_id` names an entry's notebook. `notebooks.parent_id` nests notebooks and is NULL at
the top level. `created_at`, `updated_at` and `taken_at` are Unix milliseconds. A row whose
`deleted_at` is not NULL is in the bin.

### 12.2 Attachments

| Table | Columns |
|---|---|
| `blobs` | `blob_id` (16 bytes), `wrapped_key`, `media_type_enc`, `byte_length`, `chunk_count` |
| `blob_chunks` | `blob_id`, `idx`, `data` |
| `entry_blobs` | `doc_id`, `blob_id`: which entry a file belongs to |

The file is split into chunks of 61040 bytes (an empty file has one empty chunk). Each chunk is
encrypted under the attachment key `K_file` opened from `wrapped_key`:

```
data = nonce (24) ‖ ciphertext ‖ tag (16)
aad  = "WJB1" ‖ blob_id ‖ u32le(idx) ‖ u32le(chunk_count) ‖ u8(1 if idx = chunk_count − 1, else 0)
```

The plaintexts in `idx` order, 0 to `chunk_count − 1`, are the original file of `byte_length` bytes.

The full-text search index, `entries_fts`, is derived from the entries and holds nothing that cannot
be rebuilt. It holds every entry's title and body **in clear inside the database**: anyone with
`K_db` reads the text there without `K_record`. Search needs the text itself, so the index is
protected by the database encryption alone.

### 12.3 Schema floors

`meta` holds `read_floor` and `write_floor`, schema versions as decimal text. A program whose own
schema version is below `read_floor` must not open the journal. One below `write_floor` may read it
and must not write to it. Writers raise the floors and never lower them.

## 13. Changing a container

### 13.1 Password change

The new `K_pw` is derived from the new password and the same `file_salt`. For each security key, the
key is asked for its secret: its record is re-masked under the new `K_pw` and its
wrap sealed under `K_pw' ‖ K_tok`; a key that is not present is removed. Then every wrap the old
password opens alone, in both copies, is sealed again under the new KEK with the same `K_hdr`. The
recovery-words wrap, `MK`, the database and every record stay as they are.

### 13.2 Master-key rotation

1. Generate `MK'`. Seal it in the header as `pending_master_key` and set the rotation flag, before
   anything else changes.
2. Re-encrypt every record envelope and attachment key under keys derived from `MK'`, in one
   transaction.
3. Checkpoint the WAL, `VACUUM`, then `PRAGMA rekey` to `HKDF(MK', "wrenmi/db/v1")`.
4. Seal `MK'` as `MK`, increment `key_epoch`, fill `pending_master_key` with random bytes, clear the
   flag.

`PRAGMA rekey` is transactional, so after a crash between steps 3 and 4 the database is entirely
under one of the two keys. At the next unlock of a slot with the flag set, the WAL is read under the
region key of the header's `MK`, and:

| The database opens with | Action |
|---|---|
| `MK` | The re-key did not commit. Clear the flag; keep `MK` and `key_epoch`. |
| `pending_master_key` | Only step 4 was lost. Complete it. |
| neither | Damage. Leave the flag set. |

After a re-key, read the salt back with `PRAGMA cipher_salt` and store that value in `db_key_salt`.

### 13.3 Growth

All slots grow together, and growth needs no key: `R` comes from the file length, and the database
and WAL lengths come from their content. The new `R` is a multiple of 4096 and at least one quantum
larger than the old one, so that no area of a slot becomes smaller. The application chooses the new
`R` the way it chooses `R` for a new container of the same size, so a grown container has a length
that a new container of that size can have.

1. Build the grown container in a new file in the same directory, named
   `<container name>.<16 random hex characters>`.
2. Copy the file header. Copy each slot's metadata, database, WAL and rollback journal to their new
   offsets for the new `R`. Fill every new byte, and the tail, with random bytes. The tail keeps its
   length.
3. Flush the new file. If the person chose to keep the previous container, the original is copied
   to `<container name>.previous` first.
4. Rename the new file over the original, and flush the directory.

The original is never written to, so an interruption at any point leaves either the original or the
grown container at the container's path. A leftover temporary file is deleted at the next unlock.

A container never shrinks. Compaction rewrites a journal's database within its slot.

### 13.4 Locking

One process at a time opens a container. It holds an exclusive advisory lock on the whole file while
it has a journal open:

- **Linux and macOS:** `flock(LOCK_EX | LOCK_NB)`. `fcntl` record locks are released when the process
  closes any descriptor to the file, which the VFS does.
- **Windows:** `LockFileEx` on one byte at offset 2^62, beyond the end of the data, because Windows
  byte-range locks are mandatory and would block the process's own reads.

The lock covers the file, never a slot, so it does not reveal which journal is open. Advisory locks
are enforced by the local kernel only; two computers using one container over a network file system
can both take it.

### 13.5 Creating a container

The whole file is written with random bytes first; its first 32 bytes are `file_salt`. Each password
given is assigned a slot at random. Then every slot, in the order 0, 1, 2, is given a journal:

1. Take the slot's password, or 32 random bytes for a slot no password was assigned to.
2. Derive `K_pw` with Argon2id (section 5.1), once. The steps below use the same
   `K_pw`.
3. Write the slot's metadata, its two copies one at a time (section 10), with the password's wrap.
4. Create the journal's database (section 11), with the same starting entries in every journal.
5. Add recovery words if they were asked for. Otherwise write the two metadata copies again,
   unchanged.
6. Add a security key if one was asked for. Otherwise write random bytes over the slot's first free
   record block (section 8) and write the two metadata copies again, unchanged.
7. Wipe the password and `K_pw`.

Every slot takes the same reads, writes and flushes in the same order, whatever the count and
whatever was asked for. The file system records when the file was created and last changed, so a
creation that took one step per journal would show how many there are. A journal in a slot nobody
asked for is ciphertext under keys that nobody holds, as indistinguishable from random bytes as the
fill it replaced. Creating a journal in that slot later replaces it as it replaces anything else.

## 14. Checklist for an independent implementation

- [ ] The geometry is defined for every file length, including 0.
- [ ] An unlock performs one Argon2id evaluation and the same AEAD trials for a correct password, a wrong
      one, an empty container, a truncated file and a file that is not a container, and reports one
      failure for all of them.
- [ ] A new container is CSPRNG output only, with a random tail length.
- [ ] Each journal's `db_key_salt` is drawn independently.
- [ ] A new journal writes all eight wraps: one sealed, seven random.
- [ ] The two metadata copies never share bytes, are written one at a time, and the newer valid header
      is used.
- [ ] Flag bits 0 and 1 are written as 0.
- [ ] Database and WAL lengths are taken from their content, never from the header.
- [ ] Deleting the WAL or rollback journal overwrites everything it used.
- [ ] The WAL and rollback journal areas contain no SQLite magic and no runs of zero bytes, including
      while the WAL holds frames.
- [ ] The XTS tweak uses offsets within the area, so a grown container still opens.
- [ ] Page 1 bytes 16–23 are never on disk in clear.
- [ ] Page 1 bytes 24–27 and 92–95 are 1 in every database, whatever has been written.
- [ ] Every journal created with a container records the same `created_at`, and its first entries,
      and a security key added as it is created, are dated from it.
- [ ] Creating a container makes a journal in every slot, in slot order, each with one Argon2id
      derivation and the same reads and writes, whatever the count and whatever was asked for.
- [ ] No file is created beside the container while a journal is open. Growth's temporary file is the
      only one, and it is replaced by the rename or deleted at the next unlock.
- [ ] Writes never go past a slot's area.
- [ ] Growth never writes to the original file.
- [ ] A rotation interrupted between the re-key and the header write is resolved by which key opens
      the database.
- [ ] A program below a journal's `write_floor` does not write to it.

## 15. Constants and labels

| Name | Value |
|---|---|
| Slot header magic | `WJSLOT02` |
| Record envelope magic | `WJR1` |
| Attachment chunk magic | `WJB1` |
| Way-in markers | `WJKEY002`, `WJKEY001`, `WJRCV001` |
| HKDF labels | `wrenmi/kek/v1`, `wrenmi/auth-wrap/v1`, `wrenmi/cred-id/v1`, `wrenmi/db/v1`, `wrenmi/record/v1`, `wrenmi/blob/v1`, `wrenmi/sync/v1`, `wrenmi/device/v1`, `wrenmi/region/v1` |
| Page 1 bytes 16–23 | `10 00 02 02 50 40 20 20` |
| Page 1 bytes 24–27 and 92–95 | `00 00 00 01` |
| Attachment chunk size | 61040 bytes |
| Argon2id | 1048576 KiB, 5 iterations, 4 lanes, 32-byte output |
| Padding sizes | 256, 1024, 4096, 16384, 65536, 262144, 1048576 |
