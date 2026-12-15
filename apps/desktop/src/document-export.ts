import { randomBytes } from 'node:crypto';
import { mkdir, open, readdir, readFile, rename, rm, utimes } from 'node:fs/promises';
import { basename, dirname, join, posix } from 'node:path';

import {
  documentFileName,
  entryToDocx,
  entryToHtml,
  entryToOdt,
  type DocumentFormat,
  type DocumentInput,
  type RenderMath,
} from '@wrenmi/core';
import type { markdown } from '@wrenmi/core';
import { writeZip } from '@wrenmi/api';
import type { EntryDocumentSource } from '@wrenmi/api-contract';

type Doc = DocumentInput['doc'];

export { documentFileName };

export const DOCUMENT_FILTERS: Readonly<Record<DocumentFormat, Electron.FileFilter>> = {
  pdf: { name: 'PDF document', extensions: ['pdf'] },
  odt: { name: 'OpenDocument text', extensions: ['odt'] },
  docx: { name: 'Word document', extensions: ['docx'] },
  html: { name: 'Web page', extensions: ['html'] },
};

export function inputOf(source: EntryDocumentSource, withNotes = true): DocumentInput {
  return {
    title: source.title,
    doc: source.doc as unknown as Doc,
    pictures: new Map(source.pictures.map((p) => [p.blobId, { mediaType: p.mediaType, bytes: new Uint8Array(Buffer.from(p.data, 'base64')) }])),
    embeds: new Map(source.embeds.map((e) => [e.docId, { title: e.title, doc: e.doc as unknown as Doc }])),
    linkTitles: new Map(source.linkTitles.map((l) => [l.docId, l.title])),
    fileNames: new Map(source.fileNames.map((f) => [f.blobId, f.name])),
    dates: { createdAt: source.createdAt, updatedAt: source.updatedAt },
    ...(withNotes && source.notes.length > 0
      ? { notes: new Map(source.notes.map((n) => [n.id, { number: n.number, content: n.content as unknown as markdown.Block[] }])) }
      : {}),
  };
}

export function documentTimeOf(source: Pick<EntryDocumentSource, 'updatedAt'>): number {
  return source.updatedAt;
}

export function entryHref(from: string, to: string, format: DocumentFormat, printOrigin: string): string {
  if (format === 'pdf') return pdfEntryHref(from, to, printOrigin);
  const relative = posix.relative(posix.dirname(from), to);
  const href = relative.split('/').map((part) => (part === '..' ? part : encodeURIComponent(part))).join('/');
  return format === 'odt' ? `../${href}` : href;
}

function pdfLinkPrefix(depth: number, printOrigin: string): { readonly printed: string; readonly relative: string } {
  const origin = `${printOrigin}/`;
  let pad = Math.max(0, 3 * depth - origin.length);
  if ((origin.length + pad - 3 * depth) % 2 !== 0) pad += 1;
  const printed = `${origin}${'~'.repeat(pad)}`;
  const relative = `${'../'.repeat(depth)}${'./'.repeat((printed.length - 3 * depth) / 2)}`;
  return { printed, relative };
}

function pdfEntryHref(from: string, to: string, printOrigin: string): string {
  const depth = from.split('/').length - 1;
  return `${pdfLinkPrefix(depth, printOrigin).printed}${to.split('/').map(encodeURIComponent).join('/')}`;
}

export function relativeEntryLinks(pdf: Uint8Array, path: string, printOrigin: string): Uint8Array {
  const { printed, relative } = pdfLinkPrefix(path.split('/').length - 1, printOrigin);
  if (printed.length !== relative.length) return pdf;
  const text = Buffer.from(pdf).toString('latin1');
  const escaped = printed.replace(/[.*+?^${}()|[\]\\/~]/g, '\\$&');
  const rewritten = text.replace(new RegExp(`(/URI\\s*\\()${escaped}`, 'g'), `$1${relative}`);
  return rewritten === text ? pdf : new Uint8Array(Buffer.from(rewritten, 'latin1'));
}

