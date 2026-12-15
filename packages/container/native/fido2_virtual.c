#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <node_api.h>

#include <cbor.h>
#include <fido.h>
#include <openssl/ec.h>
#include <openssl/ecdh.h>
#include <openssl/evp.h>
#include <openssl/hkdf.h>
#include <openssl/hmac.h>
#include <openssl/obj_mac.h>
#include <openssl/rand.h>
#include <openssl/sha.h>

#include "fido2_virtual.h"

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
static SRWLOCK g_lock = SRWLOCK_INIT;
static void vk_lock(void) { AcquireSRWLockExclusive(&g_lock); }
static void vk_unlock(void) { ReleaseSRWLockExclusive(&g_lock); }
static void vk_sleep_ms(int ms) { Sleep((DWORD)ms); }
#else
#include <pthread.h>
#include <unistd.h>
static pthread_mutex_t g_lock = PTHREAD_MUTEX_INITIALIZER;
static void vk_lock(void) { pthread_mutex_lock(&g_lock); }
static void vk_unlock(void) { pthread_mutex_unlock(&g_lock); }
static void vk_sleep_ms(int ms) { usleep((useconds_t)ms * 1000); }
#endif

extern volatile int wj_waiting_touch;
extern volatile int wj_pin_state;

static void vk_wait_for_touch_ms(int ms) {
  if (ms <= 0) return;
  wj_waiting_touch = 1;
  vk_sleep_ms(ms);
  wj_waiting_touch = 0;
}

#define VK_MAX 32
#define VK_ID_RANDOM 48
#define VK_ID_LEN 64
#define VK_PREFIX "virtual:"

#define ST_OK 0x00
#define ST_INVALID_CBOR 0x12
#define ST_MISSING_PARAMETER 0x14
#define ST_OPERATION_DENIED 0x27
#define ST_UNSUPPORTED_OPTION 0x2B
#define ST_NO_CREDENTIALS 0x2E
#define ST_PIN_INVALID 0x31
#define ST_PIN_BLOCKED 0x32
#define ST_PIN_AUTH_INVALID 0x33
#define ST_PIN_NOT_SET 0x35
#define ST_PUAT_REQUIRED 0x36
#define ST_INVALID_COMMAND 0x01

typedef struct {
  int used;
  char name[64];
  uint8_t master[32];
  uint8_t aaguid[16];
  char pin[64];
  int pin_set;
  int retries;
  int always_uv;
  int make_cred_uv_not_rqd;
  int deny_touch;
  int touch_ms;
  uint32_t counter;
  int resident;
  int touches;
  int made;
  int last_uv;
  EC_KEY *ka;
  uint8_t token[32];
  int token_valid;
} vk_state;

typedef struct {
  vk_state *k;
  uint8_t resp[4096];
  size_t resp_len;
  int has_resp;
} vk_handle;

static vk_state g_keys[VK_MAX];

static vk_state *vk_find(const char *name, int create) {
  for (int i = 0; i < VK_MAX; i++)
    if (g_keys[i].used && strcmp(g_keys[i].name, name) == 0) return &g_keys[i];
  if (!create) return NULL;
  for (int i = 0; i < VK_MAX; i++)
    if (!g_keys[i].used) return &g_keys[i];
  return NULL;
}

static void hmac256(const uint8_t *key, size_t klen, const uint8_t *a, size_t alen,
                    const uint8_t *b, size_t blen, const uint8_t *c, size_t clen, uint8_t out[32]) {
  HMAC_CTX *ctx = HMAC_CTX_new();
  unsigned int n = 32;
  HMAC_Init_ex(ctx, key, (int)klen, EVP_sha256(), NULL);
  if (alen) HMAC_Update(ctx, a, alen);
  if (blen) HMAC_Update(ctx, b, blen);
  if (clen) HMAC_Update(ctx, c, clen);
  HMAC_Final(ctx, out, &n);
  HMAC_CTX_free(ctx);
}

