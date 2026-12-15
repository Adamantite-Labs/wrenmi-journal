#!/usr/bin/env node
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'packages', 'ui', 'src', 'icons');

const SHAPES = {
  path: ['d'],
  circle: ['cx', 'cy', 'r'],
  ellipse: ['cx', 'cy', 'rx', 'ry'],
  rect: ['x', 'y', 'width', 'height', 'rx', 'ry'],
  line: ['x1', 'y1', 'x2', 'y2'],
  polyline: ['points'],
  polygon: ['points'],
};
const GEOMETRY = /^[0-9MmLlHhVvCcSsQqTtAaZz.,\s+-]*$/;

const NEWEST_EMOJI = 15.1;

const [lucideDir, phosphorDir, emojiDir] = process.argv.slice(2);
if (emojiDir === undefined) {
  console.error('usage: make-icon-packs.mjs <lucide-static dir> <@phosphor-icons/core dir> <unicode-emoji-json dir>');
  process.exit(2);
}

function shapeOf(tag, attrs) {
  const keep = SHAPES[tag];
  if (keep === undefined) return null;
  const out = {};
  for (const [name, value] of Object.entries(attrs)) {
    if (name === 'key') continue;
    if (!keep.includes(name)) return null;
    if (typeof value !== 'string' && typeof value !== 'number') return null;
    const text = String(value);
    if (!GEOMETRY.test(text)) return null;
    out[name] = text;
  }
  return out;
}

const write = (name, data) => {
  const text = `${JSON.stringify(data)}\n`;
  writeFileSync(join(OUT, name), text);
  return { name, bytes: new TextEncoder().encode(text).length, sha256: createHash('sha256').update(text).digest('hex') };
};

mkdirSync(OUT, { recursive: true });
const report = [];

{
  const nodes = JSON.parse(readFileSync(join(lucideDir, 'icon-nodes.json'), 'utf8'));
  const tags = JSON.parse(readFileSync(join(lucideDir, 'tags.json'), 'utf8'));
  const icons = {};
  let skipped = 0;
  for (const name of Object.keys(nodes).sort()) {
    const shapes = nodes[name].map(([tag, attrs]) => {
      const kept = shapeOf(tag, attrs);
      return kept === null ? null : [tag, kept];
    });
    if (shapes.some((s) => s === null) || !/^[a-z0-9-]+$/.test(name)) {
      skipped += 1;
      continue;
    }
    icons[name] = { s: shapes, t: (tags[name] ?? []).join(' ') };
  }
  report.push({ ...write('lucide.json', { viewBox: '0 0 24 24', draw: 'stroke', icons }), count: Object.keys(icons).length, skipped });
}

{
  const meta = readFileSync(join(phosphorDir, 'dist', 'index.mjs'), 'utf8');
  const about = new Map();
  for (const block of meta.split(/\n {2}\{\n/)) {
    const name = /name: "([a-z0-9-]+)"/.exec(block)?.[1];
    if (name === undefined) continue;
    const categories = /categories: \[([^\]]*)\]/.exec(block)?.[1] ?? '';
    const tags = [.../"([^"]*)"/g[Symbol.matchAll](/tags: \[([^\]]*)\]/.exec(block)?.[1] ?? '')].map((m) => m[1]);
    about.set(name, { brand: /BRAND/.test(categories), tags });
  }
  const dir = join(phosphorDir, 'assets', 'fill');
  const icons = {};
  let skipped = 0;
  let brands = 0;
  for (const file of readdirSync(dir).sort()) {
    const name = file.replace(/-fill\.svg$|\.svg$/, '');
    const info = about.get(name);
    if (info?.brand === true) {
      brands += 1;
      continue;
    }
    const svg = readFileSync(join(dir, file), 'utf8');
    const inner = svg.replace(/^<svg[^>]*>/, '').replace(/<\/svg>\s*$/, '');
    const shapes = [];
    let ok = /^[a-z0-9-]+$/.test(name);
    for (const element of inner.matchAll(/<([a-z]+)((?:\s+[a-z0-9-]+="[^"]*")*)\s*\/>/g)) {
      const attrs = Object.fromEntries([...element[2].matchAll(/([a-z0-9-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]));
      const kept = shapeOf(element[1], attrs);
      if (kept === null) ok = false;
      else shapes.push([element[1], kept]);
    }
    if (inner.replace(/<([a-z]+)((?:\s+[a-z0-9-]+="[^"]*")*)\s*\/>/g, '').trim() !== '' || shapes.length === 0) ok = false;
    if (!ok) {
      skipped += 1;
      continue;
    }
    icons[name] = { s: shapes, t: (info?.tags ?? []).join(' ') };
  }
  report.push({ ...write('phosphor.json', { viewBox: '0 0 256 256', draw: 'fill', icons }), count: Object.keys(icons).length, skipped, brands });
}

{
  const groups = JSON.parse(readFileSync(join(emojiDir, 'data-by-group.json'), 'utf8'));
  const out = [];
  let count = 0;
  for (const group of groups) {
    if (group.slug === 'component') continue;
    const emojis = group.emojis
      .filter((e) => Number(e.emoji_version) <= NEWEST_EMOJI)
      .map((e) => [e.emoji, e.name, e.skin_tone_support ? 1 : 0]);
    count += emojis.length;
    if (emojis.length > 0) out.push({ name: group.name, emojis });
  }
  report.push({ ...write('emoji.json', { groups: out }), count });
}

for (const line of report) console.log(JSON.stringify(line));
