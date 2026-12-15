#include "wj_region.h"

#include <string.h>

void wj_region_init(wj_region_cipher *c, const unsigned char *keys) {
  memset(c, 0, sizeof *c);
  if (keys == NULL) return;
  AES256_init(&c->data, keys);
  AES256_init(&c->tweak, keys + 32);
  c->enabled = 1;
}

void wj_region_wipe(wj_region_cipher *c) { memset(c, 0, sizeof *c); }

static void gf_double(unsigned char t[16]) {
  unsigned carry = 0;
  for (int i = 0; i < 16; i++) {
    unsigned next = (unsigned)(t[i] >> 7);
    t[i] = (unsigned char)(((unsigned)t[i] << 1) | carry);
    carry = next;
  }
  if (carry) t[0] ^= 0x87;
}

static void sector_tweak(const wj_region_cipher *c, int kind, long long sector,
                         unsigned char t[16]) {
  unsigned char in[16];
  memset(in, 0, sizeof in);
  unsigned long long s = (unsigned long long)sector;
  for (int i = 0; i < 8; i++) in[i] = (unsigned char)((s >> (8 * i)) & 0xFF);
  in[8] = (unsigned char)kind;
  AES256_encrypt(&c->tweak, 1, t, in);
}

void wj_region_apply(const wj_region_cipher *c, int kind, unsigned char *buf, long long n,
                     long long offset, int decrypt) {
  if (!c->enabled || n <= 0) return;

  long long block = offset / WJ_REGION_BLOCK;
  long long blocks = n / WJ_REGION_BLOCK;
  const long long per_sector = WJ_REGION_SECTOR / WJ_REGION_BLOCK;

  long long sector = block / per_sector;
  long long index = block % per_sector;

  unsigned char t[16];
  sector_tweak(c, kind, sector, t);
  for (long long i = 0; i < index; i++) gf_double(t);

  unsigned char tmp[16];
  for (long long b = 0; b < blocks; b++) {
    unsigned char *p = buf + b * WJ_REGION_BLOCK;
    for (int i = 0; i < 16; i++) tmp[i] = (unsigned char)(p[i] ^ t[i]);
    if (decrypt) {
      AES256_decrypt(&c->data, 1, p, tmp);
    } else {
      AES256_encrypt(&c->data, 1, p, tmp);
    }
    for (int i = 0; i < 16; i++) p[i] = (unsigned char)(p[i] ^ t[i]);

    index++;
    if (index == per_sector) {
      index = 0;
      sector++;
      sector_tweak(c, kind, sector, t);
    } else {
      gf_double(t);
    }
  }
  memset(tmp, 0, sizeof tmp);
  memset(t, 0, sizeof t);
}

int wj_region_selftest(void) {
  static const unsigned char plain[16] = {0x00, 0x11, 0x22, 0x33, 0x44, 0x55, 0x66, 0x77,
                                          0x88, 0x99, 0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff};
  static const unsigned char cipher[16] = {0x8e, 0xa2, 0xb7, 0xca, 0x51, 0x67, 0x45, 0xbf,
                                           0xea, 0xfc, 0x49, 0x90, 0x4b, 0x49, 0x60, 0x89};
  static const unsigned char xts_keys[WJ_REGION_KEY_BYTES] = {
      0x27, 0x18, 0x28, 0x18, 0x28, 0x45, 0x90, 0x45, 0x23, 0x53, 0x60, 0x28, 0x74,
      0x71, 0x35, 0x26, 0x62, 0x49, 0x77, 0x57, 0x24, 0x70, 0x93, 0x69, 0x99, 0x59,
      0x57, 0x49, 0x66, 0x96, 0x76, 0x27, 0x31, 0x41, 0x59, 0x26, 0x53, 0x58, 0x97,
      0x93, 0x23, 0x84, 0x62, 0x64, 0x33, 0x83, 0x27, 0x95, 0x02, 0x88, 0x41, 0x97,
      0x16, 0x93, 0x99, 0x37, 0x51, 0x05, 0x82, 0x09, 0x74, 0x94, 0x45, 0x92};
  static const unsigned char xts_cipher[32] = {
      0x1c, 0x3b, 0x3a, 0x10, 0x2f, 0x77, 0x03, 0x86, 0xe4, 0x83, 0x6c,
      0x99, 0xe3, 0x70, 0xcf, 0x9b, 0xea, 0x00, 0x80, 0x3f, 0x5e, 0x48,
      0x23, 0x57, 0xa4, 0xae, 0x12, 0xd4, 0x14, 0xa3, 0xe6, 0x3b};
  const long long unit_ff = 0xff * (long long)WJ_REGION_SECTOR;

  unsigned char key[32];
  unsigned char out[32];
  int ok = 1;

  for (int i = 0; i < 32; i++) key[i] = (unsigned char)i;
  AES256_ctx block;
  AES256_init(&block, key);
  AES256_encrypt(&block, 1, out, plain);
  ok &= memcmp(out, cipher, 16) == 0;
  AES256_decrypt(&block, 1, out, cipher);
  ok &= memcmp(out, plain, 16) == 0;

  wj_region_cipher unit;
  wj_region_init(&unit, xts_keys);
  for (int i = 0; i < 32; i++) out[i] = (unsigned char)i;
  wj_region_apply(&unit, 0, out, (long long)sizeof out, unit_ff, 0);
  ok &= memcmp(out, xts_cipher, sizeof out) == 0;
  wj_region_apply(&unit, 0, out, (long long)sizeof out, unit_ff, 1);
  for (int i = 0; i < 32; i++) ok &= out[i] == (unsigned char)i;

  memset(&block, 0, sizeof block);
  wj_region_wipe(&unit);
  return ok;
}
