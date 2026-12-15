import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const FETCHED = new Set(['sqlite', 'fido', 'vendor', 'ctaes']);
const EXTRA = ['binding.gyp', '../../scripts/fetch-native-deps.sh', '../../scripts/build-fido-deps.sh'];

function* walk(dir: string, top: string): Generator<string> {
  for (const entry of readdirSync(dir).sort()) {
    if (dir === top && FETCHED.has(entry)) continue;
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) yield* walk(path, top);
    else if (/\.[chm]$/.test(entry)) yield path;
  }
}

export function nativeSourceHash(packageRoot: string): string | undefined {
  const native = join(packageRoot, 'native');
  if (!existsSync(native)) return undefined;
  const files = [...walk(native, native), ...EXTRA.map((f) => join(packageRoot, f)).filter((f) => existsSync(f))];
  const hash = createHash('sha256');
  for (const file of files) {
    const text = readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    hash.update(relative(packageRoot, file).replace(/\\/g, '/')).update('\0').update(text).update('\0');
  }
  return hash.digest('hex').slice(0, 16);
}

export class StaleAddonError extends Error {
  readonly code = 'ADDON_OUT_OF_DATE';
  constructor(file: string) {
    super(
      `The native add-on ${file} is out of date with its C source. ` +
        'Run: npm run build:addon (and again after any pull that touches packages/container/native).',
    );
    this.name = 'StaleAddonError';
  }
}

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
let expected: string | null | undefined;

export function assertAddonCurrent(addon: unknown, path: string): void {
  if (expected === undefined) expected = nativeSourceHash(packageRoot) ?? null;
  if (expected === null) return;
  const built = (addon as { sourceHash?: unknown }).sourceHash;
  if (built !== expected) throw new StaleAddonError(path.split(/[\\/]/).pop() ?? path);
}
