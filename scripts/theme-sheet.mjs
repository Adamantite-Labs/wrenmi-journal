import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'build', 'theme-sheet');
const SIZE = { width: 1440, height: 900 };

const chrome = [
  process.env.CHROME,
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
].find((path) => path !== undefined && existsSync(path));
if (chrome === undefined) {
  console.error('theme-sheet: no Chrome or Chromium found. Set CHROME=/path/to/chrome.');
  process.exit(1);
}

const openJournal = async (page) => {
  await page.getByRole('button', { name: 'Start an entry' }).waitFor();
};

const SCENES = [
  {
    file: '1-start',
    title: 'Start screen',
    scene: 'login',
    async reach(page) {
      await page.getByRole('button', { name: /^Create a new/ }).waitFor();
    },
  },
  {
    file: '2-create',
    title: 'Creating a Journal Vault',
    scene: 'login',
    async reach(page) {
      await page.getByRole('button', { name: /^Create a new/ }).click();
      await page.getByRole('list', { name: 'Steps' }).waitFor();
    },
  },
  {
    file: '3-entry',
    title: 'A journal with an entry open',
    scene: 'journal',
    async reach(page) {
      await openJournal(page);
      await page.getByRole('button', { name: 'Start an entry' }).click();
      await page.getByRole('textbox', { name: 'Title' }).fill('A slow Sunday by the river');
      await page.locator('.ProseMirror').click();
      const type = (text) => page.keyboard.type(text);
      await type('## Morning\n');
      await type('Coffee on the balcony while the town woke up. The light was ');
      await page.keyboard.press('Control+b');
      await type('golden');
      await page.keyboard.press('Control+b');
      await type(' and the street was still quiet.\n');
      await type('- Walk along the river\nBuy bread from the bakery\nCall Mum\n\n');
      await type('> Not all those who wander are lost.');
      await page.getByRole('button', { name: 'Save' }).click();
      await page.locator('.ProseMirror').click();
    },
  },
  {
    file: '4-dialog',
    title: 'A dialog over the journal',
    scene: 'journal',
    async reach(page) {
      await openJournal(page);
      await page.getByRole('button', { name: 'Actions for Journal' }).click();
      await page.getByRole('menuitem', { name: 'Delete notebook' }).click();
      await page.getByRole('dialog').waitFor();
    },
  },
  {
    file: '5-settings',
    title: 'Settings',
    scene: 'journal',
    async reach(page) {
      await openJournal(page);
      await page.getByRole('button', { name: 'Settings' }).click();
      await page.getByRole('heading', { name: 'Settings' }).waitFor();
    },
  },
];

async function shoot(browser, url, scene, scheme) {
  const page = await browser.newPage({ viewport: SIZE });
  try {
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' });
    await page.goto(`${url}theme-sheet/index.html?scene=${scene.scene}`);
    await scene.reach(page);
    await page.waitForTimeout(400);
    return await page.screenshot({ animations: 'disabled', caret: 'hide' });
  } finally {
    await page.close();
  }
}

async function sideBySide(browser, title, light, dark, path) {
  const gap = 32;
  const page = await browser.newPage({ viewport: { width: SIZE.width * 2 + gap * 3, height: SIZE.height + 96 } });
  try {
    const img = (png) => `data:image/png;base64,${png.toString('base64')}`;
    await page.setContent(`<!doctype html><html><body style="margin:0;padding:${gap}px;background:#8a8f99;font:600 20px system-ui,sans-serif;color:#111">
      <div style="display:flex;gap:${gap}px">
        <figure style="margin:0"><figcaption style="margin-bottom:12px">${title} · light</figcaption><img src="${img(light)}" width="${SIZE.width}" height="${SIZE.height}" style="display:block"></figure>
        <figure style="margin:0"><figcaption style="margin-bottom:12px">${title} · dark</figcaption><img src="${img(dark)}" width="${SIZE.width}" height="${SIZE.height}" style="display:block"></figure>
      </div></body></html>`);
    await page.screenshot({ path, fullPage: true });
  } finally {
    await page.close();
  }
}

const server = await createServer({
  root: join(root, 'packages', 'ui'),
  configFile: join(root, 'packages', 'ui', 'vite.config.ts'),
  logLevel: 'error',
  server: { port: 0, strictPort: false },
});
await server.listen();
const url = server.resolvedUrls.local[0];
const browser = await chromium.launch({ executablePath: chrome });
mkdirSync(out, { recursive: true });
let failed = false;
try {
  for (const scene of SCENES) {
    try {
      const light = await shoot(browser, url, scene, 'light');
      const dark = await shoot(browser, url, scene, 'dark');
      const path = join(out, `${scene.file}.png`);
      await sideBySide(browser, scene.title, light, dark, path);
      console.log(`theme-sheet: ${path}`);
    } catch (error) {
      failed = true;
      console.error(`theme-sheet: ${scene.file} failed: ${error.message.split('\n')[0]}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
process.exit(failed ? 1 : 0);
