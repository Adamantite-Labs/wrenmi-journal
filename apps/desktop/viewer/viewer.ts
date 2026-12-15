import { GlobalWorkerOptions, TextLayer, getDocument, type PDFDocumentProxy, type PDFPageProxy } from 'pdfjs-dist';
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

GlobalWorkerOptions.workerSrc = workerUrl;

const ORIGIN = location.origin;
const PAGE_WIDTH = 820;
const MAX_PAGES = 2000;

const pagesBox = document.getElementById('pages') as HTMLElement;
const said = document.getElementById('said') as HTMLElement;

function say(words: string): void {
  pagesBox.replaceChildren();
  said.textContent = words;
  said.hidden = false;
}

function cssWidth(): number {
  if (choosingOn) return Math.round(THUMB_WIDTH * zoom);
  const fit = Math.max(200, Math.min(PAGE_WIDTH, document.documentElement.clientWidth - 32));
  return Math.round(fit * zoom);
}

let zoom = 1;

const THUMB_WIDTH = 200;

interface Slot {
  readonly page: PDFPageProxy;
  readonly box: HTMLElement;
  drawnAt: string | null;
  task: { cancel: () => void } | null;
  links: HTMLElement[] | null;
  dropped: boolean;
  text: Awaited<ReturnType<PDFPageProxy['getTextContent']>> | null;
}

const FOLLOWABLE = /^(https?:\/\/|mailto:)/i;

interface LinkAnnotation {
  readonly subtype: string;
  readonly rect: readonly number[];
  readonly url?: string;
  readonly dest?: unknown;
}

let documentOpen: PDFDocumentProxy | null = null;
const allSlots: Slot[] = [];
const near = new Set<Slot>();

async function pageOf(dest: unknown): Promise<number | null> {
  const doc = documentOpen;
  if (doc === null) return null;
  try {
    const explicit = typeof dest === 'string' ? await doc.getDestination(dest) : dest;
    if (!Array.isArray(explicit) || explicit.length === 0) return null;
    const target = explicit[0] as unknown;
    if (typeof target === 'number') return target;
    return await doc.getPageIndex(target as Parameters<PDFDocumentProxy['getPageIndex']>[0]);
  } catch {
    return null;
  }
}

async function linksOf(slot: Slot): Promise<HTMLElement[]> {
  const out: HTMLElement[] = [];
  let annotations: LinkAnnotation[];
  try {
    annotations = (await slot.page.getAnnotations({ intent: 'display' })) as LinkAnnotation[];
  } catch {
    return out;
  }
  const view = slot.page.getViewport({ scale: 1 });
  for (const annotation of annotations) {
    if (annotation.subtype !== 'Link' || annotation.rect.length !== 4) continue;
    const external = typeof annotation.url === 'string' && FOLLOWABLE.test(annotation.url) ? annotation.url : null;
    if (external === null && annotation.dest === undefined) continue;
    const [ax, ay, bx, by] = annotation.rect as [number, number, number, number];
    const [x1, y1] = view.convertToViewportPoint(ax, ay) as [number, number];
    const [x2, y2] = view.convertToViewportPoint(bx, by) as [number, number];
    const left = Math.min(x1, x2) / view.width;
    const top = Math.min(y1, y2) / view.height;
    const width = Math.abs(x2 - x1) / view.width;
    const height = Math.abs(y2 - y1) / view.height;
    if (!(width > 0 && height > 0)) continue;
    const link = document.createElement('a');
    link.className = 'pdf-link';
    link.style.left = `${String(left * 100)}%`;
    link.style.top = `${String(top * 100)}%`;
    link.style.width = `${String(width * 100)}%`;
    link.style.height = `${String(height * 100)}%`;
    if (external !== null) {
      link.href = external;
      link.title = external;
      link.setAttribute('aria-label', `Link: ${external}`);
    } else {
      link.href = '#';
      link.setAttribute('aria-label', 'Link within this document');
      link.addEventListener('click', (event) => {
        event.preventDefault();
        void pageOf(annotation.dest).then((index) => {
          if (index !== null) allSlots[index]?.box.scrollIntoView({ block: 'start' });
        });
      });
    }
    out.push(link);
  }
  return out;
}

async function wordsOf(slot: Slot, scale: number): Promise<HTMLElement | null> {
  try {
    slot.text ??= await slot.page.getTextContent();
    if (slot.text.items.length === 0) return null;
    const layer = document.createElement('div');
    layer.className = 'textLayer';
    slot.box.style.setProperty('--total-scale-factor', String(scale));
    await new TextLayer({ textContentSource: slot.text, container: layer, viewport: slot.page.getViewport({ scale }) }).render();
    return layer;
  } catch {
    return null;
  }
}

