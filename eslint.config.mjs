import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const TMPDIR =
  'Temporary files can spill plaintext outside the container. ' +
  'All attachment and document I/O stays in-container; anything else needs an ' +
  'explicit user-chosen path.';

const NOTIFICATIONS =
  'OS notification bodies are kept in notification history, in plaintext, on ' +
  'disk — outside the container and outside this ' +
  'application\'s control. The application sends none at all, which is what makes that row ' +
  'true rather than merely intended. If a notification is genuinely needed, ' +
  'change this rule deliberately: the text may contain ' +
  'nothing drawn from an entry, a tag, a title or a vault.';

const PRINTING =
  'Printing spools the document to disk in the clear, in a ' +
  'location this application does not choose and cannot wipe. Disabled. ' +
  'Export is the sanctioned way out, and it writes where the user says.';

const UI_ISOLATION =
  'packages/ui may import @wrenmi/api-contract and nothing else. ' +
  'The frontend must hold no key material, construct no SQL, and know nothing ' +
  'of the transport. If you need something here, it belongs in the API contract.';

const CORE_PORTABILITY =
  'packages/core is imported unchanged by React Native. It must not ' +
  'reference Node built-ins, Electron, or the DOM. Platform-specific work belongs ' +
  'in packages/container, packages/db, or apps/desktop.';

const NODE_BUILTINS = [
  'assert', 'buffer', 'child_process', 'cluster', 'crypto', 'dgram', 'dns',
  'fs', 'http', 'http2', 'https', 'inspector', 'module', 'net', 'os', 'path',
  'perf_hooks', 'process', 'readline', 'repl', 'stream', 'tls', 'tty', 'url',
  'util', 'v8', 'vm', 'worker_threads', 'zlib',
];

const tmpdirPaths = [
  { name: 'os', importNames: ['tmpdir'], message: TMPDIR },
  { name: 'node:os', importNames: ['tmpdir'], message: TMPDIR },
  { name: 'tmp', message: TMPDIR },
  { name: 'tmp-promise', message: TMPDIR },
];

const forbidBuiltins = (message) => [
  ...NODE_BUILTINS.map((name) => ({ name, message })),
  ...NODE_BUILTINS.map((name) => ({ name: `node:${name}`, message })),
];

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/dist-web/**',
      '**/node_modules/**',
      '**/*.d.ts',
      'fixtures/**',
    ],
  },

  js.configs.recommended,
  ...tseslint.configs.recommended,

  {
    files: ['packages/**/*.{ts,tsx}', 'apps/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...tmpdirPaths,
            { name: 'electron', importNames: ['Notification'], message: NOTIFICATIONS },
          ],
        },
      ],
      'no-restricted-properties': [
        'error',
        { object: 'os', property: 'tmpdir', message: TMPDIR },
        { object: 'nodeOs', property: 'tmpdir', message: TMPDIR },
        { object: 'window', property: 'print', message: PRINTING },
        { object: 'webContents', property: 'print', message: PRINTING },
        { object: 'webContents', property: 'printToPDF', message: PRINTING },
      ],
      'no-restricted-globals': [
        'error',
        { name: 'Notification', message: NOTIFICATIONS },
        { name: 'print', message: PRINTING },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "MemberExpression[property.name='printToPDF']", message: PRINTING },
      ],
    },
  },

  {
    files: ['apps/desktop/src/print-pdf.ts'],
    rules: {
      'no-restricted-syntax': 'off',
      'no-restricted-properties': [
        'error',
        { object: 'os', property: 'tmpdir', message: TMPDIR },
        { object: 'nodeOs', property: 'tmpdir', message: TMPDIR },
        { object: 'window', property: 'print', message: PRINTING },
        { object: 'webContents', property: 'print', message: PRINTING },
      ],
    },
  },

  {
    files: ['packages/ui/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...tmpdirPaths,
            ...forbidBuiltins(UI_ISOLATION),
            { name: 'electron', message: UI_ISOLATION },
          ],
          patterns: [
            {
              group: [
                '@wrenmi/core', '@wrenmi/core/*',
                '@wrenmi/db', '@wrenmi/db/*',
                '@wrenmi/container', '@wrenmi/container/*',
                '@wrenmi/api', '@wrenmi/api/*',
                'electron/*',
                'better-sqlite3*', 'drizzle-orm', 'drizzle-orm/*',
              ],
              message: UI_ISOLATION,
            },
          ],
        },
      ],
    },
  },

  {
    files: ['packages/core/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            ...tmpdirPaths,
            ...forbidBuiltins(CORE_PORTABILITY),
            { name: 'electron', message: CORE_PORTABILITY },
          ],
          patterns: [
            {
              group: [
                'electron/*',
                '@wrenmi/container', '@wrenmi/container/*',
                '@wrenmi/db', '@wrenmi/db/*',
                '@wrenmi/api', '@wrenmi/api/*',
                'better-sqlite3*',
              ],
              message: CORE_PORTABILITY,
            },
          ],
        },
      ],
    },
  },

  {
    files: ['**/*.cjs'],
    languageOptions: {
      sourceType: 'commonjs',
      globals: { module: 'writable', require: 'readonly', __dirname: 'readonly' },
    },
  },

  {
    files: ['website/**/*.js'],
    languageOptions: {
      sourceType: 'script',
      globals: Object.fromEntries(
        [
          'addEventListener',
          'cancelAnimationFrame',
          'crypto',
          'document',
          'IntersectionObserver',
          'location',
          'navigator',
          'requestAnimationFrame',
          'window',
        ].map((name) => [name, 'readonly']),
      ),
    },
  },

  {
    files: ['scripts/**/*.mjs', 'packages/*/scripts/**/*.mjs'],
    languageOptions: {
      globals: {
        process: 'readonly',
        console: 'readonly',
        performance: 'readonly',
        TextEncoder: 'readonly',
      },
    },
  },
);
