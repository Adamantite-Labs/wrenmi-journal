import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  CUT_TIMEOUT,
  ENTRIES,
  OLD,
  addonBuilt,
  argon2id,
  closeWorkspace,
  cutEverywhere,
  openWorkspace,
  random,
  record,
  summarise,
  vaultWithEntries,
  withLock,
} from './power-cut.harness.js';
import { NO_MASTER_KEY_RECORDS, rotateMasterKey } from './rotate.js';

vi.mock('./file.js', async (importOriginal) => {
  const { recordingFileModule } = await import('./power-cut.tape.js');
  return recordingFileModule(await importOriginal<typeof import('./file.js')>());
});

beforeAll(openWorkspace);
afterAll(closeWorkspace);

describe.skipIf(!addonBuilt)('no power cut makes a journal unopenable', () => {
  it(
    'a master-key rotation: the password opens it, the rotation settles, every entry is there',
    async () => {
      const path = await vaultWithEntries('rotate.bin', OLD);
      const writes = await record(() =>
        withLock(path, () =>
          rotateMasterKey({
            path,
            password: OLD,
            argon2id,
            randomBytes: random,
            reencrypt: NO_MASTER_KEY_RECORDS,
          }),
        ),
      );
      expect(writes.length).toBeGreaterThan(0);
      const violations = await cutEverywhere(writes, { passwords: [OLD], entries: () => ENTRIES });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );

});
