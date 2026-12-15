export const FORMAT_DOC_FIRST_LINE = 'WRENMI JOURNAL: OPENING A CONTAINER WITHOUT THE APPLICATION';

export const FORMAT_DOC_MAX_LENGTH = 32 * 1024;

export type SaveFormatDocReply = 'saved' | 'cancelled' | 'refused' | 'failed';

export function isFormatDocument(text: unknown): text is string {
  return (
    typeof text === 'string' &&
    text.length <= FORMAT_DOC_MAX_LENGTH &&
    text.startsWith(`${FORMAT_DOC_FIRST_LINE}\n`) &&
    printable(text)
  );
}

function printable(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code < 0x20 && code !== 0x0a) || code === 0x7f) return false;
  }
  return true;
}
