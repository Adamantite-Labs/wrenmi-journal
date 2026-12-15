import { BrowserWindow, session } from 'electron';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

const PRINT_PARTITION = 'wrenmi-print';
const SCHEME = 'app';
const ORIGIN = `${SCHEME}://print`;
export const PRINT_ORIGIN = ORIGIN;
export const PRINT_ASSET_BASE = `${ORIGIN}/assets/`;
const FONT_FILE = /^[A-Za-z0-9._-]+\.woff2$/;

let printSession: Electron.Session | undefined;
let page: string | null = null;
let bundleAssets: string | null = null;
let queue: Promise<unknown> = Promise.resolve();

function sessionForPrinting(): Electron.Session {
  if (printSession !== undefined) return printSession;
  const created = session.fromPartition(PRINT_PARTITION, { cache: false });
  created.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  created.setPermissionCheckHandler(() => false);
  created.setDevicePermissionHandler(() => false);
  created.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    callback({ cancel: !(url === `${ORIGIN}/document` || url.startsWith(PRINT_ASSET_BASE) || url.startsWith('data:')) });
  });
  created.protocol.handle(SCHEME, async (request) => {
    const url = new URL(request.url);
    if (url.pathname === '/document' && page !== null) {
      return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }
    const file = url.pathname.startsWith('/assets/') ? url.pathname.slice('/assets/'.length) : '';
    if (bundleAssets !== null && FONT_FILE.test(file)) {
      try {
        return new Response(await readFile(join(bundleAssets, file)), { headers: { 'content-type': 'font/woff2' } });
      } catch { /* ignored */ }
    }
    return new Response(null, { status: 404 });
  });
  printSession = created;
  return created;
}

export interface PrintOptions {
  readonly footer?: string;
}

export function printToPdf(html: string, bundleRoot: string, options: PrintOptions = {}): Promise<Uint8Array> {
  const run = queue.then(() => draw(html, bundleRoot, options));
  queue = run.catch(() => undefined);
  return run;
}

async function draw(html: string, bundleRoot: string, options: PrintOptions): Promise<Uint8Array> {
  const target = sessionForPrinting();
  page = html;
  bundleAssets = join(bundleRoot, 'assets');
  const printer = new BrowserWindow({
    show: false,
    width: 794,
    height: 1123,
    webPreferences: {
      session: target,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      sandbox: true,
      javascript: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
      devTools: false,
      spellcheck: false,
    },
  });
  try {
    await printer.loadURL(`${ORIGIN}/document`);
    const pdf = await printer.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true,
      generateTaggedPDF: true,
      generateDocumentOutline: false,
      ...(options.footer === undefined
        ? {}
        : { displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: options.footer }),
    });
    return new Uint8Array(pdf);
  } finally {
    page = null;
    printer.destroy();
    await target.clearData().catch(() => undefined);
  }
}
