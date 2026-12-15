export const RECOVERY_FORMAT_VERSION = 2;

export const RECOVERY_CARD = `WRENMI JOURNAL: OPENING A CONTAINER WITHOUT THE APPLICATION
Container format version ${String(RECOVERY_FORMAT_VERSION)}.

CONVENTIONS
  Offsets and lengths are in bytes. a[x:y] is bytes x to y-1 of a.
  Integers are little-endian unless stated; u16be and u32le name the width and
  byte order explicitly. || is concatenation. Quoted strings are ASCII, with no
  terminator.

1. INPUTS
  1. The container file.
  2. One way into the journal in it:
     a. its password; or
     b. its password and its security key, with the key's PIN where 5.4 says; or
     c. its recovery words: 24 words.

2. OUTPUT
  The journal's SQLite database, and from it: entry titles and bodies and
  their earlier versions, tags, notebook names, custom fields, and every
  attached file (images and others) as its original bytes, with its name.

3. PRIMITIVES
  Argon2id (32-byte output)          password stretching
  HKDF-SHA-512, no salt              key derivation, 32-byte output unless stated
  XChaCha20-Poly1305 (24-byte nonce) wraps, headers, records
  XChaCha20 (24-byte nonce, no tag)  security-key records (5.4)
  FIDO2 hmac-secret                  security keys (5.4)
  BIP39, English word list           recovery words (5.5)
  SQLite3MultipleCiphers, "sqlcipher" scheme at its defaults
    (AES-256-CBC + HMAC-SHA-512, 4096-byte pages; see section 7)
  AES-256 in XEX mode                the write-ahead log (7.4)

4. GEOMETRY
  Computed from the file length; no key is required.
  R = floor(max(0, file_size - 65536) / 3), rounded down to a multiple of 4096
  slot i begins at 65536 + i * R,  for i in 0..2   (always 3 slots)
  Slot layout, offsets relative to the slot start:
    off   len
    0     576   8 auth-wrap entries, 72 bytes each (24 nonce + 48 sealed)
    576    24   slot header nonce
    600  3496   slot header, sealed
    4096   ..   the database (7.1), then the write-ahead log (7.4), then the
                rollback journal, which a reader does not need: D, W and J bytes
  where U = R - 4096, D = floor(U * 70 / 100) and W = floor(U * 22 / 100), each
  rounded down to a multiple of 4096, and J = U - D - W.
  Header copy: a second copy of each slot's first 4096 bytes, laid out the same way,
  is at 4096 * (1 + i).
  Key records: slot i's record block b, for b in 0..3, is the 4096 bytes at
  4096 * (4 + 4 * i + b); a record is its first 152 bytes.
  In section 5, "region" is either copy of these 4096 bytes and "entry" is one
  72-byte auth-wrap entry within it.

5. KEY DERIVATION
  5.1 Argon2id parameters. The salt is the file's first 32 bytes. The parameters
      are always these, and are not recorded in the file:
      1024 MiB, 5 iterations, 4 lanes

  5.2 Header key.
  K_pw  = Argon2id(password, file[0:32])
  KEK   = HKDF-SHA512(F, info="wrenmi/kek/v1"), where F is, by way in:
            password                 K_pw
            password and key         K_pw || K_tok    (5.4)
            recovery words           K_recovery       (5.5; no Argon2id)
  wrap  = HKDF-SHA512(KEK,  info="wrenmi/auth-wrap/v1" || u16be(slot) || u16be(wrap))
  K_hdr = XChaCha20Poly1305_open(wrap, nonce=entry[0:24], ct=entry[24:72], aad=none)
  Search: try every slot 0..2 and wrap 0..7,
  in both copies; either copy's wrap gives the same K_hdr. An entry that fails
  authentication is skipped.

  5.3 Slot header.
  header= XChaCha20Poly1305_open(K_hdr, nonce=region[576:600],
                                 ct=region[600:4096], aad=none)
  Open the header in both copies and use the one with the larger
  generation (header[1146:1154]). A copy that fails authentication is damaged
  and is ignored.

  5.4 Security key. For each slot i and record block b:
  K_mask = HKDF-SHA512(K_pw, info="wrenmi/cred-id/v1" || u16be(slot) || u16be(block))
  body   = record[24:152] XOR XChaCha20(K_mask, nonce=record[0:24])
  body[0]: bit 7 set means the key's PIN is used; bits 0..6 are n, the
           credential ID's length, 1..111 (any other n: not a record)
  rp id  = base32 of body[1:17], RFC 4648 alphabet, lower case, no padding
  credential ID = body[17:17+n]
  Ask the key for hmac-secret on that rp id and credential ID, salt file[0:32],
  with user verification (the key's PIN) when bit 7 is set and without it
  otherwise. The 32 bytes it returns are K_tok. The key refuses a credential
  that is not its own, and every block decodes to something, so ask about each.
  With libfido2: fido2-assert -G -h -p (and -v when bit 7 is set), given, one
  per line, any 32-byte client data hash, the rp id, the credential ID and the
  salt, all but the rp id in base64; K_tok is the last line it prints.

  5.5 Recovery words. 24 words of the BIP39 English word list.
  K_recovery = their BIP39 entropy, 32 bytes, its checksum checked. It is not
  the BIP39 seed: no PBKDF2 is applied.

6. SLOT HEADER (plaintext)
  off   len
  0     8   magic "WJSLOT02"; a match confirms the derivation in section 5
  8     2   version
  10   32   MK, the master key
  42   16   SQLCipher salt
  58    8   database logical size: 0 means no database; otherwise
            informational and not maintained, not a length
  1110  4   key epoch
  1146  8   generation: which copy is newer
  The fields not listed are not needed to read the database.

  K_db     = HKDF-SHA512(MK, info="wrenmi/db/v1")
  K_record = HKDF-SHA512(MK, info="wrenmi/record/v1")
  K_blob   = HKDF-SHA512(MK, info="wrenmi/blob/v1")

7. THE DATABASE
  7.1 Extraction. The database starts at (slot start + 4096). Decrypt its page 1
  first (7.3): bytes 28..31 of the decrypted page, big-endian, are the database's
  page count. Copy that many 4096-byte pages from (slot start + 4096) to its own
  file. Its first 16 bytes are the SQLCipher salt and equal header[42:58].
  Then apply the write-ahead log to that file (7.4).

  7.2 With SQLite3MultipleCiphers: write 10 00 02 02 50 40 20 20 at bytes 16..23
  of that file (7.3), open it, and run:
              PRAGMA cipher='sqlcipher';
              PRAGMA key="x'<K_db as 64 hex chars>'";
              PRAGMA page_size=4096;
  The SQLCipher library does not open this file; page 1 differs (7.3).

  7.3 Page decryption, into a plain SQLite file (pages numbered from 1):
    page      4096 bytes; the last 80 are IV (16) || HMAC (64)
    K_hmac  = PBKDF2-HMAC-SHA512(K_db, salt XOR 0x3a per byte, 2 rounds, 32)
    check   HMAC-SHA512(K_hmac, encrypted bytes || IV || u32le(page)), where
            the encrypted bytes are 0..4015, or 24..4015 on page 1
    decrypt AES-256-CBC, key K_db, the page's IV, bytes 0..4015
    page 1  bytes 0..15 are the salt; write "SQLite format 3\\0" there.
            bytes 16..23 are not encrypted but are masked on disk; write
            10 00 02 02 50 40 20 20 there (hex, the same in every database);
            encryption covers 24..4015,
            which ends on half a block: CBC with ciphertext stealing, CS3
            (the last full block and the 8-byte tail are swapped).
            Those 3992 bytes are 249 blocks of 16 and a tail of 8:
              blocks 1..248: AES-256-CBC with the page's IV, as on any page
              X = AES-256-Decrypt(K_db, block 249), one block, no chaining
              plaintext tail      = tail XOR X[0:8]
              plaintext block 249 = AES-256-Decrypt(K_db, tail || X[8:16])
                                    XOR ciphertext block 248
            A mistake in these steps shows only in bytes 3992..4015.

  7.4 Write-ahead log. Transactions committed since the last checkpoint are in
  the write-ahead log and not yet in the database pages. A clean close leaves
  none there; a crash or a power cut can leave some. The area is encrypted with
  AES-256 in XEX mode:
    K_region = HKDF-SHA512(MK, info="wrenmi/region/v1"), 64 bytes
    K_data = K_region[0:32], K_tweak = K_region[32:64]
    for the 16-byte block C at offset o from the start of the area:
      sector = floor(o / 4096), index = floor((o mod 4096) / 16)
      T = AES-256-Encrypt(K_tweak, u64le(sector) || u8(1) || 7 zero bytes)
      index times: T = T times x in GF(2^128), T read as a little-endian
        number: shift left by 1 bit; if bit 127 was set, T[0] = T[0] XOR 0x87
      plaintext = AES-256-Decrypt(K_data, C XOR T) XOR T
  A library's AES-256-XTS (IEEE 1619) does the same: its key is K_region, its
  data units are 4096 bytes, and the 16-byte tweak of the unit numbered sector
  is u64le(sector) || u8(1) || 7 zero bytes.
  The plaintext is an SQLite write-ahead log. Its integers are big-endian:
    header  32 bytes: 0..3 magic, 0x377f0682 or 0x377f0683; 8..11 page size;
            16..23 salt; 24..31 checksum of bytes 0..23
    frames  from byte 32, 4120 bytes each: a 24-byte frame header, then one
            page encrypted as in 7.3. In the frame header:
            0..3 page number; 4..7 the database's page count after this
            frame's commit, or 0 in a frame that does not end a commit;
            8..15 salt; 16..23 checksum
  Another magic, or a header checksum that does not match, means the log is
  empty. Read frames in order and stop at the first whose salt differs from the
  header's or whose checksum does not match. Of the frames read, keep those up
  to the last with a non-zero page count. Write each kept frame's page over that
  page of the database file, in order, then cut or extend the file to the page
  count in the last kept frame.
  Checksum: a pair of u32 (s0, s1), added modulo 2^32. The header's starts at
  (0, 0); the first frame's at the header's checksum, each later frame's at the
  previous frame's. A frame's runs over its header's bytes 0..7 and then its
  page. The bytes are read as u32 words, big-endian when the magic ends in 83
  and little-endian when it ends in 82, two words x0, x1 at a time:
      s0 = s0 + x0 + s1
      s1 = s1 + x1 + s0

8. SEALED RECORDS (second encryption layer, within the decrypted database)
  entries.title_enc and entries.body_state_enc are sealed records:
    0    4   magic "WJR1"
    4    1   algorithm, 1 = XChaCha20-Poly1305
    5    4   key epoch, u32 little-endian
    9   24   nonce
    33  ..   ciphertext + 16-byte tag
  aad = "WJR1" || algo || u32le(key_epoch) || vault_id || doc_id
  vault_id: SELECT value FROM meta WHERE key='vault_id'   (16 bytes)
  doc_id:   the entry's own doc_id column                 (16 bytes)
  Key: K_record. Plaintext padding: the first 4 bytes are a little-endian length;
  the content follows and is truncated to it.
  Titles are UTF-8. Bodies are a Yjs CRDT update, not plain text: apply the
  update (Yjs update format 1) to an empty Yjs document. In that document:
    XML fragment "body"  the text. Read it in document order: take each text
                         node, and end a line after each paragraph, heading,
                         blockquote, codeBlock, listItem, bulletList,
                         orderedList and horizontalRule element. An element
                         with a blobId attribute is an attached file: its
                         blob_id as 32 hex digits (section 10).
    map "entry"          icon, thumbnail, mainAudio: how the entry is shown
    map "fields"         custom field values, by field_id as 32 hex digits
  A body from an early build has plain text in place of elements: read the
  root "body" as a Yjs text.
  entries.created_at and updated_at are the entry's dates, in Unix
  milliseconds. A row whose deleted_at is not NULL is in the bin.

9. TAGS, NOTEBOOKS, VERSIONS, FIELDS AND PINS
  Sealed records as in section 8, with K_record:
  entry_tags.tag_enc     doc_id = the entry's doc_id               UTF-8
  notebooks.title_enc    doc_id = the notebook's own doc_id        UTF-8
  notebooks.position_enc the same doc_id; a number as text: the notebook's
                         place among those beside it. May be NULL.
  entry_versions.title_enc and entry_versions.body_state_enc
                         doc_id = the row's doc_id, which is the entry's;
                         read as in section 8: that entry as it was at
                         taken_at (Unix milliseconds)
  fields.definition_enc  doc_id = the row's field_id               JSON:
                         a custom field's name, type and options
  pins.list_enc          doc_id = the row's list_id                JSON:
                         the pinned entries, by doc_id as 32 hex digits
  entries.notebook_id is the notebook an entry is in; notebooks.parent_id
  nests notebooks (NULL at the top).

10. ATTACHMENTS
  blobs         blob_id (16 bytes), wrapped_key, media_type_enc,
                byte_length, chunk_count
  blob_chunks   blob_id, idx, data
  entry_blobs   doc_id, blob_id: which entry each file belongs to
  K_file     = open blobs.wrapped_key as a sealed record, with K_blob
               in place of K_record and doc_id = blob_id     (32 bytes)
  media type = open blobs.media_type_enc the same way       (UTF-8)
  name       = open blobs.name_enc the same way             (UTF-8, or NULL)
  blobs.details_enc, opened the same way, is JSON: what was written about the
  file (description, tags) and the web address it was saved from.
  blobs.stored_as_enc and blobs.metadata_enc open the same way and say how
  the file was stored; a reader does not need them. Any of the three may be
  NULL.
  for idx = 0 .. chunk_count - 1, in order:
    data = nonce (24) || ciphertext || tag (16)
    aad  = "WJB1" || blob_id || u32le(idx) || u32le(chunk_count)
           || u8(1 if idx = chunk_count - 1, else 0)
    XChaCha20-Poly1305 open with K_file
  The plaintexts, joined in order, are the original file: byte_length bytes.

11. FORMAT VERSIONS
  The version number is the last two digits of the slot header magic
  ("WJSLOT02": version 2) and is not recorded outside the sealed header.
  Version 1 is identical except for 8 slots in place of 3 (sections 4 and 5).
  Later versions are described by their own edition of this document.
`;