static int aes_cbc(const uint8_t key[32], const uint8_t iv[16], const uint8_t *in, size_t n,
                   uint8_t *out, int enc) {
  EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
  int len = 0, fin = 0, ok;
  ok = ctx != NULL && EVP_CipherInit_ex(ctx, EVP_aes_256_cbc(), NULL, key, iv, enc) == 1 &&
       EVP_CIPHER_CTX_set_padding(ctx, 0) == 1 &&
       EVP_CipherUpdate(ctx, out, &len, in, (int)n) == 1 &&
       EVP_CipherFinal_ex(ctx, out + len, &fin) == 1 && (size_t)(len + fin) == n;
  EVP_CIPHER_CTX_free(ctx);
  return ok;
}

static int shared_secret(vk_state *k, const uint8_t x[32], const uint8_t y[32], uint8_t out[64]) {
  const EC_GROUP *g = EC_KEY_get0_group(k->ka);
  EC_POINT *p = EC_POINT_new(g);
  BIGNUM *bx = BN_bin2bn(x, 32, NULL), *by = BN_bin2bn(y, 32, NULL);
  uint8_t z[32], salt[32];
  int ok = p != NULL && bx != NULL && by != NULL &&
           EC_POINT_set_affine_coordinates(g, p, bx, by, NULL) == 1 &&
           ECDH_compute_key(z, 32, p, k->ka, NULL) == 32;
  memset(salt, 0, sizeof(salt));
  if (ok) {
    ok = HKDF(out, 32, EVP_sha256(), z, 32, salt, 32, (const uint8_t *)"CTAP2 HMAC key", 14) == 1 &&
         HKDF(out + 32, 32, EVP_sha256(), z, 32, salt, 32, (const uint8_t *)"CTAP2 AES key", 13) == 1;
  }
  EC_POINT_free(p);
  BN_free(bx);
  BN_free(by);
  return ok;
}

static int p2_decrypt(const uint8_t shared[64], const uint8_t *in, size_t n, uint8_t *out,
                      size_t *out_n) {
  if (n < 32 || (n - 16) % 16 != 0) return 0;
  *out_n = n - 16;
  return aes_cbc(shared + 32, in, in + 16, n - 16, out, 0);
}

static int p2_encrypt(const uint8_t shared[64], const uint8_t *in, size_t n, uint8_t *out) {
  if (RAND_bytes(out, 16) != 1) return 0;
  return aes_cbc(shared + 32, out, in, n, out + 16, 1);
}

static int ensure_ka(vk_state *k) {
  if (k->ka != NULL) return 1;
  k->ka = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
  return k->ka != NULL && EC_KEY_generate_key(k->ka) == 1;
}

static int point_xy(const EC_KEY *key, uint8_t x[32], uint8_t y[32]) {
  BIGNUM *bx = BN_new(), *by = BN_new();
  int ok = bx != NULL && by != NULL &&
           EC_POINT_get_affine_coordinates(EC_KEY_get0_group(key), EC_KEY_get0_public_key(key),
                                           bx, by, NULL) == 1 &&
           BN_bn2binpad(bx, x, 32) == 32 && BN_bn2binpad(by, y, 32) == 32;
  BN_free(bx);
  BN_free(by);
  return ok;
}

static int item_int(const cbor_item_t *it, int64_t *out) {
  if (cbor_isa_uint(it)) {
    *out = (int64_t)cbor_get_int(it);
    return 1;
  }
  if (cbor_isa_negint(it)) {
    *out = -1 - (int64_t)cbor_get_int(it);
    return 1;
  }
  return 0;
}

static cbor_item_t *map_int(const cbor_item_t *map, int64_t key) {
  if (map == NULL || !cbor_isa_map(map)) return NULL;
  struct cbor_pair *p = cbor_map_handle(map);
  for (size_t i = 0; i < cbor_map_size(map); i++) {
    int64_t k;
    if (item_int(p[i].key, &k) && k == key) return p[i].value;
  }
  return NULL;
}

static cbor_item_t *map_str(const cbor_item_t *map, const char *key) {
  if (map == NULL || !cbor_isa_map(map)) return NULL;
  struct cbor_pair *p = cbor_map_handle(map);
  size_t kl = strlen(key);
  for (size_t i = 0; i < cbor_map_size(map); i++) {
    if (cbor_isa_string(p[i].key) && cbor_string_length(p[i].key) == kl &&
        memcmp(cbor_string_handle(p[i].key), key, kl) == 0)
      return p[i].value;
  }
  return NULL;
}

