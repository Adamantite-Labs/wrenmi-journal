import { ApiCallError } from './transport.js';
import { T } from './terms.js';

const CAUSES: Readonly<Record<string, string>> = {
  FILE_EXISTS: 'A file with that name is already there. Choose another name, or move that file first.',
  FOLDER_MISSING: 'That folder is not there any more. Choose another place.',
  CANNOT_WRITE: `${T.App} is not allowed to save in that folder, or the drive is read-only. Choose another place.`,
  DISK_FULL: 'The disk is full. Free some space, or choose another drive.',
  ADDON_OUT_OF_DATE: `This copy of ${T.App} was built from older code than it is running. Rebuild it with npm run build:addon.`,
};

export function causeOf(error: unknown): string | null {
  const code = error instanceof ApiCallError ? error.code : typeof error === 'string' ? error : '';
  return CAUSES[code] ?? null;
}

export const NO_CAUSE = `${T.App} could not tell why. You can save the details to send with a report.`;
