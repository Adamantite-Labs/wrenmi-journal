import { z } from 'zod';
import { DocId, Pagination } from './common.js';
import { DateValue, FieldType, FieldValue, FieldValuesPatch } from './fields.js';
import { Icon } from './icons.js';

export const EntrySummary = z.object({
  docId: DocId,
  title: z.string(),
  excerpt: z.string(),
  thumbnail: DocId.nullable(),
  icon: Icon.nullable().optional(),
  createdAt: z.int(),
  updatedAt: z.int(),
  tags: z.array(z.string()),
  fileTags: z.array(z.string()).optional(),
  notebookId: DocId.nullable(),
  todo: z.object({ done: z.boolean(), due: DateValue.nullable() }).nullable().optional(),
});
export type EntrySummary = z.infer<typeof EntrySummary>;

export const ENTRY_META_FIELD = 'entry';
export const THUMBNAIL_KEY = 'thumbnail';
export const NO_THUMBNAIL = 'none';
export const MAIN_AUDIO_KEY = 'mainAudio';

export const IMPORTED_KEY = 'imported';

export interface ImportedDetails {
  readonly source: string;
  readonly id: string;
  readonly fields: Readonly<Record<string, unknown>>;
  readonly links?: Readonly<Record<string, string>>;
}

export const ListEntriesQuery = Pagination.extend({
  limit: z.int().min(1).optional(),
  deleted: z.boolean().default(false),
  tag: z.string().max(128).optional(),
});
export type ListEntriesQuery = z.infer<typeof ListEntriesQuery>;

export const ListEntriesResponse = z.object({
  entries: z.array(EntrySummary),
  nextCursor: z.string().nullable(),
});
export type ListEntriesResponse = z.infer<typeof ListEntriesResponse>;

export const DeleteEntryQuery = z.object({
  permanent: z.boolean().default(false),
});
export type DeleteEntryQuery = z.infer<typeof DeleteEntryQuery>;

export const EntryBody = z.string().max(4 * 1024 * 1024);

export const EntryBodyState = z.string().base64().max(8 * 1024 * 1024);

export const CreateEntryRequest = z.object({
  title: z.string().max(1024),
  body: EntryBody.default(''),
  bodyState: EntryBodyState.optional(),
  tags: z.array(z.string().max(128)).max(64).default([]),
  notebookId: DocId,
});
export type CreateEntryRequest = z.infer<typeof CreateEntryRequest>;

export const EntryDetail = z.object({
  docId: DocId,
  title: z.string(),
  body: EntryBody,
  bodyState: EntryBodyState,
  excerpt: z.string(),
  thumbnail: DocId.nullable(),
  icon: Icon.nullable().optional(),
  tags: z.array(z.string()),
  createdAt: z.int(),
  updatedAt: z.int(),
  deletedAt: z.int().nullable(),
  todo: z.object({ done: z.boolean(), due: z.string().nullable() }).nullable().optional(),
  notebookId: DocId.nullable(),
  fileTags: z
    .array(z.object({ tag: z.string(), files: z.array(z.object({ blobId: DocId, name: z.string().nullable() })) }))
    .optional(),
});
export type EntryDetail = z.infer<typeof EntryDetail>;

export const UpdateEntryRequest = z.object({
  title: z.string().max(1024).optional(),
  body: EntryBody.optional(),
  bodyState: EntryBodyState.optional(),
  tags: z.array(z.string().max(128)).max(64).optional(),
  fields: FieldValuesPatch.optional(),
  startsSession: z.boolean().optional(),
});
export type UpdateEntryRequest = z.infer<typeof UpdateEntryRequest>;

export const VersionReason = z.enum(['session', 'restore', 'import', 'markdown']);
export type VersionReason = z.infer<typeof VersionReason>;

export const KindCounts = z.object({
  link: z.int().nonnegative(),
  picture: z.int().nonnegative(),
  file: z.int().nonnegative(),
  recording: z.int().nonnegative(),
});

export const TextChange = z.object({
  quote: z.object({ kind: z.enum(['added', 'removed']), text: z.string() }).optional(),
  words: z.int().nonnegative().nullable(),
  added: KindCounts,
  removed: KindCounts,
  formatting: z.boolean(),
});
export type TextChange = z.infer<typeof TextChange>;

export const VersionChanges = z.object({
  words: z.boolean(),
  title: z.boolean().optional(),
  text: TextChange.optional(),
  fields: z.array(
    z.object({
      fieldId: DocId,
      name: z.string().nullable(),
      type: FieldType.nullable(),
      before: FieldValue.nullable(),
      after: FieldValue.nullable(),
    }),
  ),
  icon: z.boolean(),
  notes: z.boolean().optional(),
});
export type VersionChanges = z.infer<typeof VersionChanges>;

export const EntryVersionSummary = z.object({
  versionId: DocId,
  takenAt: z.int(),
  reason: VersionReason,
  byteLength: z.int().nonnegative(),
  changes: VersionChanges.optional(),
});
export type EntryVersionSummary = z.infer<typeof EntryVersionSummary>;

