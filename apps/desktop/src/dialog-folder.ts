import { dirname } from 'node:path';

export interface DialogFolderInput {
  readonly platform: NodeJS.Platform;
  readonly packaged: boolean;
  readonly execPath: string;
  readonly home: string;
  readonly writable: (dir: string) => boolean;
}

export function dialogFolder(input: DialogFolderInput): string | undefined {
  if (input.platform !== 'darwin') return undefined;
  if (!input.packaged) return input.home;
  const bundle = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(input.execPath)?.[1];
  if (bundle === undefined) return input.home;
  const beside = dirname(bundle);
  if (beside.includes('/AppTranslocation/')) return input.home;
  if (/^\/(Applications|System|Library|private|usr|opt)(\/|$)/.test(beside)) return input.home;
  return input.writable(beside) ? beside : input.home;
}