static int bytes_of(const cbor_item_t *it, const uint8_t **p, size_t *n) {
  if (it == NULL || !cbor_isa_bytestring(it) || !cbor_bytestring_is_definite(it)) return 0;
  *p = cbor_bytestring_handle(it);
  *n = cbor_bytestring_length(it);
  return 1;
}

static int bool_of(const cbor_item_t *it, int dflt) {
  if (it == NULL || !cbor_is_bool(it)) return dflt;
  return cbor_get_bool(it) ? 1 : 0;
}

static void map_put(cbor_item_t *map, cbor_item_t *k, cbor_item_t *v) {
  if (!cbor_map_add(map, (struct cbor_pair){.key = cbor_move(k), .value = cbor_move(v)})) return;
}

static void push(cbor_item_t *arr, cbor_item_t *v) {
  if (!cbor_array_push(arr, cbor_move(v))) return;
}

static cbor_item_t *cose_key(const uint8_t x[32], const uint8_t y[32], int alg) {
  cbor_item_t *m = cbor_new_definite_map(5);
  map_put(m, cbor_build_uint8(1), cbor_build_uint8(2));
  map_put(m, cbor_build_uint8(3), cbor_build_negint8((uint8_t)(-1 - alg)));
  map_put(m, cbor_build_negint8(0), cbor_build_uint8(1));
  map_put(m, cbor_build_negint8(1), cbor_build_bytestring(x, 32));
  map_put(m, cbor_build_negint8(2), cbor_build_bytestring(y, 32));
  return m;
}

static int cose_xy(const cbor_item_t *key, const uint8_t **x, const uint8_t **y) {
  size_t xn, yn;
  return bytes_of(map_int(key, -2), x, &xn) && xn == 32 && bytes_of(map_int(key, -3), y, &yn) &&
         yn == 32;
}

static void reply(vk_handle *h, uint8_t status, cbor_item_t *body) {
  h->resp[0] = status;
  h->resp_len = 1;
  if (body != NULL) {
    unsigned char *buf = NULL;
    size_t cap = 0, n = cbor_serialize_alloc(body, &buf, &cap);
    if (n > 0 && n < sizeof(h->resp) - 1) {
      memcpy(h->resp + 1, buf, n);
      h->resp_len = 1 + n;
    }
    free(buf);
    cbor_decref(&body);
  }
  h->has_resp = 1;
  if (getenv("WJ_VK_TRACE") != NULL) {
    fprintf(stderr, "vk reply:");
    for (size_t i = 0; i < h->resp_len; i++) fprintf(stderr, "%02x", h->resp[i]);
    fprintf(stderr, "\n");
  }
}

static void cred_tag(vk_state *k, const uint8_t *r, const uint8_t rp_hash[32], uint8_t tag[16]) {
  uint8_t full[32];
  hmac256(k->master, 32, (const uint8_t *)"id", 2, r, VK_ID_RANDOM, rp_hash, 32, full);
  memcpy(tag, full, 16);
}

static int cred_valid(vk_state *k, const uint8_t *id, size_t n, const uint8_t rp_hash[32]) {
  uint8_t tag[16];
  if (n != VK_ID_LEN) return 0;
  cred_tag(k, id, rp_hash, tag);
  return memcmp(tag, id + VK_ID_RANDOM, 16) == 0;
}

static void cred_random(vk_state *k, const uint8_t *id, const uint8_t rp_hash[32], int uv,
                        uint8_t out[32]) {
  const char *label = uv ? "uv" : "nouv";
  hmac256(k->master, 32, (const uint8_t *)label, strlen(label), id, VK_ID_RANDOM, rp_hash, 32,
          out);
}

static int verify_uv(vk_state *k, const cbor_item_t *req, int auth_key, int proto_key,
                     const uint8_t *cdh, uint8_t *status) {
  const uint8_t *auth;
  size_t n;
  int64_t proto = 0;
  uint8_t mac[32];
  cbor_item_t *a = map_int(req, auth_key);
  if (a == NULL) return 0;
  if (!bytes_of(a, &auth, &n) || !item_int(map_int(req, proto_key), &proto) || proto != 2) {
    *status = ST_PIN_AUTH_INVALID;
    return -1;
  }
  if (!k->token_valid) {
    *status = ST_PIN_AUTH_INVALID;
    return -1;
  }
  hmac256(k->token, 32, cdh, 32, NULL, 0, NULL, 0, mac);
  if (n != 32 || memcmp(mac, auth, 32) != 0) {
    *status = ST_PIN_AUTH_INVALID;
    return -1;
  }
  return 1;
}

