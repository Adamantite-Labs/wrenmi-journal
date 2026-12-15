import { describe, expect, it } from 'vitest';

import { buildOpenApiDocument, API_BASE } from '@wrenmi/api-contract';

import { buildRoutes } from './routes.js';
import { VaultSessionManager } from './vault-session.js';

function templateOf(pattern: string): string {
  return pattern.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

describe('the route table and the contract', () => {
  const router = buildRoutes(new VaultSessionManager(() => Promise.resolve(new Uint8Array(32))));
  const document = buildOpenApiDocument() as {
    paths: Record<string, Record<string, unknown>>;
  };

  it('describes every route the server actually serves', () => {
    const described = new Set(Object.keys(document.paths));
    const missing = router.routes
      .map((route) => `${API_BASE}${templateOf(route.pattern)}`)
      .filter((path) => !described.has(path));

    expect(router.routes.length).toBeGreaterThan(5);
    expect(described.size).toBeGreaterThan(5);
    expect(missing, 'these routes are served but appear in no contract document').toEqual([]);
  });

  const DOCUMENTED_BUT_UNBUILT: readonly string[] = [];

  it('serves every route the contract describes, bar the ones recorded as unbuilt', () => {
    const served = new Set(router.routes.map((route) => `${API_BASE}${templateOf(route.pattern)}`));
    const unserved = Object.keys(document.paths).filter((path) => !served.has(path));
    expect(unserved).toEqual(DOCUMENTED_BUT_UNBUILT);
  });

  it('agrees with the contract about which method each route takes', () => {
    const wrong: string[] = [];
    for (const route of router.routes) {
      const path = `${API_BASE}${templateOf(route.pattern)}`;
      const described = document.paths[path];
      if (described === undefined) continue;
      if (!(route.method.toLowerCase() in described)) {
        wrong.push(`${route.method} ${path}`);
      }
    }
    expect(wrong, 'these routes are served under a method the contract does not describe').toEqual(
      [],
    );
  });
});
