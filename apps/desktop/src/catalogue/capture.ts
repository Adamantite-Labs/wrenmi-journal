import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import type { Page } from 'playwright-core';

import { writeZip } from '@wrenmi/api';

import type { Session } from '../e2e/harness.js';

import { appText, buildCopyReview, type Captured, interfaceFiles, readAreas, readExclusions, uncovered } from './copy-review.js';

export const SIZES = [
  { name: '1100', width: 1100, height: 760 },
  { name: '1440', width: 1440, height: 900 },
] as const;
export const THEMES = ['light', 'dark'] as const;
const FULL_CAP = 12_000;

export interface StateRecord {
  readonly id: string;
  readonly flow: string;
  readonly what: string;
  readonly how: string;
  readonly images: readonly string[];
  readonly strings: readonly CapturedString[];
}

export interface CapturedString {
  readonly text: string;
  readonly kind: 'text' | 'aria-label' | 'title' | 'placeholder' | 'alt';
}

export interface NotCaptured {
  readonly id: string;
  readonly flow: string;
  readonly what: string;
  readonly why: string;
}

const STRINGS_IN_PAGE = `(() => {
  const out = [];
  const seen = new Set();
  const add = (text, kind) => {
    const t = (text || '').replace(/\\s+/g, ' ').trim();
    if (t === '' || t.length > 400) return;
    const key = kind + '|' + t;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ text: t, kind });
  };
  const visible = (el) => !!el && typeof el.checkVisibility === 'function' ? el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) : true;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (!parent || ['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(parent.tagName)) continue;
    if (parent.closest('[contenteditable="true"], .cm-content')) continue;
    if (visible(parent)) add(node.textContent, 'text');
  }
  for (const el of Array.from(document.querySelectorAll('[aria-label], [title], [placeholder], img[alt]'))) {
    if (!visible(el)) continue;
    for (const kind of ['aria-label', 'title', 'placeholder', 'alt']) if (el.hasAttribute(kind)) add(el.getAttribute(kind), kind);
  }
  return out;
})()`;

const EXTRA_HEIGHT = `(() => {
  let extra = 0;
  for (const el of Array.from(document.querySelectorAll('*'))) {
    const style = getComputedStyle(el);
    if (/(auto|scroll)/.test(style.overflowY) && el.scrollHeight > el.clientHeight + 2) extra = Math.max(extra, el.scrollHeight - el.clientHeight);
  }
  return extra;
})()`;

export class Catalogue {
  readonly states: StateRecord[] = [];
  readonly notCaptured: NotCaptured[] = [];
  copyMissing: Captured[] = [];
  readonly #out: string;
  readonly #ids = new Set<string>();
  #session: Session | undefined;

  constructor(out: string) {
    this.#out = out;
    mkdirSync(out, { recursive: true });
  }

  use(session: Session): void {
    this.#session = session;
  }

  get #page(): Page {
    if (this.#session === undefined) throw new Error('catalogue: no session to shoot');
    return this.#session.page;
  }

  async #size(width: number, height: number): Promise<void> {
    await this.#session!.app.evaluate(
      ({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]?.setContentSize(size.width, size.height),
      { width, height },
    );
    for (let i = 0; i < 40; i += 1) {
      const now = (await this.#page.evaluate('[window.innerWidth, window.innerHeight]')) as [number, number];
      if (now[0] === width && now[1] === height) break;
      await this.#page.waitForTimeout(50);
    }
    await this.#page.waitForTimeout(200);
  }

