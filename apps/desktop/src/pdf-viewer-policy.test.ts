import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { CONTENT_SECURITY_POLICY } from './hardening.js';
import {
  PDF_VIEW_CSP,
  PDF_VIEW_ORIGIN,
  PDF_VIEW_PARTITION,
  pdfViewState,
  viewerColoursCss,
  PDF_VIEW_SCHEME,
  PDF_VIEW_TYPES,
  copyableText,
  followableFromPdf,
  pdfViewPreferences,
} from './pdf-viewer-policy.js';

describe('the PDF viewer', () => {
  it('has no bridge, no Node and no way to open anything', () => {
    const prefs = pdfViewPreferences();
    expect(prefs).not.toHaveProperty('preload');
    expect(prefs).toMatchObject({
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      webviewTag: false,
      plugins: false,
      devTools: false,
      disableDialogs: true,
      navigateOnDragDrop: false,
    });
  });

  it('runs in a session of its own, in memory, never the journal window’s', () => {
    expect(pdfViewPreferences()['partition']).toBe(PDF_VIEW_PARTITION);
    expect(PDF_VIEW_PARTITION).not.toMatch(/^persist:/);
    expect(PDF_VIEW_PARTITION).not.toBe('wrenmi-ephemeral');
    expect(PDF_VIEW_SCHEME).not.toBe('app');
    expect(PDF_VIEW_ORIGIN).toBe('wrenmi-pdf://view');
  });

  it('lets nothing in but its own origin, and runs no generated code', () => {
    expect(PDF_VIEW_CSP).toBe(
      "default-src 'none'; script-src 'self'; worker-src 'self'; connect-src 'self'; img-src 'self' blob: data:; " +
        "style-src 'self'; font-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'",
    );
    expect(PDF_VIEW_CSP).not.toMatch(/unsafe-eval|wasm-unsafe-eval|unsafe-inline|https?:|\*/);
    expect(CONTENT_SECURITY_POLICY).toContain("font-src 'self'");
    expect(PDF_VIEW_CSP).toContain("font-src 'none'");
  });

  it('carries the same policy in its own page as it is sent with', () => {
    const page = readFileSync(fileURLToPath(new URL('../viewer/index.html', import.meta.url)), 'utf8');
    const meta = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(page)?.[1];
    expect(meta).toBe(PDF_VIEW_CSP);
  });

  it('is served only the kinds of file its page is made of', () => {
    expect([...PDF_VIEW_TYPES.keys()].sort()).toEqual(['.bcmap', '.css', '.html', '.js', '.mjs', '.pfb', '.ttf']);
    expect(PDF_VIEW_TYPES.has('.wasm')).toBe(false);
    expect(PDF_VIEW_TYPES.has('.svg')).toBe(false);
  });

  it('does not ship pdf.js’s WebAssembly or its PDF-scripting engine', () => {
    const config = readFileSync(fileURLToPath(new URL('../vite.viewer.config.ts', import.meta.url)), 'utf8');
    expect(/VIEWER_DECODERS = \[([^\]]*)\]/.exec(config)?.[1]).toBe("'jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js'");
    expect(config).not.toMatch(/\.wasm['"]/);
    const source = readFileSync(fileURLToPath(new URL('../viewer/viewer.ts', import.meta.url)), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(source).toMatch(/useWasm: false/);
    expect(source).toMatch(/enableXfa: false/);
    expect(source).toMatch(/disableFontFace: true/);
    expect(source).toMatch(/annotationMode: 0/);
    expect(source).not.toMatch(/quickjs|enableScripting|pdf\.sandbox/);
  });

  it('lets words be selected and never copies or drags them itself', () => {
    const source = readFileSync(fileURLToPath(new URL('../viewer/viewer.ts', import.meta.url)), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    expect(source).toMatch(/new TextLayer\(/);
    expect(source).not.toMatch(/clipboard|execCommand|innerHTML|insertAdjacentHTML/);
    expect(source).toMatch(/addEventListener\('dragstart', \(event\) => event\.preventDefault\(\)\)/);
  });
});

describe('words copied from a PDF', () => {
  it('are a string of a sane length, with the characters that could steer a paste taken out', () => {
    expect(copyableText('Total due: 42.00\nPaid')).toBe('Total due: 42.00\nPaid');
    expect(copyableText('a\u0000b\u001bc\u202ed\u2066e\tf')).toBe('abcde\tf');
    for (const not of [42, null, undefined, {}, ['x'], '', '   \n ', 'x'.repeat(2_000_001)]) {
      expect(copyableText(not), String(not).slice(0, 20)).toBeNull();
    }
  });
});

describe('a link pressed in a PDF', () => {
  it('is put to the person only when it is a web or mail address', () => {
    for (const url of ['https://example.org/a', 'http://example.org/', 'mailto:someone@example.org']) {
      expect(followableFromPdf(url), url).toBe(true);
    }
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'wrenmi-pdf://view/index.html', 'app://wrenmi/', 'smb://host/share', 'not a url', `https://x.example/${'a'.repeat(2100)}`]) {
      expect(followableFromPdf(url), url).toBe(false);
    }
  });
});

describe("the viewer's place and colours", () => {
  it('takes three whole numbers in range, or nothing', () => {
    expect(pdfViewState({ page: 3, pages: 40, kept: 37 })).toEqual({ page: 3, pages: 40, kept: 37 });
    expect(pdfViewState({ page: 41, pages: 40, kept: 1 })).toBeNull();
    expect(pdfViewState({ page: 1, pages: 40, kept: 41 })).toBeNull();
    expect(pdfViewState({ page: 1.5, pages: 40, kept: 1 })).toBeNull();
    expect(pdfViewState({ page: '1', pages: 40, kept: 1 })).toBeNull();
    expect(pdfViewState({ page: 1, pages: 1e9, kept: 1 })).toBeNull();
    expect(pdfViewState(null)).toBeNull();
  });

  it('writes only #rrggbb colours into the viewer, and drops anything else', () => {
    expect(viewerColoursCss({ back: '#1B1C1F', accent: '#a78bfa' })).toBe(':root:root { --back: #1b1c1f; --accent: #a78bfa; }');
    expect(viewerColoursCss({ back: 'red; } body { display: none', ink: 'url(x)', accent: '#12345' })).toBeNull();
    expect(viewerColoursCss({ back: '#000000', extra: '#ffffff' })).toBe(':root:root { --back: #000000; }');
    expect(viewerColoursCss('nope')).toBeNull();
  });
});
