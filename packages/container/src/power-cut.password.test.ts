import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  CUT_TIMEOUT,
  ENTRIES,
  NEW,
  OLD,
  SLOT,
  addonBuilt,
  argon2id,
  closeWorkspace,
  cutEverywhere,
  freshContainer,
  openWorkspace,
  random,
  record,
  summarise,
  vaultWithEntries,
  withLock,
} from './power-cut.harness.js';
import { changePassword } from './password.js';
import { createVault } from './vault.js';

vi.mock('./file.js', async (importOriginal) => {
  const { recordingFileModule } = await import('./power-cut.tape.js');
  return recordingFileModule(await importOriginal<typeof import('./file.js')>());
});

beforeAll(openWorkspace);
afterAll(closeWorkspace);

describe.skipIf(!addonBuilt)('no power cut makes a journal unopenable', () => {
  it(
    'a password change: the old or the new password opens it, with every entry',
    async () => {
      const path = await vaultWithEntries('password.bin', OLD);
      const writes = await record(() =>
        withLock(path, () =>
          changePassword({
            path,
            oldPassword: OLD,
            newPassword: NEW,
            argon2id,
            randomBytes: random,
          }),
        ),
      );
      expect(writes.length).toBeGreaterThan(0);
      const violations = await cutEverywhere(writes, {
        passwords: [OLD, NEW],
        entries: () => ENTRIES,
      });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );

  it(
    'creating a journal: either it was never made, or it opens',
    async () => {
      const path = freshContainer('create.bin');
      const writes = await record(() =>
        withLock(path, () =>
          createVault({ path, slot: SLOT, password: NEW, argon2id, randomBytes: random }),
        ),
      );
      const violations = await cutEverywhere(writes, {
        passwords: [NEW],
        entries: () => 0,
        nothingIsAcceptable: true,
      });
      expect(summarise(violations)).toEqual([]);
    },
    CUT_TIMEOUT,
  );
});
