#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { createReadStream, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

const dir = process.argv[2] ?? join('build', 'dist');
const files = readdirSync(dir).filter((name) => /\.(AppImage|zip)$/.test(name)).sort();
if (files.length === 0) {
  console.error(`release-hashes: no packages in ${dir}`);
  process.exit(1);
}
const lines = [];
for (const name of files) {
  const hash = createHash('sha256');
  await pipeline(createReadStream(join(dir, name)), hash);
  lines.push(`${hash.digest('hex')}  ${name}\n`);
}
writeFileSync(join(dir, 'SHA256SUMS'), lines.join(''));
process.stdout.write(lines.join(''));
