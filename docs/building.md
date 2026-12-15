# Building Wrenmi Journal

Use this to build the application yourself, or to check how a release was made.

Builds are not bit-for-bit reproducible. Electron is downloaded as a published binary, and the
package formats record times. What you can check is the source, the pinned inputs below, and that
your download has the published SHA-256.

## What you need

- Node 22.23.2 (`.nvmrc`) and `npm ci`. Install scripts are turned off for every package.
- `npm run fetch:native`, which downloads the C libraries. Each is checked against a SHA-256 in
  `scripts/fetch-native-deps.sh`.
- Linux: podman or docker.
- macOS: the Xcode command-line tools and CMake.
- Windows: the Visual Studio Build Tools, CMake and Git Bash.

## Build

| System | Command | Result |
|---|---|---|
| Linux | `npm run package:linux` | An AppImage for x86-64 |
| macOS | `npm run package:mac` | A ZIP with one application for Intel and Apple silicon, ad-hoc signed |
| Windows | `npm run package:windows` | A ZIP for x64, unsigned |

Each package command first deletes everything compiled before (`npm run clean:build`), so a package
holds only what the current source compiles to. The packages are written to `build/dist`.
`npm run release:hashes` writes their SHA-256 to `SHA256SUMS` there. That file is signed with the
release key, offline, and the release carries the signature as `SHA256SUMS.minisig`. `npm run build:check` builds
the package for your computer, starts it, and opens, writes and reopens a journal with it.

## Test

First run `npm ci`, `npm run fetch:native` and `npm run build:addon`, which compiles the native code for your
computer. Then:

| Command | What it does | Time |
|---|---|---|
| `npm run check` | Type checks, lint, checks of the project's own rules, and the everyday tests: encryption, container, database and interface | about 10 minutes |
| `npm run e2e` | Uses the real application the way a person would, feature by feature | about 15 minutes |
| `npm run gate` | The long tests: timing, whether unused slots can be told apart, crashes and power cuts, damaged files. It includes `e2e` | about 45 minutes |
| `npm run build:check` | Builds the package for your computer and uses it | about 5 minutes |

The times were measured on a desktop computer with a Ryzen 5 2600X, running Linux.

- Run one command at a time. They share a folder, and the timing tests are affected by other work on the
  computer.
- Keep the screen unlocked. The application locks an open journal when the screen locks, and the test that
  is running then fails.
- On Linux, install `xvfb-run` to keep the test windows off your screen. `build:check` also needs podman or
  docker.
- `npm run gate -- power` runs one group. The groups are in `scripts/gate-groups.mjs`.

## Pinned inputs

- npm packages: exact versions, with a SHA-512 for each in `package-lock.json`.
- C libraries: Argon2, SQLite3MultipleCiphers, ctaes, libfido2, libcbor, LibreSSL and zlib, each by
  version and SHA-256. ctaes publishes no releases, so it is pinned to a commit. One line of
  SQLite3MultipleCiphers is changed after its SHA-256 is checked: SQLite's change counter in page 1
  is always 1, so a database does not count how often it was written to
  ([container-format.md](container-format.md), section 11.1). `fetch-native-deps.sh` stops if the
  line is not found exactly once, and the build stops if the change is missing.
- The Linux build image: `manylinux_2_28`, by digest, for each processor, with Node by SHA-256
  (`scripts/build-linux-addons.sh`). The libudev header comes from AlmaLinux's signed package and is
  not pinned to a version.

The native code in the AppImages is compiled in that image with no network access, and needs glibc
2.28 or newer.

## Electron's switches

Set in the program when it is packaged:

- Only the packaged `app.asar` is loaded. On macOS and Windows, Electron checks its hash first. On
  Linux, Electron has no such check.
- The `NODE_OPTIONS` environment variable is ignored.
- On Linux, the program cannot be run as plain Node. On Windows and macOS it can; on Windows the
  security key helper needs this.
