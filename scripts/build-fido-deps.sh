#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WINDOWS=0
case "$(uname -s)" in MINGW*|MSYS*|CYGWIN*) WINDOWS=1 ;; esac
if (( WINDOWS )); then ROOT="$(cygpath -m "$ROOT")"; fi
SRC="$ROOT/packages/container/native/fido"
OUT="$SRC/.build"
WORK="$OUT/work"
PREFIX="$OUT/prefix"

for dep in zlib libressl libcbor libfido2; do
  if [[ ! -f "$SRC/$dep/.version" ]]; then
    echo "error: $dep sources missing. Run: npm run fetch:native" >&2
    exit 1
  fi
done

STAMP="$(cat "$SRC"/{zlib,libressl,libcbor,libfido2}/.version | tr '\n' ' ')"
if [[ "$(uname)" == "Darwin" ]]; then STAMP="$STAMP universal"; fi
if [[ -f "$PREFIX/.stamp" ]] && [[ "$(cat "$PREFIX/.stamp")" == "$STAMP" ]]; then
  echo "fido deps up to date ($STAMP)"
  exit 0
fi

command -v cmake >/dev/null || { echo "error: cmake not found" >&2; exit 1; }

rm -rf "$OUT"
mkdir -p "$WORK" "$PREFIX"
JOBS="$(getconf _NPROCESSORS_ONLN 2>/dev/null || echo 4)"

COMMON=(
  -DCMAKE_BUILD_TYPE=Release
  -DCMAKE_INSTALL_PREFIX="$PREFIX"
  -DCMAKE_INSTALL_LIBDIR=lib
  -DCMAKE_POSITION_INDEPENDENT_CODE=ON
  -DCMAKE_C_VISIBILITY_PRESET=hidden
  -DBUILD_SHARED_LIBS=OFF
  -DCMAKE_PREFIX_PATH="$PREFIX"
)
if [[ "$(uname)" == "Darwin" ]]; then
  COMMON+=(-DCMAKE_OSX_DEPLOYMENT_TARGET=11.0 "-DCMAKE_OSX_ARCHITECTURES=x86_64;arm64")
fi
if (( WINDOWS )); then
  COMMON+=(-A x64 -DCMAKE_POLICY_DEFAULT_CMP0091=NEW -DCMAKE_MSVC_RUNTIME_LIBRARY=MultiThreaded)
fi

failed() { # failed <name>: the compiler's errors, then the end of the log
  grep -i -E '(fatal )?error [A-Z]*[0-9]+|: error|undefined reference' "$WORK/$1.log" | sort -u | head -30
  tail -40 "$WORK/$1.log"
  exit 1
}

build() { # build <name> <cmake options...>
  local name="$1"; shift
  echo "==> building $name"
  cmake -S "$SRC/$name" -B "$WORK/$name" "${COMMON[@]}" "$@" >"$WORK/$name.log" 2>&1 \
    || failed "$name"
  cmake --build "$WORK/$name" --config Release -j "$JOBS" >>"$WORK/$name.log" 2>&1 \
    || failed "$name"
  cmake --install "$WORK/$name" --config Release >>"$WORK/$name.log" 2>&1 \
    || failed "$name"
}

build zlib -DZLIB_BUILD_TESTING=OFF -DZLIB_BUILD_SHARED=OFF -DZLIB_BUILD_STATIC=ON
LIBRESSL_OPTS=(-DLIBRESSL_APPS=OFF -DLIBRESSL_TESTS=OFF -DENABLE_NC=OFF)
if [[ "$(uname)" == "Darwin" ]]; then LIBRESSL_OPTS+=(-DENABLE_ASM=OFF); fi
build libressl "${LIBRESSL_OPTS[@]}"
build libcbor -DWITH_EXAMPLES=OFF -DWITH_TESTS=OFF -DCBOR_PRETTY_PRINTER=OFF -DSANITIZE=OFF

find "$PREFIX/lib" \( -name '*.so*' -o -name '*.dylib' \) -delete

for pc in "$PREFIX"/lib/pkgconfig/*.pc; do
  ESC="${PREFIX// /\\\\ }"
  sed -i.bak "s|$PREFIX|$ESC|g" "$pc" && rm -f "$pc.bak"
done

export PKG_CONFIG_PATH="$PREFIX/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="$PREFIX/lib/pkgconfig:/usr/lib64/pkgconfig:/usr/lib/pkgconfig:/usr/share/pkgconfig:/usr/lib/x86_64-linux-gnu/pkgconfig"
FIDO_OPTS=(
  -DBUILD_TESTS=OFF -DBUILD_EXAMPLES=OFF -DBUILD_MANPAGES=OFF -DBUILD_TOOLS=OFF
  -DBUILD_STATIC_LIBS=ON -DUSE_HIDAPI=OFF -DUSE_PCSC=OFF -DNFC_LINUX=OFF -DUSE_WINHELLO=OFF
)
if (( WINDOWS )); then
  for dep in CBOR CRYPTO ZLIB; do
    FIDO_OPTS+=(-D${dep}_INCLUDE_DIRS="$PREFIX/include" -D${dep}_LIBRARY_DIRS="$PREFIX/lib")
  done
  FIDO_OPTS+=(-DCBOR_LIBRARIES=cbor -DCRYPTO_LIBRARIES=crypto -DZLIB_LIBRARIES=zs)
  # Newer MSVC warns (C4815) on a flexible array member in u2f.c, and libfido2 builds with -WX.
  FIDO_OPTS+=("-DCMAKE_C_FLAGS_RELEASE=/O2 /Ob2 /DNDEBUG /wd4815")
fi
build libfido2 "${FIDO_OPTS[@]}"

if (( WINDOWS )); then
  LIBS=(fido2_static.lib cbor.lib crypto.lib zs.lib)
else
  LIBS=(libfido2.a libcbor.a libcrypto.a)
fi
for lib in "${LIBS[@]}"; do
  [[ -f "$PREFIX/lib/$lib" ]] || { echo "error: $lib was not built" >&2; exit 1; }
done
if (( ! WINDOWS )); then
  ls "$PREFIX/lib"/libz*.a >/dev/null 2>&1 || { echo "error: zlib was not built" >&2; exit 1; }
fi

rm -rf "$WORK"
echo "$STAMP" > "$PREFIX/.stamp"
echo "==> fido deps in $PREFIX"
