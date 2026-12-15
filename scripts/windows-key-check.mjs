import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') {
  console.error('This is for Windows.');
  process.exit(2);
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function elevated() {
  try {
    execFileSync('net', ['session'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

const addonPath = join(root, 'packages', 'container', 'build', 'Release', 'wrenmi_fido2.node');
let addon;
try {
  addon = require(addonPath);
} catch (error) {
  console.error(`Cannot load the key add-on (${String(error)}). Build it first: npm run build:addon`);
  process.exit(1);
}

const settle = async (thunk) => {
  try {
    return { ok: true, value: await thunk() };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? `${error.message}${'code' in error ? ` (${String(error.code)})` : ''}` : String(error) };
  }
};

const isElevated = elevated();
console.log(`# Windows key check`);
console.log(`- Windows ${execFileSync('cmd', ['/c', 'ver'], { encoding: 'utf8' }).trim()}, ${process.arch}`);
console.log(`- elevated: ${isElevated ? '**yes** — run it again from an ordinary terminal; this does not answer the question' : 'no (an ordinary process, which is the question)'}`);
console.log(`- libfido2 ${addon.version?.() ?? '(version unknown)'}`);

const listed = await settle(() => addon.list());
if (!listed.ok) {
  console.log(`- **list refused**: ${listed.error}`);
  process.exit(1);
}
console.log(`- keys listed: ${String(listed.value.length)}`);
if (listed.value.length === 0) {
  console.log(
    '\nNone seen. Either no key is plugged in, or Windows hides FIDO devices from a non-elevated process. ' +
      'Plug one in and run again; if it is still 0, that is the answer.',
  );
  process.exit(1);
}

let reached = 0;
for (const device of listed.value) {
  const name = [device.manufacturer, device.product].filter(Boolean).join(' ') || '(unnamed)';
  const info = await settle(() => addon.info(device.path));
  if (info.ok) {
    reached += 1;
    const { versions, options } = info.value;
    console.log(`- **${name}**: reached. CTAP versions ${JSON.stringify(versions)}, hmac-secret ${info.value.extensions?.includes('hmac-secret') ? 'yes' : 'no'}, PIN set ${String(options?.clientPin)}, room for stored credentials ${String(info.value.residentRemaining)}`);
  } else {
    console.log(`- **${name}**: listed but **not reached**: ${info.error}`);
  }
}
const as = isElevated ? 'as administrator (which does not answer the question)' : 'without elevation';
console.log(
  reached === listed.value.length
    ? `\nResult: libfido2 reaches the key ${as}.`
    : `\nResult: libfido2 sees the key but cannot talk to it ${as}.`,
);
process.exit(reached === listed.value.length ? 0 : 1);