async function draw(slot: Slot): Promise<void> {
  const width = cssWidth();
  const ratio = window.devicePixelRatio || 1;
  const key = `${String(width)}@${String(ratio)}`;
  if (slot.drawnAt === key) return;
  slot.task?.cancel();
  const unscaled = slot.page.getViewport({ scale: 1 });
  const scale = width / unscaled.width;
  const viewport = slot.page.getViewport({ scale: scale * ratio });
  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);
  canvas.setAttribute('aria-hidden', 'true');
  const task = slot.page.render({ canvas, viewport, annotationMode: 0 });
  slot.task = task;
  try {
    await task.promise;
    slot.links ??= await linksOf(slot);
    const words = await wordsOf(slot, scale);
    slot.box.replaceChildren(canvas, ...(words === null ? [] : [words]), ...slot.links, tick());
    slot.drawnAt = key;
  } catch { /* ignored */ } finally {
    if (slot.task === task) slot.task = null;
  }
}

function size(slot: Slot): void {
  const unscaled = slot.page.getViewport({ scale: 1 });
  const width = cssWidth();
  slot.box.style.width = `${String(width)}px`;
  slot.box.style.height = `${String(Math.round((unscaled.height / unscaled.width) * width))}px`;
}

function relayout(): void {
  const root = document.documentElement;
  const top = allSlots.find((slot) => slot.box.getBoundingClientRect().bottom > 0);
  const rect = top?.box.getBoundingClientRect();
  const into = rect === undefined || rect.height === 0 ? 0 : Math.max(0, -rect.top) / rect.height;
  const across = root.scrollWidth === 0 ? 0.5 : (window.scrollX + window.innerWidth / 2) / root.scrollWidth;
  pagesBox.style.setProperty('--thumb', `${String(Math.round(THUMB_WIDTH * zoom))}px`);
  for (const slot of allSlots) size(slot);
  if (top !== undefined) {
    window.scrollTo({
      top: top.box.offsetTop + into * top.box.offsetHeight,
      left: across * root.scrollWidth - window.innerWidth / 2,
      behavior: 'instant',
    });
  }
  for (const slot of near) void draw(slot);
}

function setZoom(factor: number): void {
  if (!Number.isFinite(factor)) return;
  const next = Math.min(3, Math.max(0.5, factor));
  if (next === zoom) return;
  zoom = next;
  relayout();
}

document.addEventListener('wheel', (event) => {
  if (event.ctrlKey) event.preventDefault();
}, { passive: false });

async function show(doc: PDFDocumentProxy): Promise<void> {
  const count = Math.min(doc.numPages, MAX_PAGES);
  const slots: Slot[] = [];
  const observer = new IntersectionObserver(
    (seen) => {
      for (const entry of seen) {
        const slot = slots.find((s) => s.box === entry.target);
        if (slot === undefined) continue;
        if (entry.isIntersecting) {
          near.add(slot);
          void draw(slot);
        } else near.delete(slot);
      }
    },
    { rootMargin: '600px 0px' },
  );
  for (let n = 1; n <= count; n += 1) {
    const page = await doc.getPage(n);
    const box = document.createElement('div');
    box.className = 'page';
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', `Page ${String(n)} of ${String(doc.numPages)}`);
    const slot: Slot = { page, box, drawnAt: null, task: null, links: null, dropped: false, text: null };
    size(slot);
    slots.push(slot);
    allSlots.push(slot);
    if (choosingOn) choosable(slot, allSlots.length - 1);
    pagesBox.append(box);
    observer.observe(box);
  }
  tally();
  if (doc.numPages > count) {
    said.textContent = `The first ${String(count)} pages are shown. Download it to read the rest.`;
    said.hidden = false;
  }
  let pending: ReturnType<typeof setTimeout> | undefined;
  window.addEventListener('resize', () => {
    if (pending !== undefined) clearTimeout(pending);
    pending = setTimeout(relayout, 120);
  });
  document.body.dataset['pages'] = String(count);
  document.body.dataset['state'] = 'shown';
}

