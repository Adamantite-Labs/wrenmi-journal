export const DOCUMENT_NODES = Object.freeze({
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

export const DOCUMENT_MARKS = Object.freeze(['link', 'bold', 'italic', 'strike', 'highlight', 'underline', 'superscript', 'subscript', 'code'] as const);

export const KEPT_REASONS = Object.freeze([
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
] as const);

export type KeptReason = (typeof KEPT_REASONS)[number];

export const NOTES_MAP = 'notes';

export const NOTE_TAGS_KEY = 'noteTags';