static size_t auth_data(vk_state *k, const uint8_t rp_hash[32], uint8_t flags, uint8_t *out) {
  memcpy(out, rp_hash, 32);
  out[32] = flags;
  k->counter++;
  out[33] = (uint8_t)(k->counter >> 24);
  out[34] = (uint8_t)(k->counter >> 16);
  out[35] = (uint8_t)(k->counter >> 8);
  out[36] = (uint8_t)k->counter;
  return 37;
}

static size_t append_cbor(uint8_t *out, size_t at, size_t cap, cbor_item_t *item) {
  unsigned char *buf = NULL;
  size_t bcap = 0, n = cbor_serialize_alloc(item, &buf, &bcap);
  if (n > 0 && at + n <= cap) {
    memcpy(out + at, buf, n);
    at += n;
  }
  free(buf);
  cbor_decref(&item);
  return at;
}

static void do_get_info(vk_state *k, vk_handle *h) {
  cbor_item_t *m = cbor_new_definite_map(8);
  cbor_item_t *versions = cbor_new_definite_array(2), *ext = cbor_new_definite_array(1);
  cbor_item_t *opts = cbor_new_definite_map(5), *protos = cbor_new_definite_array(1);
  push(versions, cbor_build_string("FIDO_2_0"));
  push(versions, cbor_build_string("FIDO_2_1"));
  push(ext, cbor_build_string("hmac-secret"));
  map_put(opts, cbor_build_string("rk"), cbor_build_bool(true));
  map_put(opts, cbor_build_string("up"), cbor_build_bool(true));
  map_put(opts, cbor_build_string("alwaysUv"), cbor_build_bool(k->always_uv != 0));
  map_put(opts, cbor_build_string("clientPin"), cbor_build_bool(k->pin_set != 0));
  map_put(opts, cbor_build_string("makeCredUvNotRqd"), cbor_build_bool(k->make_cred_uv_not_rqd != 0));
  push(protos, cbor_build_uint8(2));
  map_put(m, cbor_build_uint8(1), versions);
  map_put(m, cbor_build_uint8(2), ext);
  map_put(m, cbor_build_uint8(3), cbor_build_bytestring(k->aaguid, 16));
  map_put(m, cbor_build_uint8(4), opts);
  map_put(m, cbor_build_uint8(5), cbor_build_uint16(1200));
  map_put(m, cbor_build_uint8(6), protos);
  map_put(m, cbor_build_uint8(7), cbor_build_uint8(8));
  map_put(m, cbor_build_uint8(8), cbor_build_uint8(VK_ID_LEN));
  reply(h, ST_OK, m);
}

static void do_client_pin(vk_state *k, vk_handle *h, const cbor_item_t *req) {
  int64_t sub = 0, proto = 0;
  if (!item_int(map_int(req, 2), &sub) || !item_int(map_int(req, 1), &proto)) {
    reply(h, ST_MISSING_PARAMETER, NULL);
    return;
  }
  if (proto != 2) {
    reply(h, ST_INVALID_CBOR, NULL);
    return;
  }
  if (sub == 1) {
    cbor_item_t *m = cbor_new_definite_map(1);
    map_put(m, cbor_build_uint8(3), cbor_build_uint8((uint8_t)k->retries));
    reply(h, ST_OK, m);
    return;
  }
  if (!ensure_ka(k)) {
    reply(h, ST_INVALID_COMMAND, NULL);
    return;
  }
  if (sub == 2) {
    uint8_t x[32], y[32];
    cbor_item_t *m = cbor_new_definite_map(1);
    point_xy(k->ka, x, y);
    map_put(m, cbor_build_uint8(1), cose_key(x, y, -25));
    reply(h, ST_OK, m);
    return;
  }
  if (sub == 5) {
    const uint8_t *x, *y, *enc;
    size_t n, plain_n = 0;
    uint8_t shared[64], plain[64], expect[32], out[48];
    if (!k->pin_set) {
      reply(h, ST_PIN_NOT_SET, NULL);
      return;
    }
    if (k->retries <= 0) {
      reply(h, ST_PIN_BLOCKED, NULL);
      return;
    }
    if (!cose_xy(map_int(req, 3), &x, &y) || !bytes_of(map_int(req, 6), &enc, &n) ||
        !shared_secret(k, x, y, shared) || n > 16 + sizeof(plain) ||
        !p2_decrypt(shared, enc, n, plain, &plain_n) || plain_n != 16) {
      reply(h, ST_PIN_AUTH_INVALID, NULL);
      return;
    }
    SHA256((const uint8_t *)k->pin, strlen(k->pin), expect);
    if (memcmp(expect, plain, 16) != 0) {
      k->retries--;
      k->token_valid = 0;
      wj_pin_state = -1;
      reply(h, k->retries <= 0 ? ST_PIN_BLOCKED : ST_PIN_INVALID, NULL);
      return;
    }
    k->retries = 8;
    wj_pin_state = 1;
    RAND_bytes(k->token, 32);
    k->token_valid = 1;
    p2_encrypt(shared, k->token, 32, out);
    cbor_item_t *m = cbor_new_definite_map(1);
    map_put(m, cbor_build_uint8(2), cbor_build_bytestring(out, 48));
    reply(h, ST_OK, m);
    return;
  }
  reply(h, ST_INVALID_COMMAND, NULL);
}

