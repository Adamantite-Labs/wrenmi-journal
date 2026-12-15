#!/usr/bin/env node

import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

const linuxArch = process.arch === 'arm64' ? 'arm64' : 'x64';

const steps = {
  linux: [
    ['npm', ['run', 'build:linux-addons', '--', linuxArch]],
    ['npm', ['run', 'clean:build']],
    ['npm', ['run', 'desktop:build']],
    ['npx', ['electron-builder', '--linux', `--${linuxArch}`, '--config', 'electron-builder.yml', '--config.electronFuses.runAsNode=false', '--config.directories.output=build/package-check']],
  ],
  darwin: [
    ['npm', ['run', 'build:addon']],
    ['npm', ['run', 'clean:build']],
    ['npm', ['run', 'desktop:build']],
    ['npx', ['electron-builder', '--mac', '--config', 'electron-builder.yml', '--config.directories.output=build/package-check']],
  ],
  win32: [
    ['npm', ['run', 'build:addon']],
    ['npm', ['run', 'clean:build']],
    ['npm', ['run', 'desktop:build']],
    ['npx', ['electron-builder', '--win', '--config', 'electron-builder.yml', '--config.directories.output=build/package-check']],
  ],
}[process.platform];

if (!steps) {
  console.error(`build:check has no package for ${process.platform}.`);
  process.exit(1);
}

rmSync('build/package-check', { recursive: true, force: true });

for (const [command, args] of [...steps, ['node', ['scripts/headless.mjs', 'node', 'scripts/gate.mjs', 'package']]]) {
  console.log(`==> ${command} ${args.join(' ')}`);
  const result = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (result.status !== 0) process.exit(result.status ?? 1);
}
