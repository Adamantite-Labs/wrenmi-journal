import { existsSync, readFileSync } from 'node:fs';
import { builtinModules } from 'node:module';
import { dirname, join, relative, sep } from 'node:path';

const root = join(import.meta.dirname, '..');

const entries = ['apps/desktop/src/main.ts', 'apps/desktop/src/backend.ts'];

const workspaces = {
  '@wrenmi/desktop': 'apps/desktop',
  '@wrenmi/api': 'packages/api',
  '@wrenmi/api-contract': 'packages/api-contract',
  '@wrenmi/container': 'packages/container',
  '@wrenmi/core': 'packages/core',
  '@wrenmi/db': 'packages/db',
};

const failures = [];
const manifest = (dir) => JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8'));
const runtimeDeps = (pkg) => [
  ...Object.keys(pkg.dependencies ?? {}),
  ...Object.keys(pkg.optionalDependencies ?? {}),
];
const packageOf = (spec) => (spec.startsWith('@') ? spec.split('/').slice(0, 2).join('/') : spec.split('/')[0]);
const workspaceOf = (file) =>
  Object.entries(workspaces).find(([, dir]) => file.startsWith(join(root, dir) + sep))?.[0];

const importRe =
  /^\s*(?:import|export)\s+(?!type\s)(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm;

function resolveSource(spec, fromFile) {
  const base = join(dirname(fromFile), spec);
  for (const candidate of [base.replace(/\.js$/, '.ts'), base.replace(/\.js$/, '.tsx'), base, `${base}.ts`, join(base, 'index.ts')]) {
    if (existsSync(candidate) && candidate.match(/\.(m?[jt]sx?)$/)) return candidate;
  }
  return undefined;
}

function resolveWorkspace(spec) {
  const name = packageOf(spec);
  const dir = workspaces[name];
  const subpath = spec === name ? '.' : `./${spec.slice(name.length + 1)}`;
  const target = manifest(dir).exports?.[subpath];
  const source = typeof target === 'object' ? target.source : undefined;
  return source ? join(root, dir, source) : undefined;
}

const external = new Map();
const visited = new Set();
const queue = entries.map((e) => join(root, e));
while (queue.length > 0) {
  const file = queue.shift();
  if (visited.has(file)) continue;
  visited.add(file);
  const owner = workspaceOf(file);
  const declared = new Set(runtimeDeps(manifest(workspaces[owner])));
  for (const m of readFileSync(file, 'utf8').matchAll(importRe)) {
    const spec = m[1] ?? m[2];
    const where = relative(root, file);
    if (spec.startsWith('.')) {
      const next = resolveSource(spec, file);
      if (next) queue.push(next);
      else failures.push(`${where} imports ${spec}, which does not resolve`);
      continue;
    }
    if (spec.startsWith('node:') || builtinModules.includes(spec) || spec === 'electron') continue;
    const name = packageOf(spec);
    if (name !== owner && !declared.has(name)) {
      failures.push(`${where} imports ${spec}, but ${workspaces[owner]}/package.json does not list ${name} in dependencies`);
    }
    if (name in workspaces) {
      const next = resolveWorkspace(spec);
      if (next) queue.push(next);
      else failures.push(`${where} imports ${spec}, which ${name} does not export`);
    } else if (!external.has(name)) {
      external.set(name, where);
    }
  }
}

const closure = new Map(external);
const pending = [...external.keys()];
while (pending.length > 0) {
  const name = pending.shift();
  const dir = join(root, 'node_modules', name);
  if (!existsSync(join(dir, 'package.json'))) {
    failures.push(`${name} (needed by ${closure.get(name)}) is not installed`);
    continue;
  }
  for (const dep of runtimeDeps(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')))) {
    if (!closure.has(dep) && existsSync(join(root, 'node_modules', dep))) {
      closure.set(dep, name);
      pending.push(dep);
    }
  }
}

const builder = readFileSync(join(root, 'electron-builder.yml'), 'utf8');
const copied = new Set([...builder.matchAll(/^\s*- from:\s*(\S+)\s*$/gm)].map((m) => m[1]));
const reached = new Set([...visited].map(workspaceOf));
for (const name of reached) {
  if (name !== '@wrenmi/desktop' && !copied.has(workspaces[name])) {
    failures.push(`${name} is loaded by the main process but not copied by electron-builder.yml's files`);
  }
}
for (const [name, from] of closure) {
  if (!copied.has(`node_modules/${name}`) && !copied.has(`node_modules/${packageOf(name).split('/')[0]}`)) {
    failures.push(`${name} (needed by ${from}) is not copied by electron-builder.yml's files`);
  }
}

if (process.argv.includes('--json')) {
  process.stdout.write(JSON.stringify({ workspaces: [...reached].map((n) => n), external: [...closure.keys()], failures }));
  process.exit(failures.length > 0 ? 1 : 0);
}

if (failures.length > 0) {
  console.error('verify:package-closure failed:\n' + failures.map((f) => `  - ${f}`).join('\n'));
  process.exit(1);
}
console.log(
  `verify:package-closure: ${visited.size} main-process modules, ${closure.size} external packages, all in the package.`,
);
