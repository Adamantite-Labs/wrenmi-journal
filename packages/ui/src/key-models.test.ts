import { describe, expect, it } from 'vitest';

import { keyModel } from './key-models.js';

const bio = 'd8522d9f-575b-4866-88a9-ba99fa02f35b';

describe('the key in hand', () => {
  it('knows a model by its id, written with or without dashes', () => {
    const plain = keyModel({ product: 'Yubico YubiKey FIDO', model: bio.replace(/-/g, '') });
    expect(keyModel({ product: 'Yubico YubiKey FIDO', model: bio.toUpperCase() })).toBe(plain);
    expect(plain).not.toBe(keyModel({ product: 'Yubico YubiKey FIDO', model: '' }));
  });

  it('falls back to the maker, and to words for any key', () => {
    expect(keyModel({ product: 'Nitrokey Nitrokey 3', model: '00000000000000000000000000000000' })).toBe(
      keyModel({ product: '', model: '2cd2f727f6ca44da8f485c2e5da000a2' }),
    );
    expect(keyModel({ product: 'Acme Key', model: '' })).toBe(keyModel(null));
  });

  it('tells a Security Key by Yubico from a YubiKey though both say Yubico', () => {
    expect(keyModel({ product: 'Yubico Security Key by Yubico', model: '149a20218ef6413396b881f8d5b7f1f5' })).not.toBe(
      keyModel({ product: 'Yubico YubiKey OTP+FIDO+CCID', model: '' }),
    );
  });
});
