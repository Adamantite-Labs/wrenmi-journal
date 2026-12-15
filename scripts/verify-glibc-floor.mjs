#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const FLOOR = '2.28';

const cmp = (a, b) => {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
};

function symbolTable(file) {
  for (const [bin, args] of [
    ['objdump', ['-T', file]],
    ['readelf', ['--wide', '--dyn-syms', file]],
  ]) {
    try {
      return execFileSync(bin, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
    } catch { /* ignored */ }
  }
  return null;
}

if (process.platform !== 'linux') {
  console.log(`glibc floor check skipped: not Linux (${process.platform})`);
  process.exit(0);
}

const files = process.argv.slice(2);
if (files.length === 0) {
  console.error('usage: verify-glibc-floor.mjs <artifact> [...]');
  process.exit(2);
}

let failed = 0;

for (const file of files) {
  if (!existsSync(file)) {
    console.error(`  MISSING  ${file}`);
    failed++;
    continue;
  }

  const table = symbolTable(file);
  if (table === null) {
    console.error(`  SKIP     ${file} — neither objdump nor readelf is available`);
    failed++;
    continue;
  }

  const versions = [...new Set([...table.matchAll(/GLIBC_(\d+(?:\.\d+)+)/g)].map((m) => m[1]))];
  if (versions.length === 0) {
    console.log(`  ok       ${file} — no versioned glibc symbols`);
    continue;
  }

  const highest = versions.sort(cmp).at(-1);
  if (cmp(highest, FLOOR) > 0) {
    const offenders = [...new Set(
      table
        .split('\n')
        .filter((l) => l.includes(`GLIBC_${highest}`))
        .map((l) => l.trim().split(/\s+/).at(-1))
        .filter(Boolean),
    )].slice(0, 6);

    console.error(
      `  FAIL     ${file}\n` +
        `           requires GLIBC_${highest}, floor is GLIBC_${FLOOR}\n` +
        `           pulled in by: ${offenders.join(', ')}\n` +
        `           build inside the pinned image (npm run build:linux-addons), not on the host`,
    );
    failed++;
  } else {
    console.log(`  ok       ${file} — highest GLIBC_${highest} <= floor GLIBC_${FLOOR}`);
  }
}

if (failed > 0) {
  console.error(`\n${failed} artifact(s) violate the glibc floor.`);
  process.exit(1);
}
console.log(`\nAll ${files.length} artifact(s) within GLIBC_${FLOOR}.`);
