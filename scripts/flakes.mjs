import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const LOG = join(root, 'build', 'test-failures.jsonl');

let text;
try {
  text = readFileSync(LOG, 'utf8');
} catch {
  console.log('No failure log yet. It is written by `npm test` and `npm run gate`.');
  process.exit(0);
}

const runs = [];
const failures = [];
for (const line of text.split('\n')) {
  if (line.trim() === '') continue;
  let record;
  try {
    record = JSON.parse(line);
  } catch {
    continue;
  }
  if (record.kind === 'run') runs.push(record);
  else if (record.kind === 'failure') failures.push(record);
}

if (runs.length === 0) {
  console.log('The failure log holds no completed runs.');
  process.exit(0);
}

const failedRuns = new Set(failures.map((f) => f.run));
console.log(`${String(runs.length)} run(s) recorded, ${String(failedRuns.size)} with failures.`);

if (failures.length === 0) {
  console.log('No failed cases on record.');
  process.exit(0);
}

const byTest = new Map();
for (const failure of failures) {
  const key = `${failure.module} > ${failure.test}`;
  const seen = byTest.get(key) ?? { runs: new Set(), last: failure };
  seen.runs.add(failure.run);
  seen.last = failure;
  byTest.set(key, seen);
}

const ranked = [...byTest.entries()].sort((a, b) => b[1].runs.size - a[1].runs.size);
console.log('');
for (const [name, seen] of ranked) {
  const rate = ((seen.runs.size / runs.length) * 100).toFixed(0);
  console.log(`${String(seen.runs.size).padStart(4)} / ${String(runs.length)} runs (${rate} %)  ${name}`);
  const message = seen.last.error?.message;
  if (typeof message === 'string') {
    console.log(`       last: ${message.split('\n')[0].slice(0, 140)}`);
  }
}

const intermittent = ranked.filter(([, seen]) => seen.runs.size < runs.length);
if (intermittent.length > 0 && runs.length > 1) {
  console.log('');
  console.log('Intermittent (failed in some runs and not others):');
  for (const [name] of intermittent) console.log(`  ${name}`);
}
