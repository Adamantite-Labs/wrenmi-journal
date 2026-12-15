import { execFileSync, spawn } from 'node:child_process';
import { existsSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join, sep } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';

import { packageNames } from './package-names.mjs';

const { macApp } = packageNames();

const run = (cmd, args) => {
  try {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 256 * 1024 * 1024 }).trim();
  } catch (error) {
    return typeof error?.stdout === 'string' ? error.stdout.trim() : '';
  }
};

export async function stickCheckMac(given) {
  if (given === undefined || !existsSync(given)) {
    console.error('stick-check: name the stick, as in: npm run stick-check -- /Volumes/STICK');
    process.exit(1);
  }
  const stick = realpathSync(given);
  const info = Object.fromEntries(
    run('diskutil', ['info', stick])
      .split('\n')
      .map((line) => /^\s*([^:]+):\s+(.*)$/.exec(line))
      .filter((m) => m !== null)
      .map(([, k, v]) => [k.trim(), v.trim()]),
  );
  console.log(
    `stick: ${stick}\n  ${info['Device Node'] ?? '?'} ${info['File System Personality'] ?? '?'}, ` +
      `protocol ${info['Protocol'] ?? '?'}, location ${info['Device Location'] ?? '?'}, removable ${info['Removable Media'] ?? '?'}`,
  );
  if (!/external/i.test(info['Device Location'] ?? '') && !/removable/i.test(info['Removable Media'] ?? '')) {
    console.log('  not an external, removable device: this run does not count for the criterion.');
  }

  const app = [stick, ...readdirSync(stick).map((n) => join(stick, n)).filter((p) => { try { return statSync(p).isDirectory(); } catch { return false; } })]
    .flatMap((dir) => { try { return readdirSync(dir).filter((n) => n === macApp).map((n) => join(dir, n)); } catch { return []; } })[0];
  if (app === undefined) {
    console.error(`stick-check: no ${macApp} on the stick (at its top or one folder down). Copy one there first.`);
    process.exit(1);
  }
  const quarantined = run('xattr', ['-p', 'com.apple.quarantine', app]) !== '';
  console.log(`  app: ${app}${quarantined ? ' (quarantined: macOS will translocate it)' : ''}`);

  const tcc = join(homedir(), 'Library', 'Application Support', 'com.apple.TCC', 'TCC.db');
  const permissions = () => run('sqlite3', [tcc, "select service || ' ' || auth_value from access where client = 'dev.wrenmi.journal' order by service"]);
  const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
  const launchRecords = () => run(lsregister, ['-dump']).split('\n').filter((l) => l.includes(stick)).length;
  const recents = join(homedir(), 'Library', 'Application Support', 'com.apple.sharedfilelist');
  const canReadRecents = run('ls', [recents]) !== '';
  if (!canReadRecents) console.log('  cannot read the recent-items store: give this terminal Full Disk Access, or that line means nothing.');
  const permissionsBefore = permissions();
  const launchBefore = launchRecords();

  const started = Math.floor(Date.now() / 1000) - 1;
  console.log('\nStarting Wrenmi Journal. Create or open a container on the stick, write, lock, quit (Cmd+Q).\n');
  const opened = spawn('open', ['-W', '-n', app], { stdio: 'inherit' });
  await new Promise((done) => opened.on('exit', done));
  await wait(3000);

  const cache = run('getconf', ['DARWIN_USER_CACHE_DIR']);
  const roots = [...new Set([homedir(), tmpdir(), cache, '/private/tmp', '/private/var/tmp'].filter((r) => r && existsSync(r)).map((r) => realpathSync(r)))];
  const written = [];
  for (const root of roots) {
    const out = run('find', [root, '-xdev', '-newermt', `@${String(started)}`, '(', '-type', 'f', '-o', '-type', 'd', ')', '-print']);
    for (const path of out.split('\n')) {
      if (path === '' || path === root || path.startsWith(stick + sep)) continue;
      written.push(path);
    }
  }
  const allowed = (p) => /\/Preferences\/dev\.wrenmi\.app\.plist$/.test(p) || /\/dev\.wrenmi\.app(\.helper)?(\/|$)/.test(p);
  const named = (p) => /wrenmi/i.test(p.split(sep).pop() ?? '') || /\/dev\.wrenmi\./.test(p);

  console.log('\n── stick-check report (macOS) ─────────────────────────────');
  const ours = written.filter((p) => named(p) && !allowed(p));
  const os = written.filter(allowed);
  const other = written.filter((p) => !named(p) && !allowed(p));
  console.log(`Named after the application, outside the stick: ${ours.length === 0 ? 'none' : ''}`);
  for (const p of ours) console.log(`  ✗ ${p}`);
  console.log(`Expected (defaults file, Metal shader cache): ${os.length === 0 ? 'none' : ''}`);
  for (const p of os.slice(0, 8)) console.log(`  · ${p}`);
  console.log(`Anything else changed outside the stick during the run (${String(other.length)}), for a person to judge:`);
  for (const p of other.slice(0, 60)) console.log(`  ? ${p}`);
  if (other.length > 60) console.log(`  … and ${String(other.length - 60)} more`);

  const permissionsAfter = permissions();
  console.log(
    `Privacy database, rows for dev.wrenmi.journal: ${permissionsAfter === '' ? 'none' : permissionsAfter === permissionsBefore ? `unchanged (${permissionsAfter.replace(/\n/g, ', ')})` : `✗ changed: ${permissionsAfter.replace(/\n/g, ', ')}`}`,
  );
  const launchAfter = launchRecords();
  console.log(`LaunchServices lines naming the stick: ${String(launchAfter)}${launchAfter > launchBefore ? ' (new; expected)' : ''}`);

  const made = run('find', [stick, '-newermt', `@${String(started)}`, '-type', 'f', '-size', '+1M', '-not', '-path', '*/.*']).split('\n').filter(Boolean);
  for (const file of made) {
    const name = basename(file);
    const tags = run('xattr', [file]).split('\n').filter(Boolean);
    console.log(`On the stick: ${name}, attributes: ${tags.length === 0 ? 'none' : tags.join(', ')}`);
    if (canReadRecents) {
      const listing = run('grep', ['-rla', '--', name, recents]);
      console.log(`  recent-items store naming it: ${listing === '' ? 'none' : `✗ ${listing.split('\n').length} file(s)`}`);
    }
  }
  if (made.length === 0) console.log('On the stick: no file over 1 MB written during the run (was a container made or opened there?)');

  const since = new Date(started * 1000).toISOString().replace('T', ' ').slice(0, 19);
  const logLines = run('log', ['show', '--start', since, '--style', 'compact', '--predicate', 'process BEGINSWITH "Wrenmi Journal"']).split('\n').length - 1;
  console.log(`Unified log lines from the application's processes: ${String(Math.max(0, logLines))} (expected)`);
  console.log('Not read here, expected: knowledgeC.db, and the policy database row (needs root).');
}

if (process.argv[1] !== undefined && import.meta.url === `file://${realpathSync(process.argv[1])}`) {
  await stickCheckMac(process.argv[2]);
}
