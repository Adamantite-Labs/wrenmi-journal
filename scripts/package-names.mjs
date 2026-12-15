#!/usr/bin/env node

import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

function scalar(raw) {
  const value = raw.trim();
  const quoted = /^(['"])(.*?)\1(?:\s+#.*)?$/.exec(value);
  return quoted ? quoted[2] : value.replace(/\s+#.*$/, '').trim();
}

function read(lines, key, section) {
  let inside = section === undefined;
  for (const line of lines) {
    if (/^\S/.test(line) && !line.startsWith('#')) {
      if (section !== undefined) inside = line.startsWith(`${section}:`);
      if (section === undefined && line.startsWith(`${key}:`)) return scalar(line.slice(key.length + 1));
      continue;
    }
    const nested = new RegExp(`^ {2}${key}:(.*)$`).exec(line);
    if (section !== undefined && inside && nested) return scalar(nested[1]);
  }
  return undefined;
}

export function packageNames(config = join(root, 'electron-builder.yml')) {
  const lines = readFileSync(config, 'utf8').split(/\r?\n/);
  const productName = read(lines, 'productName');
  if (!productName) throw new Error(`no productName in ${config}`);
  const linuxBinary = read(lines, 'executableName', 'linux') ?? read(lines, 'executableName') ?? productName.toLowerCase();
  return {
    productName,
    windowsProgram: `${productName}.exe`,
    macApp: `${productName}.app`,
    macBinary: productName,
    linuxBinary,
  };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const names = packageNames();
  const key = process.argv[2];
  if (key === undefined) console.log(JSON.stringify(names, null, 2));
  else if (key in names) console.log(names[key]);
  else {
    console.error(`package-names: no name "${key}"; one of ${Object.keys(names).join(', ')}`);
    process.exit(1);
  }
}