static void do_make_cred(vk_state *k, vk_handle *h, const cbor_item_t *req) {
  const uint8_t *cdh;
  size_t n;
  cbor_item_t *rp = map_int(req, 2), *rp_id = map_str(rp, "id"), *opts = map_int(req, 7);
  uint8_t rp_hash[32], status = ST_OK, id[VK_ID_LEN], ad[512], x[32], y[32];
  int uv, rk = bool_of(map_str(opts, "rk"), 0);
  size_t at;
  if (!bytes_of(map_int(req, 1), &cdh, &n) || n != 32 || rp_id == NULL || !cbor_isa_string(rp_id)) {
    reply(h, ST_MISSING_PARAMETER, NULL);
    return;
  }
  SHA256(cbor_string_handle(rp_id), cbor_string_length(rp_id), rp_hash);
  if ((uv = verify_uv(k, req, 8, 9, cdh, &status)) < 0) {
    reply(h, status, NULL);
    return;
  }
  if (!uv && k->pin_set && (k->always_uv || !k->make_cred_uv_not_rqd || rk)) {
    reply(h, ST_PUAT_REQUIRED, NULL);
    return;
  }
  if (k->deny_touch) {
    reply(h, ST_OPERATION_DENIED, NULL);
    return;
  }
  vk_wait_for_touch_ms(k->touch_ms);
  k->touches++;
  k->made++;
  k->last_uv = uv;
  if (rk) k->resident++;

  RAND_bytes(id, VK_ID_RANDOM);
  cred_tag(k, id, rp_hash, id + VK_ID_RANDOM);
  {
    EC_KEY *ck = EC_KEY_new_by_curve_name(NID_X9_62_prime256v1);
    EC_KEY_generate_key(ck);
    point_xy(ck, x, y);
    EC_KEY_free(ck);
  }
  at = auth_data(k, rp_hash, (uint8_t)(0x01 | (uv ? 0x04 : 0) | 0x40 | 0x80), ad);
  memcpy(ad + at, k->aaguid, 16);
  at += 16;
  ad[at++] = 0;
  ad[at++] = VK_ID_LEN;
  memcpy(ad + at, id, VK_ID_LEN);
  at += VK_ID_LEN;
  at = append_cbor(ad, at, sizeof(ad), cose_key(x, y, -7));
  {
    cbor_item_t *ext = cbor_new_definite_map(1);
    map_put(ext, cbor_build_string("hmac-secret"), cbor_build_bool(true));
    at = append_cbor(ad, at, sizeof(ad), ext);
  }
  cbor_item_t *m = cbor_new_definite_map(3);
  map_put(m, cbor_build_uint8(1), cbor_build_string("none"));
  map_put(m, cbor_build_uint8(2), cbor_build_bytestring(ad, at));
  map_put(m, cbor_build_uint8(3), cbor_new_definite_map(0));
  reply(h, ST_OK, m);
}

