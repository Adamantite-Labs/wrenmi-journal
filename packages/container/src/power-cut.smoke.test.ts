import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import {
  ENTRIES,
  NEW,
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
import { changePassword } from './password.js';

vi.mock('./file.js', async (importOriginal) => {
  const { recordingFileModule } = await import('./power-cut.tape.js');
  return recordingFileModule(await importOriginal<typeof import('./file.js')>());
});

beforeAll(openWorkspace);
afterAll(closeWorkspace);

describe.skipIf(!addonBuilt)('a power cut during a password change', () => {
  it('leaves a journal the old or the new password opens, with every entry', async () => {
    const path = await vaultWithEntries('smoke.bin', OLD);
    const writes = await record(() =>
      withLock(path, () =>
        changePassword({ path, oldPassword: OLD, newPassword: NEW, argon2id, randomBytes: random }),
      ),
    );
    expect(writes.length).toBeGreaterThan(0);
    const violations = await cutEverywhere(writes, { passwords: [OLD, NEW], entries: () => ENTRIES }, 0);
    expect(summarise(violations)).toEqual([]);
  });
});
