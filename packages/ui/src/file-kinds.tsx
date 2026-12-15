import type { ReactNode } from 'react';

import type { Pack } from './icons.js';
import { shapesOf } from './icons.js';
import fileIconsText from './icons/file-kinds.json?raw';

export type FileKind =
  | 'pdf'
  | 'document'
  | 'spreadsheet'
  | 'presentation'
  | 'text'
  | 'archive'
  | 'ebook'
  | 'data'
  | 'web'
  | 'image'
  | 'audio'
  | 'video'
  | 'file';

const NOUNS: Readonly<Record<FileKind, string>> = {
  pdf: 'PDF',
  document: 'document',
  spreadsheet: 'spreadsheet',
  presentation: 'presentation',
  text: 'text file',
  archive: 'archive',
  ebook: 'e-book',
  data: 'data file',
  web: 'web page',
  image: 'image',
  audio: 'audio',
  video: 'video',
  file: 'file',
};

interface Format {
  readonly kind: FileKind;
  readonly label: string;
  readonly icon: string;
  readonly types: readonly string[];
  readonly extensions: readonly string[];
}

const FORMATS: readonly Format[] = [
  { kind: 'pdf', label: 'PDF document', icon: 'file-pdf', types: ['application/pdf'], extensions: ['pdf'] },

  { kind: 'document', label: 'Word document', icon: 'file-doc', types: ['application/msword', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'], extensions: ['doc', 'docx'] },
  { kind: 'document', label: 'OpenDocument text', icon: 'file-doc', types: ['application/vnd.oasis.opendocument.text'], extensions: ['odt'] },
  { kind: 'document', label: 'Rich text document', icon: 'file-doc', types: ['application/rtf', 'text/rtf'], extensions: ['rtf'] },
  { kind: 'document', label: 'Pages document', icon: 'file-doc', types: ['application/vnd.apple.pages', 'application/x-iwork-pages-sffpages'], extensions: ['pages'] },

  { kind: 'spreadsheet', label: 'Excel spreadsheet', icon: 'file-xls', types: ['application/vnd.ms-excel', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'], extensions: ['xls', 'xlsx'] },
  { kind: 'spreadsheet', label: 'OpenDocument spreadsheet', icon: 'file-xls', types: ['application/vnd.oasis.opendocument.spreadsheet'], extensions: ['ods'] },
  { kind: 'spreadsheet', label: 'CSV spreadsheet', icon: 'file-csv', types: ['text/csv'], extensions: ['csv'] },
  { kind: 'spreadsheet', label: 'Numbers spreadsheet', icon: 'file-xls', types: ['application/vnd.apple.numbers', 'application/x-iwork-numbers-sffnumbers'], extensions: ['numbers'] },

  { kind: 'presentation', label: 'PowerPoint presentation', icon: 'file-ppt', types: ['application/vnd.ms-powerpoint', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'], extensions: ['ppt', 'pptx'] },
  { kind: 'presentation', label: 'OpenDocument presentation', icon: 'file-ppt', types: ['application/vnd.oasis.opendocument.presentation'], extensions: ['odp'] },
  { kind: 'presentation', label: 'Keynote presentation', icon: 'file-ppt', types: ['application/vnd.apple.keynote', 'application/x-iwork-keynote-sffkey'], extensions: ['key'] },

  { kind: 'text', label: 'Text file', icon: 'file-txt', types: ['text/plain'], extensions: ['txt'] },
  { kind: 'text', label: 'Markdown file', icon: 'file-md', types: ['text/markdown'], extensions: ['md', 'markdown'] },

  { kind: 'archive', label: 'ZIP archive', icon: 'file-zip', types: ['application/zip', 'application/x-zip-compressed'], extensions: ['zip'] },
  { kind: 'archive', label: '7-Zip archive', icon: 'file-zip', types: ['application/x-7z-compressed'], extensions: ['7z'] },
  { kind: 'archive', label: 'RAR archive', icon: 'file-zip', types: ['application/vnd.rar', 'application/x-rar-compressed'], extensions: ['rar'] },
  { kind: 'archive', label: 'Compressed archive', icon: 'file-zip', types: ['application/gzip', 'application/x-tar', 'application/x-bzip2', 'application/x-xz'], extensions: ['gz', 'tgz', 'tar', 'bz2', 'xz'] },

  { kind: 'ebook', label: 'EPUB e-book', icon: 'file-text', types: ['application/epub+zip'], extensions: ['epub'] },

  { kind: 'data', label: 'JSON file', icon: 'file-code', types: ['application/json'], extensions: ['json'] },
  { kind: 'data', label: 'XML file', icon: 'file-code', types: ['application/xml', 'text/xml'], extensions: ['xml'] },
  { kind: 'data', label: 'Calendar file', icon: 'file-code', types: ['text/calendar'], extensions: ['ics'] },
  { kind: 'data', label: 'Contact card', icon: 'file-code', types: ['text/vcard', 'text/x-vcard'], extensions: ['vcf'] },
  { kind: 'data', label: 'GPS track', icon: 'file-code', types: ['application/gpx+xml'], extensions: ['gpx'] },

  { kind: 'web', label: 'Web page', icon: 'file-html', types: ['text/html', 'application/xhtml+xml'], extensions: ['html', 'htm', 'xhtml'] },
  { kind: 'image', label: 'SVG image', icon: 'file-svg', types: ['image/svg+xml'], extensions: ['svg'] },

  { kind: 'image', label: 'JPEG image', icon: 'file-image', types: ['image/jpeg'], extensions: ['jpg', 'jpeg'] },
  { kind: 'image', label: 'PNG image', icon: 'file-image', types: ['image/png'], extensions: ['png'] },
  { kind: 'image', label: 'WebP image', icon: 'file-image', types: ['image/webp'], extensions: ['webp'] },
  { kind: 'image', label: 'GIF image', icon: 'file-image', types: ['image/gif'], extensions: ['gif'] },
  { kind: 'image', label: 'HEIC image', icon: 'file-image', types: ['image/heic', 'image/heif'], extensions: ['heic', 'heif'] },
  { kind: 'image', label: 'AVIF image', icon: 'file-image', types: ['image/avif'], extensions: ['avif'] },
  { kind: 'image', label: 'TIFF image', icon: 'file-image', types: ['image/tiff'], extensions: ['tif', 'tiff'] },
  { kind: 'image', label: 'BMP image', icon: 'file-image', types: ['image/bmp'], extensions: ['bmp'] },

  { kind: 'audio', label: 'MP3 audio', icon: 'file-audio', types: ['audio/mpeg'], extensions: ['mp3'] },
  { kind: 'audio', label: 'M4A audio', icon: 'file-audio', types: ['audio/mp4', 'audio/x-m4a', 'audio/aac'], extensions: ['m4a', 'aac'] },
  { kind: 'audio', label: 'WAV audio', icon: 'file-audio', types: ['audio/wav', 'audio/x-wav'], extensions: ['wav'] },
  { kind: 'audio', label: 'FLAC audio', icon: 'file-audio', types: ['audio/flac'], extensions: ['flac'] },
  { kind: 'audio', label: 'Ogg audio', icon: 'file-audio', types: ['audio/ogg', 'audio/opus'], extensions: ['ogg', 'oga', 'opus'] },
  { kind: 'audio', label: 'WebM audio', icon: 'file-audio', types: ['audio/webm'], extensions: ['weba'] },

  { kind: 'video', label: 'MP4 video', icon: 'file-video', types: ['video/mp4'], extensions: ['mp4', 'm4v'] },
  { kind: 'video', label: 'QuickTime video', icon: 'file-video', types: ['video/quicktime'], extensions: ['mov'] },
  { kind: 'video', label: 'WebM video', icon: 'file-video', types: ['video/webm'], extensions: ['webm'] },
  { kind: 'video', label: 'AVI video', icon: 'file-video', types: ['video/x-msvideo'], extensions: ['avi'] },
  { kind: 'video', label: 'Matroska video', icon: 'file-video', types: ['video/x-matroska'], extensions: ['mkv'] },
];

const BY_TYPE = new Map(FORMATS.flatMap((f) => f.types.map((t) => [t, f] as const)));
const BY_EXTENSION = new Map(FORMATS.flatMap((f) => f.extensions.map((e) => [e, f] as const)));

export interface FileKindInfo {
  readonly kind: FileKind;
  readonly label: string;
  readonly noun: string;
  readonly icon: string;
}

export function fileKindOf(mediaType: string, name?: string | null): FileKindInfo {
  const type = mediaType.toLowerCase().split(';')[0]?.trim() ?? '';
  let format = BY_TYPE.get(type);
  if (format === undefined && (type === '' || type === 'application/octet-stream') && typeof name === 'string') {
    const extension = /\.([A-Za-z0-9]{1,10})$/.exec(name.trim())?.[1]?.toLowerCase();
    if (extension !== undefined) format = BY_EXTENSION.get(extension);
  }
  if (format !== undefined) return { kind: format.kind, label: format.label, noun: NOUNS[format.kind], icon: format.icon };
  const family = type.split('/')[0];
  if (family === 'image') return { kind: 'image', label: 'Image', noun: NOUNS.image, icon: 'file-image' };
  if (family === 'audio') return { kind: 'audio', label: 'Audio file', noun: NOUNS.audio, icon: 'file-audio' };
  if (family === 'video') return { kind: 'video', label: 'Video file', noun: NOUNS.video, icon: 'file-video' };
  return { kind: 'file', label: 'File', noun: NOUNS.file, icon: 'file' };
}

export function tileLabel(kind: string, name: string): string {
  if (kind === 'file') return '?';
  const extension = /\.([A-Za-z0-9]{1,4})$/.exec(name.trim())?.[1];
  if (extension !== undefined) return extension.toUpperCase();
  return ({ pdf: 'PDF', document: 'DOC', spreadsheet: 'XLS', presentation: 'PPT', text: 'TXT', archive: 'ZIP', ebook: 'EPUB', data: 'DATA', web: 'HTML', image: 'IMG', video: 'VID', audio: 'AUD' } as Record<string, string>)[kind] ?? '?';
}

export function FileTile({ kind, name, children }: { kind: string; name: string; children?: ReactNode }) {
  return (
    <span className="file-tile" data-kind={kind} aria-hidden="true">
      <svg className="file-tile-page" viewBox="0 0 24 28" width="30" height="35" aria-hidden="true">
        <path d="M3 2.5A1.5 1.5 0 0 1 4.5 1h10L21 7.5v18a1.5 1.5 0 0 1-1.5 1.5h-15A1.5 1.5 0 0 1 3 25.5Z" />
        <path className="file-tile-fold" d="M14.5 1v5a1.5 1.5 0 0 0 1.5 1.5h5" />
      </svg>
      <span className="file-tile-label">{tileLabel(kind, name)}</span>
      {children}
    </span>
  );
}

export function downloadLabel(info: Pick<FileKindInfo, 'noun'>): string {
  return `Download ${info.noun}…`;
}

const PACK = JSON.parse(fileIconsText) as Pack;

export function FileKindIcon({ icon, size = 22 }: { icon: string; size?: number }) {
  const shapes = shapesOf((PACK.icons[icon] ?? PACK.icons['file'])!.s);
  if (shapes === null) return null;
  return (
    <svg className="file-kind-icon" viewBox={PACK.viewBox} width={size} height={size} aria-hidden="true" focusable="false" fill="currentColor">
      {shapes}
    </svg>
  );
}

export const FILE_KIND_ICONS: readonly string[] = [...new Set([...FORMATS.map((f) => f.icon), 'file', 'file-image', 'file-audio', 'file-video'])];
