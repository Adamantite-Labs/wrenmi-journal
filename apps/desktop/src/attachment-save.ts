import { attachmentExtension } from '@wrenmi/core';

const MAX_NAME = 180;

export function safeBase(name: string, fallback: string): string {
  const cleaned = name
    .normalize('NFC')
    .replace(/[/\\:*?"<>|]/g, ' ')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '')
    .slice(0, MAX_NAME)
    .trim();
  return cleaned === '' ? fallback : cleaned;
}

export function attachmentFileName(name: string, mediaType: string): string {
  const base = safeBase(name, 'Attachment');
  const own = /\.([A-Za-z0-9]{1,10})$/.exec(base)?.[1]?.toLowerCase();
  const known = attachmentExtension(mediaType);
  if (known !== 'bin') {
    const same = own === known || (known === 'jpg' && own === 'jpeg');
    return same ? base : `${base}.${known}`;
  }
  return own === undefined ? `${base}.bin` : base;
}

export function uniqueNames(names: readonly string[]): string[] {
  const taken = new Set<string>();
  return names.map((name) => {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const ext = dot > 0 ? name.slice(dot) : '';
    let n = 1;
    const at = (k: number): string => (k === 1 ? name : `${stem} (${String(k)})${ext}`);
    while (taken.has(at(n).toLocaleLowerCase())) n += 1;
    taken.add(at(n).toLocaleLowerCase());
    return at(n);
  });
}

export function attachmentsFolderName(title: string, exists: (name: string) => boolean): string {
  const base = `${safeBase(title, 'Entry')} attachments`;
  let n = 1;
  const at = (k: number): string => (k === 1 ? base : `${base} (${String(k)})`);
  while (exists(at(n))) n += 1;
  return at(n);
}
