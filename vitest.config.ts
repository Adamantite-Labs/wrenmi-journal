import { defineConfig } from 'vitest/config';

const REAL_KDF = [
  'packages/container/src/argon2.test.ts',
  'packages/db/src/fixtures.test.ts',
  'packages/api/src/recovery-walkthrough.test.ts',
  'packages/api/src/device-id.test.ts',
  'packages/api/src/security-keys-fixture.test.ts',
];

process.env['WRENMI_TEST_NO_ELEVATION'] = '1';

export default defineConfig({
  ssr: {
    resolve: {
      conditions: ['source', 'import', 'default'],
    },
  },
  resolve: {
    conditions: ['source', 'import', 'default'],
  },
  test: {
    reporters: ['default', './scripts/failure-log.mjs'],
    setupFiles: ['packages/ui/src/test-setup.ts'],
    testTimeout: 30_000,
    exclude: [
      '**/node_modules/**',
      '**/dist/**',
      'packages/container/src/power-cut.password.test.ts',
      'packages/container/src/power-cut.rotation.test.ts',
      'packages/container/src/power-cut.lifecycle.test.ts',
      'packages/container/src/power-cut-sqlite.test.ts',
      'packages/container/src/cli.test.ts',
      '**/timing.test.ts',
      '**/crash.test.ts',
      '**/fuzz.test.ts',
      '**/indistinguishable.test.ts',
      'packages/api/src/forensics.test.ts',
      'packages/api/src/adversary.test.ts',
      '**/corpus.test.ts',
      'apps/desktop/src/e2e/**',
      'apps/desktop/src/package.test.ts',
      'apps/desktop/src/catalogue/**',
      '**/heap.test.ts',
      'apps/desktop/src/leakage.test.ts',
      'apps/desktop/src/export-leakage.test.ts',
      'apps/desktop/src/import-leakage.test.ts',
      'apps/desktop/src/reclaim.test.ts',
    ],
    projects: [
      {
        extends: true,
        test: {
          name: 'everyday',
          setupFiles: ['test/fast-kdf.ts'],
          exclude: REAL_KDF,
        },
      },
      {
        extends: true,
        test: {
          name: 'real-kdf',
          include: REAL_KDF,
        },
      },
    ],
  },
});
