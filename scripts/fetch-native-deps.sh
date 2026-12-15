#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NATIVE="$ROOT/packages/container/native"

fetch() {
  local name="$1" version="$2" sha="$3" url="$4" dest="$5" extract="$6"

  if [[ -f "$dest/.version" ]] && [[ "$(cat "$dest/.version")" == "$version" ]]; then
    echo "$name $version already present"
    return 0
  fi

  local tmp
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064
  trap "rm -rf '$tmp'" RETURN

  echo "==> fetching $name $version"
  curl -sSLo "$tmp/archive" "$url"
  if command -v sha256sum >/dev/null; then
    echo "${sha}  $tmp/archive" | sha256sum -c -
  else
    echo "${sha}  $tmp/archive" | shasum -a 256 -c -
  fi

  rm -rf "$dest"
  mkdir -p "$dest"
  "$extract" "$tmp/archive" "$dest"
  echo "$version" > "$dest/.version"
  echo "==> $name $version in $dest"
}

extract_argon2() {
  local archive="$1" dest="$2" tmp
  tmp="$(dirname "$archive")"
  tar xzf "$archive" -C "$tmp"
  cp -r "$tmp/phc-winner-argon2-${ARGON2_VERSION}/include" "$dest/include"
  cp -r "$tmp/phc-winner-argon2-${ARGON2_VERSION}/src" "$dest/src"
  rm -f "$dest/src/run.c" "$dest/src/bench.c" "$dest/src/test.c" \
        "$dest/src/genkat.c" "$dest/src/genkat.h"
}

extract_sqlite() {
  local archive="$1" dest="$2"
  local files=('sqlite3mc_amalgamation.c' 'sqlite3mc_amalgamation.h' 'sqlite3.h' 'sqlite3ext.h')
  if command -v unzip >/dev/null; then
    unzip -joq "$archive" "${files[@]}" -d "$dest"
  elif [[ -n "${SYSTEMROOT:-}" ]] && [[ -x "$(cygpath -u "$SYSTEMROOT")/System32/tar.exe" ]]; then
    "$(cygpath -u "$SYSTEMROOT")/System32/tar.exe" -xf "$(cygpath -w "$archive")" -C "$(cygpath -w "$dest")" "${files[@]}"
  else
    echo "error: unzip not found" >&2
    return 1
  fi
  patch_sqlite "$dest/sqlite3mc_amalgamation.c"
}

# SQLite counts write sessions in page 1 (bytes 24 and 92); a journal must not show how often it was written.
patch_sqlite() {
  WJ_SQLITE_FILE="$1" node <<'NODE'
const { readFileSync, writeFileSync } = require('node:fs');
const file = process.env.WJ_SQLITE_FILE;
const edits = [
  [
    '  /* Increment the value just read and write it back to byte 24. */\n' +
      '  change_counter = sqlite3Get4byte((u8*)pPg->pPager->dbFileVers)+1;\n',
    '  /* Wrenmi Journal: always 1, so the database does not count its write sessions. */\n' +
      '  change_counter = 1;\n',
  ],
  [
    'static void pager_write_changecounter(PgHdr *pPg){\n',
    '#define WJ_CONSTANT_CHANGE_COUNTER 1\nstatic void pager_write_changecounter(PgHdr *pPg){\n',
  ],
];
let text = readFileSync(file, 'utf8');
for (const [from, to] of edits) {
  const found = text.split(from).length - 1;
  if (found !== 1) {
    console.error(`patch_sqlite: expected one match in ${file}, found ${found}: ${from.trim().split('\n')[0]}`);
    process.exit(1);
  }
  text = text.replace(from, to);
}
writeFileSync(file, text);
console.log('==> sqlite3mc patched: constant change counter');
NODE
}

ARGON2_VERSION="20190702"
fetch argon2 "$ARGON2_VERSION" \
  "daf972a89577f8772602bf2eb38b6a3dd3d922bf5724d45e7f9589b5e830442c" \
  "https://github.com/P-H-C/phc-winner-argon2/archive/refs/tags/${ARGON2_VERSION}.tar.gz" \
  "$NATIVE/vendor" extract_argon2

# ctaes makes no releases, so it is pinned to a commit and its archive checked like the others.
extract_ctaes() {
  local archive="$1" dest="$2" tmp
  tmp="$(dirname "$archive")"
  tar xzf "$archive" -C "$tmp"
  cp "$tmp/ctaes-${CTAES_VERSION}/ctaes.c" "$tmp/ctaes-${CTAES_VERSION}/ctaes.h" \
     "$tmp/ctaes-${CTAES_VERSION}/COPYING" "$dest/"
}

CTAES_VERSION="3b10b89b05ca1ef5fff33316777249df25c8b930"
fetch ctaes "$CTAES_VERSION" \
  "a235e2866158a7da3717e634916321b3f60d0b1182d2cae0e7b1c86d8dd90316" \
  "https://github.com/bitcoin-core/ctaes/archive/${CTAES_VERSION}.tar.gz" \
  "$NATIVE/ctaes" extract_ctaes

SQLITE_VERSION="2.5.0-sqlite-3.53.4"
fetch sqlite3mc "${SQLITE_VERSION}+constant-change-counter" \
  "cd3a598b667dea206b6c5319d4ecb9d687ee40565f9fd2ba280d0c2f93790f58" \
  "https://github.com/utelle/SQLite3MultipleCiphers/releases/download/v2.5.0/sqlite3mc-${SQLITE_VERSION}-amalgamation.zip" \
  "$NATIVE/sqlite" extract_sqlite

FIDO="$NATIVE/fido"

extract_tree() {
  local archive="$1" dest="$2"
  tar xzf "$archive" -C "$dest" --strip-components=1
}

fetch libfido2 "1.17.0" \
  "c1012c8871d71b65872fd5ff1a9d6b0838a55683a03e85ba97479ce57129c736" \
  "https://developers.yubico.com/libfido2/Releases/libfido2-1.17.0.tar.gz" \
  "$FIDO/libfido2" extract_tree

fetch libcbor "0.14.0" \
  "a8c1516e741562cf95aa4479c64916c3d4d2623e24fdc35e414e2320e7300aae" \
  "https://github.com/PJK/libcbor/archive/refs/tags/v0.14.0.tar.gz" \
  "$FIDO/libcbor" extract_tree

fetch libressl "4.4.0" \
  "7d02522ad5070b9adb32eb253ecabce181184a3750cf65abac0675ee908687c1" \
  "https://ftp.openbsd.org/pub/OpenBSD/LibreSSL/libressl-4.4.0.tar.gz" \
  "$FIDO/libressl" extract_tree

fetch zlib "1.3.2" \
  "bb329a0a2cd0274d05519d61c667c062e06990d72e125ee2dfa8de64f0119d16" \
  "https://github.com/madler/zlib/releases/download/v1.3.2/zlib-1.3.2.tar.gz" \
  "$FIDO/zlib" extract_tree
