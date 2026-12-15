#!/usr/bin/env node
// Compares the C libraries pinned in fetch-native-deps.sh with their newest upstream versions.
// Writes a Markdown report to the file given as the first argument, or to stdout.

import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const { fetch } = globalThis;
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const script = readFileSync(join(root, 'scripts', 'fetch-native-deps.sh'), 'utf8');

const assigned = (name) => {
  const value = new RegExp(`^${name}="([^"]+)"$`, 'm').exec(script)?.[1];
  if (!value) throw new Error(`${name} not found in fetch-native-deps.sh`);
  return value;
};
const fetched = (name) => {
  const value = new RegExp(`^fetch ${name} "([^"]+)"`, 'm').exec(script)?.[1];
  if (!value) throw new Error(`fetch ${name} not found in fetch-native-deps.sh`);
  return value;
};

const headers = { accept: 'application/vnd.github+json', 'user-agent': 'native-versions-check' };
if (process.env.GITHUB_TOKEN) headers.authorization = `Bearer ${process.env.GITHUB_TOKEN}`;

async function github(path) {
  const response = await fetch(`https://api.github.com/${path}`, { headers });
  if (!response.ok) throw new Error(`GitHub ${path}: ${response.status}`);
  return response.json();
}
const latestRelease = async (repo) => (await github(`repos/${repo}/releases/latest`)).tag_name.replace(/^v/, '');

const numeric = (a, b) => {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < Math.max(x.length, y.length); i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) - (y[i] ?? 0);
  return 0;
};

const libraries = [
  {
    name: 'Argon2',
    pinned: assigned('ARGON2_VERSION'),
    newest: async () => {
      const tags = await github('repos/P-H-C/phc-winner-argon2/tags?per_page=100');
      return tags.map((tag) => tag.name).filter((name) => /^\d{8}$/.test(name)).sort().at(-1);
    },
  },
  {
    name: 'ctaes (commit)',
    pinned: assigned('CTAES_VERSION'),
    newest: async () => (await github('repos/bitcoin-core/ctaes/commits/master')).sha,
  },
  {
    name: 'SQLite3MultipleCiphers',
    pinned: assigned('SQLITE_VERSION').split('-')[0],
    newest: () => latestRelease('utelle/SQLite3MultipleCiphers'),
  },
  {
    name: 'libfido2',
    pinned: fetched('libfido2'),
    newest: async () => {
      const tags = await github('repos/Yubico/libfido2/tags?per_page=100');
      return tags.map((tag) => tag.name).filter((name) => /^\d+\.\d+\.\d+$/.test(name)).sort(numeric).at(-1);
    },
  },
  { name: 'libcbor', pinned: fetched('libcbor'), newest: () => latestRelease('PJK/libcbor') },
  {
    name: 'LibreSSL',
    pinned: fetched('libressl'),
    newest: async () => {
      const response = await fetch('https://ftp.openbsd.org/pub/OpenBSD/LibreSSL/', { headers: { 'user-agent': headers['user-agent'] } });
      if (!response.ok) throw new Error(`LibreSSL listing: ${response.status}`);
      const versions = [...(await response.text()).matchAll(/libressl-(\d+\.\d+\.\d+)\.tar\.gz/g)].map((m) => m[1]);
      return [...new Set(versions)].sort(numeric).at(-1);
    },
  },
  { name: 'zlib', pinned: fetched('zlib'), newest: () => latestRelease('madler/zlib') },
];

const rows = [];
let newer = 0;
let failed = 0;
for (const library of libraries) {
  try {
    const newest = await library.newest();
    const behind = newest !== undefined && newest !== library.pinned;
    if (behind) newer++;
    rows.push(`| ${library.name} | \`${library.pinned}\` | \`${newest ?? '?'}\` | ${behind ? '**newer**' : 'up to date'} |`);
  } catch (error) {
    failed++;
    rows.push(`| ${library.name} | \`${library.pinned}\` | ? | could not check: ${error.message} |`);
  }
}

const report = [
  'The C libraries pinned in `scripts/fetch-native-deps.sh`, against their newest versions.',
  '',
  '| Library | Pinned | Newest | |',
  '|---|---|---|---|',
  ...rows,
  '',
  'Decide each newer version by the three questions in the release policy: is it in the package, can something',
  'from outside reach it, is it being used already.',
  '',
].join('\n');

if (process.argv[2]) writeFileSync(process.argv[2], report);
else process.stdout.write(report);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `newer=${newer}\nfailed=${failed}\n`);
console.error(`check-native-versions: ${newer} newer, ${failed} not checked`);
