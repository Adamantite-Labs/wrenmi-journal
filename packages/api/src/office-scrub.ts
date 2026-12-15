import { metadataStateOf, scrubMetadata, utf8, fromUtf8, type MetadataState, type ScrubResult } from '@wrenmi/core';

import { writeZip } from './zip.js';
import { readZipTree } from './zip-read.js';

const OFFICE_BOUNDS = { maxFiles: 20_000, maxUnpackedBytes: 512 * 1024 * 1024 } as const;

const OOXML_CORE = utf8(
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
    'xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" ' +
    'xmlns:dcmitype="http://purl.org/dc/dcmitype/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"/>',
);
const OOXML_APP = utf8(
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"/>',
);
const OOXML_CUSTOM = utf8(
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n' +
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" ' +
    'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes"/>',
);

const OOXML_PARTS: ReadonlyMap<string, Uint8Array> = new Map([
  ['docProps/core.xml', OOXML_CORE],
  ['docProps/app.xml', OOXML_APP],
  ['docProps/custom.xml', OOXML_CUSTOM],
]);

function odfMeta(version: string): Uint8Array {
  return utf8(
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ' +
      `office:version="${version}"><office:meta/></office:document-meta>`,
  );
}

type Kind = 'ooxml' | 'odf';

interface Package {
  readonly kind: Kind;
  readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
  readonly folders: readonly string[];
}

const isZip = (b: Uint8Array): boolean => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

function openPackage(bytes: Uint8Array): Package | null {
  if (!isZip(bytes)) return null;
  let tree: ReturnType<typeof readZipTree>;
  try {
    tree = readZipTree(bytes, undefined, OFFICE_BOUNDS);
  } catch {
    return null;
  }
  const paths = new Set(tree.files.map((f) => f.path));
  const mimetype = tree.files.find((f) => f.path === 'mimetype');
  if (mimetype !== undefined && fromUtf8(mimetype.bytes).startsWith('application/vnd.oasis.opendocument.')) {
    return { kind: 'odf', files: tree.files, folders: tree.folders };
  }
  if (paths.has('[Content_Types].xml') && [...paths].some((p) => /^(word|xl|ppt)\//.test(p))) {
    return { kind: 'ooxml', files: tree.files, folders: tree.folders };
  }
  return null;
}

const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((v, i) => v === b[i]);

function blanked(pack: Package): Map<string, Uint8Array> {
  const out = new Map<string, Uint8Array>();
  if (pack.kind === 'ooxml') {
    for (const file of pack.files) {
      const blank = OOXML_PARTS.get(file.path);
      if (blank !== undefined) out.set(file.path, blank);
    }
    return out;
  }
  const meta = pack.files.find((f) => f.path === 'meta.xml');
  if (meta !== undefined) {
    const declared = /office:version="([0-9.]{1,8})"/.exec(fromUtf8(meta.bytes))?.[1] ?? '1.2';
    out.set('meta.xml', odfMeta(declared));
  }
  return out;
}

export function scrubOffice(bytes: Uint8Array): ScrubResult | null {
  const pack = openPackage(bytes);
  if (pack === null) return null;
  const blanks = blanked(pack);
  const changed = pack.files.some((f) => blanks.has(f.path) && !same(f.bytes, blanks.get(f.path)!));
  if (!changed) return { bytes, recognised: true, format: 'unrecognised', removedBytes: 0 };

  let removed = 0;
  const files = pack.files.map((f) => {
    const blank = blanks.get(f.path);
    if (blank === undefined) return { path: f.path, bytes: f.bytes };
    removed += Math.max(0, f.bytes.length - blank.length);
    return { path: f.path, bytes: blank };
  });
  const ordered =
    pack.kind === 'odf'
      ? [
          ...files.filter((f) => f.path === 'mimetype').map((f) => ({ ...f, store: true as const })),
          ...files.filter((f) => f.path !== 'mimetype'),
        ]
      : files;
  const folders = pack.folders.map((folder) => ({ path: `${folder}/`, bytes: new Uint8Array(0), store: true as const }));
  return {
    bytes: writeZip([...ordered, ...folders]),
    recognised: true,
    format: 'unrecognised',
    removedBytes: Math.max(1, removed),
  };
}

export function isOfficeDocument(bytes: Uint8Array): boolean {
  return openPackage(bytes) !== null;
}

export function scrubAttachment(bytes: Uint8Array): ScrubResult {
  return scrubOffice(bytes) ?? scrubMetadata(bytes);
}

export function attachmentMetadataStateOf(bytes: Uint8Array): MetadataState {
  const pack = openPackage(bytes);
  if (pack === null) return metadataStateOf(bytes);
  const blanks = blanked(pack);
  return pack.files.some((f) => blanks.has(f.path) && !same(f.bytes, blanks.get(f.path)!)) ? 'present' : 'clean';
}