export const EntryVersionList = z.object({ versions: z.array(EntryVersionSummary) });
export type EntryVersionList = z.infer<typeof EntryVersionList>;

export const CompareSegment = z.object({ text: z.string(), changed: z.boolean() });
export type CompareSegment = z.infer<typeof CompareSegment>;

export const EntryVersionDetail = EntryVersionSummary.extend({
  title: z.string(),
  markdown: z.string(),
  current: z.object({ title: z.string(), markdown: z.string() }),
  compared: z.object({
    was: z.array(z.array(CompareSegment)),
    now: z.array(z.array(CompareSegment)),
    pairs: z.array(z.tuple([z.int().nonnegative(), z.int().nonnegative()])),
  }),
});
export type EntryVersionDetail = z.infer<typeof EntryVersionDetail>;

export const EntryMarkdown = z.object({ markdown: z.string() });
export type EntryMarkdown = z.infer<typeof EntryMarkdown>;

export const EntryDocumentSource = z.object({
  title: z.string(),
  createdAt: z.number().int(),
  updatedAt: z.number().int(),
  doc: z.record(z.string(), z.unknown()),
  pictures: z.array(z.object({ blobId: z.string(), mediaType: z.string(), data: z.string() })),
  embeds: z.array(z.object({ docId: z.string(), title: z.string(), doc: z.record(z.string(), z.unknown()) })),
  linkTitles: z.array(z.object({ docId: z.string(), title: z.string() })),
  fileNames: z.array(z.object({ blobId: z.string(), name: z.string() })),
  notes: z.array(z.object({ id: z.string(), number: z.number().int(), content: z.array(z.record(z.string(), z.unknown())) })),
});
export type EntryDocumentSource = z.infer<typeof EntryDocumentSource>;

export const MarkdownEditRequest = z.object({
  markdown: EntryBody,
  title: z.string().max(1024).optional(),
  tags: z.array(z.string().max(128)).max(64).optional(),
  fields: FieldValuesPatch.optional(),
  startsSession: z.boolean().optional(),
});
export type MarkdownEditRequest = z.infer<typeof MarkdownEditRequest>;

export const ReadMarkdownRequest = z.object({
  markdown: EntryBody,
  frontMatter: z.boolean().optional(),
});
export type ReadMarkdownRequest = z.infer<typeof ReadMarkdownRequest>;

export const ReadMarkdownResponse = z.object({
  content: z.array(z.record(z.string(), z.unknown())),
  frontMatter: z.string().nullable().optional(),
});
export type ReadMarkdownResponse = z.infer<typeof ReadMarkdownResponse>;

export const ForgetVersionsResponse = z.object({ forgotten: z.int().nonnegative() });
export type ForgetVersionsResponse = z.infer<typeof ForgetVersionsResponse>;

export const VersionUsage = z.object({
  count: z.int().nonnegative(),
  byteLength: z.int().nonnegative(),
});
export type VersionUsage = z.infer<typeof VersionUsage>;

export const VersionUsageByEntry = z.object({
  entries: z.array(
    z.object({
      docId: z.string().regex(/^[0-9a-f]{32}$/),
      title: z.string(),
      trashed: z.boolean(),
      count: z.int().nonnegative(),
      byteLength: z.int().nonnegative(),
    }),
  ),
});
export type VersionUsageByEntry = z.infer<typeof VersionUsageByEntry>;

export const TrashUsage = z.object({
  count: z.int().nonnegative(),
  byteLength: z.int().nonnegative(),
  files: z.int().nonnegative(),
  fileBytes: z.int().nonnegative(),
  keptFiles: z.int().nonnegative(),
});
export type TrashUsage = z.infer<typeof TrashUsage>;

export const TrashUsageQuery = z.object({
  entry: z.array(DocId).default([]),
  notebook: z.array(DocId).default([]),
});
export type TrashUsageQuery = z.infer<typeof TrashUsageQuery>;

export const ENTRY_DATE_LIMIT_MS = 8_640_000_000_000_000;

export const SetEntryDatesRequest = z
  .object({
    createdAt: z.int().min(-ENTRY_DATE_LIMIT_MS).max(ENTRY_DATE_LIMIT_MS).optional(),
    updatedAt: z.int().min(-ENTRY_DATE_LIMIT_MS).max(ENTRY_DATE_LIMIT_MS).optional(),
  })
  .refine((body) => body.createdAt !== undefined || body.updatedAt !== undefined, {
    message: 'no dates were given',
  });
export type SetEntryDatesRequest = z.infer<typeof SetEntryDatesRequest>;

export const SECTION_ANCHOR = /^[0-9a-f]{12}$/;

export const EntrySection = z.object({
  anchor: z.string().regex(SECTION_ANCHOR).nullable(),
  level: z.int().min(1).max(6),
  text: z.string(),
});
export type EntrySection = z.infer<typeof EntrySection>;

