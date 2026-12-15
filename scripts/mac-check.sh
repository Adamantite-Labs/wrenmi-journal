#!/bin/bash

set -u
cd "$(dirname "$0")/.."
ROOT="$(pwd)"

WITH_GATE=0
SKIP_CHECK=0
GIVEN_ZIP=""
while [ $# -gt 0 ]; do
  case "$1" in
    --with-gate) WITH_GATE=1 ;;
    --skip-check) SKIP_CHECK=1 ;;
    --zip) shift; GIVEN_ZIP="$(cd "$(dirname "$1")" && pwd)/$(basename "$1")"; [ -f "$GIVEN_ZIP" ] || { echo "no such ZIP: $1" >&2; exit 2; } ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

[ "$(uname)" = "Darwin" ] || { echo "This is for macOS." >&2; exit 2; }

STAMP="$(date +%Y%m%d-%H%M%S)"
OUT="$ROOT/build/mac-check/$STAMP"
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

say "# Mac check, $STAMP"
say ""
say "Branch \`$(git branch --show-current)\` at \`$(git rev-parse --short HEAD)\`; $(sw_vers -productName) $(sw_vers -productVersion) ($(sw_vers -buildVersion)), $(uname -m)."

step "Tools"
NODE_DIR="$HOME/.nvm/versions/node/v22.23.2/bin"
[ -x "$NODE_DIR/node" ] && export PATH="$NODE_DIR:$PATH"
PRODUCT="$(node scripts/package-names.mjs productName)" || exit 1
APP_NAME="$(node scripts/package-names.mjs macApp)" || exit 1
BIN="$(node scripts/package-names.mjs macBinary)" || exit 1
if xcode-select -p >/dev/null 2>&1; then ok "Xcode command-line tools at $(xcode-select -p)"; else bad "no Xcode command-line tools: run xcode-select --install"; exit 1; fi
ok "$(clang --version | head -1)"
if command -v cmake >/dev/null; then ok "$(cmake --version | head -1)"; else bad "no cmake: brew install cmake, or sudo port install cmake"; exit 1; fi
if command -v pkg-config >/dev/null; then ok "pkg-config $(pkg-config --version)"; else bad "no pkg-config: brew install pkg-config, or sudo port install pkgconfig"; exit 1; fi
if [ "$(node --version 2>/dev/null)" = "v22.23.2" ]; then ok "node v22.23.2"; else bad "node is $(node --version 2>/dev/null || echo missing), need v22.23.2 (nvm install 22.23.2)"; exit 1; fi

step "Dependencies and the native add-ons"
if [ ! -d node_modules ]; then
  npm ci > "$OUT/npm-ci.log" 2>&1 && ok "npm ci" || { bad "npm ci"; block "$OUT/npm-ci.log"; exit 1; }
else
  note "node_modules present; npm ci skipped"
fi
npm run fetch:native > "$OUT/fetch-native.log" 2>&1 && ok "fetch:native" || { bad "fetch:native"; block "$OUT/fetch-native.log"; exit 1; }
if npm run build:addon > "$OUT/build-addon.log" 2>&1; then
  ok "build:addon, which compiles F_FULLFSYNC for the first time"
else
  bad "build:addon"
  grep -n "error" "$OUT/build-addon.log" | head -30 > "$OUT/build-addon-errors.log"
  block "$OUT/build-addon-errors.log"
  exit 1
