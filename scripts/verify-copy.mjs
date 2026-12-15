#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAreas, readExclusions } from '../apps/desktop/src/catalogue/copy-review.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const copy = join(root, 'apps', 'desktop', 'src', 'catalogue', 'copy');
const run = readFileSync(join(root, 'apps', 'desktop', 'src', 'catalogue', 'catalogue.test.ts'), 'utf8');

const ids = new Set([
  ...[...run.matchAll(/\b(?:state|menuState|dialogState|settingsDialog|catalogue\.skip)\(\s*'([a-z0-9-]+)'/g)].map((m) => m[1]),
  ...[...run.matchAll(/\['(entry-[a-z0-9-]+)',/g)].map((m) => m[1]),
  ...[...run.matchAll(/:\s*'(settings-[a-z0-9-]+)',/g)].map((m) => m[1]),
]);

const problems = [];
const str = (v) => typeof v === 'string' && v.trim() !== '';
const used = new Set();
const names = new Set();

const item = (where, it) => {
  if (it === null || typeof it !== 'object') return problems.push(`${where}: not an object`);
  if ('oneAtATime' in it) {
    if (!str(it.group) || !str(it.shows)) problems.push(`${where}: a group needs "group" and "shows"`);
    if (!Array.isArray(it.oneAtATime) || it.oneAtATime.length < 2) problems.push(`${where}: "oneAtATime" needs two or more texts`);
    else it.oneAtATime.forEach((t, i) => item(`${where} › ${it.group} [${i}]`, t));
    return;
  }
  if (!str(it.say) || !str(it.shows)) problems.push(`${where}: needs "say" and "shows" (${JSON.stringify(it).slice(0, 80)})`);
  const extra = Object.keys(it).filter((k) => k !== 'say' && k !== 'shows');
  if (extra.length > 0) problems.push(`${where}: unknown ${extra.join(', ')}`);
};

let areas = [];
try {
  areas = readAreas(copy);
  readExclusions(copy);
} catch (error) {
  problems.push(`copy/: ${error.message}`);
}

for (const area of areas) {
  if (!str(area.area) || !Array.isArray(area.screens)) {
    problems.push(`an area file needs "area" and "screens"`);
    continue;
  }
  for (const screen of area.screens) {
    const at = `${area.area} › ${screen.screen}`;
    if (!str(screen.screen) || !str(screen.howToGetThere)) problems.push(`${at}: needs "screen" and "howToGetThere"`);
    if (names.has(screen.screen)) problems.push(`${at}: the screen name is used twice`);
    names.add(screen.screen);
    if (!Array.isArray(screen.states)) problems.push(`${at}: needs "states", empty if the run cannot reach it`);
    for (const id of screen.states ?? []) {
      if (!ids.has(id)) problems.push(`${at}: names state ${id}, which catalogue.test.ts does not have`);
      used.add(id);
    }
    if (!Array.isArray(screen.sections) || screen.sections.length === 0) problems.push(`${at}: has no sections`);
    for (const section of screen.sections ?? []) {
      const sat = `${at} › ${section.section}`;
      if (!str(section.section)) problems.push(`${at}: a section has no name`);
      if (section.texts === undefined && section.choices === undefined) problems.push(`${sat}: has neither texts nor choices`);
      (section.texts ?? []).forEach((it, i) => item(`${sat} [${i}]`, it));
      for (const choice of section.choices ?? []) {
        if (!str(choice.choice) || !Array.isArray(choice.texts)) problems.push(`${sat}: a choice needs "choice" and "texts"`);
        (choice.texts ?? []).forEach((it, i) => item(`${sat} › ${choice.choice} [${i}]`, it));
      }
    }
  }
}

for (const id of ids) if (!used.has(id)) problems.push(`catalogue state ${id} is in no screen of the copy review: describe its text in apps/desktop/src/catalogue/copy/`);

if (problems.length > 0) {
  console.error(`verify-copy: ${problems.length} problem(s)\n${problems.map((p) => `  ${p}`).join('\n')}`);
  process.exit(1);
}
console.log(`verify-copy: ${areas.reduce((n, a) => n + a.screens.length, 0)} screens describe all ${ids.size} catalogue states`);
