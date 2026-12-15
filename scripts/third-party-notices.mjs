#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const target = join(root, 'THIRD-PARTY-NOTICES.txt');
const read = (...path) => readFileSync(join(root, ...path), 'utf8').replace(/\r\n/g, '\n').trim();
const fetched = read('scripts', 'fetch-native-deps.sh');
const version = (name) => {
  const found = new RegExp(`^(?:${name}_VERSION=|fetch ${name} )"([^"$]+)"`, 'm').exec(fetched)?.[1];
  if (found === undefined) throw new Error(`no version of ${name} in fetch-native-deps.sh`);
  return found;
};

const sections = [];
const add = (title, ...texts) => sections.push(`${'='.repeat(78)}\n${title}\n${'='.repeat(78)}\n\n${texts.join('\n\n')}`);

add(`Argon2 ${version('ARGON2')}`, read('licences', 'argon2.txt'));
add(`SQLite and SQLite3 Multiple Ciphers ${version('SQLITE')}`, read('licences', 'sqlite3mc.txt'));
add(`ctaes ${version('CTAES')}`, read('licences', 'ctaes.txt'));
for (const [name, title] of [['libfido2', 'libfido2'], ['libcbor', 'libcbor'], ['libressl', 'LibreSSL'], ['zlib', 'zlib']]) {
  add(`${title} ${version(name)}`, read('licences', `${name}.txt`));
}

const lock = JSON.parse(read('package-lock.json')).packages;
const byText = new Map();
for (const [path, meta] of Object.entries(lock)) {
  const name = path.split('node_modules/').pop();
  if (!path.includes('node_modules/') || meta.link || name.startsWith('@types/') || (meta.dev && name !== 'pdfjs-dist')) continue;
  const file = existsSync(join(root, path)) ? readdirSync(join(root, path)).find((f) => /^licen[cs]e/i.test(f)) : undefined;
  if (file === undefined) throw new Error(`no licence file in ${path}`);
  const text = read(path, file);
  byText.set(text, [...(byText.get(text) ?? []), `${name} ${meta.version}`]);
}
for (const [text, names] of [...byText].map(([t, n]) => [t, n.sort()]).sort((a, b) => (a[1][0] < b[1][0] ? -1 : 1))) {
  add(names.join('\n'), text);
}

const pdf = ['node_modules', 'pdfjs-dist'];
for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
  for (const file of readdirSync(join(root, ...pdf, folder)).filter((f) => f.startsWith('LICENSE')).sort()) {
    add(`pdfjs-dist: ${folder}/${file}`, read(...pdf, folder, file));
  }
}

add(
  'Typefaces',
  `Inter: Copyright 2016 The Inter Project Authors (https://github.com/rsms/inter)
Libre Baskerville: Copyright 2012 The Libre Baskerville Project Authors (https://github.com/impallari/Libre-Baskerville)
Bricolage Grotesque: Copyright 2022 The Bricolage Grotesque Project Authors (https://github.com/ateliertriay/bricolage)
Gabarito: Copyright 2023 The Gabarito Project Authors (https://github.com/naipefoundry/gabarito)
National Park: Copyright 2024 The National Park Project Authors (https://github.com/benhoepner/National-Park)
Petrona: Copyright 2019 The Petrona Project Authors (https://github.com/RingoSeeber/Petrona)
STIX Two Math: Copyright 2001-2021 The STIX Fonts Project Authors (https://github.com/stipub/stixfonts), with Reserved Font Name "TM Math"`,
  read('licences', 'ofl-1.1.txt'),
);
const after = (text) => text.slice(text.indexOf('\n---\n') + 5).replace(/^```$/gm, '').trim();
add('Icons', after(read('packages', 'ui', 'src', 'icons', 'LICENCE.md')));
add('Spelling dictionaries', after(read('packages', 'ui', 'src', 'dictionaries', 'LICENCE.md')));

const text = `Wrenmi Journal includes the software, typefaces, icons and word lists below.
Electron's and Chromium's licences are in LICENSE.electron.txt and
LICENSES.chromium.html, inside the application's folder.

${sections.join('\n\n\n')}
`;

if (process.argv.includes('--check')) {
  if (!existsSync(target) || read('THIRD-PARTY-NOTICES.txt') !== text.trim()) {
    console.error('third-party-notices: THIRD-PARTY-NOTICES.txt is out of date. Run: npm run notices');
    process.exit(1);
  }
  console.log(`third-party-notices: ${String(sections.length)} notices, up to date`);
} else {
  writeFileSync(target, text);
  console.log(`third-party-notices: ${String(sections.length)} notices written`);
}