fi
grep -n "warning" "$OUT/build-addon.log" | grep -v "sqlite3mc\|/fido/\|/ctaes/" > "$OUT/own-warnings.log"
if [ -s "$OUT/own-warnings.log" ]; then note "warnings in our own C:"; block "$OUT/own-warnings.log" 30; else ok "no warnings in our own C"; fi
ls packages/container/build/Release/*.node > "$OUT/addons.txt" 2>&1
block "$OUT/addons.txt"

npx tsc -b packages/container > "$OUT/tsc-container.log" 2>&1
if npx vitest run packages/container/src/addon-version.test.ts > "$OUT/addon-version.log" 2>&1; then
  ok "every add-on carries the hash of the source it was built from"
else
  bad "addon-version.test.ts"; block "$OUT/addon-version.log"
fi

if [ "$SKIP_CHECK" = 0 ]; then
  step "npm run check"
  if npm run check > "$OUT/check.log" 2>&1; then ok "npm run check"; else bad "npm run check"; fi
  grep -E "Test Files|Tests  |FAIL|×" "$OUT/check.log" | head -40 > "$OUT/check-summary.log"
  block "$OUT/check-summary.log"
fi
if [ "$WITH_GATE" = 1 ]; then
  step "Gate: power (F_FULLFSYNC under power cuts)"
  if npm run gate -- power > "$OUT/gate-power.log" 2>&1; then ok "gate power"; else bad "gate power"; fi
  grep -E "Test Files|Tests  |passed  |FAILED" "$OUT/gate-power.log" > "$OUT/gate-summary.log"
  block "$OUT/gate-summary.log"
fi

step "Argon2 on this Mac"
note "Argon2 path in the add-on this Mac loads: $(node -e "console.log(require('./packages/container/build/Release/wrenmi_argon2.node').buildVariant())" 2>&1)"
if npm run calibrate -w @wrenmi/container -- --report-only > "$OUT/calibrate.log" 2>&1; then ok "calibrate"; else bad "calibrate"; fi
block "$OUT/calibrate.log" 40

step "The universal ZIP"
if [ -n "$GIVEN_ZIP" ]; then
  ZIP="$OUT/$(basename "$GIVEN_ZIP")"
  cp "$GIVEN_ZIP" "$ZIP"
  ok "testing the given ZIP, $(shasum -a 256 "$ZIP" | cut -c1-16)…"
else
  DIST="$OUT/dist"
  if npm run desktop:build > "$OUT/desktop-build.log" 2>&1 &&
     npx electron-builder --mac --config electron-builder.yml "--config.directories.output=$DIST" > "$OUT/package.log" 2>&1; then
    ok "packaged: universal, ad-hoc signed, in a ZIP"
  else
    bad "packaging"; block "$OUT/package.log"; exit 1
  fi
  ZIP="$(find "$DIST" -maxdepth 1 -name '*-universal-mac.zip' | head -1)"
  [ -n "$ZIP" ] || { bad "no universal ZIP in $DIST"; exit 1; }
  ok "$(du -h "$ZIP" | cut -f1) ZIP, $(shasum -a 256 "$ZIP" | cut -c1-16)…"
fi

LANDED="$HOME/Downloads/wrenmi-mac-check-$STAMP"
FOLDER="$LANDED/$PRODUCT"
mkdir -p "$FOLDER"
Q="0083;$(printf '%x' "$(date +%s)");Safari;$(uuidgen)"
xattr -w com.apple.quarantine "$Q" "$ZIP"
ditto -x -k "$ZIP" "$FOLDER"
find "$LANDED" -exec xattr -w com.apple.quarantine "$Q" {} + 2>/dev/null
APP="$FOLDER/$APP_NAME"
[ -d "$APP" ] || { bad "no $APP_NAME in the ZIP"; exit 1; }
note "unpacked and quarantined at $FOLDER"
note "architectures: $(lipo -archs "$APP/Contents/MacOS/$BIN")"
codesign -dv "$APP" > "$OUT/codesign-dv.log" 2>&1; block "$OUT/codesign-dv.log" 12
if codesign --verify --deep --strict "$APP" > "$OUT/codesign-verify.log" 2>&1; then ok "signature valid (--deep --strict)"; else bad "signature"; block "$OUT/codesign-verify.log"; fi
spctl --assess --type execute -vv "$APP" > "$OUT/spctl.log" 2>&1; note "Gatekeeper's assessment, expected to reject an un-notarised app:"; block "$OUT/spctl.log" 6
QFLAG="$(defaults read "$APP/Contents/Info.plist" LSFileQuarantineEnabled 2>/dev/null || echo unset)"
note "LSFileQuarantineEnabled in Info.plist: $QFLAG (unset or 0: files the app writes are not quarantined)"

LSREG=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
TMPU="$(getconf DARWIN_USER_TEMP_DIR)"; CACHEU="$(getconf DARWIN_USER_CACHE_DIR)"

snapshot() { # snapshot <name>: what changed since the marker, and LaunchServices
  touch "$OUT/$1.mark"; sleep 1
  "$LSREG" -dump 2>/dev/null | grep -i "wrenmi" | sort -u > "$OUT/$1.lsregister.before"
}
measure() { # measure <name>
  local n="$1"
  { find "$HOME/Library" "$TMPU" "$CACHEU" -newer "$OUT/$n.mark" 2>/dev/null; } | sort > "$OUT/$n.changed.txt"
  grep -iE "wrenmi|electron|chromium|crashpad|savedstate|shader" "$OUT/$n.changed.txt" > "$OUT/$n.ours.txt"
  "$LSREG" -dump 2>/dev/null | grep -i "wrenmi" | sort -u > "$OUT/$n.lsregister.after"
  note "$(wc -l < "$OUT/$n.changed.txt" | tr -d ' ') paths changed under ~/Library and the user temp and cache folders during the run (all apps; full list in $n.changed.txt)"
  if [ -s "$OUT/$n.ours.txt" ]; then note "of those, naming $PRODUCT, Electron, Chromium, crash pads, saved state or shaders:"; block "$OUT/$n.ours.txt" 60; else ok "nothing naming $PRODUCT, Electron or Chromium"; fi
  if ! diff -q "$OUT/$n.lsregister.before" "$OUT/$n.lsregister.after" >/dev/null; then
    note "LaunchServices now knows of it:"; block "$OUT/$n.lsregister.after" 10
  elif [ -s "$OUT/$n.lsregister.after" ]; then
    note "LaunchServices already knew of it (an earlier run)"
  else
    ok "LaunchServices records nothing"
  fi
}
run_app() { # run_app <name> <app>: launch through LaunchServices, report where it ran and where it wrote
  local n="$1" app="$2" dir; dir="$(dirname "$app")"
  snapshot "$n"
  open "$app" 2>"$OUT/$n.open.log"
  local i=0
  while ! pgrep -f "$APP_NAME/Contents/MacOS/$BIN" >/dev/null && [ $i -lt 20 ]; do sleep 1; i=$((i + 1)); done
  if ! pgrep -f "$APP_NAME/Contents/MacOS/$BIN" >/dev/null; then
    pause "macOS refused it. Open System Settings › Privacy & Security, scroll down, press Open Anyway (and confirm). Then come back"
    open "$app" 2>>"$OUT/$n.open.log"
    i=0; while ! pgrep -f "$APP_NAME/Contents/MacOS/$BIN" >/dev/null && [ $i -lt 60 ]; do sleep 1; i=$((i + 1)); done
    if ! pgrep -f "$APP_NAME/Contents/MacOS/$BIN" >/dev/null; then
      pause "If a dialog asks whether to open it, press Open. When the $PRODUCT window is up, come back"
    fi
  fi
  local cmd; cmd="$(ps -axo command | grep -F "$APP_NAME/Contents/MacOS/$BIN" | grep -v grep | head -1)"
  if [ -z "$cmd" ]; then bad "it did not start"; block "$OUT/$n.open.log"; return; fi
  note "runs as $(ELECTRON_RUN_AS_NODE=1 "$app/Contents/MacOS/$BIN" -e 'console.log(process.arch)' 2>/dev/null || echo unknown) on $(uname -m)"
  case "$cmd" in
    *AppTranslocation*) note "translocated: ran from a random read-only path" ;;
    *) ok "ran from where it is" ;;
  esac
  local ud; ud="$(ls -d "$TMPU"wrenmi-* 2>/dev/null | head -1)"
  if [ -n "$ud" ]; then ok "userData is a per-run folder in the user temp folder ($(stat -f %Lp "$ud"))"; else bad "no per-run wrenmi-* folder in the user temp folder while it runs"; fi
  pause "Check the first screen is the door, with no notice before it, then quit $PRODUCT with Cmd+Q"
  i=0; while pgrep -f "$APP_NAME/Contents/MacOS/$BIN" >/dev/null && [ $i -lt 30 ]; do sleep 1; i=$((i + 1)); done
  if [ -d "$dir/wrenmi-data" ]; then bad "wrote wrenmi-data beside the app"; else ok "nothing written beside the app"; fi
  if [ -n "$ud" ] && [ -d "$ud" ]; then bad "its per-run folder is still there after it quit"; elif [ -n "$ud" ]; then ok "its per-run folder is gone after it quit"; fi
  if [ -d "$HOME/Library/Application Support/$PRODUCT" ]; then bad "wrote ~/Library/Application Support/$PRODUCT (ran as installed)"; else ok "nothing in ~/Library/Application Support/$PRODUCT"; fi
  measure "$n"
}

rm -rf "$HOME/Library/Application Support/$PRODUCT.before-mac-check"
[ -d "$HOME/Library/Application Support/$PRODUCT" ] && mv "$HOME/Library/Application Support/$PRODUCT" "$HOME/Library/Application Support/$PRODUCT.before-mac-check"

step "Run 1: opened where it was unpacked, quarantined"
run_app run1 "$APP"
rm -rf "$HOME/Library/Application Support/$PRODUCT" "$FOLDER/wrenmi-data"

step "Run 2: the folder moved in Finder"
if yes_no "Drag the folder $FOLDER to your Desktop in Finder now, then answer y (n to skip)"; then
  if [ -d "$HOME/Desktop/$PRODUCT" ]; then
    run_app run2 "$HOME/Desktop/$PRODUCT/$APP_NAME"
    rm -rf "$HOME/Library/Application Support/$PRODUCT"
    FOLDER="$HOME/Desktop/$PRODUCT"; APP="$FOLDER/$APP_NAME"
  else
    note "no $PRODUCT folder on the Desktop; skipped"
  fi
else
  note "skipped"
fi

step "Run 3: quarantine removed"
xattr -dr com.apple.quarantine "$FOLDER"
run_app run3 "$APP"

step "A file the app writes itself"
WRITTEN="$FOLDER/written-by-wrenmi.bin"
xattr -w com.apple.quarantine "$Q" "$APP" 2>/dev/null
if ELECTRON_RUN_AS_NODE=1 "$APP/Contents/MacOS/$BIN" -e "require('fs').writeFileSync(process.argv[1], 'x')" "$WRITTEN" 2>"$OUT/written.log"; then
  if xattr -p com.apple.quarantine "$WRITTEN" >/dev/null 2>&1; then
    note "**quarantined**: an update the app downloads would meet Gatekeeper again"
  else
    ok "not quarantined: an update the app downloads and puts in place runs without Open Anyway"
  fi
else
  note "could not run the app's binary as Node (it may refuse to run quarantined from a terminal)"; block "$OUT/written.log" 10
fi
xattr -dr com.apple.quarantine "$FOLDER"
rm -f "$WRITTEN"

step "Security keys on macOS"
if yes_no "Plug in one security key (only one) and answer y to test it, n to skip"; then
  printf '   Its PIN (Enter for none): '; stty -echo; read -r PIN; stty echo; printf '\n'
  printf '   Touch the key when it blinks, three times in all.\n'
  WJ_PIN="$PIN" node --input-type=module > "$OUT/key.log" 2>&1 <<'EOF'
import { randomBytes } from 'node:crypto';
import { loadFido2 } from './packages/container/dist/index.js';
const pin = process.env.WJ_PIN === '' ? null : process.env.WJ_PIN;
const fido2 = loadFido2();
if (fido2 === null) { console.log('RESULT add-on did not load'); process.exit(1); }
console.log('libfido2', fido2.libraryVersion);
const devices = await fido2.list();
console.log('devices', devices.map((d) => `${d.manufacturer} ${d.product} ${d.vendorId.toString(16)}:${d.productId.toString(16)}`));
if (devices.length !== 1) { console.log('RESULT want exactly one key, found', devices.length); process.exit(1); }
const path = devices[0].path;
const info = await fido2.info(path);
console.log('extensions', info.extensions.join(' '), 'options', JSON.stringify(info.options));
const rpId = 'mac-check.wrenmi.invalid';
const credentialId = await fido2.makeCredential({ path, rpId, pin });
const salt = new Uint8Array(randomBytes(32));
const a = await fido2.hmacSecret({ path, rpId, credentialId, salt, pin });
const b = await fido2.hmacSecret({ path, rpId, credentialId, salt, pin });
console.log('RESULT', Buffer.from(a).equals(Buffer.from(b)) && a.length === 32 ? 'same secret twice: works' : 'secrets differ');
EOF
  PIN=""
  if grep -q "RESULT same secret twice" "$OUT/key.log"; then ok "libfido2 over raw HID, unprivileged: credential and hmac-secret work"; else bad "the key flow"; fi
  block "$OUT/key.log" 12
else
  note "skipped"
fi

[ -d "$HOME/Library/Application Support/$PRODUCT.before-mac-check" ] && rm -rf "$HOME/Library/Application Support/$PRODUCT" && mv "$HOME/Library/Application Support/$PRODUCT.before-mac-check" "$HOME/Library/Application Support/$PRODUCT"

printf '\n\033[1mDone.\033[0m Send back: %s\n' "$RESULTS"
printf 'Logs beside it. The test copy is at %s; delete it when finished.\n' "$FOLDER"
