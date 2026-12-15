export const GATE_GROUPS = {
  format: [
    'packages/container/src/indistinguishable.test.ts',
    'packages/container/src/fuzz.test.ts',
    'packages/container/src/crash.test.ts',
    'packages/container/src/resize-crash.test.ts',
    'packages/container/src/destroy.test.ts',
    'packages/container/src/cli.test.ts',
  ],

  power: [
    'packages/container/src/power-cut.password.test.ts',
    'packages/container/src/power-cut.rotation.test.ts',
    'packages/container/src/power-cut.lifecycle.test.ts',
    'packages/container/src/power-cut-sqlite.test.ts',
  ],

  adversary: ['packages/api/src/adversary.test.ts'],

  timing: ['packages/container/src/timing.test.ts'],

  measure: ['packages/db/src/corpus.test.ts', 'packages/api/src/forensics.test.ts'],

  app: [
    'apps/desktop/src/e2e/journal.test.ts',
    'apps/desktop/src/e2e/settings.test.ts',
    'apps/desktop/src/e2e/security-keys.test.ts',
    'apps/desktop/src/e2e/container.test.ts',
    'apps/desktop/src/e2e/keyboard.test.ts',
    'apps/desktop/src/e2e/storage.test.ts',
    'apps/desktop/src/leakage.test.ts',
    'apps/desktop/src/export-leakage.test.ts',
    'apps/desktop/src/import-leakage.test.ts',
    'apps/desktop/src/reclaim.test.ts',
    'apps/desktop/src/heap.test.ts',
  ],

  package: ['apps/desktop/src/package.test.ts'],

  catalogue: ['apps/desktop/src/catalogue/catalogue.test.ts'],

  'display-off': ['apps/desktop/src/e2e/display-off.test.ts'],
};

export const ON_REQUEST = new Set(['package', 'catalogue', 'display-off']);

export const PARALLEL_GROUPS = new Set(['power']);
