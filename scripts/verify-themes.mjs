import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];
const summary = [];

const strip = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');

function parse(css) {
  const top = { prelude: '', decls: [], children: [] };
  const stack = [top];
  let buf = '';
  let quote = null;
  let paren = 0;
  const flush = () => {
    const text = buf.trim();
    buf = '';
    if (text === '') return;
    const colon = text.indexOf(':');
    if (colon < 0 || text.startsWith('@')) {
      stack.at(-1).decls.push([text, '']);
      return;
    }
    stack.at(-1).decls.push([text.slice(0, colon).trim(), text.slice(colon + 1).trim()]);
  };
  for (const ch of css) {
    if (quote !== null) {
      buf += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === '(') paren += 1;
    if (ch === ')') paren -= 1;
    if (paren > 0) {
      buf += ch;
      continue;
    }
    if (ch === '{') {
      const block = { prelude: buf.trim(), decls: [], children: [] };
      buf = '';
      stack.at(-1).children.push(block);
      stack.push(block);
    } else if (ch === '}') {
      flush();
      stack.pop();
      if (stack.length === 0) throw new Error('unbalanced braces');
    } else if (ch === ';') {
      flush();
    } else {
      buf += ch;
    }
  }
  flush();
  return top;
}

function* declarations(block, context = []) {
  for (const [prop, value] of block.decls) yield { prop, value, context };
  for (const child of block.children) yield* declarations(child, [...context, child.prelude]);
}

const MEDIA = {
  '@media (prefers-color-scheme: dark)': 'dark',
  '@media (prefers-reduced-motion: reduce)': 'reduced motion',
};

