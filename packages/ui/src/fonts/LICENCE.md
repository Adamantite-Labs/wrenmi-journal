# The bundled typefaces

Wrenmi Journal ships its faces and fetches none at runtime. The Content
Security Policy is `default-src 'none'` with an allowlist per kind, so a
stylesheet pointing at a font CDN is refused — and that is the policy working.
A font fetched when the application starts is a request to a third party from
the machine of somebody using a journal built to be unremarkable; the timing of
those requests is the timing of every launch.

Both are under the **SIL Open Font License 1.1**, which permits bundling and
redistribution inside an application, requires that the licence travels with the
fonts, and forbids selling the fonts on their own. Neither condition is in
tension with anything this project does.

| Family | Designer | Licence | Source |
|---|---|---|---|
| Inter | Rasmus Andersson | OFL 1.1 | `github.com/rsms/inter`, served via `fonts.gstatic.com` |
| Libre Baskerville | Impallari Type (Pablo Impallari, Rodrigo Fuenzalida) | OFL 1.1 | `github.com/impallari/Libre-Baskerville`, served via `fonts.gstatic.com` |
| Bricolage Grotesque | Mathieu Triay (Atelier Triay) | OFL 1.1 | `github.com/ateliertriay/bricolage`, see below |
| Gabarito | Naipe Foundry | OFL 1.1 | `github.com/naipefoundry/gabarito`, see below |
| National Park | Andrea Herstowski, Ben Hoepner, Jeremy Shellhorn | OFL 1.1 | `github.com/benhoepner/National-Park`, see below |
| Petrona | Ringo R. Seeber | OFL 1.1 | `github.com/RingoSeeber/Petrona`, see below |

The `.woff2` files below were taken from Google Fonts' CDN, which serves the
upstream OFL releases split by `unicode-range`. Every subset is kept rather than
latin alone: this is a journal, and somebody writing in Greek or Cyrillic should
not have their own words fall back to whatever the system happens to have.
Nothing is downloaded at runtime, so an unused range costs nothing.

The Inter files are the whole variable face, weights 100–900, despite the `400700` in their names: fetched again
on 2026-11-10 asking Google for `wght@100..900`, every one came back byte for byte the same as the checksums below.
The stylesheet named only 400–700 until then.

Retrieved 2026-09-16. Replacing any of these means replacing the row as well —
a checksum nobody updates is a checksum nobody can use.

| File | Bytes | SHA-256 |
|---|---|---|
| `inter-400700-normal-cyrillic-ext.woff2` | 25,960 | `ca157063339ac4ad418f214f3abfed119b0798ab4d377386ce5c9e5a7a435ebd` |
| `inter-400700-normal-cyrillic.woff2` | 18,748 | `71d5ee93cc1e9f1d520a3a8b66456de18c7879d8df09d57fcd2eaff75fef0075` |
| `inter-400700-normal-greek-ext.woff2` | 11,232 | `6e9e020a25f9b56d418f2c085b1d3c09725a4da23fe693a5b463064606732190` |
| `inter-400700-normal-greek.woff2` | 18,996 | `1be3448e292fbf05ffe176fe1e43f135013d50b1e7d324ad1a558f623d3bb6f6` |
| `inter-400700-normal-latin-ext.woff2` | 85,068 | `34b9c504cab7a73e37b746343a449132e56cf7b5481af2cb81dc74dcff25c956` |
| `inter-400700-normal-latin.woff2` | 48,256 | `3100e775e8616cd2611beecfa23a4263d7037586789b43f035236a2e6fbd4c62` |
| `inter-400700-normal-vietnamese.woff2` | 10,252 | `5c66f9e07e90c6d4ac4922cc68d60de26c17b1858e677fb5e603fce3952b3ff2` |
| `libre-baskerville-400-italic-latin-ext.woff2` | 23,036 | `3874c62309273fb7aea1b2cd50345557940b621b93af608538a3e6a7c6dcc31b` |
| `libre-baskerville-400-italic-latin.woff2` | 21,564 | `efb7e5f4376a557314f5bb9f5197ef837d86c0ab38e1a50a0ff5c60c3400c629` |
| `libre-baskerville-400-normal-latin-ext.woff2` | 35,468 | `8f7537ce3a6c1c0d0e93a9530432df13953312d378713a059e9a6cf0d0cde8b9` |
| `libre-baskerville-400-normal-latin.woff2` | 33,872 | `22219fb90e3b9bd28debd1825fe8d9a0154a0e31f8b3fa601ac1a0a5aa5e6d1b` |
| `stix-two-math-400-normal.woff2` | 551,908 | `094191335def3f0452c81ec0713cfc2f29bb6af8cecbf79b60881fbf2db97562` |
| `bricolage-grotesque-variable.woff2` | 204,636 | `b51a8ebd169637e47cb7db430431ab3e122d2f09b03ee2a03ea06f4cb46f1a8e` |
| `gabarito-variable.woff2` | 58,644 | `a7c0fdc6eee7b874e473e54db4a6da3061afcd0448ae53f1584812cc9df76a51` |
| `national-park-variable.woff2` | 71,184 | `a9637c95c02501a429dd1ce2607d026edd8cea8127ec1bccbb73c95becda455f` |
| `petrona-variable.woff2` | 86,380 | `a9b3c2a0f1141292a1bde962535725998e02947d37861279189c9b24427791fe` |
| `petrona-italic-variable.woff2` | 94,904 | `ea174e3c4cbd9769a8d8e326baf04f47101d5642da4a23e4c14a87ecdfaa1deb` |

