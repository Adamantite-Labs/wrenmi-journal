export const MARKS = ['link', 'bold', 'italic', 'strike', 'highlight', 'underline', 'superscript', 'subscript', 'code'] as const;
export type MarkName = (typeof MARKS)[number];

export interface LinkAttrs {
  readonly href: string;
  readonly title: string | null;
}

export type Mark =
  | { readonly type: 'link'; readonly attrs: LinkAttrs }
  | { readonly type: Exclude<MarkName, 'link'> };

export interface TextNode {
  readonly type: 'text';
  readonly text: string;
  readonly marks?: readonly Mark[];
}

export interface AttachmentAudioNode {
  readonly type: 'attachmentAudio';
  readonly attrs: {
    readonly blobId: string;
    readonly name: string | null;
    readonly loop?: true;
  };
}

export interface AttachmentFileNode {
  readonly type: 'attachmentFile';
  readonly attrs: {
    readonly blobId: string;
    readonly name: string | null;
  };
}

export interface HardBreak {
  readonly type: 'hardBreak';
}

export interface AttachmentImageNode {
  readonly type: 'attachmentImage';
  readonly attrs: {
    readonly blobId: string;
    readonly alt: string | null;
    readonly width: number | null;
    readonly source?: string;
  };
}

export interface WrenmiLinkNode {
  readonly type: 'wrenmiLink';
  readonly attrs: {
    readonly kind: 'entry' | 'notebook';
    readonly docId: string;
    readonly label?: string;
    readonly anchor?: string;
  };
}

export interface WikiLinkNode {
  readonly type: 'wikiLink';
  readonly attrs: { readonly target: string; readonly heading: string | null; readonly label: string | null };
}

export interface WebPictureNode {
  readonly type: 'webPicture';
  readonly attrs: {
    readonly src: string;
    readonly alt: string | null;
    readonly page?: string;
  };
}

export interface MathInlineNode {
  readonly type: 'mathInline';
  readonly attrs: { readonly tex: string };
}

export interface NoteRefNode {
  readonly type: 'noteRef';
  readonly attrs: { readonly id: string };
}

export type InlineNode =
  | NoteRefNode
  | TextNode
  | HardBreak
  | AttachmentImageNode
  | AttachmentAudioNode
  | AttachmentFileNode
  | WrenmiLinkNode
  | WikiLinkNode
  | WebPictureNode
  | MathInlineNode;

export interface Paragraph {
  readonly type: 'paragraph';
  readonly content: readonly InlineNode[];
}

export interface Heading {
  readonly type: 'heading';
  readonly attrs: { readonly level: 1 | 2 | 3 | 4 | 5 | 6; readonly anchor?: string };
  readonly content: readonly InlineNode[];
}

export interface Blockquote {
  readonly type: 'blockquote';
  readonly content: readonly Block[];
}

export interface ListItem {
  readonly type: 'listItem';
  readonly content: readonly Block[];
}

export interface BulletList {
  readonly type: 'bulletList';
  readonly content: readonly ListItem[];
}

export interface OrderedList {
  readonly type: 'orderedList';
  readonly attrs: { readonly start: number };
  readonly content: readonly ListItem[];
}

export interface TaskItem {
  readonly type: 'taskItem';
  readonly attrs: { readonly checked: boolean };
  readonly content: readonly Block[];
}

export interface TaskList {
  readonly type: 'taskList';
  readonly content: readonly TaskItem[];
}

export interface CodeBlock {
  readonly type: 'codeBlock';
  readonly attrs: { readonly language: string | null };
  readonly text: string;
}

export interface HorizontalRule {
  readonly type: 'horizontalRule';
}

export type Align = 'left' | 'center' | 'right';

export interface TableCell {
  readonly type: 'tableCell' | 'tableHeader';
  readonly attrs: { readonly align: Align | null };
  readonly content: readonly [Paragraph];
}

export interface TableRow {
  readonly type: 'tableRow';
  readonly content: readonly TableCell[];
}

export interface Table {
  readonly type: 'table';
  readonly content: readonly TableRow[];
}

export interface Callout {
  readonly type: 'callout';
  readonly attrs: {
    readonly kind: string;
    readonly title: string | null;
    readonly fold: '+' | '-' | null;
  };
  readonly content: readonly Block[];
}

export interface EntryEmbed {
  readonly type: 'entryEmbed';
  readonly attrs: { readonly docId: string };
}

export const KEPT_REASONS = [
  'html',
  'math',
  'footnote',
  'reference',
  'plugin',
  'comment',
  'image',
  'link',
  'table',
  'list',
  'other',
] as const;
export type KeptReason = (typeof KEPT_REASONS)[number];

export interface KeptAsWritten {
  readonly type: 'keptAsWritten';
  readonly attrs: { readonly reason: KeptReason };
  readonly text: string;
}