export const EntrySectionsResponse = z.object({ sections: z.array(EntrySection) });
export type EntrySectionsResponse = z.infer<typeof EntrySectionsResponse>;

export const CreateEntryResponse = z.object({
  docId: DocId,
});
export type CreateEntryResponse = z.infer<typeof CreateEntryResponse>;

export const TagColour = z.enum(['cinnabar', 'jaffa', 'saffron', 'fern', 'cornflower', 'amethyst', 'rose']);
export type TagColour = z.infer<typeof TagColour>;

export const TagsResponse = z.object({
  tags: z.array(z.string()),
  colours: z.record(z.string(), TagColour),
  icons: z.record(z.string(), Icon),
});
export type TagsResponse = z.infer<typeof TagsResponse>;

export const SetTagColourRequest = z.object({
  tag: z.string().trim().min(1).max(128),
  colour: TagColour.nullable(),
});
export type SetTagColourRequest = z.infer<typeof SetTagColourRequest>;

export const TagQuery = z.object({
  tag: z.string().trim().min(1).max(128),
});
export type TagQuery = z.infer<typeof TagQuery>;

export const TagUsageResponse = z.object({
  live: z.int().min(0),
  trashed: z.int().min(0),
});
export type TagUsageResponse = z.infer<typeof TagUsageResponse>;

export const TagOverviewItem = z.object({
  name: z.string(),
  live: z.int().min(0),
  trashed: z.int().min(0),
  files: z.int().min(0),
  colour: TagColour.nullable(),
  icon: Icon.nullable(),
});
export type TagOverviewItem = z.infer<typeof TagOverviewItem>;

export const TagOverviewResponse = z.object({ tags: z.array(TagOverviewItem) });
export type TagOverviewResponse = z.infer<typeof TagOverviewResponse>;

export const DeleteTagRequest = z.object({
  tag: z.string().trim().min(1).max(128),
});
export type DeleteTagRequest = z.infer<typeof DeleteTagRequest>;

export const DeleteTagResponse = z.object({
  entries: z.int().min(0),
});
export type DeleteTagResponse = z.infer<typeof DeleteTagResponse>;

export const RenameTagRequest = z.object({
  from: z.string().trim().min(1).max(128),
  to: z
    .string()
    .trim()
    .min(1)
    .max(128)
    .refine((tag) => !tag.includes(','), 'a tag cannot contain a comma'),
});
export type RenameTagRequest = z.infer<typeof RenameTagRequest>;

export const RenameTagResponse = z.object({
  entries: z.int().min(0),
});
export type RenameTagResponse = z.infer<typeof RenameTagResponse>;

export const SearchHit = z.object({
  docId: DocId,
  title: z.string(),
  snippet: z.string(),
  score: z.number(),
  tags: z.array(z.string()),
  fileTags: z.array(z.string()).optional(),
  inNote: z.boolean().optional(),
  createdAt: z.int(),
  updatedAt: z.int(),
  notebookId: DocId.nullable(),
});
export type SearchHit = z.infer<typeof SearchHit>;

export const MATCH_OPEN = '\uE000';
export const MATCH_CLOSE = '\uE001';

export const SearchDateField = z.enum(['created', 'updated']);
export type SearchDateField = z.infer<typeof SearchDateField>;

export const AttachmentKind = z.enum(['picture', 'audio', 'file']);
export type AttachmentKind = z.infer<typeof AttachmentKind>;

export function attachmentKindOf(mediaType: string): AttachmentKind | null {
  const type = mediaType.toLowerCase();
  if (type.startsWith('image/')) return 'picture';
  if (type.startsWith('audio/')) return 'audio';
  return 'file';
}

export const SearchQuery = z
  .object({
    q: z.string().max(512).default(''),
    notebook: z.array(DocId).max(256).default([]),
    tag: z.array(z.string().min(1).max(128)).max(16).default([]),
    dateField: SearchDateField.default('created'),
    from: z.int().min(0).optional(),
    to: z.int().min(0).optional(),
    attachment: z.array(AttachmentKind).max(8).default([]),
    field: z.array(z.string().regex(/^[0-9a-f]{32}(:[\s\S]{0,2000})?$/u)).max(8).default([]),
    limit: z.int().min(1).max(200).default(50),
    offset: z.int().min(0).max(100_000).default(0),
  })
  .refine(
    (query) =>
      query.q.trim() !== '' ||
      query.notebook.length > 0 ||
      query.tag.length > 0 ||
      query.from !== undefined ||
      query.to !== undefined ||
      query.attachment.length > 0 ||
      query.field.length > 0,
    { message: 'a search needs words or a filter' },
  );
export type SearchQuery = z.infer<typeof SearchQuery>;

export const SearchResponse = z.object({
  hits: z.array(SearchHit),
  total: z.int().min(0),
});
export type SearchResponse = z.infer<typeof SearchResponse>;
