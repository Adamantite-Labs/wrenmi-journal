#!/usr/bin/env node

// npm audit at two levels: moderate for what ships, high for the tools that only build and test it.

import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Development dependencies that end up in the package, as in third-party-notices.mjs.
export const SHIPPED_DEV = new Set(['electron', 'pdfjs-dist']);

const RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
const atLeast = (severity, level) => (RANK[severity] ?? RANK.critical) >= RANK[level];

// A string in `via` is a dependency; an object is an advisory against the package itself.
const ownAdvisories = (vuln) => (vuln.via ?? []).filter((v) => typeof v === 'object');

export function classify(shipped, all) {
  const blocking = [];
  const notes = [];
  for (const vuln of Object.values(shipped)) {
    if (atLeast(vuln.severity, 'moderate')) blocking.push(`${vuln.name} (${vuln.severity}), in the package`);
  }
  for (const vuln of Object.values(all)) {
    if (vuln.name in shipped) continue;
    if (SHIPPED_DEV.has(vuln.name) && ownAdvisories(vuln).some((a) => atLeast(a.severity, 'moderate'))) {
      blocking.push(`${vuln.name} (${vuln.severity}), in the package`);
    } else if (atLeast(vuln.severity, 'high')) {
      blocking.push(`${vuln.name} (${vuln.severity}), a build or test tool`);
    } else {
      notes.push(`${vuln.name} (${vuln.severity}), a build or test tool: not blocking`);
    }
  }
  return { blocking, notes };
}

function audit(args) {
  let out;
  try {
    out = execFileSync('npm', ['audit', '--json', ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (error) {
    // npm audit exits 1 when it finds anything; the report is still on stdout.
    out = error.stdout;
  }
  const report = JSON.parse(out);
  if (report.error) throw new Error(`npm audit failed: ${report.error.summary ?? report.error.code}`);
  return report.vulnerabilities ?? {};
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { blocking, notes } = classify(audit(['--omit=dev']), audit([]));
  for (const line of notes) console.log(line);
  for (const line of blocking) console.error(line);
  if (blocking.length > 0) {
    console.error('Run `npm audit` for the advisories.');
    process.exit(1);
  }
  console.log(notes.length === 0 ? 'audit-levels: nothing found' : 'audit-levels: nothing blocking');
}