export function pdfDate(ms: number): string {
  const at = new Date(ms);
  const two = (n: number): string => String(n).padStart(2, '0');
  return `D:${String(at.getUTCFullYear()).padStart(4, '0')}${two(at.getUTCMonth() + 1)}${two(at.getUTCDate())}${two(
    at.getUTCHours(),
  )}${two(at.getUTCMinutes())}${two(at.getUTCSeconds())}Z`;
}

export async function stampFile(path: string, modifiedAt: number | undefined): Promise<void> {
  if (modifiedAt === undefined || !Number.isFinite(modifiedAt)) return;
  const at = new Date(modifiedAt);
  await utimes(path, at, at);
}

export const PRINT_TITLE_PLACEHOLDER = 'x'.repeat(4200);

export function documentBytes(
  format: Exclude<DocumentFormat, 'pdf'>,
  input: DocumentInput,
  renderMath: RenderMath | undefined,
): Uint8Array {
  switch (format) {
    case 'html':
      return new TextEncoder().encode(entryToHtml(input, renderMath === undefined ? {} : { renderMath }));
    case 'odt':
      return writeZip(entryToOdt(input));
    case 'docx':
      return writeZip(entryToDocx(input));
  }
}

export function printPage(input: DocumentInput, renderMath: RenderMath | undefined, fontFaces: string): string {
  const options = { fontFaces, ...(renderMath === undefined ? {} : { renderMath }) };
  return entryToHtml(input, options).replace(
    /<title>[^<]*<\/title>/,
    `<title>${PRINT_TITLE_PLACEHOLDER}</title>`,
  );
}

export class PdfMetadataError extends Error {
  constructor(reason: string) {
    super(`the PDF's metadata could not be cleaned: ${reason}`);
    this.name = 'PdfMetadataError';
  }
}

function pdfText(text: string): string {
  let hex = 'FEFF';
  for (let i = 0; i < text.length; i++) hex += text.charCodeAt(i).toString(16).padStart(4, '0').toUpperCase();
  return `<${hex}>`;
}

// Keep the length: PDF offsets must not move.
export function blankPdfInfo(
  pdf: Uint8Array,
  title: string,
  dates?: { readonly createdAt: number; readonly updatedAt: number },
): Uint8Array {
  const text = Buffer.from(pdf).toString('latin1');
  if (/\/Type\s*\/Metadata\b/.test(text)) throw new PdfMetadataError('it carries an XMP metadata stream');
  const trailer = text.lastIndexOf('trailer');
  if (trailer < 0) throw new PdfMetadataError('no trailer');
  const ref = /\/Info\s+(\d+)\s+(\d+)\s+R/.exec(text.slice(trailer));
  if (ref === null) throw new PdfMetadataError('no information dictionary');
  const object = new RegExp(`(?:^|[\\r\\n])${ref[1]}\\s+${ref[2]}\\s+obj`).exec(text);
  if (object === null) throw new PdfMetadataError('the information dictionary is not where the trailer says');
  const start = object.index + object[0].length;
  const end = text.indexOf('endobj', start);
  if (end < 0) throw new PdfMetadataError('the information dictionary does not end');
  const room = end - start;

  const dated = dates === undefined ? '' : `/CreationDate (${pdfDate(dates.createdAt)})/ModDate (${pdfDate(dates.updatedAt)})`;
  let kept = [...title.trim()];
  let body = `\n<<${dated}/Title ${pdfText(kept.join(''))}>>\n`;
  while (body.length > room && kept.length > 0) {
    kept = kept.slice(0, -1);
    body = `\n<<${dated}/Title ${pdfText(kept.join(''))}>>\n`;
  }
  if (kept.length === 0) body = `\n<<${dated}>>\n`;
  if (body.length > room) throw new PdfMetadataError('no room for an empty dictionary');

  const out = Buffer.from(pdf);
  out.write(body.padEnd(room, ' '), start, 'latin1');
  return new Uint8Array(out);
}

