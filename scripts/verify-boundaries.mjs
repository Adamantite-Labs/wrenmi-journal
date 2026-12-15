#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { writeFileSync, rmSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';
const bin = (name) => join(ROOT, 'node_modules', '.bin', IS_WIN ? `${name}.cmd` : name);

/** @type {{name: string, file: string, source: string, tools: string[], shouldFail: boolean}[]} */
const PROBES = [
  {
    name: 'ui must not import @wrenmi/core',
    file: 'packages/ui/src/__boundary_probe__.ts',
    source: `import { SLOT_COUNT } from '@wrenmi/core';\nexport const n = SLOT_COUNT;\n`,
    tools: ['eslint', 'depcruise'],
    shouldFail: true,
  },
  {
    name: 'ui must not import Node built-ins',
    file: 'packages/ui/src/__boundary_probe__.ts',
    source: `import { readFileSync } from 'node:fs';\nexport const f = readFileSync;\n`,
    tools: ['eslint', 'depcruise'],
    shouldFail: true,
  },
  {
    name: 'ui must not import electron',
    file: 'packages/ui/src/__boundary_probe__.ts',
    source: `import { ipcRenderer } from 'electron';\nexport const i = ipcRenderer;\n`,
    tools: ['eslint'],
    shouldFail: true,
  },
  {
    name: 'core must stay platform-agnostic',
    file: 'packages/core/src/__boundary_probe__.ts',
    source: `import { randomBytes } from 'node:crypto';\nexport const r = randomBytes;\n`,
    tools: ['eslint', 'depcruise'],
    shouldFail: true,
  },
  {
    name: 'core must not import other internal packages',
    file: 'packages/core/src/__boundary_probe__.ts',
    source: `import { FORMAT_VERSION } from '@wrenmi/container';\nexport const v = FORMAT_VERSION;\n`,
    tools: ['depcruise'],
    shouldFail: true,
  },
  {
    name: 'os.tmpdir() is banned product-wide',
    file: 'packages/api/src/__boundary_probe__.ts',
    source: `import os from 'node:os';\nexport const d = os.tmpdir();\n`,
    tools: ['eslint'],
    shouldFail: true,
  },
  {
    name: 'OS notifications are banned product-wide',
    file: 'packages/ui/src/__boundary_probe__.ts',
    source: `export const n = () => new Notification('an entry title');\n`,
    tools: ['eslint'],
    shouldFail: true,
  },
  {
    name: 'Electron\'s own Notification is banned too',
    file: 'apps/desktop/src/__boundary_probe__.ts',
    source: `import { Notification } from 'electron';\nexport const n = Notification;\n`,
    tools: ['eslint'],
    shouldFail: true,
  },
  {
    name: 'printing is banned product-wide',
    file: 'packages/ui/src/__boundary_probe__.ts',
    source: `export const p = () => window.print();\n`,
    tools: ['eslint'],
    shouldFail: true,
  },
  {
    name: 'printToPDF is banned outside print-pdf.ts',
    file: 'apps/desktop/src/__boundary_probe__.ts',
    source: `export const p = (win: { webContents: { printToPDF(): unknown } }) => win.webContents.printToPDF();\n`,
    tools: ['eslint'],
    shouldFail: true,
  },
  {
    name: 'ui MAY import @wrenmi/api-contract',
    file: 'packages/ui/src/__boundary_probe__.ts',
    source:
      `import type { VaultStatusResponse } from '@wrenmi/api-contract';\n` +
      `export const ok = (r: VaultStatusResponse) => r.status;\n`,
    tools: ['eslint', 'depcruise'],
    shouldFail: false,
  },
];

function run(tool, target) {
  const args =
    tool === 'eslint'
      ? [target, '--no-warn-ignored']
      : [target, '--config', '.dependency-cruiser.cjs', '--output-type', 'err'];
  const r = spawnSync(bin(tool === 'eslint' ? 'eslint' : 'depcruise'), args, {
    cwd: ROOT,
    encoding: 'utf8',
    shell: IS_WIN,
  });
  if (r.error) throw new Error(`could not run ${tool}: ${r.error.message}`);
  return { code: r.status ?? 1, output: `${r.stdout ?? ''}${r.stderr ?? ''}` };
}

let failures = 0;
const written = new Set();

try {
  for (const probe of PROBES) {
    const abs = join(ROOT, probe.file);
    writeFileSync(abs, probe.source);
    written.add(abs);

    for (const tool of probe.tools) {
      const { code, output } = run(tool, probe.file);
      const rejected = code !== 0;

      if (rejected === probe.shouldFail) {
        console.log(`  ok    ${tool.padEnd(9)} ${probe.name}`);
      } else {
        failures++;
        console.error(`  FAIL  ${tool.padEnd(9)} ${probe.name}`);
        console.error(
          probe.shouldFail
            ? `        expected rejection, but ${tool} accepted it — the rule is not working`
            : `        expected acceptance, but ${tool} rejected it:\n${output.trim()}`,
        );
      }
    }

    rmSync(abs, { force: true });
    written.delete(abs);
  }
} finally {
  for (const f of written) if (existsSync(f)) rmSync(f, { force: true });
}

if (failures > 0) {
  console.error(`\n${failures} boundary check(s) did not behave as specified.`);
  process.exit(1);
}
console.log(`\nAll ${PROBES.length} boundary probes behaved as specified.`);