export interface MathBlock {
  readonly type: 'mathBlock';
  readonly attrs: { readonly tex: string };
}

export type Block =
  | MathBlock
  | Paragraph
  | Heading
  | Blockquote
  | BulletList
  | OrderedList
  | ListItem
  | TaskList
  | TaskItem
  | CodeBlock
  | HorizontalRule
  | Table
  | TableRow
  | TableCell
  | Callout
  | EntryEmbed
  | KeptAsWritten;

export interface Doc {
  readonly type: 'doc';
  readonly content: readonly Block[];
}

export const NODES = Object.freeze({
  paragraph: 'inline*',
  heading: 'inline*',
  blockquote: 'block+',
  bulletList: 'listItem+',
  orderedList: 'listItem+',
  listItem: 'paragraph block*',
  taskList: 'taskItem+',
  taskItem: 'paragraph block*',
  codeBlock: 'text*',
  horizontalRule: '',
  table: 'tableRow+',
  tableRow: '(tableCell | tableHeader)*',
  tableCell: 'paragraph',
  tableHeader: 'paragraph',
  callout: 'block*',
  entryEmbed: '',
  keptAsWritten: 'text*',
  hardBreak: '',
  attachmentImage: '',
  attachmentAudio: '',
  attachmentFile: '',
  wrenmiLink: '',
  wikiLink: '',
  webPicture: '',
  mathInline: '',
  mathBlock: '',
  noteRef: '',
} as const);

export function isInlineTex(tex: string): boolean {
  return tex !== '' && tex.length <= 4000 && !/[$\n\r]/.test(tex) && tex.trim() === tex;
}

export function isBlockTex(tex: string): boolean {
  return tex.trim() !== '' && tex.length <= 20000 && !tex.includes('$$') && !/^\n|\n$/.test(tex);
}

export const LINK_SCHEMES = ['http:', 'https:', 'mailto:'] as const;

export function isWebPictureSrc(src: string): boolean {
  return src.length <= 2048 && /^https?:\/\/[^\s/?#]+[^\s]*$/i.test(src);
}

export function isAllowedHref(href: string): boolean {
  const match = /^([a-z][a-z0-9+.-]*:)/i.exec(href);
  return match !== null && (LINK_SCHEMES as readonly string[]).includes((match[1] as string).toLowerCase());
}

export const BLOB_ID = /^[0-9a-f]{32}$/;

export const ANCHOR = /^[0-9a-f]{12}$/;

export const NOTE_ID = ANCHOR;

function marksEqual(a: readonly Mark[] | undefined, b: readonly Mark[] | undefined): boolean {
  const x = a ?? [];
  const y = b ?? [];
  if (x.length !== y.length) return false;
  return x.every((mark, i) => {
    const other = y[i] as Mark;
    if (mark.type !== other.type) return false;
    if (mark.type === 'link' && other.type === 'link') {
      return mark.attrs.href === other.attrs.href && mark.attrs.title === other.attrs.title;
    }
    return true;
  });
}

export function sortMarks(marks: readonly Mark[]): Mark[] {
  return [...marks].sort((a, b) => MARKS.indexOf(a.type) - MARKS.indexOf(b.type));
}

export function normaliseInline(nodes: readonly InlineNode[]): InlineNode[] {
  const out: InlineNode[] = [];
  for (const node of nodes) {
    if (node.type !== 'text') {
      out.push(node);
      continue;
    }
    if (node.text === '') continue;
    const marks = sortMarks(node.marks ?? []);
    const last = out[out.length - 1];
    if (last !== undefined && last.type === 'text' && marksEqual(last.marks, marks)) {
      out[out.length - 1] = withMarks(last.text + node.text, marks);
    } else {
      out.push(withMarks(node.text, marks));
    }
  }
  return out;
}

export function withMarks(text: string, marks: readonly Mark[]): TextNode {
  return marks.length === 0 ? { type: 'text', text } : { type: 'text', text, marks };
}

export function nodesEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value as unknown[];
    const inline = items.length > 0 && items.every(isInlineNode);
    return (inline ? normaliseInline(items as InlineNode[]) : items).map(canonical);
  }
  if (value !== null && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([x], [y]) => (x < y ? -1 : x > y ? 1 : 0));
    return Object.fromEntries(entries.map(([k, v]) => [k, canonical(v)]));
  }
  return value;
}

const INLINE_TYPES = new Set(['noteRef', 'text', 'hardBreak', 'attachmentImage', 'attachmentAudio', 'attachmentFile', 'wrenmiLink', 'wikiLink', 'webPicture', 'mathInline']);

function isInlineNode(value: unknown): value is InlineNode {
  return (
    value !== null &&
    typeof value === 'object' &&
    INLINE_TYPES.has((value as { type?: unknown }).type as string)
  );
}
