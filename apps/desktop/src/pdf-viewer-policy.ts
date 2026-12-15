export const PDF_VIEW_PARTITION = 'wrenmi-pdf-view';
export const PDF_VIEW_SCHEME = 'wrenmi-pdf';
export const PDF_VIEW_ORIGIN = `${PDF_VIEW_SCHEME}://view`;

export const PDF_VIEW_CSP =
  "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' blob: data:; " +
  "style-src 'self'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";

export const PDF_VIEW_TYPES: ReadonlyMap<string, string> = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.mjs', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.bcmap', 'application/octet-stream'],
  ['.pfb', 'application/octet-stream'],
  ['.ttf', 'application/octet-stream'],
]);

export function pdfViewPreferences(): Readonly<Record<string, unknown>> {
  return Object.freeze({
    partition: PDF_VIEW_PARTITION,
    sandbox: true,
    contextIsolation: true,
    nodeIntegration: false,
    nodeIntegrationInWorker: false,
    nodeIntegrationInSubFrames: false,
    webSecurity: true,
    allowRunningInsecureContent: false,
    experimentalFeatures: false,
    webviewTag: false,
    plugins: false,
    devTools: false,
    spellcheck: false,
    disableDialogs: true,
    navigateOnDragDrop: false,
    enableWebSQL: false,
    autoplayPolicy: 'document-user-activation-required',
  });
}

export function followableFromPdf(url: string): boolean {
  if (url.length > 2048) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' || parsed.protocol === 'mailto:';
  } catch {
    return false;
  }
}

const COPY_MAX_CHARS = 2_000_000;

export function copyableText(selected: unknown): string | null {
  if (typeof selected !== 'string' || selected.length > COPY_MAX_CHARS) return null;
  // eslint-disable-next-line no-control-regex
  const text = selected.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '');
  return text.trim() === '' ? null : text;
}

const PAGES_MAX = 100_000;

export function pdfViewState(value: unknown): { readonly page: number; readonly pages: number; readonly kept: number } | null {
  if (typeof value !== 'object' || value === null) return null;
  const { page, pages, kept } = value as Record<string, unknown>;
  const whole = (n: unknown, most: number): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0 && n <= most;
  if (!whole(pages, PAGES_MAX) || !whole(page, pages) || !whole(kept, pages)) return null;
  return { page, pages, kept };
}

const HEX = /^#[0-9a-f]{6}$/i;

export function viewerColoursCss(colours: unknown): string | null {
  if (typeof colours !== 'object' || colours === null) return null;
  const given = colours as Record<string, unknown>;
  const names = { back: '--back', ink: '--ink', accent: '--accent', onAccent: '--on-accent' } as const;
  const rules = Object.entries(names).flatMap(([key, prop]) => {
    const value = given[key];
    return typeof value === 'string' && HEX.test(value) ? [`${prop}: ${value.toLowerCase()};`] : [];
  });
  return rules.length === 0 ? null : `:root:root { ${rules.join(' ')} }`;
}
