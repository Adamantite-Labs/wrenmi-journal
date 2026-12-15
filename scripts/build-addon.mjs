#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const release = join('build', 'Release');

function run(command, args) {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) {
    console.error(`error: ${command} ${args.join(' ')} failed`);
    process.exit(result.status ?? 1);
  }
}

if (process.platform === 'win32') {
  const { packageNames } = await import('./package-names.mjs');
  const program = packageNames().windowsProgram;
  if (!/^[\w .-]+\.exe$/.test(program)) {
    console.error(`error: "${program}" is not a program name this can write into C; see electron-builder.yml`);
    process.exit(1);
  }
  mkdirSync(join('build', 'generated'), { recursive: true });
  writeFileSync(
    join('build', 'generated', 'wj_product.h'),
    `/* Written by scripts/build-addon.mjs from electron-builder.yml. */\n#define WJ_PROGRAM L"${program}"\n`,
  );
}

if (process.platform !== 'darwin') {
  run('node-gyp', ['configure', 'build']);
  process.exit(0);
}

const stage = mkdtempSync(join(tmpdir(), 'wrenmi-addon-'));
try {
  const arches = ['arm64', 'x64'];
  for (const arch of arches) {
    console.log(`==> add-ons for ${arch}`);
    run('node-gyp', ['rebuild', `--arch=${arch}`]);
    mkdirSync(join(stage, arch));
    for (const name of readdirSync(release).filter((file) => file.endsWith('.node'))) {
      copyFileSync(join(release, name), join(stage, arch, name));
    }
  }
  const names = readdirSync(join(stage, 'x64'));
  for (const name of names) {
    run('lipo', ['-create', ...arches.map((arch) => join(stage, arch, name)), '-output', join(release, name)]);
  }
  const arm = readdirSync(join(stage, 'arm64')).sort().join(',');
  if (arm !== [...names].sort().join(',')) {
    console.error(`error: the arm64 and x64 builds made different add-ons: ${arm} / ${names.join(',')}`);
    process.exit(1);
  }
  console.log(`==> universal add-ons in ${release}: ${names.join(', ')}`);
} finally {
  rmSync(stage, { recursive: true, force: true });
}
