export interface KeyModel {
  readonly name: string;
  readonly touch: string;
}

const GENERIC: KeyModel = {
  name: 'your security key',
  touch: 'Touch your security key: its button, its gold contact or its sensor, whichever it has.',
};

const YUBIKEY: KeyModel = { name: 'your YubiKey', touch: 'Touch the gold contact on your YubiKey.' };
const YUBIKEY_BIO: KeyModel = { name: 'your YubiKey Bio', touch: 'Touch the fingerprint sensor on your YubiKey Bio.' };
const YUBICO_SECURITY_KEY: KeyModel = { name: 'your Yubico Security Key', touch: 'Touch the gold contact on your Security Key.' };
const TOKEN2: KeyModel = { name: 'your Token2 key', touch: 'Touch the button on your Token2 key.' };
const TITAN: KeyModel = { name: 'your Titan key', touch: 'Tap the gold disc on your Titan key, or press its button if it has one.' };
const NITROKEY: KeyModel = { name: 'your Nitrokey', touch: 'Touch the button on your Nitrokey when its light blinks white.' };
const SOLO: KeyModel = { name: 'your Solo key', touch: 'Touch the button on your Solo key.' };
const FEITIAN: KeyModel = { name: 'your Feitian key', touch: 'Tap the button on your Feitian key when its light blinks.' };
const FEITIAN_BIO: KeyModel = { name: 'your BioPass key', touch: 'Touch the fingerprint sensor on your BioPass key.' };
const FINGERPRINT: KeyModel = { name: 'your security key', touch: 'Touch the fingerprint sensor on your security key.' };

const FAMILIES: readonly (readonly [KeyModel, readonly string[]])[] = [
  [TOKEN2, ['ab32f0c62239afbbc470d2ef4e254db7', 'eabb46cce24180bfae9e96fa6d2975cf']],
  [
    YUBIKEY_BIO,
    [
      '9dd8d5932213438a97f8d6b813d51c27', 'add924330d694026816629b25bce64e9', 'ba0a926640d840489786d710b5474752',
      '9806a2c8c0da478eb4ca620005d34182', 'dc5e949df93943b39877a85c7186b753', 'd8522d9f575b486688a9ba99fa02f35b',
      'dd86a2da86a04cbeb4624bd31f57bc6f', '7409272d1ff94e109fc9ac0019c124fd', 'ad08c78a4e4149b986a2ac15b06899e2',
      '8c39ee867f9a4a959ba3f6b097e5c2ee', '83c47309aabb410884708be838b573cb', '90636e1fef8243bfbdcf5255f139d12f',
      '347449134f574e6ea527e9ec3c4b94e6', '7d1351a6e0974852b8bfc9ac5c9ce4a3', '6ec5cff2a0f94169945bf33b563f7b99',
      '97e6a830c952474095fc7c78dc97ce47', '58276709bb4b4bb3baf160eea99282a7',
    ],
  ],
  [
    YUBICO_SECURITY_KEY,
    [
      'b7d3f68e88a6471e9ecf2df26d041ede', 'a4e9fc6d4cbe4758b8ba37598bb5bbaa', 'e77e3c6405e3428b88240cbeb04b829d',
      '47ab2fb466ac41849ae186be814012d5', 'ed042a3a4b224455bb69a267b652ae7e', '0bb43545fd2c418587ddfeb0b2916ace',
      '9ff4cc6561544fffba099e2af7882ad2', '72c6b72d85124c6683599d3d10d9222f', 'f8a011f38c0a4d15800617111f9edc7d',
      'b92c3f9ac0144056887f140a2501163b', '149a20218ef6413396b881f8d5b7f1f5', '6d44ba9bf6ec2e49b9300c8fe920cb73',
    ],
  ],
  [TITAN, ['42b4fb4a286643b29bf76c6669c2e5d3']],
  [NITROKEY, ['2cd2f727f6ca44da8f485c2e5da000a2']],
  [SOLO, ['8876631bd4a0427f57730ec71c9e0279', '8976631bd4a0427f57730ec71c9e0279']],
  [
    FEITIAN_BIO,
    [
      '77010bd7212a4fc9b236d2ca5e9d4084', 'a02140b70cbd42e1a9b5a39da2545114', 'b6ede29c3772412c8a78539c1f4c62d2',
      '42df17de06ba4177a2bb6701be1380d6', '2bff89f2323a48fcb7c89ff7fe87c07e', '4c0cf95d2f4043b5ba424c83a11c04ba',
    ],
  ],
  [
    FEITIAN,
    [
      '12755c328ad146eb881ce0b38d848b09', '395890999a7549fcafaa801ca211c62a', '78ba3993d7844f448d6ecc0a8ad5230e',
      '833b721aff5f4d00bb2ebdda3ec01e29', 'ee041bce25e54cdb8f86897fd6418464', '260e3021482d442d838c7edfbe153b7e',
      '234cd40335a24cc2801577ea280c77f5', '3e22415d7fdf4ea48a0cdd60c4249b9d',
    ],
  ],
  [
    FINGERPRINT,
    [
      'd94a29d952dd42479c2d8b818b610389', '09619fbfd75e4a62be1dfe4d240864ae', 'e1a9618350164f24b55be3ae23614cc6',
      'e416201bafeb41caa03d2281c28322aa', 'ba76a2716eb64171874db6428dbe3437', 'd41f5a69b8174144a13c9ebd6d9254d6',
      'da1fa2638b2542b6a820c0036f21ba7f', '33d6d7d0279f4ef396b32d3282f4bde6', 'd716019a9f4e4041975017c78f8ae81a',
      '4d41190c7beb4a848018adf265a6352d', '454e534649444ffd6c938e9267193e9b', '9eb85bb696254a72815d0487830ccab2',
      '454e534649444ffd6c938e9267193e9a',
    ],
  ],
];

const BY_MODEL: ReadonlyMap<string, KeyModel> = new Map(FAMILIES.flatMap(([model, ids]) => ids.map((id) => [id, model] as const)));

const BY_MAKER: readonly (readonly [RegExp, KeyModel])[] = [
  [/yubi.*bio|bio.*yubi/i, YUBIKEY_BIO],
  [/yubi/i, YUBIKEY],
  [/token2/i, TOKEN2],
  [/nitrokey/i, NITROKEY],
  [/solo/i, SOLO],
  [/titan|google/i, TITAN],
  [/biopass/i, FEITIAN_BIO],
  [/feitian|epass/i, FEITIAN],
];

export function keyModel(present: { readonly product: string; readonly model: string } | null): KeyModel {
  if (present === null) return GENERIC;
  const known = BY_MODEL.get(present.model.toLowerCase().replace(/-/g, ''));
  if (known !== undefined) return known;
  const maker = BY_MAKER.find(([pattern]) => pattern.test(present.product));
  return maker === undefined ? GENERIC : maker[1];
}
