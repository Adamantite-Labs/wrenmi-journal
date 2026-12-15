import { cpSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
const here = dirname(fileURLToPath(import.meta.url));
const pdfjs = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const out = join(here, 'dist', 'pdf-viewer');
export const VIEWER_DECODERS = ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js'];
export default defineConfig({
    root: join(here, 'viewer'),
    base: './',
    build: {
        outDir: out,
        emptyOutDir: true,
        sourcemap: false,
        assetsInlineLimit: 0,
        target: 'es2022',
    },
    worker: { format: 'es' },
    plugins: [
        {
            name: 'wrenmi-viewer-data',
            closeBundle() {
                cpSync(join(pdfjs, 'cmaps'), join(out, 'cmaps'), { recursive: true });
                cpSync(join(pdfjs, 'standard_fonts'), join(out, 'standard_fonts'), { recursive: true });
                mkdirSync(join(out, 'wasm'), { recursive: true });
                for (const file of VIEWER_DECODERS)
                    cpSync(join(pdfjs, 'wasm', file), join(out, 'wasm', file));
            },
        },
    ],
});
