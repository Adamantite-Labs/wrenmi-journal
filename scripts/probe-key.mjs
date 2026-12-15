#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { clearInterval, setInterval } from 'node:timers';
import { loadFido2 } from '@wrenmi/container';

const fingerprint = (bytes) => createHash('sha256').update(bytes).digest('hex').slice(0, 16);
const say = (s) => process.stdout.write(`\n\x1b[1m== ${s}\x1b[0m\n`);

function askHidden(prompt) {
  return new Promise((resolve) => {
    const stdin = process.stdin;
    process.stdout.write(prompt);
    let value = '';
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');
    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off('data', onData);
          process.stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') process.exit(130);
        if (ch === '\u007f') value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on('data', onData);
  });
}

const fido2 = loadFido2();
if (fido2 === null) {
  console.error('The key addon is not built. Run: npm run fetch:native && npm run build:addon');
  process.exit(1);
}
if (!process.stdin.isTTY) {
  console.error('Run this in a terminal: it asks for the PIN without showing it.');
  process.exit(1);
}

const [device] = await fido2.list();
if (device === undefined) {
  console.error('No security key found. Plug one in and try again.');
  process.exit(1);
}
const info = await fido2.info(device.path);
say(`${device.manufacturer} ${device.product} at ${device.path}, libfido2 ${fido2.libraryVersion}`);
console.log(`hmac-secret: ${info.extensions.includes('hmac-secret')}  PIN set: ${info.options.clientPin === true}  always asks for PIN: ${info.options.alwaysUv === true}  touch alone allowed for a new credential: ${info.options.makeCredUvNotRqd === true}`);
const canSkipPin = info.options.clientPin === true && info.options.alwaysUv !== true && info.options.makeCredUvNotRqd === true;

async function watched(work) {
  let sawTouch = false;
  let pinSaid = 'unasked';
  const timer = setInterval(() => {
    const now = fido2.status();
    if (now.waitingForTouch) sawTouch = true;
    if (now.pin !== 'unasked') pinSaid = now.pin;
  }, 20);
  try {
    return { result: await work(), sawTouch: () => sawTouch, pinSaid: () => pinSaid };
  } finally {
    clearInterval(timer);
  }
}

const pin = info.options.clientPin === true ? await askHidden('Key PIN (not shown): ') : null;
const rpId = `${randomBytes(16).toString('hex')}.invalid`;

say('1. Make a credential: TOUCH the key when it blinks');
const made = await watched(() => fido2.makeCredential({ path: device.path, rpId, pin }));
const credentialId = made.result;
console.log(`RESULT the key said it was waiting for a touch: ${made.sawTouch() ? 'yes' : 'NO'}${pin === null ? '' : `   PIN: ${made.pinSaid()}`}`);
const roomAfter = (await fido2.info(device.path)).residentRemaining;
console.log(`RESULT credential id: ${credentialId.length} bytes`);
console.log(
  info.residentRemaining < 0
    ? 'RESULT this key does not say how much room it has for stored credentials'
    : `RESULT room for stored credentials: ${info.residentRemaining} before, ${roomAfter} after — ${roomAfter === info.residentRemaining ? 'nothing was stored' : 'SOMETHING WAS STORED'}`,
);

say('2. Silent check: no touch, no PIN (the key should not blink)');
const fake = new Uint8Array(randomBytes(credentialId.length));
const real = await fido2.checkEach(device.path, [
  { rpId, credentialId: fake },
  { rpId, credentialId },
]);
const none = await fido2.checkEach(device.path, [{ rpId, credentialId: fake }]);
console.log(`RESULT real one found at: ${real} (expected 1)   made-up alone: ${none} (expected -1)`);

const salt = new Uint8Array(randomBytes(32));
say('3. The secret, first time: TOUCH');
const firstWatched = await watched(() => fido2.hmacSecret({ path: device.path, rpId, credentialId, salt, pin }));
const first = firstWatched.result;
console.log(`RESULT the key said it was waiting for a touch: ${firstWatched.sawTouch() ? 'yes' : 'NO'}`);
say('4. The secret, again: TOUCH');
const second = await fido2.hmacSecret({ path: device.path, rpId, credentialId, salt, pin });
console.log(`RESULT ${first.length} bytes, fingerprints ${fingerprint(first)} / ${fingerprint(second)} — ${fingerprint(first) === fingerprint(second) ? 'same, as it must be' : 'DIFFERENT: this key cannot be used'}`);
second.fill(0);

let pinChecked = true;
let touchAloneOk = true;
if (pin !== null) {
  say('5. The PIN checked with no touch (the key should not blink)');
  const checked = await watched(() => fido2.verifyPin({ path: device.path, rpId, credentialId, pin }).then(() => true, (e) => e.code));
  pinChecked = checked.result === true && !checked.sawTouch();
  console.log(`RESULT right PIN: ${checked.result === true ? 'accepted' : checked.result}   blinked: ${checked.sawTouch() ? 'YES' : 'no'}   the key said: ${checked.pinSaid()}`);
}
if (canSkipPin) {
  say('6. The secret with a touch alone, no PIN: TOUCH');
  const alone = await fido2.hmacSecret({ path: device.path, rpId, credentialId, salt, pin: null });
  console.log(`RESULT ${alone.length} bytes, ${fingerprint(alone) === fingerprint(first) ? 'THE SAME as with the PIN' : 'different from the one with the PIN, as it must be'}`);
  say('7. A new credential with a touch alone, as the door does with no PIN: TOUCH');
  const throwaway = await fido2.makeCredential({ path: device.path, rpId: `${randomBytes(16).toString('hex')}.invalid`, pin: null }).then(() => true, (e) => e.code);
  console.log(`RESULT ${throwaway === true ? 'made' : `refused: ${throwaway}`}`);
  touchAloneOk = alone.length === 32 && fingerprint(alone) !== fingerprint(first) && throwaway === true;
  alone.fill(0);
} else {
  say('6–7. Skipped: this key does not allow a touch alone (turn off Enforce verification to try it)');
}
first.fill(0);

const live = made.sawTouch() && firstWatched.sawTouch();
const ok = real === 1 && none === -1 && first.length === 32 && roomAfter === info.residentRemaining && pinChecked && touchAloneOk && live;
say(ok ? 'All good. Nothing was stored on the key.' : 'Something was not as expected: paste this output.');
process.exit(ok ? 0 : 1);
