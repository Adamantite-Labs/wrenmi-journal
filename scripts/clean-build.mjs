#!/usr/bin/env node
// A package must hold only what today's sources compile to: tsc -b never deletes the output of a removed file.
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const projects = [
  ...readdirSync(join(root, 'packages'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join('packages', entry.name)),
  join('apps', 'desktop'),
];

const removed = [];
for (const project of projects) {
  for (const output of ['dist', 'dist-web', 'tsconfig.tsbuildinfo']) {
    const path = join(root, project, output);
    if (!existsSync(path)) continue;
    rmSync(path, { recursive: true, force: true });
    removed.push(join(project, output));
  }
}
console.log(`clean-build: removed ${removed.length === 0 ? 'nothing' : removed.join(', ')}`);