static void do_get_assert(vk_state *k, vk_handle *h, const cbor_item_t *req) {
  const uint8_t *cdh, *found = NULL;
  size_t n;
  cbor_item_t *rp_id = map_int(req, 1), *allow = map_int(req, 3), *opts = map_int(req, 5);
  cbor_item_t *hs = map_str(map_int(req, 4), "hmac-secret");
  uint8_t rp_hash[32], status = ST_OK, ad[256], sig[64];
  int uv, up = bool_of(map_str(opts, "up"), 1);
  size_t at;
  if (!bytes_of(map_int(req, 2), &cdh, &n) || n != 32 || rp_id == NULL ||
      !cbor_isa_string(rp_id) || allow == NULL || !cbor_isa_array(allow)) {
    reply(h, ST_MISSING_PARAMETER, NULL);
    return;
  }
  SHA256(cbor_string_handle(rp_id), cbor_string_length(rp_id), rp_hash);
  {
    cbor_item_t **items = cbor_array_handle(allow);
    for (size_t i = 0; i < cbor_array_size(allow) && found == NULL; i++) {
      const uint8_t *id;
      size_t idn;
      if (bytes_of(map_str(items[i], "id"), &id, &idn) && cred_valid(k, id, idn, rp_hash))
        found = id;
    }
  }
  if (found == NULL) {
    reply(h, ST_NO_CREDENTIALS, NULL);
    return;
  }
  if ((uv = verify_uv(k, req, 6, 7, cdh, &status)) < 0) {
    reply(h, status, NULL);
    return;
  }
  if (!uv && k->always_uv && (up || hs != NULL)) {
    reply(h, ST_PUAT_REQUIRED, NULL);
    return;
  }
  if (hs != NULL && !up) {
    reply(h, ST_UNSUPPORTED_OPTION, NULL);
    return;
  }
  if (up) {
    if (k->deny_touch) {
      reply(h, ST_OPERATION_DENIED, NULL);
      return;
    }
    vk_wait_for_touch_ms(k->touch_ms);
    k->touches++;
  }
  k->last_uv = uv;
  at = auth_data(k, rp_hash, (uint8_t)((up ? 0x01 : 0) | (uv ? 0x04 : 0) | (hs ? 0x80 : 0)), ad);
  if (hs != NULL) {
    const uint8_t *x, *y, *salt_enc, *salt_auth;
    size_t sn, an, plain_n = 0;
    uint8_t shared[64], mac[32], salt[64], cr[32], outp[64], enc[80];
    if (!ensure_ka(k) || !cose_xy(map_int(hs, 1), &x, &y) || !bytes_of(map_int(hs, 2), &salt_enc, &sn) ||
        !bytes_of(map_int(hs, 3), &salt_auth, &an) || !shared_secret(k, x, y, shared)) {
      reply(h, ST_MISSING_PARAMETER, NULL);
      return;
    }
    hmac256(shared, 32, salt_enc, sn, NULL, 0, NULL, 0, mac);
    if (an != 32 || memcmp(mac, salt_auth, 32) != 0 || sn > 16 + sizeof(salt) ||
        !p2_decrypt(shared, salt_enc, sn, salt, &plain_n) || (plain_n != 32 && plain_n != 64)) {
      reply(h, ST_PIN_AUTH_INVALID, NULL);
      return;
    }
    cred_random(k, found, rp_hash, uv, cr);
    hmac256(cr, 32, salt, 32, NULL, 0, NULL, 0, outp);
    if (plain_n == 64) hmac256(cr, 32, salt + 32, 32, NULL, 0, NULL, 0, outp + 32);
    p2_encrypt(shared, outp, plain_n, enc);
    cbor_item_t *ext = cbor_new_definite_map(1);
    map_put(ext, cbor_build_string("hmac-secret"), cbor_build_bytestring(enc, 16 + plain_n));
    at = append_cbor(ad, at, sizeof(ad), ext);
    memset(outp, 0, sizeof(outp));
    memset(cr, 0, sizeof(cr));
  }
  RAND_bytes(sig, sizeof(sig));
  cbor_item_t *cred = cbor_new_definite_map(2);
  map_put(cred, cbor_build_string("id"), cbor_build_bytestring(found, VK_ID_LEN));
  map_put(cred, cbor_build_string("type"), cbor_build_string("public-key"));
  cbor_item_t *m = cbor_new_definite_map(3);
  map_put(m, cbor_build_uint8(1), cred);
  map_put(m, cbor_build_uint8(2), cbor_build_bytestring(ad, at));
  map_put(m, cbor_build_uint8(3), cbor_build_bytestring(sig, sizeof(sig)));
  reply(h, ST_OK, m);
}

