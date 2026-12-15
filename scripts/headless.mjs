import { spawn, spawnSync } from 'node:child_process';

const screenArg = process.argv[2]?.startsWith('--screen=') ? process.argv[2].slice('--screen='.length) : undefined;
if (screenArg !== undefined && !/^\d{3,5}x\d{3,5}$/.test(screenArg)) {
  console.error(`scripts/headless.mjs: --screen takes WIDTHxHEIGHT, not ${screenArg}`);
  process.exit(2);
}
const command = process.argv.slice(screenArg === undefined ? 2 : 3);
if (command.length === 0) {
  console.error('scripts/headless.mjs: nothing to run. Usage: node scripts/headless.mjs <command> [args...]');
  process.exit(2);
}

function findXvfbRun() {
  if (process.platform !== 'linux') return null;
  const which = spawnSync('sh', ['-c', 'command -v xvfb-run'], { encoding: 'utf8' });
  const path = which.stdout?.trim();
  return which.status === 0 && path ? path : null;
}

const xvfbRun = findXvfbRun();

if (process.platform === 'linux' && xvfbRun === null) {
  console.warn(
    '\n  ! xvfb-run not found — the Electron windows will appear on screen.\n' +
      '    Install it to run these off-screen:\n' +
      '      Fedora/RHEL   sudo dnf install xorg-x11-server-Xvfb\n' +
      '      Debian/Ubuntu sudo apt install xvfb\n',
  );
}

const [file, args] =
  xvfbRun !== null
    ? [xvfbRun, ['-a', '-s', `-screen 0 ${screenArg ?? '1920x1080'}x24`, ...command]]
    : process.platform === 'darwin'
      ? ['/usr/bin/caffeinate', ['-d', '-i', ...command]]
      : [command[0], command.slice(1)];

const env = { ...process.env };
if (process.platform === 'darwin' || process.platform === 'win32') env.WRENMI_TEST_WINDOWS = 'background';

let awake = null;
if (process.platform === 'win32') {
  const hold = [
    "Add-Type -Namespace Wj -Name Power -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);';",
    '[void][Wj.Power]::SetThreadExecutionState([uint32]2147483651);',
    `Wait-Process -Id ${String(process.pid)} -ErrorAction SilentlyContinue`,
  ].join(' ');
  awake = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', hold], { stdio: 'ignore' });
  awake.on('error', () => undefined);
}
if (xvfbRun !== null) {
  delete env.WAYLAND_DISPLAY;
  delete env.XDG_SESSION_TYPE;
  delete env.ELECTRON_OZONE_PLATFORM_HINT;
}

const child = spawn(file, args, { stdio: 'inherit', env });

child.on('exit', (code, signal) => {
  awake?.kill();
  process.exit(signal ? 1 : (code ?? 1));
});
child.on('error', (error) => {
  console.error(`scripts/headless.mjs: could not run ${file}: ${error.message}`);
  process.exit(1);
});
