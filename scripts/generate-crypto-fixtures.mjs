import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const core = await import('../packages/core/dist/index.js');
const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'packages', 'core', 'fixtures', 'crypto-vectors.json');

const hex = (b) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const fromHex = (s) => new Uint8Array(s.match(/../g)?.map((h) => parseInt(h, 16)) ?? []);
const filled = (n, v) => new Uint8Array(n).fill(v);

const MK = filled(32, 0x11);
const KEK_INPUT = filled(32, 0x22);
const RECORD_KEY = core.deriveFromMasterKey(MK, 'record');
const VAULT_ID = filled(16, 0x33);
const DOC_ID = filled(16, 0x44);
const NONCE = filled(24, 0x55);
const fixedNonce = () => NONCE;

const fixtures = {
  $comment:
    'Cross-implementation vectors. Regenerate with `npm run fixtures`. ' +
    'A change here is a format change: review it as one.',
  formatVersion: core.FORMAT_VERSION,

  hkdf: {
    $comment: 'Key hierarchy. Labels are format, not implementation detail.',
    masterKey: hex(MK),
    derived: Object.fromEntries(
      ['db', 'record', 'blob', 'sync', 'device'].map((p) => [p, hex(core.deriveFromMasterKey(MK, p))]),
    ),
    kekFromOneFactor: hex(core.deriveKek([KEK_INPUT])),
    kekFromTwoFactors: hex(core.deriveKek([KEK_INPUT, filled(32, 0x66)])),
    authWrapKeys: [
      { slot: 0, wrap: 0, key: hex(core.deriveAuthWrapKey(KEK_INPUT, 0, 0)) },
      { slot: 1, wrap: 5, key: hex(core.deriveAuthWrapKey(KEK_INPUT, 1, 5)) },
      { slot: 2, wrap: 7, key: hex(core.deriveAuthWrapKey(KEK_INPUT, 2, 7)) },
    ],
  },

  envelope: {
    $comment: 'Record envelope. Nonce is fixed so the output is reproducible.',
    recordKey: hex(RECORD_KEY),
    vaultId: hex(VAULT_ID),
    docId: hex(DOC_ID),
    nonce: hex(NONCE),
    cases: [
      { name: 'empty', keyEpoch: 0, plaintext: '' },
      { name: 'short ascii', keyEpoch: 0, plaintext: hex(core.ascii('hello world')) },
      { name: 'epoch 7', keyEpoch: 7, plaintext: hex(core.ascii('after rotation')) },
      { name: 'spans the 1 KiB bucket', keyEpoch: 0, plaintext: hex(filled(300, 0xab)) },
    ].map((c) => ({
      ...c,
      envelope: hex(
        core.sealRecord(RECORD_KEY, { vaultId: VAULT_ID, docId: DOC_ID, keyEpoch: c.keyEpoch }, fromHex(c.plaintext), fixedNonce),
      ),
    })),
  },

  authWrap: {
    $comment: 'Auth-wrap entry. 72 bytes: 24 nonce + 48 ciphertext.',
    kek: hex(KEK_INPUT),
    headerKey: hex(filled(32, 0x77)),
    slot: 1,
    wrap: 5,
    nonce: hex(NONCE),
    entry: hex(core.sealAuthWrap(KEK_INPUT, 1, 5, filled(32, 0x77), fixedNonce)),
  },

  recovery: {
    $comment: 'Recovery key encoding. BIP39 as an encoding, not a KDF.',
    cases: [
      { secret: hex(filled(32, 0x00)) },
      { secret: hex(filled(32, 0xff)) },
      { secret: hex(new Uint8Array(32).map((_, i) => (i * 7 + 3) & 0xff)) },
    ].map((c) => ({ ...c, words: core.recoveryKeyToWords(fromHex(c.secret)) })),
  },

  device: {
    $comment: 'Device keypairs.',
    seed: hex(filled(32, 0x88)),
    ...(() => {
      const keys = core.deriveDeviceKeys(filled(32, 0x88));
      return {
        agreementPublicKey: hex(keys.agreement.publicKey),
        signingPublicKey: hex(keys.signing.publicKey),
        signature: hex(core.signWithDevice(keys, core.ascii('wrenmi fixture message'))),
      };
    })(),
  },
};

writeFileSync(out, `${JSON.stringify(fixtures, null, 2)}\n`);
console.log(`wrote ${out}`);