**STIX Two Math** draws formulas: The STIX Fonts Project Authors, **SIL Open Font License 1.1**,
from `github.com/stipub/stixfonts`, tag `v2.13b171`, `fonts/static_otf_woff2/STIXTwoMath-Regular.woff2`,
retrieved 2026-10-29 and renamed only. Kept whole rather than subset: a maths font's OpenType `MATH` table —
what draws a stretched bracket, a fraction bar and a root — is lost by the subsetting the faces above went
through, which is why Fontsource's copy (latin only) was not used. Reserved Font Names *STIX* and *TM Math*;
unmodified, so neither applies.

**Bricolage Grotesque** (a typography of Dusk) — Copyright 2022 The Bricolage Grotesque Project Authors,
**SIL Open Font License 1.1**, from `github.com/ateliertriay/bricolage` at commit
`84745e5b96261ae5f8c6c856e262fe78d1d6efdd`, `fonts/webfonts/BricolageGrotesque[opsz,wdth,wght].woff2`, retrieved
2026-11-09 and renamed only. The variable file whole: weights 200–800, widths 75–100 %, and optical sizes. Latin and
Vietnamese; Greek and Cyrillic fall back to Inter. No Reserved Font Name.

**Gabarito, National Park and Petrona** (typographies of Dusk), each **SIL Open Font License 1.1** with no
Reserved Font Name, retrieved 2026-11-09:

- **Gabarito** — Copyright 2023 The Gabarito Project Authors; `naipefoundry/gabarito` at
  `1f3fb39d6449eefa880543f109f33ede0cd4064f`, `fonts/webfonts/Gabarito[wght].woff2`, renamed only. Weights 400–900;
  Latin, with Greek and Cyrillic from Inter.
- **National Park** — Copyright 2024 The National Park Project Authors; `benhoepner/National-Park` at
  `ef0531a85a833b90713743639e3c5ffb8e345833` (the commit Google Fonts builds from),
  `fonts/variable/NationalPark[wght].ttf` (SHA-256
  `17699dc82c52b177b95dec6805c8091ab79a965c866fa0f07ffa8672ddde0b5c`), recompressed to WOFF2 with fontTools
  4.55.3 and otherwise unmodified. Weights 200–800. Taken from upstream.
- **Petrona** — Copyright 2019 The Petrona Project Authors; `RingoSeeber/Petrona` at
  `157bf832fb316a9c2f5d4a4dd1dd7028c3548654`, `Fonts/ttf-variable/Petrona[wght].ttf` (SHA-256
  `0ede77fbf726541cf93ece7b721a7b069f004cb413ab205f74963560015ab075`) and `Petrona-Italic[wght].ttf` (SHA-256
  `f4ad599093d29a668e2f945e027b47baee8476647d92bc8c23a89b0f86c08078`), recompressed to WOFF2 as above. Weights
  100–900, upright and italic.

The full licence text ships with each upstream release and is reproduced at
<https://openfontlicense.org>. Neither face has been modified.
