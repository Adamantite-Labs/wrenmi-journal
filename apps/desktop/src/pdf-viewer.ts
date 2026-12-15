import { readFile } from 'node:fs/promises';

import { Menu, WebContentsView, session, type BrowserWindow, type WebContents } from 'electron';

import { resolveBundlePath } from './app-protocol.js';

import {
  copyableText,
  pdfViewPreferences,
  followableFromPdf,
  PDF_VIEW_CSP,
  PDF_VIEW_ORIGIN,
  PDF_VIEW_PARTITION,
  PDF_VIEW_SCHEME,
  PDF_VIEW_TYPES,
  pdfViewState,
  viewerColoursCss,
} from './pdf-viewer-policy.js';

export { PDF_VIEW_SCHEME } from './pdf-viewer-policy.js';

const SCHEME = PDF_VIEW_SCHEME;
const TYPES = PDF_VIEW_TYPES;

interface Shown {
  readonly view: WebContentsView;
  readonly window: BrowserWindow;
  document: Uint8Array | null;
  asking: ReturnType<typeof setInterval> | null;
  told: string | null;
  zoom: number;
}

const ASK_EVERY_MS = 250;

let viewerRoot: string | null = null;
let viewSession: Electron.Session | undefined;
let shown: Shown | null = null;
let onClosedByItself: (() => void) | null = null;
let onLink: ((address: string) => void) | null = null;

function headers(type: string): Record<string, string> {
  return {
    'content-type': type,
    'content-security-policy': PDF_VIEW_CSP,
    'x-content-type-options': 'nosniff',
    'cache-control': 'no-store',
  };
}

function sessionForViewing(): Electron.Session {
  if (viewSession !== undefined) return viewSession;
  const created = session.fromPartition(PDF_VIEW_PARTITION, { cache: false });
  created.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  created.setPermissionCheckHandler(() => false);
  created.setDevicePermissionHandler(() => false);
  created.setDisplayMediaRequestHandler((_request, callback) => callback({}));
  created.webRequest.onBeforeRequest((details, callback) => {
    const url = details.url;
    const own = url.startsWith(`${PDF_VIEW_ORIGIN}/`) || url.startsWith('blob:') || url.startsWith('data:');
    callback({ cancel: !own });
  });
  created.on('will-download', (event) => event.preventDefault());
  created.protocol.handle(SCHEME, async (request) => {
    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return new Response(null, { status: 400 });
    }
    if (url.host !== 'view' || request.method !== 'GET') return new Response(null, { status: 404 });
    if (url.pathname === '/document') {
      const bytes = shown?.document ?? null;
      if (shown !== null) shown.document = null;
      if (bytes === null) return new Response(null, { status: 404 });
      return new Response(new Uint8Array(bytes), { status: 200, headers: headers('application/pdf') });
    }
    if (viewerRoot === null) return new Response(null, { status: 404 });
    const file = resolveBundlePath(viewerRoot, url.pathname === '/' ? '/index.html' : url.pathname);
    const dot = file === null ? -1 : file.lastIndexOf('.');
    const type = file === null || dot === -1 ? undefined : TYPES.get(file.slice(dot).toLowerCase());
    if (file === null || type === undefined) return new Response(null, { status: 404 });
    try {
      return new Response(new Uint8Array(await readFile(file)), { status: 200, headers: headers(type) });
    } catch {
      return new Response(null, { status: 404 });
    }
  });
  viewSession = created;
  return created;
}

export function configurePdfViewer(
  root: string,
  closedByItself: () => void,
  linkFollowed?: (address: string) => void,
  copied?: (text: string) => void,
  moved?: (state: { readonly page: number; readonly pages: number; readonly kept: number }) => void,
): void {
  viewerRoot = root;
  onClosedByItself = closedByItself;
  onLink = linkFollowed ?? null;
  onCopy = copied ?? null;
  onState = moved ?? null;
}

let onState: ((state: { readonly page: number; readonly pages: number; readonly kept: number }) => void) | null = null;

