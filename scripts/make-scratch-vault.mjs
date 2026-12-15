import { copyFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = join(root, 'fixtures', 'test-vault');
const SCRATCH = join(root, 'fixtures', 'scratch');

const PASSWORD = 'wrenmi-test-vault-do-not-use-for-real-data';

const argv = process.argv.slice(2);
const force = argv.includes('--force');
const name = argv.find((arg) => !arg.startsWith('-')) ?? 'vault';

if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) {
  console.error(`not a usable name: ${JSON.stringify(name)}`);
  console.error('letters, digits, dot, dash and underscore; no directories');
  process.exit(1);
}

if (!existsSync(SOURCE)) {
  console.error(`missing ${relative(root, SOURCE)} — nothing to copy from`);
  process.exit(1);
}

const target = join(SCRATCH, name);

if (existsSync(target) && !force) {
  console.error(`${relative(root, target)} already exists`);
  console.error('open it, pick another name, or run `npm run vault:reset` to start over');
  process.exit(1);
}

mkdirSync(SCRATCH, { recursive: true });
copyFileSync(SOURCE, target);

console.log(`wrote ${relative(root, target)}`);
console.log(`password: ${PASSWORD}`);
console.log('');
console.log('');
console.log('Open it with `npm run desktop` and choose that file. Favourite the');
console.log(`directory, not fixtures/ — ${relative(root, SCRATCH)} holds nothing else, so`);
console.log('the committed canary is not one misclick away.');
console.log('');
console.log('It is git-ignored: change it, fill it, break it. `npm run vault:reset`');
console.log('starts it over whenever you want a clean one.');
