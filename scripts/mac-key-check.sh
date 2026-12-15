#!/bin/bash

set -u
cd "$(dirname "$0")/.."
ROOT="$(pwd)"
[ "$(uname)" = "Darwin" ] || { echo "This is for macOS." >&2; exit 2; }

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$ROOT/build/mac-key-check/$STAMP"
mkdir -p "$OUT"
RESULTS="$OUT/results.md"
: > "$RESULTS"

anon() { sed -e "s|$HOME|~|g" -e "s|/Users/$USER|/Users/<user>|g"; }
say() { printf '%s\n' "$*" | anon >> "$RESULTS"; }
step() { printf '\n\033[1m== %s\033[0m\n' "$*"; say ""; say "## $*"; }
ok() { printf '  ok    %s\n' "$*"; say "- ok — $*"; }
bad() { printf '  FAIL  %s\n' "$*"; say "- **FAIL** — $*"; }
note() { printf '  ..    %s\n' "$*"; say "- $*"; }
block() { say '```'; anon < "$1" | tail -n "${2:-40}" >> "$RESULTS"; say '```'; }
pause() { printf '\n\033[33m>> %s\033[0m\n   Press Enter when done. ' "$*"; read -r _; }
yes_no() { printf '\n\033[33m>> %s [y/N] \033[0m' "$*"; read -r a; [ "$a" = "y" ] || [ "$a" = "Y" ]; }
running() { pgrep -f "$APP_NAME/Contents/MacOS/$BIN" >/dev/null; }

say "# Mac key check, $STAMP"
say ""
say "Branch \`$(git branch --show-current)\` at \`$(git rev-parse --short HEAD)\`; $(sw_vers -productName) $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(uname -m)."

NODE_DIR="$HOME/.nvm/versions/node/v22.23.2/bin"
[ -x "$NODE_DIR/node" ] && export PATH="$NODE_DIR:$PATH"
PRODUCT="$(node scripts/package-names.mjs productName)" || exit 1
APP_NAME="$(node scripts/package-names.mjs macApp)" || exit 1
BIN="$(node scripts/package-names.mjs macBinary)" || exit 1
[ "$(node --version 2>/dev/null)" = "v22.23.2" ] || { echo "Need node v22.23.2 (nvm use)." >&2; exit 1; }

TCC="$HOME/Library/Application Support/com.apple.TCC/TCC.db"
permissions() { sqlite3 "$TCC" "select service, client, auth_value from access order by service, client" 2>/dev/null; }
if ! permissions > "$OUT/tcc.before"; then
  echo "Cannot read the permission database: give this terminal Full Disk Access first." >&2; exit 1
fi

step "A packaged, quarantined copy"
ARCH="$(uname -m)"; [ "$ARCH" = "x86_64" ] && ARCH=x64
DIST="$OUT/dist"
if npm run desktop:build > "$OUT/desktop-build.log" 2>&1 &&
   npx electron-builder --mac dir "--$ARCH" --config electron-builder.yml \
     --config.mac.identity=null "--config.directories.output=$DIST" > "$OUT/package.log" 2>&1; then
  ok "packaged for $ARCH, unsigned"
else
  bad "packaging"; block "$OUT/package.log"; exit 1
fi
BUILT="$(find "$DIST" -maxdepth 2 -name "$APP_NAME" -type d | head -1)"
[ -n "$BUILT" ] || { bad "no $APP_NAME in $DIST"; exit 1; }
codesign --force --deep -s - "$BUILT" > "$OUT/codesign.log" 2>&1 && ok "ad-hoc signed" || { bad "codesign"; block "$OUT/codesign.log"; }

STAGE="$OUT/zip/$PRODUCT"
mkdir -p "$STAGE"
ditto "$BUILT" "$STAGE/$APP_NAME"
ZIP="$OUT/$PRODUCT-mac-$ARCH.zip"
(cd "$OUT/zip" && ditto -c -k --keepParent "$PRODUCT" "$ZIP")
LANDED="$HOME/Downloads/wrenmi-key-check-$STAMP"
mkdir -p "$LANDED"
Q="0083;$(printf '%x' "$(date +%s)");Safari;$(uuidgen)"
xattr -w com.apple.quarantine "$Q" "$ZIP"
ditto -x -k "$ZIP" "$LANDED"
find "$LANDED" -exec xattr -w com.apple.quarantine "$Q" {} + 2>/dev/null
APP="$LANDED/$PRODUCT/$APP_NAME"
JOURNALS="$LANDED/journals"
mkdir -p "$JOURNALS"
note "unpacked and quarantined, as a browser leaves a download"