export async function writeDocumentFile(destination: string, bytes: Uint8Array, modifiedAt?: number): Promise<void> {
  const partial = join(dirname(destination), `.${basename(destination)}.${randomBytes(6).toString('hex')}.partial`);
  const handle = await open(partial, 'wx', 0o600);
  let complete = false;
  try {
    await handle.writeFile(bytes);
    await handle.sync();
    await stampFile(partial, modifiedAt);
    complete = true;
  } finally {
    await handle.close();
    if (!complete) await rm(partial, { force: true }).catch(() => undefined);
  }
  try {
    await rename(partial, destination);
  } catch (error) {
    await rm(partial, { force: true }).catch(() => undefined);
    throw error;
  }
}

const PRINT_FAMILIES = new Set(['Inter', 'STIX Two Math']);

export async function bundledFontFaces(bundleRoot: string, assetBase: string): Promise<string> {
  const assets = join(bundleRoot, 'assets');
  let names: string[];
  try {
    names = await readdir(assets);
  } catch {
    return '';
  }
  let out = '';
  for (const name of names.filter((n) => n.endsWith('.css'))) {
    const css = await readFile(join(assets, name), 'utf8');
    for (const [rule] of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
      const family = /font-family:\s*["']?([^;"'}]+)/.exec(rule)?.[1]?.trim();
      if (family === undefined || !PRINT_FAMILIES.has(family)) continue;
      out += rule.replace(/url\(\s*["']?\.\/([A-Za-z0-9._-]+\.woff2)["']?\s*\)/g, (_m, file: string) => `url(${assetBase}${file})`);
    }
  }
  return out;
}

function safeName(title: string): string {
  const named = documentFileName(title, 'html');
  return named.slice(0, -'.html'.length);
}

export function documentPlan(
  entries: readonly { readonly docId: string; readonly title: string; readonly notebookId: string | null }[],
  notebooks: readonly { readonly docId: string; readonly title: string; readonly parentId: string | null }[],
  format: DocumentFormat,
): { readonly docId: string; readonly path: string }[] {
  const byId = new Map(notebooks.map((n) => [n.docId, n]));
  const folderOf = (id: string | null): string => {
    const names: string[] = [];
    let at = id === null ? undefined : byId.get(id);
    while (at !== undefined && names.length <= notebooks.length) {
      names.unshift(safeName(at.title));
      at = at.parentId === null ? undefined : byId.get(at.parentId);
    }
    return names.join('/');
  };
  const taken = new Set<string>();
  return entries.map((entry) => {
    const folder = folderOf(entry.notebookId);
    const base = safeName(entry.title);
    const at = (n: number): string => {
      const name = `${base}${n === 1 ? '' : ` (${String(n)})`}.${format}`;
      return folder === '' ? name : `${folder}/${name}`;
    };
    let n = 1;
    while (taken.has(at(n).toLocaleLowerCase())) n += 1;
    const path = at(n);
    taken.add(path.toLocaleLowerCase());
    return { docId: entry.docId, path };
  });
}

export async function writeDocumentFolder(
  root: string,
  files: readonly { readonly path: string; readonly bytes: Uint8Array; readonly entryTime?: number }[],
): Promise<void> {
  const made: string[] = [];
  try {
    for (const file of files) {
      const at = join(root, ...file.path.split('/'));
      const firstNew = await mkdir(dirname(at), { recursive: true });
      if (firstNew !== undefined) made.push(firstNew);
      const handle = await open(at, 'wx', 0o600);
      made.push(at);
      try {
        await handle.writeFile(file.bytes);
      } finally {
        await handle.close();
      }
      await stampFile(at, file.entryTime);
    }
  } catch (error) {
    for (const path of made.reverse()) await rm(path, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
}

const TRANSLIT: ReadonlyMap<string, string> = new Map(
  Object.entries({
    α: 'a', β: 'v', γ: 'g', δ: 'd', ε: 'e', ζ: 'z', η: 'i', θ: 'th', ι: 'i', κ: 'k', λ: 'l', μ: 'm', ν: 'n', ξ: 'x',
    ο: 'o', π: 'p', ρ: 'r', σ: 's', ς: 's', τ: 't', υ: 'y', φ: 'f', χ: 'ch', ψ: 'ps', ω: 'o',
    а: 'a', б: 'b', в: 'v', г: 'g', ґ: 'g', д: 'd', е: 'e', є: 'ye', ж: 'zh', з: 'z', и: 'i', і: 'i', ї: 'yi', й: 'y',
    к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r', с: 's', т: 't', у: 'u', ф: 'f', х: 'kh', ц: 'ts', ч: 'ch',
    ш: 'sh', щ: 'shch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya',
    ß: 'ss', æ: 'ae', ø: 'o', œ: 'oe', đ: 'd', ł: 'l', þ: 'th', ð: 'd',
  }),
);

export function linkSafeName(name: string): string {
  let out = '';
  const bare = name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[οΟ][υΥ]/g, (pair) => (pair[0] === 'Ο' ? 'O' : 'o') + (pair[1] === 'Υ' ? 'U' : 'u'));
  for (const ch of bare) {
    const lower = ch.toLowerCase();
    const latin = TRANSLIT.get(lower);
    if (latin !== undefined) out += ch !== lower && latin !== '' ? latin[0]!.toUpperCase() + latin.slice(1) : latin;
    else out += /[A-Za-z0-9._-]/.test(ch) ? ch : '-';
  }
  const kept = out
    .replace(/-{2,}/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[-.]+|[-.]+$/g, '')
    .slice(0, 100)
    .replace(/[-.]+$/, '');
  if (kept === '') return 'File';
  return /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(kept) ? `File-${kept}` : kept;
}

const SAME_ENDING: ReadonlyMap<string, string> = new Map([
  ['jpeg', 'jpg'],
  ['jpe', 'jpg'],
  ['tiff', 'tif'],
  ['htm', 'html'],
  ['mpga', 'mp3'],
  ['oga', 'ogg'],
  ['opus', 'ogg'],
  ['markdown', 'md'],
  ['text', 'txt'],
]);

export function attachmentPaths(
  files: readonly { readonly blobId: string; readonly name: string | null; readonly extension: string }[],
): Map<string, string> {
  const out = new Map<string, string>();
  const taken = new Set<string>();
  for (const file of files) {
    const named = file.name?.trim() || 'File';
    const dot = named.lastIndexOf('.');
    const ending = dot > 0 ? named.slice(dot + 1) : '';
    const said = ending.toLowerCase();
    const fits = /^[A-Za-z0-9]{1,5}$/.test(ending) && (file.extension === 'bin' || (SAME_ENDING.get(said) ?? said) === file.extension);
    const stem = linkSafeName(fits ? named.slice(0, dot) : named);
    const ext = fits ? ending : file.extension;
    const at = (n: number): string => `attachments/${stem}${n === 1 ? '' : `-${String(n)}`}.${ext}`;
    let n = 1;
    while (taken.has(at(n).toLocaleLowerCase())) n += 1;
    taken.add(at(n).toLocaleLowerCase());
    out.set(file.blobId, at(n));
  }
  return out;
}

export function relativePdfLinks(pdf: Uint8Array, printOrigin: string): Uint8Array {
  const from = `${printOrigin}/`;
  if (from.length % 2 !== 0) return pdf;
  const to = './'.repeat(from.length / 2);
  const text = Buffer.from(pdf).toString('latin1');
  const escaped = from.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const rewritten = text.replace(new RegExp(`(/URI\\s*\\()${escaped}`, 'g'), `$1${to}`);
  return rewritten === text ? pdf : new Uint8Array(Buffer.from(rewritten, 'latin1'));
}
