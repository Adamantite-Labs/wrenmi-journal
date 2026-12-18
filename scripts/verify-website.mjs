#!/usr/bin/env node

// The website's downloads must come from the app's own releases, under the names the README lists and electron-builder
// makes, and its signing key must be the README's.

import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...path) => readFileSync(join(root, ...path), 'utf8');
const NAME = /Wrenmi-Journal-[\w.-]+?\.(?:AppImage|zip)/gu;
const KEY = /minisign -Vm SHA256SUMS -P ([A-Za-z0-9+/=]+)/u;
const names = (text) => [...new Set(text.match(NAME))].sort();

const readme = read('README.md');
const script = read('website', 'script.js');
const site = names(script);
const repository = /^export const RELEASE_REPOSITORY: string \| null = '([\w.-]+\/[\w.-]+)';$/mu.exec(
  read('apps', 'desktop', 'src', 'update-check.ts'),
)?.[1];
const home = `https://github.com/${repository}`;
const text = readdirSync(join(root, 'website'))
  .filter((f) => /\.(html|js|css)$/u.test(f))
  .map((f) => [f, read('website', f)]);
const listed = names(readme);
const patterns = [...read('electron-builder.yml').matchAll(/artifactName: '([^']+)'/gu)].map(
  ([, p]) => new RegExp(`^${p.replace(/\./gu, '\\.').replace('${ext}', '(AppImage|zip)').replace('${arch}', '(x86_64|arm64)')}$`, 'u'),
);

const problems = [];
if (repository === undefined) problems.push('RELEASE_REPOSITORY in apps/desktop/src/update-check.ts is not set');
if (!script.includes(`const REPO = '${home}';`)) problems.push(`website/script.js: REPO is not '${home}'`);
if (!script.includes('const DOWNLOAD = `${REPO}/releases/latest/download`;')) problems.push('website/script.js: DOWNLOAD is not ${REPO}/releases/latest/download');
if (!script.includes('<a class="release" href="${DOWNLOAD}/${file}">')) problems.push('website/script.js: a download button does not link to ${DOWNLOAD}/${file}');
for (const [f, t] of text) {
  for (const url of t.match(/https?:\/\/[^\s"'`<>()]+/gu) ?? []) {
    if (/^https?:\/\/(www\.)?github\.com\//u.test(url) && !url.startsWith(`${home}/`) && url !== home) problems.push(`website/${f}: ${url} is on GitHub but not ${home}`);
    if (/\.(appimage|zip|exe|msi|dmg|pkg|deb|rpm|snap|flatpak|tar|gz|xz|7z)([?#]|$)/iu.test(url)) problems.push(`website/${f}: ${url} links straight to a file to download`);
  }
}
if (listed.length === 0) problems.push('README.md names no release file');
if (site.join(' ') !== listed.join(' ')) problems.push(`website/script.js offers ${site.join(', ') || 'nothing'}; README.md lists ${listed.join(', ')}`);
for (const name of listed) if (!patterns.some((p) => p.test(name))) problems.push(`${name} matches no artifactName in electron-builder.yml`);
const key = KEY.exec(readme)?.[1];
const siteKey = KEY.exec(read('website', 'index.html'))?.[1];
if (key === undefined || key !== siteKey) problems.push(`the minisign key in website/index.html (${siteKey}) is not the one in README.md (${key})`);

if (problems.length > 0) {
  console.error(`verify-website: ${problems.join('\n  ')}`);
  process.exit(1);
}
console.log(`verify-website: ${site.length} downloads from ${home}/releases, and the signing key matches README.md`);
