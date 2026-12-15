#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const versionIn = (...path) => JSON.parse(readFileSync(join(root, ...path, 'package.json'), 'utf8')).version;
const version = versionIn();
const source = readFileSync(join(root, 'apps', 'desktop', 'src', 'update-check.ts'), 'utf8');
const set = /^export const RELEASE_REPOSITORY: string \| null = (null|'[\w.-]+\/[\w.-]+');$/mu.exec(source)?.[1];

const problems = [];
if (set === undefined) problems.push('RELEASE_REPOSITORY in apps/desktop/src/update-check.ts is neither null nor \'owner/name\'');
if (versionIn('apps', 'desktop') !== version) problems.push('package.json and apps/desktop/package.json have different versions');
if (!/^\d+\.\d+\.\d+$/.test(version)) problems.push(`version ${version} is not three numbers, which is all the update check reads`);
if (version !== '0.0.0' && set === 'null') problems.push(`version ${version} has no RELEASE_REPOSITORY in apps/desktop/src/update-check.ts`);
if (version === '0.0.0' && process.argv.includes('--release')) problems.push('version 0.0.0 is a development build, not a release');

if (problems.length > 0) {
  console.error(`verify-release-address: ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`verify-release-address: version ${version}, update address ${set === 'null' ? 'not set yet' : set}`);