async function start(): Promise<void> {
  try {
    const loading = getDocument({
      url: `${ORIGIN}/document`,
      disableRange: true,
      disableStream: true,
      disableAutoFetch: true,
      enableXfa: false,
      disableFontFace: true,
      useSystemFonts: false,
      useWasm: false,
      cMapUrl: `${ORIGIN}/cmaps/`,
      cMapPacked: true,
      standardFontDataUrl: `${ORIGIN}/standard_fonts/`,
      wasmUrl: `${ORIGIN}/wasm/`,
      maxImageSize: 100_000_000,
      canvasMaxAreaInBytes: 256 * 1024 * 1024,
      stopAtErrors: false,
    });
    loading.onPassword = () => {
      void loading.destroy();
      document.body.dataset['state'] = 'password';
      say('This PDF is protected by a password, so it is not shown here. Download it to open it in another application.');
    };
    const doc = await loading.promise;
    documentOpen = doc;
    await show(doc);
  } catch {
    if (document.body.dataset['state'] === 'password') return;
    document.body.dataset['state'] = 'failed';
    say('This file could not be shown. Download it to open it in another application.');
  }
}

let choosingOn = false;

function tick(): HTMLElement {
  const mark = document.createElement('span');
  mark.className = 'tick';
  mark.setAttribute('aria-hidden', 'true');
  return mark;
}

function tally(): void {
  document.body.dataset['kept'] = String(allSlots.filter((slot) => !slot.dropped).length);
}

function pageInView(): number {
  const line = window.innerHeight / 3;
  const at = allSlots.findIndex((slot) => slot.box.getBoundingClientRect().bottom > line);
  return allSlots.length === 0 ? 0 : (at === -1 ? allSlots.length : at + 1);
}

function state(): { page: number; pages: number; kept: number } {
  return { page: pageInView(), pages: allSlots.length, kept: allSlots.filter((slot) => !slot.dropped).length };
}

function goTo(page: number): void {
  allSlots[Math.min(allSlots.length, Math.max(1, Math.trunc(page))) - 1]?.box.scrollIntoView({ block: 'start' });
}

function setDropped(slot: Slot, dropped: boolean): void {
  slot.dropped = dropped;
  slot.box.classList.toggle('dropped', dropped);
  slot.box.setAttribute('aria-checked', dropped ? 'false' : 'true');
}

function choosable(slot: Slot, index: number): void {
  slot.box.setAttribute('role', 'checkbox');
  slot.box.setAttribute('aria-label', `Page ${String(index + 1)}`);
  slot.box.tabIndex = 0;
  setDropped(slot, slot.dropped);
}

function plain(slot: Slot, index: number): void {
  slot.box.setAttribute('role', 'img');
  slot.box.setAttribute('aria-label', `Page ${String(index + 1)} of ${String(allSlots.length)}`);
  slot.box.removeAttribute('aria-checked');
  slot.box.removeAttribute('tabindex');
  slot.box.classList.remove('dropped');
}

pagesBox.addEventListener('click', (event) => {
  if (!choosingOn) return;
  const box = (event.target as Element).closest('.page');
  const slot = allSlots.find((s) => s.box === box);
  if (slot === undefined) return;
  event.preventDefault();
  setDropped(slot, !slot.dropped);
  tally();
});
pagesBox.addEventListener('keydown', (event) => {
  if (!choosingOn || (event.key !== ' ' && event.key !== 'Enter')) return;
  const slot = allSlots.find((s) => s.box === event.target);
  if (slot === undefined) return;
  event.preventDefault();
  setDropped(slot, !slot.dropped);
  tally();
});

function all(dropped: boolean): void {
  for (const slot of allSlots) setDropped(slot, dropped);
  tally();
}

function choosing(on: boolean): number {
  choosingOn = on;
  document.body.classList.toggle('choosing', on);
  allSlots.forEach((slot, index) => {
    slot.dropped = false;
    if (on) choosable(slot, index);
    else plain(slot, index);
    size(slot);
    slot.drawnAt = null;
  });
  for (const slot of near) void draw(slot);
  tally();
  document.body.dataset['choosing'] = on ? 'yes' : 'no';
  return allSlots.length;
}

function kept(): number[] {
  return allSlots.flatMap((slot, index) => (slot.dropped ? [] : [index]));
}

async function keptPdf(): Promise<Uint8Array | null> {
  const doc = documentOpen;
  const pages = kept();
  if (doc === null || document.body.dataset['state'] !== 'shown' || pages.length === 0 || pages.length === allSlots.length) return null;
  return await doc.extractPages([{ document: null, includePages: pages }]);
}

function selection(): string {
  return document.getSelection()?.toString() ?? '';
}

document.addEventListener('dragstart', (event) => event.preventDefault());

Object.assign(globalThis, {
  wrenmiChoosing: choosing,
  wrenmiKept: kept,
  wrenmiKeptPdf: keptPdf,
  wrenmiSelection: selection,
  wrenmiState: state,
  wrenmiGoTo: goTo,
  wrenmiAll: all,
  wrenmiZoom: setZoom,
});

void start();