for (const ui of ['src']) {
  const dir = join('packages', 'ui', ui);
  const themesDir = join(dir, 'themes');
  if (!existsSync(join(ROOT, themesDir))) continue;

  const structure = new Set();
  for (const { prop } of declarations(parse(strip(readFileSync(join(ROOT, dir, 'tokens.css'), 'utf8'))))) {
    if (prop.startsWith('--')) structure.add(prop);
  }
  if (structure.size === 0) problems.push(`${dir}/tokens.css declares no tokens.`);

  const files = readdirSync(join(ROOT, themesDir)).filter((name) => name.endsWith('.css')).sort();
  if (!files.includes('classic.css')) {
    problems.push(`${themesDir} has no classic.css. Classic is the default and the one theme v1.0 requires.`);
    continue;
  }

  const sets = new Map();
  const themeTokens = new Set();

  for (const file of files) {
    const name = file.replace(/\.css$/, '');
    const where = `${themesDir}/${file}`;
    const raw = strip(readFileSync(join(ROOT, where), 'utf8'));
    const own = name === 'classic' ? ':root' : `:root[data-theme='${name}']`;
    const ownAlt = own.replaceAll("'", '"');
    const layers = new Map([
      ['light', new Set()],
      ['dark', new Set()],
      ['reduced motion', new Set()],
    ]);
    sets.set(name, layers);
    const tints = new Map();

    if (/@import\b/.test(raw)) problems.push(`${where} imports a file. A theme is its own values and loads nothing.`);
    for (const [, target] of raw.matchAll(/url\(\s*['"]?([^'")\s]*)/g)) {
      if (!target.startsWith('data:')) {
        problems.push(`${where} refers to ${target}. A theme may carry a data: URI and never loads anything.`);
      }
    }

    let tree;
    try {
      tree = parse(raw);
    } catch (error) {
      problems.push(`${where}: ${String(error.message)}.`);
      continue;
    }
    if (tree.decls.length > 0) problems.push(`${where} has a declaration outside any rule.`);

    const tintRule = new RegExp(`^:root\\[data-theme=['"]${name}['"]\\]\\[data-(tint|accent|typeface)=['"]([a-z-]+)['"]\\]$`);
    const tintOf = (prelude) => {
      const m = name === 'classic' ? null : tintRule.exec(prelude);
      return m === null ? null : `${m[2]}${m[1] === 'tint' ? '' : ` ${m[1]}`}`;
    };

    const visit = (block, layer) => {
      for (const child of block.children) {
        if (child.prelude in MEDIA && layer === 'light') {
          visit(child, MEDIA[child.prelude]);
          continue;
        }
        const tint = tintOf(child.prelude);
        if (tint !== null) {
          if (layer === 'reduced motion') problems.push(`${where}: the ${tint} tint sets motion. A tint recolours and nothing else.`);
          const set = tints.get(tint) ?? { light: new Set(), dark: new Set() };
          tints.set(tint, set);
          for (const [prop] of child.decls) {
            if (!prop.startsWith('--')) problems.push(`${where}: the ${tint} tint sets ${prop}. A tint sets tokens, never properties.`);
            else set[layer === 'dark' ? 'dark' : 'light'].add(prop);
          }
          continue;
        }
        if (child.prelude !== own && child.prelude !== ownAlt) {
          problems.push(
            `${where} has a rule for "${child.prelude}". A theme declares tokens on ${own} only — ` +
              'in light, dark and reduced motion — and never styles a part directly.',
          );
          continue;
        }
        if (child.children.length > 0) problems.push(`${where} nests a rule inside ${own}.`);
        for (const [prop, value] of child.decls) {
          if (prop === 'color-scheme' && layer === 'light') continue;
          if (!prop.startsWith('--')) {
            problems.push(`${where} sets ${prop}: ${value}. A theme sets tokens, never properties.`);
            continue;
          }
          if (structure.has(prop)) {
            problems.push(
              `${where} declares ${prop}, which is the structure's (${dir}/tokens.css). ` +
                'A theme may change how a part looks, never where it sits or how much room it has.',
            );
          }
          layers.get(layer).add(prop);
          themeTokens.add(prop);
        }
      }
    };
    visit(tree, 'light');

    for (const [tint, set] of tints) {
      for (const prop of [...set.light, ...set.dark]) {
        if (!layers.get('light').has(prop)) problems.push(`${where}: the ${tint} tint sets ${prop}, which the theme itself does not.`);
      }
      const missing = tint.endsWith(' typeface') ? [] : [...set.light].filter((t) => !set.dark.has(t));
      if (missing.length > 0) {
        problems.push(`${where}: the ${tint} tint sets ${missing.join(', ')} in light but not in dark, so dark would draw its light value.`);
      }
    }
    const count = (kind) => [...tints.keys()].filter((key) => key.endsWith(` ${kind}`)).length;
    const [accents, faces] = [count('accent'), count('typeface')];
    if (tints.size > 0) {
      summary.push(`${ui} ${name}: ${String(tints.size - accents - faces)} tint(s), ${String(accents)} accent(s), ${String(faces)} typography`);
    }
  }

  const classic = sets.get('classic');
  for (const [name, layers] of sets) {
    if (name === 'classic') continue;
    for (const [layer, want] of classic) {
      const have = layers.get(layer);
      const missing = [...want].filter((t) => !have.has(t));
      const extra = [...have].filter((t) => !want.has(t));
      if (missing.length > 0) {
        problems.push(
          `${themesDir}/${name}.css does not declare ${missing.join(', ')} in ${layer}. ` +
            "It would draw with classic's value, which nobody chose for this theme.",
        );
      }
      if (extra.length > 0) {
        problems.push(
          `${themesDir}/${name}.css declares ${extra.join(', ')} in ${layer}, which classic does not. ` +
            'A new token is added to every theme at once, starting with classic.',
        );
      }
    }
  }

  const sheet = join(dir, 'styles.css');
  const text = readFileSync(join(ROOT, sheet), 'utf8');
  const stripped = text.replace(/\/\*[\s\S]*?\*\//g, (c) => c.replace(/[^\n]/g, ' '));
  const lines = stripped.split('\n');
  let current = '';
  lines.forEach((line, i) => {
    const at = `${sheet}:${String(i + 1)}`;
    const decl = /^\s*([a-z-]+)\s*:\s*(.*?);?\s*$/.exec(line);
    if (decl !== null && !line.includes('{')) current = decl[1];
    const prop = decl !== null && !line.includes('{') ? decl[1] : current;
    if (/[{}]/.test(line)) current = '';
    if (line.trim() === '' || /^\s*[@.#:\w[*>~+,-][^:]*[{,]\s*$/.test(line)) return;

    const value = (decl !== null ? decl[2] : line).replace(/var\([^()]*(\([^()]*\))?[^()]*\)/g, 'var()');

    if (prop.startsWith('mask')) return;
    if (/#[0-9a-f]{3,8}\b/i.test(value) || /\b(rgb|rgba|hsl|hsla|oklch|lab)\(/i.test(value) || /(^|[\s,(])(black|white)\b/i.test(value)) {
      problems.push(`${at} draws a literal colour (${value.trim()}). Colours are the theme's: name it in themes/classic.css.`);
    }
    for (const [time] of value.matchAll(/(?<![\w.-])\d*\.?\d+m?s\b/g)) {
      if (Number.parseFloat(time) !== 0) {
        problems.push(`${at} has a duration of ${time}. Motion is the theme's: use or add a --motion- token.`);
      }
    }
    if (prop === 'border-radius' && /(?<![\w-])\d*\.?\d+(px|r?em)\b/.test(value)) {
      problems.push(`${at} rounds a corner by ${value.trim()}. Shape is the theme's: use a --radius- token.`);
    }
    if (prop === 'font-family' && decl !== null && !/^\s*(var\(\)|inherit|monospace)\s*$/.test(value)) {
      problems.push(`${at} names a face (${value.trim()}). Faces are the theme's: use a --font- token.`);
    }
  });

  summary.push(`${ui}: ${String(files.length)} theme(s), ${String(themeTokens.size)} theme tokens over ${String(structure.size)} structural`);
}

if (summary.length === 0) problems.push('No interface has a themes/ directory, so nothing was checked.');

if (problems.length > 0) {
  console.error(`verify-themes: ${String(problems.length)} problem(s):\n`);
  for (const p of problems) console.error(`  - ${p}`);
  process.exit(1);
}
console.log(`verify-themes: ${summary.join('; ')}; styles.css reaches them only through tokens.`);
