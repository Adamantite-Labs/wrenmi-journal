#ifndef WJ_REGION_H
#define WJ_REGION_H

#include "ctaes.h"

#define WJ_REGION_KEY_BYTES 64

#define WJ_REGION_SECTOR 4096

#define WJ_REGION_BLOCK 16

/* AES-256-XTS (IEEE 1619) in 4096-byte data units, whole blocks only. */
typedef struct {
  AES256_ctx data;
  AES256_ctx tweak;
  int enabled;
} wj_region_cipher;

void wj_region_init(wj_region_cipher *c, const unsigned char *keys);

void wj_region_wipe(wj_region_cipher *c);

void wj_region_apply(const wj_region_cipher *c, int kind, unsigned char *buf, long long n,
                     long long offset, int decrypt);

/* Known answers: FIPS-197 C.3 and IEEE 1619 vector 10. Returns 1 when both hold. */
int wj_region_selftest(void);

#endif