static void handle_cbor(vk_handle *h, const unsigned char *buf, size_t len) {
  struct cbor_load_result res;
  cbor_item_t *req = NULL;
  if (len < 1) {
    reply(h, ST_INVALID_COMMAND, NULL);
    return;
  }
  if (len > 1) {
    req = cbor_load(buf + 1, len - 1, &res);
    if (req == NULL) {
      reply(h, ST_INVALID_CBOR, NULL);
      return;
    }
  }
  switch (buf[0]) {
    case 0x04: do_get_info(h->k, h); break;
    case 0x06: do_client_pin(h->k, h, req); break;
    case 0x01: do_make_cred(h->k, h, req); break;
    case 0x02: do_get_assert(h->k, h, req); break;
    default: reply(h, ST_INVALID_COMMAND, NULL); break;
  }
  if (req != NULL) cbor_decref(&req);
}

static void *vk_open(const char *path) {
  vk_state *k;
  vk_handle *h;
  vk_lock();
  k = vk_find(path + strlen(VK_PREFIX), 0);
  vk_unlock();
  if (k == NULL || (h = calloc(1, sizeof(*h))) == NULL) return NULL;
  h->k = k;
  return h;
}

static void vk_close(void *handle) { free(handle); }
static int vk_read(void *h, unsigned char *b, size_t n, int ms) {
  (void)h, (void)b, (void)n, (void)ms;
  return -1;
}
static int vk_write(void *h, const unsigned char *b, size_t n) {
  (void)h, (void)b, (void)n;
  return -1;
}

static int vk_tx(fido_dev_t *d, uint8_t cmd, const unsigned char *buf, size_t len) {
  vk_handle *h = fido_dev_io_handle(d);
  if (h == NULL) return -1;
  vk_lock();
  h->has_resp = 0;
  if (cmd == 0x06 && len == 8) {
    memcpy(h->resp, buf, 8);
    h->resp[8] = 0x01, h->resp[9] = 0x02, h->resp[10] = 0x03, h->resp[11] = 0x04;
    h->resp[12] = 2, h->resp[13] = 1, h->resp[14] = 0, h->resp[15] = 0;
    h->resp[16] = 0x04 | 0x08;
    h->resp_len = 17;
    h->has_resp = 1;
  } else if (cmd == 0x10) {
    handle_cbor(h, buf, len);
  }
  vk_unlock();
  return (int)len;
}

static int vk_rx(fido_dev_t *d, uint8_t cmd, unsigned char *buf, size_t len, int ms) {
  vk_handle *h = fido_dev_io_handle(d);
  (void)cmd, (void)ms;
  if (h == NULL || !h->has_resp || h->resp_len > len) return -1;
  memcpy(buf, h->resp, h->resp_len);
  h->has_resp = 0;
  return (int)h->resp_len;
}

int wj_vk_attach(fido_dev_t *dev, const char *path) {
  static const fido_dev_io_t io = {vk_open, vk_close, vk_read, vk_write};
  static const fido_dev_transport_t tr = {vk_rx, vk_tx};
  if (strncmp(path, VK_PREFIX, strlen(VK_PREFIX)) != 0) return 0;
  fido_dev_set_io_functions(dev, &io);
  fido_dev_set_transport_functions(dev, &tr);
  return 1;
}

static int opt_bool(napi_env env, napi_value obj, const char *name) {
  napi_value v;
  bool has = false, b = false;
  napi_has_named_property(env, obj, name, &has);
  if (!has) return 0;
  napi_get_named_property(env, obj, name, &v);
  return napi_get_value_bool(env, v, &b) == napi_ok && b;
}