async function askWhere(was: Shown): Promise<void> {
  const contents = was.view.webContents;
  if (shown !== was || contents.isDestroyed() || onState === null) return;
  try {
    const state = pdfViewState(await contents.executeJavaScript('wrenmiState()', true));
    if (state === null || shown !== was) return;
    const said = `${String(state.page)}/${String(state.pages)}/${String(state.kept)}`;
    if (said === was.told) return;
    was.told = said;
    onState(state);
  } catch { /* ignored */ }
}

let onCopy: ((text: string) => void) | null = null;

async function copySelection(contents: WebContents): Promise<void> {
  if (contents.isDestroyed() || onCopy === null) return;
  try {
    const text = copyableText(await contents.executeJavaScript('wrenmiSelection()', true));
    if (text !== null) onCopy(text);
  } catch { /* ignored */ }
}

function placed(window: BrowserWindow, bounds: { x: number; y: number; width: number; height: number }): Electron.Rectangle {
  const zoom = window.webContents.getZoomFactor();
  const at = (n: number): number => Math.max(0, Math.round(n * zoom));
  return { x: at(bounds.x), y: at(bounds.y), width: at(bounds.width), height: at(bounds.height) };
}

export function openPdfView(
  window: BrowserWindow,
  document: Uint8Array,
  bounds: { x: number; y: number; width: number; height: number },
  colours?: unknown,
): void {
  closePdfView();
  sessionForViewing();
  const view = new WebContentsView({ webPreferences: pdfViewPreferences() });
  const contents = view.webContents;
  const close = (): void => {
    if (shown?.view !== view) return;
    closePdfView();
    onClosedByItself?.();
  };
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (event) => {
    if (event.url.startsWith(`${PDF_VIEW_ORIGIN}/`)) return;
    event.preventDefault();
    if (event.isMainFrame && shown?.view === view && followableFromPdf(event.url)) onLink?.(event.url);
  });
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.on('will-attach-webview', (event) => event.preventDefault());
  contents.setIgnoreMenuShortcuts(true);
  contents.setAudioMuted(true);
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    const key = input.key.toLowerCase();
    const mod = input.control || input.meta;
    if (key === 'escape') {
      event.preventDefault();
      close();
      return;
    }
    if (mod && !input.alt && !input.shift && (key === 'c' || key === 'a')) {
      event.preventDefault();
      if (key === 'c') void copySelection(contents);
      else contents.selectAll();
      return;
    }
    if ((mod && key === 'p') || key === 'f12' || (mod && input.shift && (key === 'i' || key === 'j' || key === 'c'))) {
      event.preventDefault();
      return;
    }
    if (mod || input.alt) {
      event.preventDefault();
      const target = shown?.window;
      if (target === undefined || target.isDestroyed()) return;
      const modifiers: ('control' | 'meta' | 'alt' | 'shift')[] = [];
      if (input.control) modifiers.push('control');
      if (input.meta) modifiers.push('meta');
      if (input.alt) modifiers.push('alt');
      if (input.shift) modifiers.push('shift');
      target.webContents.focus();
      const keyCode = input.key.length === 1 ? input.key.toUpperCase() : input.key;
      target.webContents.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      target.webContents.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
    }
  });
  contents.on('context-menu', (_event, params) => {
    if (shown?.view !== view || window.isDestroyed()) return;
    Menu.buildFromTemplate([
      { label: 'Copy', accelerator: 'CmdOrCtrl+C', enabled: params.selectionText.trim() !== '', click: () => void copySelection(contents) },
      { label: 'Select all', accelerator: 'CmdOrCtrl+A', click: () => contents.selectAll() },
    ]).popup({ window });
  });
  contents.on('render-process-gone', close);
  contents.on('unresponsive', close);

  const css = viewerColoursCss(colours);
  if (css !== null) contents.on('dom-ready', () => void contents.insertCSS(css).catch(() => undefined));

  const now: Shown = { view, window, document, asking: null, told: null, zoom: 1 };
  contents.on('did-finish-load', () => {
    if (shown === now && now.zoom !== 1) void contents.executeJavaScript(`wrenmiZoom(${String(now.zoom)})`, true).catch(() => undefined);
  });
  now.asking = setInterval(() => void askWhere(now), ASK_EVERY_MS);
  shown = now;
  window.contentView.addChildView(view);
  view.setBounds(placed(window, bounds));
  void contents.loadURL(`${PDF_VIEW_ORIGIN}/index.html`).catch(close);
}

