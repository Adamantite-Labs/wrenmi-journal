export interface ExportEntry {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly text: string;
  readonly bodyState: Uint8Array;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
  readonly attachments: readonly Uint8Array[];
  readonly notebookId: Uint8Array | null;
}

export interface ExportNotebook {
  readonly docId: Uint8Array;
  readonly title: string;
  readonly parentId: Uint8Array | null;
  readonly icon?: string;
}

export interface ExportField {
  readonly fieldId: Uint8Array;
  readonly name: string;
  readonly type: string;
  readonly options: readonly string[];
  readonly scope: { readonly kind: 'all' } | { readonly kind: 'notebooks'; readonly notebookIds: readonly string[] };
  readonly role?: string;
  readonly showName?: boolean;
  readonly icon?: string;
}

export interface ExportAttachmentInfo {
  readonly id: Uint8Array;
  readonly mediaType: string;
  readonly byteLength: number;
  readonly name?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
  readonly source?: { readonly kind: 'web'; readonly address: string; readonly savedAt: number };
}

export interface ExportAttachment extends ExportAttachmentInfo {
  readonly bytes: Uint8Array;
}

export interface ExportFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly store?: true;
  readonly entryTime?: number;
}

export type ExportPinItem =
  | { readonly kind: 'pin'; readonly id: Uint8Array; readonly colour?: string }
  | {
      readonly kind: 'group';
      readonly name: string;
      readonly colour?: string;
      readonly icon?: string;
      readonly ids: readonly Uint8Array[];
    };

export interface ExportPayload {
  readonly entries: readonly ExportEntry[];
  readonly notebooks: readonly ExportNotebook[];
  readonly fields?: readonly ExportField[];
  readonly pins?: readonly ExportPinItem[];
  readonly attachments: readonly ExportAttachmentInfo[];
  readonly exportedAt: number;
}

export function hex(bytes: Uint8Array): string {
  let out = '';
  for (const b of bytes) out += b.toString(16).padStart(2, '0');
  return out;
}

export function base64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i] ?? 0;
    const b = bytes[i + 1];
    const c = bytes[i + 2];
    const n = (a << 16) | ((b ?? 0) << 8) | (c ?? 0);
    out += BASE64_ALPHABET[(n >>> 18) & 63] ?? '';
    out += BASE64_ALPHABET[(n >>> 12) & 63] ?? '';
    out += b === undefined ? '=' : (BASE64_ALPHABET[(n >>> 6) & 63] ?? '');
    out += c === undefined ? '=' : (BASE64_ALPHABET[n & 63] ?? '');
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[\r\n]/gu, '');
  if (!/^[A-Za-z0-9+/]*={0,2}$/u.test(clean) || clean.length % 4 !== 0) {
    throw new Error('not base64');
  }
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((clean.length / 4) * 3 - padding);
  let at = 0;
  for (let i = 0; i < clean.length; i += 4) {
    let n = 0;
    for (let j = 0; j < 4; j++) {
      const ch = clean[i + j] ?? '=';
      n = (n << 6) | (ch === '=' ? 0 : BASE64_INDEX.get(ch) ?? 0);
    }
    if (at < out.length) out[at++] = (n >>> 16) & 0xff;
    if (at < out.length) out[at++] = (n >>> 8) & 0xff;
    if (at < out.length) out[at++] = n & 0xff;
  }
  return out;
}

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_INDEX = new Map([...BASE64_ALPHABET].map((ch, i) => [ch, i]));

export function safeTitleSegment(title: string, limit = 48): string {
  const kept = [...title.normalize('NFC')]
    .map((ch) => (/[A-Za-z0-9 ._-]/.test(ch) ? ch : ' '))
    .join('')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')
    .replace(/[.\s]+$/, '');
  return kept.slice(0, limit).trim().replace(/[.\s]+$/, '');
}

const RESERVED = new Set([
  'con', 'prn', 'aux', 'nul',
  'com1', 'com2', 'com3', 'com4', 'com5', 'com6', 'com7', 'com8', 'com9',
  'lpt1', 'lpt2', 'lpt3', 'lpt4', 'lpt5', 'lpt6', 'lpt7', 'lpt8', 'lpt9',
]);

export function entryFileName(entry: ExportEntry, extension: string): string {
  const id = hex(entry.docId);
  const titlePart = safeTitleSegment(entry.title);
  const stem = titlePart === '' ? id : `${titlePart}-${id}`;
  const guarded = RESERVED.has(titlePart.toLowerCase()) ? `_${stem}` : stem;
  return `${guarded}.${extension}`;
}
