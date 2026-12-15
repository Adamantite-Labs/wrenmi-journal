export type FrontMatterValue = string | readonly string[] | null;

export interface FrontMatter {
  readonly raw: string;
  readonly fields: ReadonlyMap<string, FrontMatterValue>;
  readonly unread: readonly string[];
}

export function splitFrontMatter(text: string): { frontMatter: FrontMatter | null; body: string } {
  if (!text.startsWith('---\n')) return { frontMatter: null, body: text };
  const close = /^(?:---|\.\.\.)[ \t]*$/m;
  const rest = text.slice(4);
  const match = close.exec(rest);
  if (match === null) return { frontMatter: null, body: text };
  const raw = rest.slice(0, match.index).replace(/\n$/, '');
  const after = rest.slice(match.index + match[0].length);
  let body = after.startsWith('\n') ? after.slice(1) : after;
  if (body.startsWith('\n')) body = body.slice(1);
  return { frontMatter: readFrontMatter(raw), body };
}

const KEY = /^([A-Za-z_][\w -]*?)[ \t]*:(?:[ \t]+(.*?))?[ \t]*$/;

function readFrontMatter(raw: string): FrontMatter {
  const fields = new Map<string, FrontMatterValue>();
  const unread: string[] = [];
  const lines = raw === '' ? [] : raw.split('\n');

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] as string;
    if (/^\s*(#.*)?$/.test(line)) continue;
    const m = KEY.exec(line);
    if (m === null) {
      unread.push(line);
      continue;
    }
    const key = m[1] as string;
    const value = m[2];
    if (value === undefined || value === '') {
      const items: string[] = [];
      while (i + 1 < lines.length && /^\s+-\s+/.test(lines[i + 1] as string)) {
        const item = scalar((lines[i + 1] as string).replace(/^\s+-\s+/, ''));
        if (item === undefined) break;
        items.push(item);
        i += 1;
      }
      if (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1] as string)) {
        unread.push(line);
        while (i + 1 < lines.length && /^\s+\S/.test(lines[i + 1] as string)) unread.push(lines[++i] as string);
        continue;
      }
      fields.set(key, items.length > 0 ? items : null);
      continue;
    }
    if (value.startsWith('[')) {
      const list = flowList(value);
      if (list === null) unread.push(line);
      else fields.set(key, list);
      continue;
    }
    const single = scalar(value);
    if (single === undefined) unread.push(line);
    else fields.set(key, single);
  }
  return { raw, fields, unread };
}

function scalar(value: string): string | undefined {
  const text = value.trim();
  if (text.startsWith('"')) {
    try {
      const parsed = JSON.parse(text) as unknown;
      return typeof parsed === 'string' ? parsed : undefined;
    } catch {
      return undefined;
    }
  }
  if (text.startsWith("'")) {
    if (!text.endsWith("'") || text.length < 2) return undefined;
    return text.slice(1, -1).replace(/''/g, "'");
  }
  if (/^[|>&*!{[]/.test(text)) return undefined;
  return text.replace(/[ \t]+#.*$/, '');
}

function flowList(value: string): string[] | null {
  if (!value.endsWith(']')) return null;
  const inner = value.slice(1, -1);
  const items: string[] = [];
  let current = '';
  let quote: string | null = null;
  for (let i = 0; i < inner.length; i += 1) {
    const ch = inner[i] as string;
    if (quote !== null) {
      current += ch;
      if (ch === '\\' && quote === '"') {
        current += inner[i + 1] ?? '';
        i += 1;
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    if (ch === ',') {
      items.push(current);
      current = '';
      continue;
    }
    current += ch;
  }
  if (quote !== null) return null;
  if (current.trim() !== '' || items.length > 0) items.push(current);
  const out: string[] = [];
  for (const item of items) {
    const parsed = scalar(item);
    if (parsed === undefined) return null;
    out.push(parsed);
  }
  return out;
}
