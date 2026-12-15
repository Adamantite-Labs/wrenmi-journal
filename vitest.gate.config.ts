import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { defineConfig } from 'vitest/config';

import { GATE_GROUPS } from './scripts/gate-groups.mjs';
import base from './vitest.config.js';

const here = dirname(fileURLToPath(import.meta.url));

function everyBatteryExists(paths: readonly string[]): readonly string[] {
  const missing = paths.filter((p) => !existsSync(join(here, p)));
  if (missing.length > 0) {
    throw new Error(
      `vitest.gate.config.ts names ${String(missing.length)} ` +
        `batter${missing.length === 1 ? 'y that does' : 'ies that do'} not exist, ` +
        `so the gate would run short and still report green: ${missing.join(', ')}. ` +
        `Delete the line or restore the file — do not leave it to be discovered by a reader.`,
    );
  }
  return paths;
}

export default defineConfig({
  ssr: base.ssr,
  resolve: base.resolve,
  test: {
    exclude: ['**/node_modules/**', '**/dist/**'],
    include: everyBatteryExists(Object.values(GATE_GROUPS).flat()),
    fileParallelism: false,
    reporters: [
      'verbose',
      './scripts/failure-log.mjs',
      './scripts/no-skips.mjs',
    ],
    env: {
      WJ_TIMING_TRIALS: process.env.WJ_TIMING_TRIALS ?? '10000',
      WJ_CRASH_ROUNDS: process.env.WJ_CRASH_ROUNDS ?? '1000',
      WJ_RESIZE_CRASH_ROUNDS: process.env.WJ_RESIZE_CRASH_ROUNDS ?? '60',
      WJ_FUZZ_ROUNDS: process.env.WJ_FUZZ_ROUNDS ?? '1000',
      WJ_CORPUS_ENTRIES: process.env.WJ_CORPUS_ENTRIES ?? '1000',
      WJ_CORPUS_IMAGES: process.env.WJ_CORPUS_IMAGES ?? '50',
      WJ_DECOY_DAYS: process.env.WJ_DECOY_DAYS ?? '365',
      WJ_DECOY_OPEN_EVERY: process.env.WJ_DECOY_OPEN_EVERY ?? '4',
      WJ_DIFF_QUANTA: process.env.WJ_DIFF_QUANTA ?? '2',
    },
    testTimeout: 3_600_000,
    hookTimeout: 600_000,
  },
});
