import { execFileSync } from 'node:child_process';
import { randomFillSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, statfsSync } from 'node:fs';
import { open, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createContainerFile } from './create.js';
import { writesInPlace } from './filesystem.js';
import { growContainer } from './grow.js';

const here = dirname(fileURLToPath(import.meta.url));
const addonBuilt = existsSync(join(here, '..', 'build', 'Release', 'wrenmi_vfs.node'));
const randomBytes = (n: number): Uint8Array => {
  const b = new Uint8Array(n);
  randomFillSync(b);
  return b;
};

const BTRFS = 0x9123683e;

const asked = process.env['WRENMI_BTRFS'];
const scratch = asked ?? join(here, '..', 'build', 'test-scratch');
mkdirSync(scratch, { recursive: true });
const onBtrfs = process.platform === 'linux' && Number(statfsSync(scratch).type) === BTRFS;
const filefrag = ['/usr/sbin/filefrag', '/sbin/filefrag', '/usr/bin/filefrag'].find((path) => existsSync(path));

const onMac = process.platform === 'darwin';
const clang = ['/usr/bin/clang'].find((path) => existsSync(path));

const PHYSMAP_SOURCE = `#include <fcntl.h>
#include <stdio.h>
#include <sys/stat.h>
int main(int argc, char **argv) {
  int fd = open(argv[1], O_RDONLY);
  struct stat st;
  if (fd < 0 || fstat(fd, &st) != 0) return 1;
  for (off_t o = 0; o < st.st_size; o += 65536) {
    struct log2phys l = {0};
    l.l2p_contigbytes = 65536;
    l.l2p_devoffset = o;
    if (fcntl(fd, F_LOG2PHYS_EXT, &l) != 0) return 1;
    printf("%lld\\n", (long long)l.l2p_devoffset);
  }
  return 0;
}
`;

let workspace = '';

beforeAll(() => {
  if (asked !== undefined && !onBtrfs) throw new Error(`WRENMI_BTRFS is not on btrfs: ${asked}`);
  if (!addonBuilt) return;
  workspace = mkdtempSync(join(scratch, 'in-place-'));
});

afterAll(() => {
  if (workspace !== '') rmSync(workspace, { recursive: true, force: true });
});

async function flagOf(path: string): Promise<boolean | null> {
  const file = await open(path, 'r');
  try {
    return writesInPlace(file);
  } finally {
    await file.close();
  }
}

function blocksOf(path: string): string[] {
  const out = execFileSync(filefrag!, ['-v', '-b4096', path], { encoding: 'utf8' });
  const blocks: string[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*\d+:\s+(\d+)\.\.\s*(\d+):\s+(\d+)\.\.\s*\d+:/.exec(line);
    if (m === null) continue;
    for (let i = 0; i <= Number(m[2]) - Number(m[1]); i += 1) blocks.push(`${String(Number(m[1]) + i)}@${String(Number(m[3]) + i)}`);
  }
  return blocks;
}

async function overwrite(path: string): Promise<void> {
  const file = await open(path, 'r+');
  try {
    await file.write(randomBytes(1024 * 1024), 0, 1024 * 1024, 1024 * 1024);
    await file.sync();
  } finally {
    await file.close();
  }
}

describe.skipIf(!addonBuilt)('a container written in place', () => {
  it('turns copy-on-write off where the filesystem has it, and says unsupported where it does not', async () => {
    const path = join(workspace, 'made');
    const made = await createContainerFile(path, randomBytes, { regionBytes: 1024 * 1024 });
    if (onBtrfs) {
      expect(made.inPlace).toBe('set');
      expect(await flagOf(path)).toBe(true);
    } else {
      expect(made.inPlace).toBe('unsupported');
      expect(await flagOf(path)).not.toBe(true);
    }
  });

  it('keeps it through a resize, which builds the grown container in a new file', async () => {
    const path = join(workspace, 'grown');
    await createContainerFile(path, randomBytes, { regionBytes: 1024 * 1024 });
    const before = await flagOf(path);
    await growContainer(path, { randomBytes });
    expect(await flagOf(path)).toBe(before);
    if (onBtrfs) expect(before).toBe(true);
  });

  it.skipIf(!onBtrfs || filefrag === undefined)('on btrfs, an overwrite stays in the blocks it had, where an ordinary file moves', async () => {
    const plain = join(workspace, 'plain');
    await writeFile(plain, randomBytes(4 * 1024 * 1024));
    await open(plain, 'r').then(async (f) => { await f.sync(); await f.close(); });
    const plainBefore = blocksOf(plain);
    await overwrite(plain);
    expect(blocksOf(plain)).not.toEqual(plainBefore);

    const path = join(workspace, 'held');
    await createContainerFile(path, randomBytes, { regionBytes: 1024 * 1024 });
    const before = blocksOf(path);
    expect(before.length).toBeGreaterThan(256 * 2);
    await overwrite(path);
    expect(blocksOf(path)).toEqual(before);
  });

  it.skipIf(!onMac || clang === undefined)('on APFS, an overwrite stays in the blocks it had, through a resize too, where a clone moves', async () => {
    const source = join(workspace, 'physmap.c');
    const physmap = join(workspace, 'physmap');
    await writeFile(source, PHYSMAP_SOURCE);
    execFileSync(clang!, ['-O1', '-o', physmap, source]);
    const placed = (path: string): string[] => execFileSync(physmap, [path], { encoding: 'utf8' }).trim().split('\n');

    const plain = join(workspace, 'plain');
    await writeFile(plain, randomBytes(4 * 1024 * 1024));
    await open(plain, 'r').then(async (f) => { await f.sync(); await f.close(); });
    const clone = join(workspace, 'clone');
    execFileSync('/bin/cp', ['-c', plain, clone]);
    await open(clone, 'r').then(async (f) => { await f.sync(); await f.close(); });
    const cloneBefore = placed(clone);
    expect(cloneBefore).toEqual(placed(plain));
    await overwrite(clone);
    expect(placed(clone)).not.toEqual(cloneBefore);

    const path = join(workspace, 'held-apfs');
    await createContainerFile(path, randomBytes, { regionBytes: 1024 * 1024 });
    const before = placed(path);
    await overwrite(path);
    expect(placed(path)).toEqual(before);

    await growContainer(path, { randomBytes });
    const grown = placed(path);
    await overwrite(path);
    expect(placed(path)).toEqual(grown);
  });
});
