import { ApiFailure } from './router.js';

const errnoOf = (error: unknown): string | undefined => {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === 'string' ? code : undefined;
};

export function classify(error: unknown, { writing = false } = {}): ApiFailure | undefined {
  const code = errnoOf(error);
  const cause = { cause: error };
  switch (code) {
    case 'ADDON_OUT_OF_DATE':
      return new ApiFailure(500, 'ADDON_OUT_OF_DATE', 'the native add-on is older than its source', cause);
    case 'ENOSPC':
    case 'EDQUOT':
      return new ApiFailure(507, 'DISK_FULL', 'the disk is full', cause);
    case 'EROFS':
      return new ApiFailure(403, 'CANNOT_WRITE', 'the drive is read-only', cause);
    case 'EACCES':
    case 'EPERM':
      return new ApiFailure(403, 'CANNOT_WRITE', 'the folder cannot be written to', cause);
    case 'EEXIST':
      return writing ? new ApiFailure(409, 'FILE_EXISTS', 'a file of that name is already there', cause) : undefined;
    case 'ENOENT':
    case 'ENOTDIR':
      return writing ? new ApiFailure(404, 'FOLDER_MISSING', 'the folder is not there', cause) : undefined;
    default:
      return undefined;
  }
}
