import { Buffer } from 'node:buffer';
import { spawnSync } from 'node:child_process';
import { closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, writeFileSync } from 'node:fs';
import { homedir, hostname, tmpdir, userInfo } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

import { packageNames } from './package-names.mjs';

if (process.platform !== 'win32') {
  console.error('This is for Windows. Linux: stick-check.mjs; macOS: stick-check-mac.mjs.');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const { productName, windowsProgram: program } = packageNames();
const appFolder = process.argv[2] === undefined ? undefined : resolve(process.argv[2]);
if (appFolder === undefined || !existsSync(join(appFolder, program))) {
  console.error(`Usage: node scripts\\stick-check-windows.mjs <the folder on the stick holding ${program}>`);
  process.exit(2);
}
const stick = parse(appFolder).root;
const drive = stick.slice(0, 2);

const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
const elevated = run('net', ['session']).status === 0;
if (!elevated) {
  console.error('Open the terminal with "Run as administrator" and run this again: Prefetch, Amcache, the event logs and the stick\'s journal need it.');
  process.exit(2);
}

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = join(root, 'build', 'stick-check-windows', stamp);
mkdirSync(out, { recursive: true });

const home = homedir();
const user = userInfo().username;
const computer = hostname();
const sid = (run('whoami', ['/user', '/fo', 'csv', '/nh']).stdout.split(',')[1] ?? '').replace(/"/g, '').trim();
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const anon = (text) => {
  let t = text;
  for (const [from, to] of [
    [home, '~'],
    [home.replaceAll('\\', '/'), '~'],
    ...(sid ? [[sid, '<sid>']] : []),
    [computer, '<computer>'],
    [user, '<user>'],
  ]) {
    if (from) t = t.replace(new RegExp(escape(from), 'gi'), to);
  }
  return t;
};

const NAMES = [...new Set(['wrenmi', productName.toLowerCase(), 'key-access', basename(appFolder).toLowerCase()])];
const namesApp = (s) => {
  const l = s.toLowerCase();
  return NAMES.some((n) => n.length > 2 && l.includes(n));
};
function contentNames(path, names) {
  let fd;
  try {
    fd = openSync(path, 'r');
    const buf = Buffer.alloc(2 * 1024 * 1024);
    const n = readSync(fd, buf, 0, buf.length, 0);
    const bytes = buf.subarray(0, n);
    const ascii = bytes.toString('latin1').toLowerCase();
    const wide = bytes.toString('utf16le').toLowerCase();
    return names.filter((name) => ascii.includes(name) || wide.includes(name));
  } catch {
    return null;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

const SKIP = [
  root,
].map((p) => p.toLowerCase());

function walk(dir, into) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    const path = join(dir, e.name);
    if (SKIP.some((s) => path.toLowerCase().startsWith(s))) continue;
    let st;
    try {
      st = lstatSync(path);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    if (st.isDirectory()) {
      into.set(path, { dir: true, size: 0, mtime: st.mtimeMs });
      walk(path, into);
    } else into.set(path, { dir: false, size: st.size, mtime: st.mtimeMs });
  }
}

const env = (name) => process.env[name] ?? '';
const volumes = JSON.parse(
  run('powershell', ['-NoProfile', '-Command', '@(Get-Volume | Where-Object DriveLetter | Select-Object DriveLetter, DriveType, FileSystemType) | ConvertTo-Json -Compress']).stdout || '[]',
);
const fsOf = (d) => volumes.find((v) => `${String(v.DriveLetter)}:` === d.slice(0, 2).toUpperCase())?.FileSystemType ?? 'unknown';
const sticks = [...new Set([stick.toUpperCase(), ...volumes.filter((v) => v.DriveType === 'Removable').map((v) => `${String(v.DriveLetter)}:\\`)])];
const FILE_ROOTS = [
  env('APPDATA'),
  env('LOCALAPPDATA'),
  tmpdir(),
  join(home, 'Desktop'),
  join(home, 'Documents'),
  join(home, 'Downloads'),
  join(home, 'Pictures'),
  join(env('SystemRoot'), 'Prefetch'),
  join(env('SystemRoot'), 'AppCompat', 'Programs'),
  join(env('SystemRoot'), 'Temp'),
  ...sticks,
].filter((p) => p && existsSync(p));

function photographFiles() {
  const all = new Map();
  for (const r of FILE_ROOTS) walk(r, all);
  try {
    for (const e of readdirSync(home, { withFileTypes: true })) {
      const path = join(home, e.name);
      try {
        const st = lstatSync(path);
        if (!all.has(path)) all.set(path, { dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, mtime: st.mtimeMs });
      } catch { /* ignored */ }
    }
  } catch { /* ignored */ }
  return all;
}

const REGISTRY = [
  'HKCU\\Software',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UserAssist',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\RecentDocs',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\ComDlg32',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\FeatureUsage',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\MountPoints2',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Search',
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\BagMRU',
  'HKCU\\Software\\Microsoft\\Windows\\Shell\\Bags',
  'HKCU\\Software\\Classes\\Local Settings\\Software\\Microsoft\\Windows\\Shell',
  'HKCU\\Software\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications',
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartPage2',
  'HKLM\\SYSTEM\\CurrentControlSet\\Services\\bam\\State\\UserSettings',
  'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\AppCompatFlags',
];
const rot13 = (s) => s.replace(/[a-z]/gi, (c) => String.fromCharCode(((c.charCodeAt(0) - (c <= 'Z' ? 65 : 97) + 13) % 26) + (c <= 'Z' ? 65 : 97)));

function photographRegistry() {
  const lines = new Set();
  for (const key of REGISTRY) {
    const recursive = key !== 'HKCU\\Software';
    const r = run('reg', ['query', key, ...(recursive ? ['/s'] : [])]);
    let current = key;
    for (const raw of (r.stdout ?? '').split(/\r?\n/)) {
      const line = raw.trimEnd();
      if (line === '') continue;
      if (/^HKEY_/.test(line)) {
        current = line;
        lines.add(`${line}`);
      } else lines.add(`${current} :: ${line.trim()}`);
    }
  }
  return lines;
}

const LOGS = [
  'Application',
  'System',
  'Security',
  'Microsoft-Windows-WebAuthN/Operational',
  'Microsoft-Windows-Windows Defender/Operational',
  'Microsoft-Windows-SmartScreen/Debug',
  'Microsoft-Windows-Application-Experience/Program-Telemetry',
  'Microsoft-Windows-Shell-Core/Operational',
  'Microsoft-Windows-Kernel-PnP/Configuration',
  'Microsoft-Windows-AppModel-Runtime/Admin',
];

function eventsSince(iso) {
  const found = [];
  for (const log of LOGS) {
    const r = run('wevtutil', ['qe', log, `/q:*[System[TimeCreated[@SystemTime>='${iso}']]]`, '/f:text']);
    if (r.status !== 0) {
      found.push({ log, count: null, text: '' });
      continue;
    }
    const text = r.stdout ?? '';
    const count = (text.match(/^Event\[\d+\]/gm) ?? []).length;
    found.push({ log, count, text });
  }
  return found;
}

const stickFs = fsOf(stick);
const nextUsn = () => (run('fsutil', ['usn', 'queryjournal', drive]).stdout.match(/Next Usn\s*:\s*(0x[0-9a-f]+)/i) ?? [])[1];

const processesNamingApp = () =>
  run('tasklist', ['/fo', 'csv', '/nh'])
    .stdout.split(/\r?\n/)
    .map((l) => l.split(',')[0]?.replace(/"/g, '') ?? '')
    .filter((n) => namesApp(n));

const say = (s) => console.log(s);
say(`\nStick check, Windows. The application: ${appFolder} (${stickFs} stick ${stick}).`);
say('Photographing the computer before the run (a minute or two)…');
const beforeIso = new Date(Date.now() - 1000).toISOString();
const filesBefore = photographFiles();
const regBefore = photographRegistry();
const usnBefore = stickFs === 'NTFS' ? nextUsn() : undefined;
say(`  ${String(filesBefore.size)} files and folders, ${String(regBefore.size)} registry lines.`);

const rl = createInterface({ input: process.stdin, output: process.stdout });
say(`
Now, on your own:
  1. In File Explorer open ${appFolder} and double-click ${program}.
  2. Open a journal on a stick (or create one there), with your security key.
     Windows asks for permission: click Yes. Then the PIN and touches in the app.
  3. Write a line in an entry, lock the journal, and quit the application.
`);
await rl.question('When the application has quit, press Enter here. ');
const journal = (await rl.question('The journal file\'s name, e.g. STICK-CONTAINER (Enter if unsure): ')).trim();
rl.close();
if (journal) NAMES.push(journal.toLowerCase());

say('Waiting 20 seconds for the run\'s clean-up to finish, then photographing again…');
await sleep(20_000);
const filesAfter = photographFiles();
const regAfter = photographRegistry();
const events = eventsSince(beforeIso);
const stillRunning = processesNamingApp();

const added = [];
const changed = [];
const removed = [];
for (const [path, a] of filesAfter) {
  const b = filesBefore.get(path);
  if (b === undefined) added.push(path);
  else if (!a.dir && (a.size !== b.size || a.mtime !== b.mtime)) changed.push(path);
}
for (const path of filesBefore.keys()) if (!filesAfter.has(path)) removed.push(path);

const onStick = (p) => sticks.some((x) => p.toLowerCase().startsWith(x.toLowerCase()));
const lower = NAMES.map((n) => n.toLowerCase()).filter((n) => n.length > 2);
const naming = [];
for (const path of [...added, ...changed]) {
  const meta = filesAfter.get(path);
  const byName = namesApp(path) || (journal && path.toLowerCase().includes(journal.toLowerCase()));
  const byContent = !meta.dir && meta.size <= 2 * 1024 * 1024 && !onStick(path) ? contentNames(path, lower) : null;
  if (byName || (byContent && byContent.length > 0)) {
    naming.push({ path, how: byName ? 'name' : `contents (${byContent.join(', ')})`, added: added.includes(path) });
  }
}

const regAdded = [...regAfter].filter((l) => !regBefore.has(l));
const regRemoved = [...regBefore].filter((l) => !regAfter.has(l));
const regNaming = regAdded.filter((l) => {
  const decoded = l.includes('UserAssist') ? rot13(l) : l;
  return namesApp(decoded) || (journal && decoded.toLowerCase().includes(journal.toLowerCase()));
});

const group = (paths) => {
  const counts = new Map();
  for (const p of paths) {
    const parts = anon(p).split('\\');
    const key = parts.slice(0, Math.min(parts.length - 1, 5)).join('\\');
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1]);
};

let usnText = '';
if (usnBefore !== undefined) {
  const r = run('fsutil', ['usn', 'readjournal', drive, `startusn=${String(BigInt(usnBefore))}`, 'csv']);
  usnText = r.stdout ?? '';
}
const usnNames = new Map();
for (const line of usnText.split(/\r?\n/).filter((l) => /^\d+,/.test(l))) {
  const cols = line.match(/("([^"]*)"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, '').replace(/^"|"$/g, '')) ?? [];
  const name = cols[1];
  const reason = cols[4] ?? '';
  if (!name) continue;
  const set = usnNames.get(name) ?? new Set();
  for (const r of reason.split('|')) if (r.trim()) set.add(r.trim());
  usnNames.set(name, set);
}

const md = [];
const p = (s = '') => md.push(anon(s));
p(`# Stick check, Windows — ${stamp}`);
p();
const ver = run('cmd', ['/c', 'ver']).stdout.trim();
p(`- ${ver}, ${process.arch}; branch \`${run('git', ['-C', root, 'branch', '--show-current']).stdout.trim()}\` at \`${run('git', ['-C', root, 'rev-parse', '--short', 'HEAD']).stdout.trim()}\``);
p(`- The application: \`${appFolder}\`, on a ${stickFs} stick (\`${stick}\`); sticks watched: ${sticks.map((x) => `\`${x}\` (${fsOf(x)})`).join(', ')}`);
p(`- Photographed: ${String(FILE_ROOTS.length)} places (${FILE_ROOTS.map((r) => `\`${r}\``).join(', ')}), the home folder's top level, ${String(REGISTRY.length)} registry keys, ${String(LOGS.length)} event logs`);
p(`- Searched for: ${lower.map((n) => `\`${n}\``).join(', ')}`);
p();
p('## Outside the stick, naming the application');
p();
const outside = naming.filter((n) => !onStick(n.path));
if (outside.length === 0) p('Nothing among the files.');
for (const n of outside) p(`- ${n.added ? 'new' : 'changed'}: \`${n.path}\` — by ${n.how}`);
p();
p('### Registry entries added that name it');
p();
if (regNaming.length === 0) p('None.');
for (const l of regNaming) p(`- \`${l.includes('UserAssist') ? `${l}  →  ${rot13(l.split(' :: ')[1] ?? '')}` : l}\``);
p();
p('### Event log entries that name it');
p();
let anyEvent = false;
for (const e of events) {
  if (e.count === null) continue;
  const blocks = e.text.split(/(?=^Event\[\d+\])/m).filter((b) => namesApp(b) || (journal && b.toLowerCase().includes(journal.toLowerCase())));
  if (blocks.length === 0) continue;
  anyEvent = true;
  p(`- **${e.log}**: ${String(blocks.length)} of ${String(e.count)} new events`);
  for (const b of blocks.slice(0, 5)) {
    const id = (b.match(/Event ID:\s*(\d+)/) ?? [])[1];
    const task = (b.match(/Task:\s*(.*)/) ?? [])[1]?.trim();
    const hit = b.split(/\r?\n/).find((l) => namesApp(l))?.trim() ?? '';
    p(`  - event ${id ?? '?'} (${task ?? ''}): \`${hit.slice(0, 200)}\``);
  }
}
if (!anyEvent) p('None.');
p();
p('### Still running after the application quit');
p();
p(stillRunning.length === 0 ? 'Nothing.' : stillRunning.map((n) => `- \`${n}\``).join('\n'));
p();
p("### The run's own folder");
p();
const runDirs = [...filesAfter.keys()].filter((path) => /\\wrenmi-[A-Za-z0-9]{6}$/.test(path));
p(runDirs.length === 0 ? 'Gone.' : runDirs.map((d) => `- **left:** \`${d}\``).join('\n'));
p();
p('## On the stick');
p();
const stickChanges = [...added, ...changed].filter(onStick);
for (const path of stickChanges) p(`- ${added.includes(path) ? 'new' : 'changed'}: \`${path}\``);
if (stickChanges.length === 0) p('No file changed on the stick.');
for (const path of removed.filter(onStick)) p(`- removed: \`${path}\``);
if (usnBefore !== undefined) {
  p();
  p(`NTFS's change journal on the stick recorded ${String(usnNames.size)} names during the run:`);
  p();
  for (const [name, reasons] of [...usnNames].slice(0, 80)) p(`- \`${name}\`: ${[...reasons].join(', ')}`);
} else p(`\nThe stick is ${stickFs}: it keeps no change journal.`);
p();
p('## Everything else that changed outside the stick (other programs too)');
p();
p(`${String(added.filter((x) => !onStick(x)).length)} new, ${String(changed.filter((x) => !onStick(x)).length)} changed, ${String(removed.filter((x) => !onStick(x)).length)} removed, by folder:`);
p();
for (const [k, n] of group([...added, ...changed].filter((x) => !onStick(x))).slice(0, 40)) p(`- ${String(n)} \`${k}\``);
p();
p(`Registry: ${String(regAdded.length)} lines added, ${String(regRemoved.length)} gone. Event logs: ${events.map((e) => `${e.log.split('/')[0].replace('Microsoft-Windows-', '')} ${e.count === null ? '–' : String(e.count)}`).join(', ')}.`);
p();
p('The full lists are beside this file: files.txt, registry.txt, events.txt.');

writeFileSync(join(out, 'results.md'), `${md.join('\n')}\n`);
writeFileSync(
  join(out, 'files.txt'),
  anon(
    [
      ...added.map((x) => `+ ${x}`),
      ...changed.map((x) => `~ ${x}`),
      ...removed.map((x) => `- ${x}`),
    ].join('\n'),
  ),
);
writeFileSync(join(out, 'registry.txt'), anon([...regAdded.map((l) => `+ ${l.includes('UserAssist') ? `${l}  [${rot13(l)}]` : l}`), ...regRemoved.map((l) => `- ${l}`)].join('\n')));
writeFileSync(join(out, 'events.txt'), anon(events.map((e) => `===== ${e.log} (${e.count === null ? 'unreadable' : String(e.count)})\n${e.text}`).join('\n')));
say(`\nDone. The report: ${join(out, 'results.md')}`);
say('Nothing has been sent anywhere.');