static napi_value vk_create(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], v;
  char name[64] = {0}, pin[64] = {0};
  size_t n = 0;
  bool has_pin = false;
  vk_state *k;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 2 || napi_get_value_string_utf8(env, argv[0], name, sizeof(name), &n) != napi_ok ||
      n == 0) {
    napi_throw_type_error(env, NULL, "virtualKey(name, options)");
    return NULL;
  }
  napi_has_named_property(env, argv[1], "pin", &has_pin);
  if (has_pin) {
    napi_get_named_property(env, argv[1], "pin", &v);
    napi_get_value_string_utf8(env, v, pin, sizeof(pin), &n);
  }
  vk_lock();
  k = vk_find(name, 1);
  if (k != NULL) {
    if (k->ka != NULL) EC_KEY_free(k->ka);
    memset(k, 0, sizeof(*k));
    k->used = 1;
    snprintf(k->name, sizeof(k->name), "%s", name);
    RAND_bytes(k->master, 32);
    RAND_bytes(k->aaguid, 16);
    k->pin_set = pin[0] != 0;
    snprintf(k->pin, sizeof(k->pin), "%s", pin);
    k->retries = 8;
    k->always_uv = opt_bool(env, argv[1], "alwaysUv");
    k->make_cred_uv_not_rqd = opt_bool(env, argv[1], "makeCredUvNotRqd");
    k->deny_touch = opt_bool(env, argv[1], "denyTouch");
    {
      bool has = false;
      napi_value v;
      int32_t ms = 0;
      napi_has_named_property(env, argv[1], "touchMs", &has);
      if (has && napi_get_named_property(env, argv[1], "touchMs", &v) == napi_ok &&
          napi_get_value_int32(env, v, &ms) == napi_ok)
        k->touch_ms = ms;
    }
  }
  vk_unlock();
  if (k == NULL) {
    napi_throw_error(env, NULL, "too many virtual keys");
    return NULL;
  }
  {
    char full[128];
    snprintf(full, sizeof(full), "%s%s", VK_PREFIX, name);
    napi_create_string_utf8(env, full, NAPI_AUTO_LENGTH, &v);
    return v;
  }
}

static napi_value num(napi_env env, double d) {
  napi_value v;
  napi_create_double(env, d, &v);
  return v;
}

static napi_value vk_state_of(napi_env env, napi_callback_info info) {
  size_t argc = 1, n = 0;
  napi_value argv[1], o, b;
  char name[64] = {0};
  vk_state *k;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 1 || napi_get_value_string_utf8(env, argv[0], name, sizeof(name), &n) != napi_ok) {
    napi_throw_type_error(env, NULL, "virtualKeyState(name)");
    return NULL;
  }
  napi_create_object(env, &o);
  vk_lock();
  k = vk_find(name, 0);
  if (k != NULL) {
    napi_set_named_property(env, o, "residentCredentials", num(env, k->resident));
    napi_set_named_property(env, o, "credentialsMade", num(env, k->made));
    napi_set_named_property(env, o, "touches", num(env, k->touches));
    napi_set_named_property(env, o, "pinRetries", num(env, k->retries));
    napi_get_boolean(env, k->last_uv != 0, &b);
    napi_set_named_property(env, o, "lastUserVerified", b);
  }
  vk_unlock();
  return o;
}

static napi_value vk_set(napi_env env, napi_callback_info info) {
  size_t argc = 2, n = 0;
  napi_value argv[2];
  char name[64] = {0};
  bool has;
  vk_state *k;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (argc < 2 || napi_get_value_string_utf8(env, argv[0], name, sizeof(name), &n) != napi_ok) {
    napi_throw_type_error(env, NULL, "setVirtualKey(name, options)");
    return NULL;
  }
  vk_lock();
  k = vk_find(name, 0);
  if (k != NULL) {
    napi_has_named_property(env, argv[1], "alwaysUv", &has);
    if (has) k->always_uv = opt_bool(env, argv[1], "alwaysUv");
    napi_has_named_property(env, argv[1], "denyTouch", &has);
    if (has) k->deny_touch = opt_bool(env, argv[1], "denyTouch");
    napi_has_named_property(env, argv[1], "makeCredUvNotRqd", &has);
    if (has) k->make_cred_uv_not_rqd = opt_bool(env, argv[1], "makeCredUvNotRqd");
  }
  vk_unlock();
  return NULL;
}

void wj_vk_register(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"virtualKey", NULL, vk_create, NULL, NULL, NULL, napi_default, NULL},
      {"virtualKeyState", NULL, vk_state_of, NULL, NULL, NULL, napi_default, NULL},
      {"setVirtualKey", NULL, vk_set, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
}
