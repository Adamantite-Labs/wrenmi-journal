const UI_ISOLATION =
  'packages/ui may import @wrenmi/api-contract and nothing else.';
const CORE_PORTABILITY =
  'packages/core is imported unchanged by React Native and must stay free of ' +
  'platform dependencies.';

module.exports = {
  forbidden: [
    {
      name: 'ui-imports-only-api-contract',
      comment: UI_ISOLATION,
      severity: 'error',
      from: { path: '^packages/ui/' },
      to: { path: '^packages/', pathNot: '^packages/(ui|api-contract)/' },
    },
    {
      name: 'ui-no-node-builtins',
      comment: UI_ISOLATION,
      severity: 'error',
      from: { path: '^packages/ui/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'ui-no-electron',
      comment: UI_ISOLATION,
      severity: 'error',
      from: { path: '^packages/ui/' },
      to: { path: 'node_modules/electron' },
    },
    {
      name: 'core-is-platform-agnostic',
      comment: CORE_PORTABILITY,
      severity: 'error',
      from: { path: '^packages/core/' },
      to: { dependencyTypes: ['core'] },
    },
    {
      name: 'core-imports-nothing-internal',
      comment: CORE_PORTABILITY,
      severity: 'error',
      from: { path: '^packages/core/' },
      to: { path: '^packages/', pathNot: '^packages/core/' },
    },
    {
      name: 'api-contract-is-a-leaf',
      comment:
        'The contract is shared by both sides of the IPC boundary. If it depended ' +
        'on either side it would drag that side into the other.',
      severity: 'error',
      from: { path: '^packages/api-contract/' },
      to: { path: '^packages/', pathNot: '^packages/api-contract/' },
    },
    {
      name: 'no-circular',
      comment: 'Circular dependencies make initialisation order undefined.',
      severity: 'error',
      from: {},
      to: { circular: true },
    },
    {
      name: 'no-orphans',
      severity: 'warn',
      from: {
        orphan: true,
        pathNot: [
          '\\.d\\.ts$',
          '(^|/)\\.[^/]+\\.(js|cjs|mjs|ts)$',
          '(^|/)src/index\\.ts$',
          '(^|/)src/test-setup\\.ts$',
        ],
      },
      to: {},
    },
  ],

  options: {
    doNotFollow: { path: 'node_modules' },
    exclude: { path: '(^|/)(dist|node_modules)/' },
    tsConfig: { fileName: 'tsconfig.json' },
    tsPreCompilationDeps: true,
    enhancedResolveOptions: {
      exportsFields: ['exports'],
      conditionNames: ['source', 'import', 'require', 'node', 'default', 'types'],
      mainFields: ['source', 'module', 'main', 'types'],
    },
  },
};
