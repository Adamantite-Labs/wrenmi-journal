import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const FETCHED = new Set(['sqlite', 'fido', 'vendor', 'ctaes']);
const EXTRA = ['binding.gyp', '../../scripts/fetch-native-deps.sh', '../../scripts/build-fido-deps.sh'];

function* walk(dir, top) {
  for (const entry of readdirSync(dir).sort()) {
    if (dir === top && FETCHED.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path, top);
    else if (/\.[chm]$/.test(entry)) yield path;
  }
}

export function nativeSourceHash(packageRoot) {
  const native = join(packageRoot, 'native');
  if (!existsSync(native)) return undefined;
  const files = [...walk(native, native), ...EXTRA.map((f) => join(packageRoot, f)).filter(existsSync)];
  const hash = createHash('sha256');
  for (const file of files) {
    const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    hash.update(relative(packageRoot, file).replace(/\\/g, '/')).update('\0').update(text).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.stdout.write(nativeSourceHash(join(fileURLToPath(import.meta.url), '..', '..')));
}
