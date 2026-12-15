const SQLITE_POWER_CUT_NEEDS_LINUX =
  'The write log is an LD_PRELOAD shim (scripts/power-cut-writelog.c), which only Linux loads. The container code under test is the same on every platform, and the Linux gate runs these cases.';

const SQLITE_POWER_CUT_ON_WINDOWS =
  'The write log is an LD_PRELOAD shim (scripts/power-cut-writelog.c), which only Linux loads. The Linux gate runs these cases; the calls that write and flush on Windows are its own and are not logged here.';

const sqlitePowerCut = (reason) =>
  Object.fromEntries(
    [
      "SQLite's own writes survive a power cut: a writing session > logs every write the session made: replaying the log rebuilds the file exactly",
      "SQLite's own writes survive a power cut: a writing session > finds damage when the flushes are ignored, so it is able to",
      "SQLite's own writes survive a power cut: a writing session > every state a power cut can leave opens, passes integrity_check, and holds every committed entry",
      "SQLite's own writes survive a power cut: a master-key rotation > keeps the database salt across the re-key, which recovery relies on",
      "SQLite's own writes survive a power cut: a master-key rotation > logs every write the rotation made",
      "SQLite's own writes survive a power cut: a master-key rotation > every state a power cut can leave opens, settles the rotation, and holds every entry",
    ].map((name) => [name, reason]),
  );

const NETWORK_REASON =
  "The application turns Chromium's search for a proxy off on Windows and Linux, where it was measured; macOS has not been measured.";

const WINDOWS_PACKAGE = {
  'the packaged application > is one program and one folder, in the folder and in the ZIP':
    'Only the Windows package has the starter and its app folder; this platform builds its own package.',
  'the packaged application > has the key launcher beside the program it starts, naming that program':
    'The key launcher exists only on Windows, which gives security keys to elevated processes alone.',
  'the packaged application > drives the real program in app\\, started by the starter':
    'Only the Windows package has a starter; elsewhere the journey launches the program itself.',
};

const LINUX_PACKAGE = {
  'the packaged application > ships add-ons that load on glibc 2.28':
    'glibc is Linux only.',
  'the packaged application > is an AppImage that needs no libfuse.so.2, and whose desktop entry keeps the sandbox':
    'Only Linux builds an AppImage.',
};

const NETWORK_ON_WINDOWS_AND_LINUX = {
  'the network, before and after it is asked for > is not touched by an application left alone, not even to look for a proxy':
    NETWORK_REASON,
  'the network, before and after it is asked for > is not touched by opening a journal and writing in it, not even for a spelling dictionary':
    NETWORK_REASON,
  "the network, before and after it is asked for > goes through the system's proxy once a person asks for something":
    NETWORK_REASON,
};

export const NOT_APPLICABLE = {
  darwin: {
    ...NETWORK_ON_WINDOWS_AND_LINUX,
    ...sqlitePowerCut(SQLITE_POWER_CUT_NEEDS_LINUX),
    ...WINDOWS_PACKAGE,
    ...LINUX_PACKAGE,
  },
  linux: {
    'the packaged application > is universal: every Mach-O file holds arm64 and x86_64':
      'The Linux package is an x86_64 AppImage; there are no Mach-O files to check.',
    'the packaged application > is ad-hoc signed, validly, and names no team':
      'An AppImage carries no code signature; this checks the macOS bundle only.',
    ...WINDOWS_PACKAGE,
  },
  win32: {
    'a security key that stops answering > holds up nothing else: the journal is read, locks, opens again and quits':
      'The journey stands a named pipe in for the key, which Windows has no file for; there the key is read in a helper process of its own.',
    ...sqlitePowerCut(SQLITE_POWER_CUT_ON_WINDOWS),
    ...LINUX_PACKAGE,
    'the packaged application > is universal: every Mach-O file holds arm64 and x86_64':
      'The Windows package is an x64 ZIP; there are no Mach-O files to check.',
    'the packaged application > is ad-hoc signed, validly, and names no team':
      'Ad-hoc signing is macOS only; the Windows package is unsigned.',
    'where a launch keeps its own files > takes the ordinary quit on SIGTERM, which is what a logout or shutdown sends':
      'Windows has no SIGTERM: Node turns it into the same hard kill as SIGKILL. A logout or shutdown reaches the application as `session-end` instead, which removes the run directory directly (main.ts); that path is not driven by any journey.',
  },
};

export default class NoSkipsReporter {
  #skipped = [];
  #notApplicable = [];

  onTestCaseResult(testCase) {
    try {
      const state = testCase.result()?.state;
      if (state === 'skipped' || state === 'pending') {
        const reason = NOT_APPLICABLE[process.platform]?.[testCase.fullName];
        if (reason === undefined) this.#skipped.push(testCase.fullName);
        else this.#notApplicable.push({ name: testCase.fullName, reason });
      }
    } catch { /* ignored */ }
  }

  onTestRunEnd() {
    for (const { name, reason } of this.#notApplicable) {
      console.error(`[33mnot applicable on ${process.platform}[0m ↓ ${name}
    ${reason}`);
    }
    if (this.#skipped.length === 0) return;

    const shown = this.#skipped.slice(0, 20);
    console.error(
      `\n\x1b[31mGATE INCOMPLETE\x1b[0m — ${String(this.#skipped.length)} case(s) were skipped, ` +
        `so this run did not check what a green gate claims.\n` +
        shown.map((name) => `  \u2193 ${name}`).join('\n') +
        (this.#skipped.length > shown.length
          ? `\n  … and ${String(this.#skipped.length - shown.length)} more`
          : '') +
        `\n\nUsual causes, in order of likelihood:\n` +
        `  • the native addon is not built — \x1b[1mnpm run build:addon\x1b[0m\n` +
        `  • the Electron binary is absent (.npmrc sets ignore-scripts, so\n` +
        `    npm ci never fetches it) — \x1b[1mnode node_modules/electron/install.js\x1b[0m\n` +
        `  • the renderer is not built — \x1b[1mnpm run desktop:build\x1b[0m\n`,
    );
    process.exitCode = 1;
  }
}