echo terminal > "$OUT/terminal-written"
TERMINAL_TAG="$(xattr -px com.apple.provenance "$OUT/terminal-written" 2>/dev/null | tr -d ' \n')"

step "The key, from the packaged app"
log stream --style compact --predicate 'subsystem == "com.apple.TCC" OR process == "tccd"' > "$OUT/tcc.log" 2>&1 &
LOGGER=$!
open "$APP" 2>"$OUT/open.log"
i=0; while ! running && [ $i -lt 20 ]; do sleep 1; i=$((i + 1)); done
if ! running; then
  pause "macOS refused it. Open System Settings › Privacy & Security, scroll down, press Open Anyway (and confirm). Then come back"
  open "$APP" 2>>"$OUT/open.log"
  i=0; while ! running && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
  running || pause "If a dialog asks whether to open it, press Open. When the $PRODUCT window is up, come back"
fi
running || { bad "it did not start"; block "$OUT/open.log"; kill "$LOGGER" 2>/dev/null; exit 1; }
ok "it started"

printf '\n   In %s:\n' "$PRODUCT"
printf '   1. Create a new container in this folder (the path is copied to the clipboard):\n      %s\n' "$JOURNALS"
printf '%s' "$JOURNALS" | pbcopy
printf '   2. Tick "Require my security key too" for its journal, plug in ONE key, and follow\n'
printf '      the steps: PIN and touches.\n'
printf '   3. Lock it, and open it again with the password and the key.\n'
printf '   4. Watch for any macOS dialog asking for a permission (not Open Anyway).\n'
pause "When it has opened with the key, quit $PRODUCT with Cmd+Q"
i=0; while running && [ $i -lt 30 ]; do sleep 1; i=$((i + 1)); done
sleep 2; kill "$LOGGER" 2>/dev/null; wait "$LOGGER" 2>/dev/null

if yes_no "Did the key work: the journal made with it, and opened with it?"; then ok "the key worked from the packaged, quarantined app"; else bad "the key did not work (say what you saw in the report)"; fi
if yes_no "Did macOS show any dialog asking for a permission, other than Open Anyway?"; then
  bad "macOS asked for a permission"; printf '   Which one, in a few words? '; read -r what; note "it asked: $what"
else
  ok "no permission dialog"
fi

permissions > "$OUT/tcc.after"
if diff "$OUT/tcc.before" "$OUT/tcc.after" > "$OUT/tcc.diff"; then
  ok "the permission database did not change"
else
  note "the permission database changed:"; block "$OUT/tcc.diff"
fi
grep -i -E "wrenmi|dev\.wrenmi" "$OUT/tcc.log" > "$OUT/tcc.ours.log"
if [ -s "$OUT/tcc.ours.log" ]; then note "the permission service logged the app:"; block "$OUT/tcc.ours.log" 30; else ok "the permission service logged nothing naming the app"; fi

step "What the app's container carries"
CONTAINER="$(find "$JOURNALS" -type f -size +1M 2>/dev/null | head -1)"
if [ -z "$CONTAINER" ]; then
  bad "no container found in the journals folder"
else
  APP_TAG="$(xattr -px com.apple.provenance "$CONTAINER" 2>/dev/null | tr -d ' \n')"
  note "attributes on the container: $(xattr "$CONTAINER" | tr '\n' ' ')"
  if [ -z "$APP_TAG" ]; then
    ok "no com.apple.provenance on the container"
  elif [ "$APP_TAG" = "$TERMINAL_TAG" ]; then
    note "com.apple.provenance is the terminal's value ($APP_TAG), not the app's own"
  else
    note "**com.apple.provenance is the app's own**: $APP_TAG, where this terminal's files carry $TERMINAL_TAG"
    if yes_no "Look it up in the system's policy database? (needs your password, sudo)"; then
      sudo sqlite3 /var/db/SystemPolicyConfiguration/ExecPolicy ".schema provenance_tracking" > "$OUT/provenance.log" 2>&1
      sudo sqlite3 /var/db/SystemPolicyConfiguration/ExecPolicy ".dump provenance_tracking" 2>/dev/null |
        grep -i "wrenmi" >> "$OUT/provenance.log"
      note "the policy database's provenance table, and its rows naming $PRODUCT:"; block "$OUT/provenance.log" 20
    fi
  fi
fi

say ""
say "Unpacked copy and its container left at \`$LANDED\`; delete it when done."
printf '\n\033[1mDone.\033[0m Results: %s\n' "$RESULTS"
