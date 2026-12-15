import type { Block, Doc } from '../markdown/model.js';

export interface DocumentPicture {
  readonly mediaType: string;
  readonly bytes: Uint8Array;
}

export interface DocumentNote {
  readonly number: number;
  readonly content: readonly Block[];
}

export const NOTES_HEADING = 'Notes';

export interface DocumentEmbed {
  readonly title: string;
  readonly doc: Doc;
}

export interface DocumentInput {
  readonly title: string;
  readonly doc: Doc;
  readonly pictures: ReadonlyMap<string, DocumentPicture>;
  readonly embeds: ReadonlyMap<string, DocumentEmbed>;
  readonly linkTitles: ReadonlyMap<string, string>;
  readonly attached?: ReadonlyMap<string, string>;
  readonly fileNames?: ReadonlyMap<string, string>;
  readonly dates?: { readonly createdAt: number; readonly updatedAt: number };
  readonly notes?: ReadonlyMap<string, DocumentNote>;
  readonly entryLinks?: ReadonlyMap<string, string>;
}

export function entryHrefOf(input: DocumentInput, attrs: { readonly kind: string; readonly docId: string }): string | null {
  return attrs.kind === 'entry' ? (input.entryLinks?.get(attrs.docId) ?? null) : null;
}

export function notesInOrder(input: DocumentInput): DocumentNote[] {
  return [...(input.notes?.values() ?? [])].sort((a, b) => a.number - b.number);
}

export const ATTACHED = 'Attached';

export function fileOrAudio(
  input: DocumentInput,
  node: { readonly attrs: { readonly blobId: string; readonly name: string | null } },
  kind: 'file' | 'audio',
): { readonly words: string; readonly path: string | null } {
  const path = input.attached?.get(node.attrs.blobId) ?? null;
  const own = input.fileNames?.get(node.attrs.blobId) ?? node.attrs.name;
  if (path === null) return { words: kind === 'file' ? fileWords(own) : audioWords(own), path: null };
  const name = own?.trim();
  return { words: `${ATTACHED}: ${name === undefined || name === '' ? path.slice(path.lastIndexOf('/') + 1) : name}`, path };
}

export function attachedFilesOf(doc: unknown): { readonly blobId: string; readonly name: string | null }[] {
  const out: { blobId: string; name: string | null }[] = [];
  const walk = (node: unknown): void => {
    if (typeof node !== 'object' || node === null) return;
    const n = node as { type?: unknown; attrs?: { blobId?: unknown; name?: unknown }; content?: unknown };
    if ((n.type === 'attachmentFile' || n.type === 'attachmentAudio') && typeof n.attrs?.blobId === 'string') {
      if (!out.some((f) => f.blobId === n.attrs!.blobId)) {
        out.push({ blobId: n.attrs.blobId as string, name: typeof n.attrs.name === 'string' ? n.attrs.name : null });
      }
    }
    if (Array.isArray(n.content)) for (const child of n.content) walk(child);
  };
  walk(doc);
  return out;
}

export function relativeHref(path: string): string {
  return path.split('/').map(encodeURIComponent).join('/');
}

export type RenderMath = (tex: string, display: boolean) => string | null;

export const DOCUMENT_FORMATS = ['pdf', 'odt', 'docx', 'html'] as const;
export type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

export const DRAWABLE_PICTURES: ReadonlyMap<string, string> = new Map([
  ['image/jpeg', 'jpeg'],
  ['image/png', 'png'],
  ['image/gif', 'gif'],
  ['image/webp', 'webp'],
]);

export const ABSENT = Object.freeze({
  webPicture: 'Picture not included',
  missingPicture: 'Picture missing from the journal',
  undrawablePicture: 'Picture in a format this document cannot show',
  missingEmbed: 'Embedded entry not found',
  audio: 'Audio not included',
  file: 'File not included',
});

export function fileWords(name: string | null): string {
  const named = name?.trim();
  return named === undefined || named === '' ? ABSENT.file : `${ABSENT.file}: ${named}`;
}

export function audioWords(name: string | null): string {
  const named = name?.trim();
  return named === undefined || named === '' ? ABSENT.audio : `${ABSENT.audio}: ${named}`;
}

export function linkWords(
  attrs: { readonly docId: string; readonly label?: string; readonly kind: 'entry' | 'notebook' },
  titles: ReadonlyMap<string, string>,
): string {
  const label = attrs.label?.trim();
  if (label !== undefined && label !== '') return label;
  return titles.get(attrs.docId) ?? (attrs.kind === 'entry' ? 'an entry' : 'a notebook');
}

export function wikiWords(attrs: { readonly target: string; readonly heading: string | null; readonly label: string | null }): string {
  if (attrs.label !== null && attrs.label.trim() !== '') return attrs.label;
  return attrs.heading === null ? attrs.target : `${attrs.target} › ${attrs.heading}`;
}

export function documentFileName(title: string, format: DocumentFormat): string {
  const base = title
    .normalize('NFC')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .slice(0, 120)
    .trim();
  return `${base === '' ? 'Untitled' : base}.${format}`;
}
