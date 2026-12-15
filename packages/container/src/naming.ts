export const CLAIMED_FORMAT_EXTENSIONS: ReadonlySet<string> = new Set([
  'jpg', 'jpeg', 'png', 'gif', 'bmp', 'webp', 'heic', 'tiff', 'svg',
  'mp3', 'mp4', 'mov', 'avi', 'mkv', 'wav', 'flac', 'm4a',
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt',
  'zip', 'rar', '7z', 'tar', 'gz', 'iso', 'exe', 'dmg',
]);

export const SUGGESTED_CONTAINER_NAMES: readonly string[] = Object.freeze([
  'backup',
  'scratch',
  'disk2',
  'archive',
  'workspace',
]);

export type ContainerNameVerdict = 'ok' | 'claims-a-format' | 'has-an-extension';

export interface ContainerNameAdvice {
  readonly verdict: ContainerNameVerdict;
  readonly extension?: string;
  readonly message: string;
}

const OK: ContainerNameAdvice = Object.freeze({ verdict: 'ok', message: '' });

function extensionOf(name: string): string | undefined {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const dot = base.lastIndexOf('.');
  if (dot <= 0 || dot === base.length - 1) return undefined;
  return base.slice(dot + 1).toLowerCase();
}

export function adviseContainerName(nameOrPath: string): ContainerNameAdvice {
  const extension = extensionOf(nameOrPath);
  if (extension === undefined) return OK;

  if (CLAIMED_FORMAT_EXTENSIONS.has(extension)) {
    return Object.freeze({
      verdict: 'claims-a-format',
      extension,
      message:
        `This claims to be a .${extension}, and a container is not one. It has no ` +
        'magic bytes, so it will not open in any viewer and the system will report ' +
        'it as unrecognised data. A file whose name and contents disagree stands ' +
        'out in one pass over a folder. A name that claims nothing is safer than a ' +
        'disguise.',
    });
  }

  return Object.freeze({
    verdict: 'has-an-extension',
    extension,
    message:
      `A container has no file type, so the .${extension} suffix describes nothing. ` +
      'It is harmless if it claims nothing, but no extension at all is better.',
  });
}
