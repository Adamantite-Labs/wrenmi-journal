import { spawnSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, parse } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

if (process.platform !== 'win32') {
  console.error('This is for Windows.');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const load = (p) => import(pathToFileURL(join(root, p)).href);
const { createContainer, createVault, deriveGeometry, loadArgon2id } = await load('packages/container/dist/index.js');
const { VaultSessionManager } = await load('packages/api/dist/index.js');

const run = (cmd, args) => spawnSync(cmd, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, windowsHide: true });
const elevated = run('net', ['session']).status === 0;
const randomBytes = (n) => {
  const b = new Uint8Array(n);
  randomFillSync(b);
  return b;
};
const say = (s) => console.log(s);

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const out = join(root, 'build', 'windows-dates-check', stamp);
mkdirSync(out, { recursive: true });
const path = join(out, 'container');
const drive = parse(path).root.slice(0, 2);
const fs = (run('powershell', ['-NoProfile', '-Command', `(Get-Volume -DriveLetter ${drive[0]}).FileSystemType`]).stdout ?? '').trim();

const DECOY = new TextEncoder().encode('the one I would hand over');
const OTHER = new TextEncoder().encode('the one I write in');
const CHUNK = 64 * 1024;

const dates = () => {
  const s = statSync(path, { bigint: true });
  const iso = (ns) => new Date(Number(ns / 1_000_000n)).toISOString();
  return { modified: iso(s.mtimeNs), changed: iso(s.ctimeNs), accessed: iso(s.atimeNs), created: iso(s.birthtimeNs), m: s.mtimeNs, c: s.ctimeNs, a: s.atimeNs };
};
const extents = () =>
  run('fsutil', ['file', 'queryextents', path])
    .stdout.split(/\r?\n/)
    .map((l) => l.match(/VCN:\s*(0x[0-9a-f]+)\s+Clusters:\s*(0x[0-9a-f]+)\s+LCN:\s*(0x[0-9a-f]+|-1)/i))
    .filter(Boolean)
    .map((m) => ({ vcn: BigInt(m[1]), clusters: BigInt(m[2]), lcn: m[3] === '-1' ? -1n : BigInt(m[3]) }));
const sameExtents = (a, b) => a.length === b.length && a.every((x, i) => x.vcn === b[i].vcn && x.clusters === b[i].clusters && x.lcn === b[i].lcn);
const nextUsn = () => (run('fsutil', ['usn', 'queryjournal', drive]).stdout.match(/Next Usn\s*:\s*(0x[0-9a-f]+)/i) ?? [])[1];
let usnRead = 0;
function usnRecords(from) {
  if (!elevated || from === undefined) return null;
  usnRead += 1;
  const r = run('fsutil', ['usn', 'readjournal', drive, `startusn=${from}`]);
  const text = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  const blocks = text.split(/\r?\n\s*\r?\n/);
  const field = (block, name) => (block.match(new RegExp(`^\\s*${name}\\s*:\\s*(.*)$`, 'im')) ?? [])[1]?.trim();
  const mine = blocks.filter((b) => field(b, 'File name') === 'container');
  writeFileSync(
    join(out, `usn-${String(usnRead)}.txt`),
    `exit ${String(r.status)}, ${String(blocks.length)} blocks from ${from}\n\n${blocks.slice(0, 3).join('\n\n')}\n\n===== records for "container"\n\n${mine.join('\n\n')}\n`,
  );
  if (r.status !== 0) return null;
  return mine.map((b) => ({ time: field(b, 'Time stamp') ?? '?', reason: field(b, 'Reason') ?? '?' }));
}
const changedChunks = (before, after) => {
  let n = 0;
  for (let i = 0; i < after.length; i += CHUNK) if (!before.subarray(i, i + CHUNK).equals(after.subarray(i, i + CHUNK))) n += 1;
  return n;
};
const slotOf = (geometry, offset) =>
  geometry.slots.find((s) => (offset >= s.offset && offset < s.offset + s.regionBytes) || (offset >= s.mirrorOffset && offset < s.mirrorOffset + 4096))?.index ?? -1;
const changedSlots = (geometry, before, after) => {
  const found = new Set();
  for (let i = 0; i < after.length; i += CHUNK) if (!before.subarray(i, i + CHUNK).equals(after.subarray(i, i + CHUNK))) found.add(slotOf(geometry, i));
  return [...found].sort();
};

