import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function tokens(block) {
  const out = new Map();
  for (const match of block.matchAll(/--([a-z0-9-]+):\s*(#[0-9a-f]{6})\b/gi)) out.set(match[1], match[2].toLowerCase());
  return out;
}

function blockAt(text, at) {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1;
    else if (text[i] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(at + 1, i);
    }
  }
  throw new Error('a theme file has unbalanced braces');
}

const THEMES = [];
for (const ui of ['src']) {
  const dir = join(root, 'packages', 'ui', ui, 'themes');
  if (!existsSync(dir)) continue;
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.css')).sort()) {
    const css = readFileSync(join(dir, file), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    const light = tokens(blockAt(css, css.indexOf('{', css.indexOf(':root'))));
    const darkMedia = css.indexOf('@media (prefers-color-scheme: dark)');
    const dark = new Map([...light, ...(darkMedia < 0 ? [] : tokens(blockAt(css, css.indexOf('{', darkMedia))))]);
    const name = `${ui} ${file.replace(/\.css$/, '')}`;
    THEMES.push([name, light, dark]);
    const darkBlocks = [...css.matchAll(/@media \(prefers-color-scheme: dark\)\s*\{/g)].map((m) => {
      const open = m.index + m[0].length - 1;
      return [open, open + blockAt(css, open).length + 1];
    });
    const layered = (attr) => {
      const found = new Map();
      for (const match of css.matchAll(new RegExp(`\\[data-${attr}=['"]([a-z-]+)['"]\\]\\s*\\{`, 'g'))) {
        const own = tokens(blockAt(css, match.index + match[0].length - 1));
        const inDark = darkBlocks.some(([from, to]) => match.index > from && match.index < to);
        const t = found.get(match[1]) ?? { light: new Map(), dark: new Map() };
        for (const [k, v] of own) t[inDark ? 'dark' : 'light'].set(k, v);
        found.set(match[1], t);
      }
      return found;
    };
    const none = { light: new Map(), dark: new Map() };
    const tints = new Map([['', none], ...layered('tint')]);
    const accents = new Map([['', none], ...layered('accent')]);
    for (const [tint, t] of tints) {
      for (const [accent, a] of accents) {
        if (tint === '' && accent === '') continue;
        const label = `${name}${tint === '' ? '' : `·${tint}`}${accent === '' ? '' : `·${accent}`}`;
        THEMES.push([
          label,
          new Map([...light, ...t.light, ...a.light]),
          new Map([...dark, ...t.light, ...t.dark, ...a.light, ...a.dark]),
        ]);
      }
    }
  }
}
if (THEMES.length === 0) {
  console.error('verify-contrast: no theme found under packages/ui/*/themes, so nothing was measured.');
  process.exit(1);
}

function luminance(hex) {
  const channel = (i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

function ratio(a, b) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

const GROUNDS = ['bg', 'surface', 'sunken', 'rail', 'pane-offer', 'pane-door'];
const TEXT = 4.5;
const SEEN = 3;

const PAIRS = [
  ...['text', 'text-quiet', 'text-faint', 'accent-text', 'accent', 'danger', 'warn', 'good'].flatMap((fg) =>
    GROUNDS.map((bg) => [fg, bg, TEXT, 'text']),
  ),
  ['accent-text', 'accent-quiet', TEXT, 'a chosen item’s words on its tint'],
  ['danger', 'danger-quiet', TEXT, 'an error’s words on its tint'],
  ['warn', 'warn-quiet', TEXT, 'a warning’s words on its tint'],
  ['good', 'good-quiet', TEXT, 'a success’s words on its tint'],
  ['text', 'danger-quiet', TEXT, 'text in an error notice'],
  ['text', 'warn-quiet', TEXT, 'text in a warning notice'],
  ['text', 'accent-quiet', TEXT, 'text on a chosen row'],
  ['surface', 'accent', TEXT, 'a filled button’s label'],
  ['surface', 'danger', TEXT, 'a destructive button’s label'],
  ...['bg', 'surface', 'rail', 'sunken'].map((bg) => ['field-line', bg, SEEN, 'the edge of a field, a radio, a box or a switch']),
  ...['bg', 'surface', 'rail', 'sunken'].map((bg) => ['accent', bg, SEEN, 'the focus ring']),
  ...['toast-text', 'toast-good-ink', 'toast-good-quiet'].map((fg) => [fg, 'toast-good-fill', TEXT, 'a success toast’s words']),
  ...['toast-text', 'toast-bad-ink', 'toast-bad-quiet', 'toast-bad-mark'].map((fg) => [fg, 'toast-bad-fill', TEXT, 'a failure toast’s words']),
];

const failures = [];
const rows = [];
for (const [theme, colours] of THEMES.flatMap(([name, light, dark]) => [[`${name} light`, light], [`${name} dark`, dark]])) {
  for (const [fg, bg, minimum, what] of PAIRS) {
    const a = colours.get(fg);
    const b = colours.get(bg);
    if (a === undefined || b === undefined) {
      failures.push(`${theme}: --${fg} or --${bg} is not a hex colour in its theme`);
      continue;
    }
    const r = ratio(a, b);
    rows.push({ theme, fg, bg, r, minimum, what });
    if (r < minimum) failures.push(`${theme}: --${fg} on --${bg} is ${r.toFixed(2)}:1, under ${String(minimum)}:1 (${what})`);
  }
}

if (process.argv.includes('--table')) {
  for (const row of rows) console.log(`${row.theme.padEnd(16)} ${row.r.toFixed(2).padStart(6)}:1  ${row.r >= row.minimum ? '   ' : 'LOW'} --${row.fg} on --${row.bg}  (${row.what})`);
}
if (failures.length > 0) {
  console.error(`verify-contrast: ${String(failures.length)} pairing(s) under WCAG 2.2's minimum:\n  ${failures.join('\n  ')}`);
  process.exit(1);
}
console.log(
  `verify-contrast: ${String(rows.length)} pairings across ${String(THEMES.length)} theme(s) in light and dark, ` +
    "every one at or above WCAG 2.2's minimum.",
);
