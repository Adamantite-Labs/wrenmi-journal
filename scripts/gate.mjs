import { spawnSync } from 'node:child_process';

import { GATE_GROUPS, ON_REQUEST, PARALLEL_GROUPS } from './gate-groups.mjs';

const asked = process.argv.slice(2);
const unknown = asked.filter((name) => !(name in GATE_GROUPS));
if (unknown.length > 0) {
  console.error(
    `scripts/gate.mjs: no group named ${unknown.join(', ')}. ` +
      `The groups are: ${Object.keys(GATE_GROUPS).join(', ')}.`,
  );
  process.exit(2);
}
const groups = asked.length > 0 ? asked : Object.keys(GATE_GROUPS).filter((name) => !ON_REQUEST.has(name));

const results = [];
for (const name of groups) {
  const started = Date.now();
  console.log(`\n── gate: ${name} ${'─'.repeat(Math.max(0, 60 - name.length))}`);
  const run = spawnSync(
    'npx',
    [
      'vitest',
      'run',
      '--config',
      'vitest.gate.config.ts',
      ...(PARALLEL_GROUPS.has(name) ? ['--fileParallelism'] : []),
      ...GATE_GROUPS[name],
    ],
    { stdio: 'inherit', shell: process.platform === 'win32' },
  );
  results.push({ name, ok: run.status === 0, seconds: Math.round((Date.now() - started) / 1000) });
}

console.log('\n── gate: summary ' + '─'.repeat(51));
for (const { name, ok, seconds } of results) {
  console.log(`  ${ok ? 'passed' : 'FAILED'}  ${name.padEnd(8)} ${String(seconds).padStart(5)} s`);
}
process.exit(results.every((r) => r.ok) ? 0 : 1);
