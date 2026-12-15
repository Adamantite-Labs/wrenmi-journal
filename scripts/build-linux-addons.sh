#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENGINE="${CONTAINER_ENGINE:-$(command -v podman || command -v docker || true)}"
[[ -n "$ENGINE" ]] || { echo "error: neither podman nor docker found" >&2; exit 1; }

NODE_VERSION="22.23.2"
[[ "$(tr -d 'v[:space:]' < "$ROOT/.nvmrc")" == "$NODE_VERSION" ]] \
  || { echo "error: .nvmrc is not $NODE_VERSION; update the version and hashes here" >&2; exit 1; }

[[ $# -gt 0 ]] || set -- x64
for arch in "$@"; do
  case "$arch" in
    x64)
      PLATFORM=linux/amd64
      BASE="quay.io/pypa/manylinux_2_28_x86_64@sha256:0c87ccb5996dab6c3b7612ee4fda7b80c4ab3c44a86c2541e4a872afdf4f131b"
      NODE_SHA256=d60acfe00a2932254bb0ad20e01b0d74397a0875595de719654b214f4b03f307 ;;
    arm64)
      PLATFORM=linux/arm64
      BASE="quay.io/pypa/manylinux_2_28_aarch64@sha256:561427136aabf3787bffb294b3515748241e0962d1527ae28bea1e076bfb9d99"
      NODE_SHA256=fff4078c5def658577f92c88db7db3bc0072924bfb93fe52c1e744a54e94abb8 ;;
    *) echo "error: unknown architecture $arch" >&2; exit 1 ;;
  esac

  IMAGE="wrenmi-addons:$arch"
  echo "==> image for $arch"
  "$ENGINE" build --platform "$PLATFORM" -f "$ROOT/build/native/Containerfile.addons" -t "$IMAGE" \
    --build-arg BASE="$BASE" --build-arg NODE_VERSION="$NODE_VERSION" \
    --build-arg NODE_ARCH="$arch" --build-arg NODE_SHA256="$NODE_SHA256" "$ROOT/build/native"

  OUT="$ROOT/build/linux-addons/$arch"
  rm -rf "$OUT"
  mkdir -p "$OUT"
  echo "==> add-ons for $arch"
  "$ENGINE" run --rm --platform "$PLATFORM" --network none --security-opt label=disable \
    -v "$ROOT:/repo:ro" -v "$OUT:/out" "$IMAGE" bash -euo pipefail -c '
      mkdir -p /work/packages /work/scripts
      tar -C /repo/packages --exclude=container/build --exclude=container/dist --exclude=container/native/fido/.build -cf - container | tar -C /work/packages -xf -
      cp /repo/scripts/fetch-native-deps.sh /repo/scripts/build-fido-deps.sh /repo/package.json /work/scripts/
      mv /work/scripts/package.json /work/package.json
      bash /work/scripts/build-fido-deps.sh
      cd /work/packages/container
      node /repo/node_modules/node-gyp/bin/node-gyp.js configure build --nodedir=/opt/node
      for addon in vfs argon2 fido2; do
        strip --strip-unneeded -o "/out/wrenmi_$addon.node" "build/Release/wrenmi_$addon.node"
        node -e "require(process.argv[1])" "/out/wrenmi_$addon.node"
      done'

  node "$ROOT/scripts/verify-glibc-floor.mjs" "$OUT"/*.node
done
