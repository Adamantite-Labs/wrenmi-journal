import { createRequire } from 'node:module';
import { cpus, totalmem, platform, arch } from 'node:os';

import { ARGON2ID_PARAMS, SLOT_COUNT } from '@wrenmi/core';

const require = createRequire(import.meta.url);
const addon = require('../build/Release/wrenmi_argon2.node');

const FLOOR_MS = 1000;
const RUNS = 5;

const { m, t, p } = ARGON2ID_PARAMS;
const password = new TextEncoder().encode('calibration password');
const salt = new Uint8Array(32).fill(0x5a);

console.log(`platform : ${platform()}-${arch()}`);
console.log(`cpu      : ${cpus()[0]?.model ?? 'unknown'} x${cpus().length}`);
console.log(`memory   : ${(totalmem() / 1024 ** 3).toFixed(1)} GiB`);
console.log(`argon2   : reference implementation, ${addon.buildVariant()} path`);
console.log(`settings : ${m / 1024} MiB, ${t} iterations, ${p} lanes\n`);

const times = [];
for (let i = 0; i < RUNS; i++) {
  const t0 = performance.now();
  await addon.argon2id(password, salt, m, t, p, 32);
  times.push(performance.now() - t0);
}
times.sort((a, b) => a - b);
const median = times[Math.floor(times.length / 2)];

console.log(`one derivation        : ${median.toFixed(0)} ms, the median of ${RUNS} (an unlock makes one)`);
console.log(`creating a container  : ${(median * SLOT_COUNT).toFixed(0)} ms in derivations (one for each slot)`);

if (median < FLOOR_MS) {
  console.log(`\nFAIL: below the ${FLOOR_MS} ms floor on this machine.`);
  if (!process.argv.includes('--report-only')) process.exitCode = 1;
}
