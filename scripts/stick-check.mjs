import { execFileSync, spawn } from 'node:child_process';
import { accessSync, chmodSync, constants, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};

if (process.platform === 'darwin') {
  const { stickCheckMac } = await import('./stick-check-mac.mjs');
  await stickCheckMac(process.argv[2]);
  process.exit(0);
}
if (process.platform !== 'linux') {
  console.error('stick-check: Linux and macOS only.');
  process.exit(1);
}
const given = process.argv[2];
if (given === undefined || !existsSync(given)) {
  console.error('stick-check: name the stick, as in: npm run stick-check -- /run/media/you/STICK');
  process.exit(1);
}
const stick = realpathSync(given);
const [source, fstype, options] = run('findmnt', ['-no', 'SOURCE,FSTYPE,OPTIONS', '-T', stick]).split(/\s+/);
const disk = run('lsblk', ['-no', 'PKNAME', source]) || source.replace('/dev/', '');
const [removable, hotplug, transport] = run('lsblk', ['-dno', 'RM,HOTPLUG,TRAN', `/dev/${disk.split('\n')[0]}`]).split(/\s+/);
console.log(`stick: ${stick}\n  ${source} ${fstype}, ${options}\n  removable=${removable} hotplug=${hotplug} transport=${transport ?? '?'}`);
if (removable !== '1' && hotplug !== '1') {
  console.log('  not a removable device: this run does not count for the criterion.');
}

const image = readdirSync(stick).find((name) => name.endsWith('.AppImage'));
if (image === undefined) {
  console.error('stick-check: no .AppImage on the stick. Copy one there first.');
  process.exit(1);
}

const appImage = join(stick, image);
try {
  chmodSync(appImage, 0o755);
} catch { /* ignored */ }
try {
  accessSync(appImage, constants.X_OK);
} catch {
  const why = /(^|,)noexec(,|$)/.test(options)
    ? 'the stick is mounted noexec'
    : /(^|,)showexec(,|$)/.test(options)
      ? `it is ${fstype} (FAT), which Linux lets run only .exe, .com and .bat files`
      : 'the file cannot be made executable on this mount';
  console.error(`\nstick-check: the AppImage cannot run from this stick: ${why}.`);
  console.error('  Format the stick as exFAT (in Disks: Format Partition, Type: Other, exFAT) and copy it again.');
  process.exit(1);
}

const keyring = () => run('secret-tool', ['search', '--all', 'application', 'Wrenmi Journal']);
const xbel = join(homedir(), '.local', 'share', 'recently-used.xbel');
const recent = () =>
  (existsSync(xbel) ? readFileSync(xbel, 'utf8').split('<bookmark ').slice(1) : [])
    .filter((b) => b.includes(`file://${encodeURI(stick)}`))
    .map((b) => ({
      href: decodeURI(/href="([^"]*)"/.exec(b)?.[1] ?? ''),
      by: [...b.matchAll(/application name="([^"]*)"[^>]*modified="([^"]*)"/g)].map(([, name, at]) => ({ name, at: Date.parse(at) / 1000 })),
    }));
const keyringBefore = keyring();
const recentBefore = recent();

const started = Math.floor(Date.now() / 1000) - 1;
console.log(`\nStarting ${image}. Create or open a container on the stick, write, lock, quit.\n`);
const app = spawn(appImage, [], { cwd: stick, stdio: 'inherit' });
await new Promise((done) => app.on('exit', done));
await wait(2000);

const roots = [...new Set([homedir(), tmpdir(), '/tmp', '/var/tmp', process.env['XDG_RUNTIME_DIR']].filter((r) => r && existsSync(r)))];
const written = [];
for (const root of roots) {
  const out = run('find', [root, '-xdev', '-newermt', `@${String(started)}`, '(', '-type', 'f', '-o', '-type', 'd', ')', '-print']);
  for (const path of out.split('\n')) {
    if (path === '' || path === root || path === stick || path.startsWith(stick + sep)) continue;
    written.push(path);
  }
}
const allowed = (path) => /\/\.mount_[^/]*/.test(path);
const named = (path) => /wrenmi/i.test(path.split(sep).pop() ?? '');

console.log('\n── stick-check report ─────────────────────────────────────');
const ours = written.filter((p) => named(p) && !allowed(p));
const os = written.filter(allowed);
const other = written.filter((p) => !named(p) && !allowed(p));
console.log(`Named after the application, outside the stick: ${ours.length === 0 ? 'none' : ''}`);
for (const p of ours) console.log(`  ✗ ${p}`);
console.log(`Expected (the AppImage's FUSE mount), still present: ${os.length === 0 ? 'none' : ''}`);
for (const p of os.slice(0, 5)) console.log(`  · ${p}`);
console.log(`Anything else changed outside the stick during the run (${String(other.length)}), for a person to judge:`);
for (const p of other.slice(0, 60)) console.log(`  ? ${p}`);
if (other.length > 60) console.log(`  … and ${String(other.length - 60)} more`);
const keyringAfter = keyring();
console.log(`OS keyring, application=Wrenmi Journal: ${keyringAfter === '' ? 'nothing' : keyringAfter === keyringBefore ? 'unchanged, but not empty' : '✗ new items'}`);
const touched = recent().filter((entry) => entry.by.some((b) => b.at >= started));
console.log(`recently-used.xbel, entries for the stick written during the run: ${touched.length === 0 ? 'none' : ''}`);
for (const entry of touched) console.log(`  ✗ ${entry.href} (by ${entry.by.map((b) => b.name).join(', ')})`);
if (recentBefore.length > 0) console.log(`  (${String(recentBefore.length)} older entr${recentBefore.length === 1 ? 'y' : 'ies'} for the stick, from before the run: not this run's)`);
const journal = run('journalctl', ['--user', '--since', `@${String(started)}`, '--no-pager', '-q']).split('\n').filter((l) => /wrenmi/i.test(l));
console.log(`journald lines naming the application: ${String(journal.length)} (expected)`);
console.log('Shell history is written when the shell exits (expected).');