say(`NTFS dates check: ${path} (${fs}), ${elevated ? 'as administrator' : 'NOT as administrator: the change journal will not be read'}.`);
say('Making a container of 16 MiB slots with two journals…');
writeFileSync(path, createContainer(randomBytes, { regionBytes: 16 * 1024 * 1024 }).bytes);
const argon2id = await loadArgon2id();
await createVault({ path, slot: 0, password: DECOY, argon2id, randomBytes });
await createVault({ path, slot: 2, password: OTHER, argon2id, randomBytes });
const geometry = deriveGeometry(statSync(path).size);
const sessions = new VaultSessionManager(argon2id);
for (const password of [DECOY, OTHER]) {
  await sessions.unlock(path, password);
  await sessions.lock();
}
await sleep(2000);

async function session(name, password, body) {
  say(`  ${name}…`);
  const before = { bytes: readFileSync(path), dates: dates(), extents: extents(), usn: nextUsn() };
  await sleep(1100);
  const handle = await sessions.unlock(path, password);
  const opened = dates();
  const openedBytes = readFileSync(path);
  await body(handle);
  await sessions.lock();
  await sleep(1500);
  const after = { bytes: readFileSync(path), dates: dates(), extents: extents() };
  return {
    name,
    before: before.dates,
    opened,
    after: after.dates,
    openWrote: changedChunks(before.bytes, openedBytes),
    chunks: changedChunks(before.bytes, after.bytes),
    slots: changedSlots(geometry, before.bytes, after.bytes),
    inPlace: sameExtents(before.extents, after.extents),
    runs: after.extents.length,
    usn: usnRecords(before.usn),
  };
}

const results = [];
results.push(
  await session('opened and closed at once (the decoy)', DECOY, async () => {}),
);
results.push(
  await session('opened, read for 30 s, locked (the decoy)', DECOY, async (h) => {
    for (let i = 0; i < 6; i += 1) {
      sessions.require(h).list({});
      await sleep(5000);
    }
  }),
);
results.push(
  await session('edited: 58 new entries over a minute (the other journal)', OTHER, async (h) => {
    for (let i = 0; i < 58; i += 1) {
      sessions.require(h).create({ title: `Entry ${String(i)} ${'words '.repeat(40)}`, bodyState: new Uint8Array(0), tags: [] });
      await sleep(1000);
    }
  }),
);

const control = join(out, 'ordinary');
writeFileSync(control, randomBytes(8 * 1024 * 1024));
const controlBefore = run('fsutil', ['file', 'queryextents', control]).stdout;
{
  const { openSync, writeSync, fsyncSync, closeSync } = await import('node:fs');
  const fd = openSync(control, 'r+');
  writeSync(fd, randomBytes(1024 * 1024), 0, 1024 * 1024, 2 * 1024 * 1024);
  fsyncSync(fd);
  closeSync(fd);
}
const controlInPlace = controlBefore === run('fsutil', ['file', 'queryextents', control]).stdout;

const md = [];
const p = (s = '') => md.push(s);
p(`# NTFS dates check — ${stamp}`);
p();
p(`- ${run('cmd', ['/c', 'ver']).stdout.trim()}; ${fs} on ${drive}; ${elevated ? 'as administrator' : 'not as administrator'}`);
p(`- A container of ${String(geometry.slots.length)} slots, ${(statSync(path).size / 1024 / 1024).toFixed(1)} MiB; journals in slots 0 and 2, each opened once before measuring`);
p();
p('| Session | Opening wrote | Chunks changed (64 KiB) | Slots changed | Modified moved | Change time moved | Written in place |');
p('|---|---|---|---|---|---|---|');
for (const r of results) {
  p(`| ${r.name} | ${String(r.openWrote)} chunks | ${String(r.chunks)} | ${r.slots.join(', ')} | ${r.after.m > r.before.m ? `yes, at ${r.opened.m > r.before.m ? 'opening' : 'the lock'}` : 'no'} | ${r.after.c > r.before.c ? 'yes' : 'no'} | ${r.inPlace ? 'yes' : 'no'} (${String(r.runs)} runs) |`);
}
p();
p(`Control: an ordinary 8 MiB file with one MiB overwritten: ${controlInPlace ? 'stayed in the clusters it had' : 'moved'}.`);
p();
p('## The NTFS change journal, per session');
p();
for (const r of results) {
  p(`### ${r.name}`);
  p();
  if (r.usn === null) p('Not read (not run as administrator).');
  else if (r.usn.length === 0) p('No record.');
  else for (const u of r.usn) p(`- ${u.time}: ${u.reason}`);
  p();
}
p('## Dates, before → after');
p();
for (const r of results) p(`- ${r.name}: modified ${r.before.modified} → ${r.after.modified}; changed ${r.before.changed} → ${r.after.changed}`);
writeFileSync(join(out, 'results.md'), `${md.join('\n')}\n`);
say(`\nDone: ${join(out, 'results.md')}. Nothing was sent anywhere.`);
