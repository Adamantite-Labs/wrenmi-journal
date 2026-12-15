#!/usr/bin/env node

import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.log('verify-addon-imports: not Windows, skipped');
  process.exit(0);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(root, 'packages', 'container', 'build', 'Release');
const files = process.argv.length > 2
  ? process.argv.slice(2)
  : existsSync(release)
    ? readdirSync(release).filter((f) => f.endsWith('.node')).map((f) => join(release, f))
    : [];

if (files.length === 0) {
  console.error('verify-addon-imports: no addons to check. Build them first: npm run build:addon');
  process.exit(1);
}

function findDumpbin() {
  const vswhere = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)',
    'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  if (!existsSync(vswhere)) throw new Error('vswhere.exe not found: are the Visual Studio Build Tools installed?');
  const vs = execFileSync(vswhere, ['-latest', '-products', '*',
    '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64',
    '-property', 'installationPath'], { encoding: 'utf8' }).trim();
  const msvc = join(vs, 'VC', 'Tools', 'MSVC');
  const versions = existsSync(msvc) ? readdirSync(msvc).sort() : [];
  for (const v of versions.reverse()) {
    const exe = join(msvc, v, 'bin', 'Hostx64', 'x64', 'dumpbin.exe');
    if (existsSync(exe)) return exe;
  }
  throw new Error(`dumpbin.exe not found under ${msvc}`);
}

export function parseImports(text) {
  const byModule = new Map();
  let current = null;
  for (const line of text.split(/\r?\n/)) {
    const mod = /^ {4}(\S+\.(?:dll|exe))$/i.exec(line);
    if (mod) {
      current = mod[1].toLowerCase();
      byModule.set(current, []);
      continue;
    }
    if (/^\s+Summary\s*$/.test(line)) current = null;
    const sym = current && /^\s+[0-9A-F]+\s+[0-9A-F]+\s+([A-Za-z_?@$][\w?@$]*)\s*$/.exec(line);
    if (sym) byModule.get(current).push(sym[1]);
  }
  return byModule;
}

const dumpbin = findDumpbin();
let failed = false;
for (const file of files) {
  const text = execFileSync(dumpbin, ['/nologo', '/imports', file], { encoding: 'utf8', maxBuffer: 64 << 20 });
  const imports = parseImports(text);
  const host = [...imports.entries()]
    .filter(([mod]) => mod === 'node.exe' || mod === 'electron.exe' || mod === 'node.dll')
    .flatMap(([, names]) => names);
  const foreign = host.filter((n) => !/^(napi_|node_api_)/.test(n));
  const name = file.split(/[\\/]/).pop();
  if (foreign.length > 0) {
    failed = true;
    console.error(`FAIL ${name}: imports ${foreign.length} non-Node-API name(s) from the host: ${foreign.slice(0, 12).join(', ')}${foreign.length > 12 ? ', …' : ''}`);
  } else {
    console.log(`ok   ${name}: ${host.length} Node-API import(s) from the host, nothing else`);
  }
}
process.exit(failed ? 1 : 0);