  async shot(id: string, flow: string, what: string, how: string, options: { full?: boolean; fromScreen?: boolean } = {}): Promise<void> {
    if (this.#ids.has(id)) throw new Error(`catalogue: ${id} was captured twice`);
    this.#ids.add(id);
    const page = this.#page;
    const dir = join(this.#out, 'images', flow);
    mkdirSync(dir, { recursive: true });
    const images: string[] = [];
    await page.evaluate('document.fonts.ready');

    for (const size of SIZES) {
      await this.#size(size.width, size.height);
      for (const theme of THEMES) {
        await page.emulateMedia({ colorScheme: theme });
        const file = join(dir, `${id}--${theme}--${size.name}.png`);
        if (options.fromScreen === true) await this.#fromScreen(file);
        else await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
        images.push(relative(this.#out, file));
      }
    }

    const base = SIZES[0];
    await this.#size(base.width, base.height);
    const extra = (await page.evaluate(EXTRA_HEIGHT)) as number;
    if (options.full !== false && extra > 8) {
      await this.#size(base.width, Math.min(base.height + extra, FULL_CAP));
      for (const theme of THEMES) {
        await page.emulateMedia({ colorScheme: theme });
        const file = join(dir, `${id}--${theme}--full.png`);
        await page.screenshot({ path: file, animations: 'disabled', caret: 'hide' });
        images.push(relative(this.#out, file));
      }
      await this.#size(base.width, base.height);
    }
    await page.emulateMedia({ colorScheme: 'light' });

    const snapshot = await page.locator('body').ariaSnapshot();
    mkdirSync(join(this.#out, 'aria', flow), { recursive: true });
    writeFileSync(join(this.#out, 'aria', flow, `${id}.yml`), snapshot);
    const strings = (await page.evaluate(STRINGS_IN_PAGE)) as CapturedString[];
    this.states.push({ id, flow, what, how, images, strings });
  }

  async #fromScreen(file: string): Promise<void> {
    await this.#page.waitForTimeout(400);
    const bounds = await this.#session!.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getContentBounds());
    if (bounds === undefined || process.env['DISPLAY'] === undefined) throw new Error('no display to capture the window from');
    execFileSync('import', ['-window', 'root', '-crop', `${String(bounds.width)}x${String(bounds.height)}+${String(bounds.x)}+${String(bounds.y)}`, '+repage', file]);
  }

  skip(id: string, flow: string, what: string, why: string): void {
    if (this.#ids.has(id)) throw new Error(`catalogue: ${id} was listed twice`);
    this.#ids.add(id);
    this.notCaptured.push({ id, flow, what, why });
  }

  finish(root: string): string {
    const index = sourceIndex(join(root, 'packages', 'ui', 'src'));
    const strings = new Map<string, { text: string; kinds: Set<string>; states: Set<string>; sources: readonly string[] }>();
    for (const state of this.states) {
      for (const s of state.strings) {
        const held = strings.get(s.text) ?? { text: s.text, kinds: new Set(), states: new Set(), sources: sourcesOf(s.text, index) };
        held.kinds.add(s.kind);
        held.states.add(state.id);
        strings.set(s.text, held);
      }
    }
    const list = [...strings.values()]
      .map((s) => ({ text: s.text, kinds: [...s.kinds].sort(), states: [...s.states].sort(), sources: s.sources }))
      .sort((a, b) => a.text.localeCompare(b.text));
    writeFileSync(join(this.#out, 'strings.json'), `${JSON.stringify(list, null, 1)}\n`);
    const csv = ['text,kinds,sources,states', ...list.map((s) => [s.text, s.kinds.join(' '), s.sources.join(' '), s.states.join(' ')].map(csvCell).join(','))];
    writeFileSync(join(this.#out, 'strings.csv'), `${csv.join('\n')}\n`);
    writeFileSync(
      join(this.#out, 'manifest.json'),
      `${JSON.stringify({ sizes: SIZES, themes: THEMES, states: this.states.map((state) => ({ id: state.id, flow: state.flow, what: state.what, how: state.how, images: state.images })), notCaptured: this.notCaptured }, null, 1)}\n`,
    );
    const copy = join(root, 'apps', 'desktop', 'src', 'catalogue', 'copy');
    const areas = readAreas(copy);
    this.copyMissing = uncovered(areas, list, readExclusions(copy), appText(interfaceFiles(root)));
    writeFileSync(join(this.#out, 'copy-review.json'), `${JSON.stringify(buildCopyReview(areas, this.states, this.copyMissing, new Date().toISOString()), null, 2)}\n`);
    writeFileSync(join(this.#out, 'index.html'), contactSheet(this.states, this.notCaptured, list.length));

    const files: { path: string; bytes: Uint8Array }[] = [];
    const walk = (dir: string): void => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const at = join(dir, entry.name);
        if (entry.isDirectory()) walk(at);
        else if (!entry.name.endsWith('.zip')) files.push({ path: relative(this.#out, at).split('\\').join('/'), bytes: readFileSync(at) });
      }
    };
    walk(this.#out);
    const zip = join(this.#out, 'screen-catalogue.zip');
    writeFileSync(zip, writeZip(files));
    return zip;
  }
}

const csvCell = (text: string): string => (/[",\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text);
const esc = (text: string): string => text.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] ?? c);

function sourceIndex(dir: string): Map<string, string[]> {
  const index = new Map<string, string[]>();
  for (const name of readdirSync(dir)) {
    if (!/\.(tsx?|ts)$/.test(name) || /\.test\./.test(name)) continue;
    const text = readFileSync(join(dir, name), 'utf8');
    const pieces = new Set<string>();
    for (const m of text.matchAll(/[>}]([^<>{}]{3,}?)(?=[<{])/g)) {
      const run = m[1]!.replace(/\s+/g, ' ').trim();
      if (run.length >= 3) pieces.add(run);
    }
    for (const m of text.matchAll(/'((?:[^'\\\n]|\\.){3,})'|"((?:[^"\\\n]|\\.){3,})"|`((?:[^`\\]|\\.){3,})`/g)) {
      const literal = m[1] ?? m[2] ?? m[3] ?? '';
      for (const part of literal.split(/\$\{[^}]*\}/)) if (part.trim().length >= 3) pieces.add(part.trim());
    }
    index.set(name, [...pieces].filter((p) => /[A-Za-z]{2}/.test(p) && (p.includes(' ') || /^[A-Z][a-z]/.test(p))));
  }
  return index;
}

function sourcesOf(text: string, index: Map<string, string[]>): string[] {
  let best = 0;
  let files: string[] = [];
  for (const [file, pieces] of index) {
    for (const piece of pieces) {
      const fits = piece === text || (piece.length >= 6 && text.toLowerCase().includes(piece.toLowerCase()));
      if (!fits) continue;
      if (piece.length > best) {
        best = piece.length;
        files = [file];
      } else if (piece.length === best && !files.includes(file)) files.push(file);
    }
  }
  return files.map((f) => (f === 'terms.ts' ? 'terms.ts (T)' : f));
}

function contactSheet(states: readonly StateRecord[], notCaptured: readonly NotCaptured[], stringCount: number): string {
  const flows = [...new Set(states.map((s) => s.flow))];
  const body = flows
    .map((flow) => {
      const rows = states
        .filter((s) => s.flow === flow)
        .map((s) => {
          const thumbs = s.images
            .map((img) => `<a href="${esc(img)}" data-zoom><img loading="lazy" src="${esc(img)}" alt="${esc(img)}"></a>`)
            .join('');
          return `<section id="${esc(s.id)}"><h3>${esc(s.id)}</h3><p><b>${esc(s.what)}</b> — ${esc(s.how)}</p><div class="shots">${thumbs}</div></section>`;
        })
        .join('\n');
      return `<h2 id="flow-${esc(flow)}">${esc(flow)}</h2>\n${rows}`;
    })
    .join('\n');
  const skipped = notCaptured.length === 0 ? '<p>None.</p>' : `<ul>${notCaptured.map((n) => `<li><b>${esc(n.id)}</b> (${esc(n.flow)}): ${esc(n.what)} — <i>${esc(n.why)}</i></li>`).join('')}</ul>`;
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Wrenmi Journal screen catalogue</title>
<style>
:root{color-scheme:light dark;--bg:#fafaf7;--fg:#1d1d1f;--muted:#666;--line:#ddd}
@media (prefers-color-scheme:dark){:root{--bg:#18181b;--fg:#ececec;--muted:#a0a0a0;--line:#333}}
body{margin:0 auto;max-width:1400px;padding:24px 16px;font:15px/1.5 system-ui,sans-serif;background:var(--bg);color:var(--fg)}
nav{position:sticky;top:0;z-index:1;display:flex;flex-wrap:wrap;gap:4px;margin:0 -16px;padding:8px 16px;background:var(--bg);border-bottom:1px solid var(--line)}
nav a{padding:4px 10px;border-radius:999px;color:inherit;text-decoration:none;font-size:14px} nav a:hover{background:var(--line)}
nav a.here{background:var(--fg);color:var(--bg)} h2,section{scroll-margin-top:64px} section{border-top:1px solid var(--line);padding:12px 0} p{color:var(--muted);margin:4px 0 8px}
.shots{display:flex;flex-wrap:wrap;gap:8px} .shots img{height:160px;border:1px solid var(--line);border-radius:4px;background:#fff;cursor:zoom-in}
dialog{border:0;padding:24px;margin:0;width:100vw;height:100vh;max-width:none;max-height:none;box-sizing:border-box;background:transparent;overflow:auto;text-align:center}
dialog::backdrop{background:rgb(0 0 0/.82)}
dialog img{max-width:100%;border-radius:4px;background:#fff;box-shadow:0 8px 40px rgb(0 0 0/.5)}
dialog p{color:#ddd;margin:0 0 12px;font-size:13px}
</style>
<h1>Wrenmi Journal screen catalogue</h1>
<p>${String(states.length)} states, ${String(states.reduce((n, s) => n + s.images.length, 0))} images, ${String(stringCount)} distinct strings (strings.csv), and every piece of text by screen for the content editor (copy-review.json). Each state in light and dark at ${SIZES.map((s) => `${String(s.width)}×${String(s.height)}`).join(' and ')}, and at full length where anything scrolls.</p>
<nav>${flows.map((f) => `<a href="#flow-${esc(f)}">${esc(f)}</a>`).join('')}<a href="#not-captured">Not captured</a></nav>
${body}
<h2 id="not-captured">Not captured, and why</h2>
${skipped}
<dialog id="zoom"><p></p><img alt=""></dialog>
<script>
const zoom = document.getElementById('zoom'), big = zoom.querySelector('img'), cap = zoom.querySelector('p');
const all = [...document.querySelectorAll('a[data-zoom]')];
let at = -1;
function show(i) {
  at = (i + all.length) % all.length;
  const a = all[at];
  big.src = a.getAttribute('href');
  big.alt = cap.textContent = a.closest('section').id + ' — ' + a.getAttribute('href') + '  (' + (at + 1) + ' of ' + all.length + ' · ← → to move, Esc or click outside to close)';
  zoom.scrollTop = 0;
  if (!zoom.open) zoom.showModal();
}
all.forEach((a, i) => a.addEventListener('click', (e) => {
  if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  show(i);
}));
const links = [...document.querySelectorAll('nav a')], heads = links.map((a) => document.getElementById(a.hash.slice(1)));
function mark() {
  const line = document.querySelector('nav').getBoundingClientRect().bottom + 40;
  let i = 0;
  heads.forEach((h, j) => { if (h.getBoundingClientRect().top <= line) i = j; });
  if (innerHeight + scrollY >= document.body.scrollHeight - 2) i = heads.length - 1;
  links.forEach((a, j) => a.classList.toggle('here', j === i));
}
addEventListener('scroll', mark, { passive: true });
addEventListener('resize', mark);
mark();
zoom.addEventListener('click', (e) => { if (e.target !== big && e.target !== cap) zoom.close(); });
zoom.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowRight') { e.preventDefault(); show(at + 1); }
  if (e.key === 'ArrowLeft') { e.preventDefault(); show(at - 1); }
});
</script>
</html>
`;
}