export function placePdfView(bounds: { x: number; y: number; width: number; height: number }): void {
  if (shown === null) return;
  shown.view.setBounds(placed(shown.window, bounds));
}

export function showPdfView(visible: boolean): void {
  shown?.view.setVisible(visible);
}

export function zoomPdfView(factor: number): void {
  if (shown === null || !Number.isFinite(factor)) return;
  shown.zoom = Math.min(3, Math.max(0.5, factor));
  const contents = shown.view.webContents;
  if (contents.isDestroyed() || contents.isLoading()) return;
  void contents.executeJavaScript(`wrenmiZoom(${String(shown.zoom)})`, true).catch(() => undefined);
}

export function closePdfView(): void {
  const was = shown;
  shown = null;
  if (was === null) return;
  if (was.asking !== null) clearInterval(was.asking);
  was.document = null;
  if (!was.window.isDestroyed()) was.window.contentView.removeChildView(was.view);
  if (!was.view.webContents.isDestroyed()) was.view.webContents.close();
  void viewSession?.clearStorageData().catch(() => undefined);
}

export async function choosePdfPages(on: boolean): Promise<number | null> {
  if (shown === null || shown.view.webContents.isDestroyed()) return null;
  try {
    const count: unknown = await shown.view.webContents.executeJavaScript(`wrenmiChoosing(${on ? 'true' : 'false'})`, true);
    return typeof count === 'number' && Number.isInteger(count) && count >= 0 && count <= 100_000 ? count : null;
  } catch {
    return null;
  }
}

export async function goToPdfPage(to: number): Promise<void> {
  if (shown === null || shown.view.webContents.isDestroyed() || !Number.isInteger(to) || to < 1 || to > 100_000) return;
  await shown.view.webContents.executeJavaScript(`wrenmiGoTo(${String(to)})`, true).catch(() => undefined);
}

export async function allPdfPages(kept: boolean): Promise<void> {
  if (shown === null || shown.view.webContents.isDestroyed()) return;
  await shown.view.webContents.executeJavaScript(`wrenmiAll(${kept ? 'false' : 'true'})`, true).catch(() => undefined);
}

const KEPT_MAX_BYTES = 64 * 1024 * 1024;

export async function keptPdfPages(
  check: (bytes: Uint8Array) => boolean,
): Promise<{ readonly pdf: Uint8Array; readonly kept: number; readonly of: number } | 'unchanged' | null> {
  if (shown === null || shown.view.webContents.isDestroyed()) return null;
  const contents = shown.view.webContents;
  try {
    const of: unknown = await contents.executeJavaScript('document.body.dataset.pages', true);
    const pages: unknown = await contents.executeJavaScript('wrenmiKept()', true);
    const total = Number(of);
    if (!Number.isInteger(total) || total < 1 || !Array.isArray(pages)) return null;
    const kept = pages.filter((n): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n < total);
    if (kept.length !== pages.length || new Set(kept).size !== kept.length) return null;
    if (kept.length === 0 || kept.length === total) return 'unchanged';
    const made: unknown = await contents.executeJavaScript('wrenmiKeptPdf()', true);
    const bytes =
      made instanceof Uint8Array ? made : ArrayBuffer.isView(made) ? new Uint8Array(made.buffer, made.byteOffset, made.byteLength) : null;
    if (bytes === null || bytes.byteLength === 0 || bytes.byteLength > KEPT_MAX_BYTES || !check(bytes)) return null;
    return { pdf: new Uint8Array(bytes), kept: kept.length, of: total };
  } catch {
    return null;
  }
}

export function pdfViewProcessId(): number | null {
  if (shown === null || shown.view.webContents.isDestroyed()) return null;
  return shown.view.webContents.getOSProcessId();
}
