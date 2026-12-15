#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'packages', 'ui', 'src', 'dictionaries');
const manifestPath = join(out, 'MANIFEST.json');

const SOURCES = {
  'en-US': {
    package: 'dictionary-en@4.0.0',
    integrity: 'sha512-3NHnE1uq33ZE/CIwaZ6gqxa4BnglHnxeAcTM0GJ7cmtRGcvX9InMK/IqLtYcUMFCUpUNgybH+DzkqdgAo3F1zg==',
    licence: '(MIT AND BSD), SCOWL en_US 2020.12.07',
  },
  'en-GB': {
    package: 'dictionary-en-gb@3.0.0',
    integrity: 'sha512-gU/dwC9xGYPh/0CCcmGNXO8OwSgOySAqevcSXxADCsgUD+tr6OJ52u7XaC7No7dNssvdUSfVjkzcqLrRZq3kPA==',
    licence: '(MIT AND BSD), SCOWL en_GB-ise 2020.12.07',
  },
};

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

if (process.argv[2] === '--check') {
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  let bad = 0;
  for (const [language, entry] of Object.entries(manifest)) {
    const got = sha256(readFileSync(join(out, `${language}.txt`)));
    if (got !== entry.sha256) {
      console.error(`make-dictionary: ${language}.txt is ${got}, the manifest says ${entry.sha256}`);
      bad += 1;
    }
  }
  if (bad > 0) process.exit(1);
  console.log(`make-dictionary: ${String(Object.keys(manifest).length)} word list(s) match their checksums.`);
  process.exit(0);
}

const [tarball, language] = process.argv.slice(2);
const source = SOURCES[language];
if (tarball === undefined || source === undefined) {
  console.error('usage: make-dictionary.mjs <dictionary.tgz> <language> | --check');
  process.exit(2);
}
const packed = readFileSync(tarball);
const integrity = `sha512-${createHash('sha512').update(packed).digest('base64')}`;
if (integrity !== source.integrity) {
  console.error(`make-dictionary: ${tarball} is ${integrity}, not the pinned ${source.integrity}`);
  process.exit(1);
}

mkdirSync(join(here, '..', 'build'), { recursive: true });
const scratch = mkdtempSync(join(here, '..', 'build', 'dictionary-'));
let aff;
let dic;
try {
  execFileSync('tar', ['-xzf', tarball, '-C', scratch, 'package/index.aff', 'package/index.dic']);
  aff = readFileSync(join(scratch, 'package', 'index.aff'), 'utf8');
  dic = readFileSync(join(scratch, 'package', 'index.dic'), 'utf8');
} finally {
  rmSync(scratch, { recursive: true, force: true });
}

const rules = new Map();
let noSuggest = null;
for (const line of aff.split('\n')) {
  const parts = line.trim().split(/\s+/);
  if (parts[0] === 'NOSUGGEST') noSuggest = parts[1];
  if (parts[0] !== 'PFX' && parts[0] !== 'SFX') continue;
  const [kind, flag, a, b, c] = parts;
  if (!rules.has(flag)) {
    rules.set(flag, { kind, cross: a === 'Y', entries: [] });
    continue;
  }
  const strip = a === '0' ? '' : a;
  const add = (b ?? '').split('/')[0] === '0' ? '' : (b ?? '').split('/')[0];
  const condition = c ?? '.';
  const test = kind === 'SFX' ? new RegExp(`${condition === '.' ? '' : condition}$`, 'u') : new RegExp(`^${condition === '.' ? '' : condition}`, 'u');
  rules.get(flag).entries.push({ strip, add, test });
}

const apply = (word, rule) =>
  rule.entries.flatMap(({ strip, add, test }) => {
    if (!test.test(word)) return [];
    if (rule.kind === 'SFX') {
      if (strip !== '' && !word.endsWith(strip)) return [];
      return [word.slice(0, word.length - strip.length) + add];
    }
    if (strip !== '' && !word.startsWith(strip)) return [];
    return [add + word.slice(strip.length)];
  });

const words = new Set();
const unsuggested = new Set();
for (const line of dic.split('\n').slice(1)) {
  const [word, flagText = ''] = line.trim().split('/');
  if (word === undefined || word === '' || /\d/u.test(word)) continue;
  const flags = [...flagText];
  const forms = new Set([word]);
  const suffixed = [];
  for (const flag of flags) {
    const rule = rules.get(flag);
    if (rule?.kind !== 'SFX') continue;
    for (const form of apply(word, rule)) {
      forms.add(form);
      if (rule.cross) suffixed.push(form);
    }
  }
  for (const flag of flags) {
    const rule = rules.get(flag);
    if (rule?.kind !== 'PFX') continue;
    for (const form of apply(word, rule)) forms.add(form);
    if (rule.cross) for (const base of suffixed) for (const form of apply(base, rule)) forms.add(form);
  }
  const target = noSuggest !== null && flags.includes(noSuggest) ? unsuggested : words;
  for (const form of forms) target.add(form);
}
for (const word of unsuggested) words.delete(word);

const sorted = [...words].sort();
const text = `${[...sorted, ...[...unsuggested].sort().map((w) => `!${w}`)].join('\n')}\n`;
writeFileSync(join(out, `${language}.txt`), text);
let manifest = {};
try {
  manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
} catch { /* ignored */ }
manifest[language] = {
  source: source.package,
  integrity: source.integrity,
  licence: source.licence,
  words: sorted.length + unsuggested.size,
  sha256: sha256(text),
};
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`make-dictionary: ${language}.txt, ${String(sorted.length + unsuggested.size)} words, ${String(text.length)} bytes.`);
