#!/usr/bin/env node

import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8'));

const REGISTRY = 'https://registry.npmjs.org/';

const INSTALL_SCRIPT_ALLOWLIST = new Map([
  ['node_modules/fsevents', 'macOS file-watching, optional, dev-only'],
  [
    'node_modules/electron-winstaller',
    'Squirrel.Windows packaging, unreachable from the targets this project builds, dev-only',
  ],
]);

const problems = [];
const note = (msg) => problems.push(msg);

const lock = read('package-lock.json');

if ((lock.lockfileVersion ?? 0) < 3) {
  note(`lockfileVersion is ${lock.lockfileVersion}; v3+ required for complete integrity metadata`);
}

let checked = 0;
for (const [path, meta] of Object.entries(lock.packages ?? {})) {
  if (!path) continue;
  if (meta.link) continue;

  const resolved = meta.resolved;
  if (!resolved) {
    if (!path.startsWith('node_modules/')) continue;
    note(`${path} has no resolved URL`);
    continue;
  }

  checked++;

  if (!resolved.startsWith(REGISTRY)) {
    note(`${path} resolves outside the public registry: ${resolved}`);
  }
  if (!meta.integrity) {
    note(`${path} has no integrity hash`);
  } else if (!meta.integrity.startsWith('sha512-')) {
    note(`${path} uses ${meta.integrity.split('-')[0]} rather than sha512`);
  }
  if (meta.hasInstallScript && !INSTALL_SCRIPT_ALLOWLIST.has(path)) {
    note(
      `${path} runs install scripts and is not allowlisted. ` +
        `If it genuinely needs to build, add it to INSTALL_SCRIPT_ALLOWLIST with a reason.`,
    );
  }
}

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const manifests = ['package.json', ...(lock.packages ? Object.keys(lock.packages) : [])]
  .filter((p) => p === 'package.json' || p.startsWith('packages/') || p.startsWith('apps/'))
  .filter((p) => !p.includes('/node_modules/'))
  .filter((p, i, a) => a.indexOf(p) === i);

for (const manifestPath of manifests) {
  let pkg;
  try {
    pkg = read(manifestPath === 'package.json' ? 'package.json' : `${manifestPath}/package.json`);
  } catch {
    continue;
  }
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const [name, range] of Object.entries(pkg[field] ?? {})) {
      if (range === '*' && field !== 'optionalDependencies' && name.startsWith('@wrenmi/')) {
        continue;
      }
      if (!EXACT.test(range)) {
        note(`${manifestPath} → ${field}.${name} is "${range}"; pin an exact version`);
      }
    }
  }
}

const WORKFLOW_DIR = join(ROOT, '.github/workflows');
if (existsSync(WORKFLOW_DIR)) {
  for (const entry of readdirSync(WORKFLOW_DIR)) {
    if (!/\.ya?ml$/.test(entry)) continue;
    const wf = readFileSync(join(WORKFLOW_DIR, entry), 'utf8');
    for (const m of wf.matchAll(/uses:\s*([^\s@]+)@([^\s#]+)/g)) {
      const [, action, rev] = m;
      if (!/^[0-9a-f]{40}$/.test(rev)) {
        note(
          `.github/workflows/${entry} pins ${action}@${rev}; use a 40-character commit SHA. ` +
            `Tags are mutable and can be repointed at malicious code.`,
        );
      }
    }
  }
}

const addonImages = [
  ...readFileSync(join(ROOT, 'scripts/build-linux-addons.sh'), 'utf8').matchAll(/^\s*BASE="([^"]+)"/gm),
].map((m) => m[1]);
if (addonImages.length < 2) note('scripts/build-linux-addons.sh: expected a pinned BASE for each architecture.');
for (const ref of addonImages) {
  if (!/@sha256:[0-9a-f]{64}$/.test(ref)) note(`scripts/build-linux-addons.sh uses ${ref}; pin the base image by @sha256 digest.`);
}

if (problems.length > 0) {
  console.error('Supply-chain policy violations:\n');
  for (const p of problems) console.error(`  - ${p}`);
  console.error(`\n${problems.length} problem(s). See docs/DEPENDENCIES.md.`);
  process.exit(1);
}

console.log(
  `Supply chain OK: ${checked} packages, all from the public registry with sha512 integrity, ` +
    `${INSTALL_SCRIPT_ALLOWLIST.size} allowlisted install script(s), all direct deps pinned exactly.`,
);
