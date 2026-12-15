#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#include <node_api.h>

#include <fido.h>

#ifdef WJ_VIRTUAL_KEY
#include "fido2_virtual.h"
#endif
#include "elevate/wj_elevate.h"

#define WJ_MAX_DEVS 16
#define WJ_MAX_IDS 64

static void wj_wipe(void *p, size_t n) {
  volatile uint8_t *v = (volatile uint8_t *)p;
  while (n--) *v++ = 0;
}

typedef struct {
  uint8_t *p;
  size_t n;
} wj_bytes;

static void wj_bytes_free(wj_bytes *b, int secret) {
  if (b->p != NULL) {
    if (secret) wj_wipe(b->p, b->n);
    free(b->p);
  }
  b->p = NULL;
  b->n = 0;
}

typedef enum { WJ_LIST, WJ_INFO, WJ_MAKE, WJ_CHECK_EACH, WJ_HMAC, WJ_VERIFY_PIN } wj_op;

volatile int wj_waiting_touch = 0;
volatile int wj_pin_state = 0;
static volatile int wj_last_pin_request = 0;

#ifndef WJ_VIRTUAL_KEY
void *fido_hid_open(const char *);
void fido_hid_close(void *);
int fido_hid_read(void *, unsigned char *, size_t, int);
int fido_hid_write(void *, const unsigned char *, size_t);

#define WJ_FRAME_KEEPALIVE 0xbb
#define WJ_FRAME_CBOR 0x90
#define WJ_CTAP_CLIENT_PIN 0x06

static int wj_io_write(void *h, const unsigned char *buf, size_t len) {
  if (len > 8 && buf[5] == WJ_FRAME_CBOR) {
    const unsigned char *d = buf + 8;
    wj_last_pin_request = len > 14 && d[0] == WJ_CTAP_CLIENT_PIN && d[2] == 0x01 && d[4] == 0x02 &&
                          (d[5] == 0x05 || d[5] == 0x09);
  }
  return fido_hid_write(h, buf, len);
}

static int wj_io_read(void *h, unsigned char *buf, size_t len, int ms) {
  int n = fido_hid_read(h, buf, len, ms);
  if (n > 7) {
    if (buf[4] == WJ_FRAME_KEEPALIVE) {
      wj_waiting_touch = buf[7] == 0x02;
    } else if (buf[4] == WJ_FRAME_CBOR) {
      wj_waiting_touch = 0;
      if (wj_last_pin_request) {
        wj_pin_state = buf[7] == 0x00 ? 1 : -1;
        wj_last_pin_request = 0;
      }
    }
  }
  return n;
}

static const fido_dev_io_t wj_io = {fido_hid_open, fido_hid_close, wj_io_read, wj_io_write};
#endif

typedef struct {
  char path[256];
  char manufacturer[128];
  char product[128];
  int16_t vendor;
  int16_t product_id;
} wj_dev_entry;

typedef struct {
  wj_op op;
  char *path;
  char *rp_id;
  char *rp_ids[WJ_MAX_IDS];
  char *pin;
  wj_bytes client_data_hash;
  wj_bytes user_id;
  wj_bytes salt;
  wj_bytes ids[WJ_MAX_IDS];
  size_t id_count;
  int resident;

  int rc;
  wj_bytes out;
  int64_t index;
  wj_dev_entry devs[WJ_MAX_DEVS];
  size_t dev_count;
  fido_cbor_info_t *info;

  napi_deferred deferred;
  napi_async_work work;
} wj_task;

static void wj_task_free(wj_task *t) {
  if (t == NULL) return;
  free(t->path);
  free(t->rp_id);
  for (size_t i = 0; i < WJ_MAX_IDS; i++) free(t->rp_ids[i]);
  if (t->pin != NULL) {
    wj_wipe(t->pin, strlen(t->pin));
    free(t->pin);
  }
  wj_bytes_free(&t->client_data_hash, 0);
  wj_bytes_free(&t->user_id, 0);
  wj_bytes_free(&t->salt, 1);
  for (size_t i = 0; i < t->id_count; i++) wj_bytes_free(&t->ids[i], 0);
  wj_bytes_free(&t->out, 1);
  if (t->info != NULL) fido_cbor_info_free(&t->info);
  free(t);
}

static fido_dev_t *wj_open(const char *path, int *rc) {
  fido_dev_t *dev = fido_dev_new();
  if (dev == NULL) {
    *rc = FIDO_ERR_INTERNAL;
    return NULL;
  }
#ifdef WJ_VIRTUAL_KEY
  wj_vk_attach(dev, path);
#else
  if ((*rc = fido_dev_set_io_functions(dev, &wj_io)) != FIDO_OK) {
    fido_dev_free(&dev);
    return NULL;
  }
#endif
  *rc = fido_dev_open(dev, path);
  if (*rc != FIDO_OK) {
    fido_dev_free(&dev);
    return NULL;
  }
  return dev;
}

static void wj_close(fido_dev_t **dev) {
  if (*dev == NULL) return;
  fido_dev_close(*dev);
  fido_dev_free(dev);
}

static void wj_do_list(wj_task *t) {
  fido_dev_info_t *list = fido_dev_info_new(WJ_MAX_DEVS);
  size_t n = 0;
  if (list == NULL) {
    t->rc = FIDO_ERR_INTERNAL;
    return;
  }
  t->rc = fido_dev_info_manifest(list, WJ_MAX_DEVS, &n);
  if (t->rc == FIDO_OK) {
    for (size_t i = 0; i < n && i < WJ_MAX_DEVS; i++) {
      const fido_dev_info_t *di = fido_dev_info_ptr(list, i);
      wj_dev_entry *e = &t->devs[t->dev_count++];
      const char *s;
      if ((s = fido_dev_info_path(di)) != NULL) strncpy(e->path, s, sizeof(e->path) - 1);
      if ((s = fido_dev_info_manufacturer_string(di)) != NULL)
        strncpy(e->manufacturer, s, sizeof(e->manufacturer) - 1);
      if ((s = fido_dev_info_product_string(di)) != NULL)
        strncpy(e->product, s, sizeof(e->product) - 1);
      e->vendor = fido_dev_info_vendor(di);
      e->product_id = fido_dev_info_product(di);
    }
  }
  fido_dev_info_free(&list, WJ_MAX_DEVS);
}

static void wj_do_info(wj_task *t) {
  fido_dev_t *dev = wj_open(t->path, &t->rc);
  if (dev == NULL) return;
  t->info = fido_cbor_info_new();
  if (t->info == NULL) {
    t->rc = FIDO_ERR_INTERNAL;
  } else {
    t->rc = fido_dev_get_cbor_info(dev, t->info);
  }
  wj_close(&dev);
}

static void wj_do_make(wj_task *t) {
  fido_dev_t *dev = wj_open(t->path, &t->rc);
  fido_cred_t *cred = NULL;
  if (dev == NULL) return;
  if ((cred = fido_cred_new()) == NULL) {
    t->rc = FIDO_ERR_INTERNAL;
    goto done;
  }
  if ((t->rc = fido_cred_set_type(cred, COSE_ES256)) != FIDO_OK ||
      (t->rc = fido_cred_set_clientdata_hash(cred, t->client_data_hash.p,
                                             t->client_data_hash.n)) != FIDO_OK ||
      (t->rc = fido_cred_set_rp(cred, t->rp_id, NULL)) != FIDO_OK ||
      (t->rc = fido_cred_set_user(cred, t->user_id.p, t->user_id.n, NULL, NULL, NULL)) !=
          FIDO_OK ||
      (t->rc = fido_cred_set_extensions(cred, FIDO_EXT_HMAC_SECRET)) != FIDO_OK ||
      /* Never resident. */
      (t->rc = fido_cred_set_rk(cred, t->resident ? FIDO_OPT_TRUE : FIDO_OPT_FALSE)) != FIDO_OK)
    goto done;
  t->rc = fido_dev_make_cred(dev, cred, t->pin);
  if (t->rc != FIDO_OK) goto done;
  if ((fido_cred_flags(cred) & 0x40) == 0 || fido_cred_id_len(cred) == 0) {
    t->rc = FIDO_ERR_INVALID_CREDENTIAL;
    goto done;
  }
  t->out.n = fido_cred_id_len(cred);
  t->out.p = malloc(t->out.n);
  if (t->out.p == NULL) {
    t->rc = FIDO_ERR_INTERNAL;
    t->out.n = 0;
    goto done;
  }
  memcpy(t->out.p, fido_cred_id_ptr(cred), t->out.n);
done:
  fido_cred_free(&cred);
  wj_close(&dev);
}

static fido_assert_t *wj_assert_new(wj_task *t) {
  fido_assert_t *a = fido_assert_new();
  if (a == NULL) {
    t->rc = FIDO_ERR_INTERNAL;
    return NULL;
  }
  if ((t->rc = fido_assert_set_clientdata_hash(a, t->client_data_hash.p,
                                               t->client_data_hash.n)) != FIDO_OK ||
      (t->rc = fido_assert_set_rp(a, t->rp_id)) != FIDO_OK) {
    fido_assert_free(&a);
    return NULL;
  }
  for (size_t i = 0; i < t->id_count; i++) {
    if ((t->rc = fido_assert_allow_cred(a, t->ids[i].p, t->ids[i].n)) != FIDO_OK) {
      fido_assert_free(&a);
      return NULL;
    }
  }
  return a;
}

static void wj_do_check_each(wj_task *t) {
  fido_dev_t *dev = wj_open(t->path, &t->rc);
  t->index = -1;
  if (dev == NULL) return;
  for (size_t i = 0; i < t->id_count; i++) {
    fido_assert_t *a = fido_assert_new();
    int rc;
    if (a == NULL) {
      t->rc = FIDO_ERR_INTERNAL;
      break;
    }
    if ((rc = fido_assert_set_clientdata_hash(a, t->client_data_hash.p, t->client_data_hash.n)) ==
            FIDO_OK &&
        (rc = fido_assert_set_rp(a, t->rp_ids[i])) == FIDO_OK &&
        (rc = fido_assert_allow_cred(a, t->ids[i].p, t->ids[i].n)) == FIDO_OK &&
        (rc = fido_assert_set_up(a, FIDO_OPT_FALSE)) == FIDO_OK)
      rc = fido_dev_get_assert(dev, a, NULL);
    fido_assert_free(&a);
    if (rc == FIDO_OK) {
      if (t->index < 0) t->index = (int64_t)i;
    } else if (rc != FIDO_ERR_NO_CREDENTIALS) {
      t->rc = rc;
      break;
    }
  }
  wj_close(&dev);
}

static void wj_do_hmac(wj_task *t) {
  fido_dev_t *dev = wj_open(t->path, &t->rc);
  fido_assert_t *a = NULL;
  if (dev == NULL) return;
  if ((a = wj_assert_new(t)) == NULL) goto done;
  if ((t->rc = fido_assert_set_extensions(a, FIDO_EXT_HMAC_SECRET)) != FIDO_OK ||
      (t->rc = fido_assert_set_hmac_salt(a, t->salt.p, t->salt.n)) != FIDO_OK ||
      (t->rc = fido_assert_set_up(a, FIDO_OPT_TRUE)) != FIDO_OK)
    goto done;
  t->rc = fido_dev_get_assert(dev, a, t->pin);
  if (t->rc != FIDO_OK) goto done;
  if (fido_assert_count(a) != 1 || fido_assert_hmac_secret_len(a, 0) != 32) {
    t->rc = FIDO_ERR_INVALID_ARGUMENT;
    goto done;
  }
  t->out.n = 32;
  t->out.p = malloc(32);
  if (t->out.p == NULL) {
    t->rc = FIDO_ERR_INTERNAL;
    t->out.n = 0;
    goto done;
  }
  memcpy(t->out.p, fido_assert_hmac_secret_ptr(a, 0), 32);
done:
  fido_assert_free(&a);
  wj_close(&dev);
}

static void wj_do_verify_pin(wj_task *t) {
  fido_dev_t *dev = wj_open(t->path, &t->rc);
  fido_assert_t *a = NULL;
  if (dev == NULL) return;
  if ((a = wj_assert_new(t)) == NULL) goto done;
  if ((t->rc = fido_assert_set_up(a, FIDO_OPT_FALSE)) != FIDO_OK) goto done;
  t->rc = fido_dev_get_assert(dev, a, t->pin);
done:
  fido_assert_free(&a);
  wj_close(&dev);
}

static void wj_execute(napi_env env, void *data) {
  (void)env;
  wj_task *t = (wj_task *)data;
  if (t->op != WJ_LIST && t->op != WJ_INFO) {
    wj_waiting_touch = 0;
    wj_pin_state = 0;
    wj_last_pin_request = 0;
  }
  switch (t->op) {
    case WJ_VERIFY_PIN: wj_do_verify_pin(t); break;
    case WJ_LIST: wj_do_list(t); break;
    case WJ_INFO: wj_do_info(t); break;
    case WJ_MAKE: wj_do_make(t); break;
    case WJ_CHECK_EACH: wj_do_check_each(t); break;
    case WJ_HMAC: wj_do_hmac(t); break;
  }
}

static napi_value wj_str(napi_env env, const char *s) {
  napi_value v;
  napi_create_string_utf8(env, s != NULL ? s : "", NAPI_AUTO_LENGTH, &v);
  return v;
}

static napi_value wj_u8(napi_env env, const uint8_t *p, size_t n) {
  napi_value ab, out;
  void *dst = NULL;
  napi_create_arraybuffer(env, n, &dst, &ab);
  if (n > 0) memcpy(dst, p, n);
  napi_create_typedarray(env, napi_uint8_array, n, ab, 0, &out);
  return out;
}

static napi_value wj_num(napi_env env, double d) {
  napi_value v;
  napi_create_double(env, d, &v);
  return v;
}

static napi_value wj_str_array(napi_env env, char **items, size_t n) {
  napi_value arr;
  napi_create_array_with_length(env, n, &arr);
  for (size_t i = 0; i < n; i++) napi_set_element(env, arr, (uint32_t)i, wj_str(env, items[i]));
  return arr;
}

static napi_value wj_info_object(napi_env env, const fido_cbor_info_t *ci) {
  napi_value o, opts;
  napi_create_object(env, &o);
  napi_set_named_property(env, o, "versions",
                          wj_str_array(env, fido_cbor_info_versions_ptr(ci),
                                       fido_cbor_info_versions_len(ci)));
  napi_set_named_property(env, o, "extensions",
                          wj_str_array(env, fido_cbor_info_extensions_ptr(ci),
                                       fido_cbor_info_extensions_len(ci)));
  napi_create_object(env, &opts);
  {
    char **names = fido_cbor_info_options_name_ptr(ci);
    const bool *values = fido_cbor_info_options_value_ptr(ci);
    for (size_t i = 0; i < fido_cbor_info_options_len(ci); i++) {
      napi_value b;
      napi_get_boolean(env, values[i], &b);
      napi_set_named_property(env, opts, names[i], b);
    }
  }
  napi_set_named_property(env, o, "options", opts);
  napi_set_named_property(env, o, "aaguid",
                          wj_u8(env, fido_cbor_info_aaguid_ptr(ci), fido_cbor_info_aaguid_len(ci)));
  napi_set_named_property(env, o, "maxCredentialIdLength",
                          wj_num(env, (double)fido_cbor_info_maxcredidlen(ci)));
  napi_set_named_property(env, o, "maxCredentialCountInList",
                          wj_num(env, (double)fido_cbor_info_maxcredcntlst(ci)));
  napi_set_named_property(env, o, "residentRemaining",
                          wj_num(env, (double)fido_cbor_info_rk_remaining(ci)));
  return o;
}

static void wj_complete(napi_env env, napi_status status, void *data) {
  wj_task *t = (wj_task *)data;
  napi_value result = NULL;

  if (status != napi_ok || t->rc != FIDO_OK) {
    int rc = status != napi_ok ? FIDO_ERR_INTERNAL : t->rc;
    napi_value err, code, msg;
    const char *name = fido_strerr(rc);
    napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &msg);
    napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &code);
    napi_create_error(env, code, msg, &err);
    napi_set_named_property(env, err, "fidoCode", wj_num(env, rc));
    napi_reject_deferred(env, t->deferred, err);
    goto out;
  }

  switch (t->op) {
    case WJ_LIST:
      napi_create_array_with_length(env, t->dev_count, &result);
      for (size_t i = 0; i < t->dev_count; i++) {
        napi_value o;
        napi_create_object(env, &o);
        napi_set_named_property(env, o, "path", wj_str(env, t->devs[i].path));
        napi_set_named_property(env, o, "manufacturer", wj_str(env, t->devs[i].manufacturer));
        napi_set_named_property(env, o, "product", wj_str(env, t->devs[i].product));
        napi_set_named_property(env, o, "vendorId", wj_num(env, (uint16_t)t->devs[i].vendor));
        napi_set_named_property(env, o, "productId",
                                wj_num(env, (uint16_t)t->devs[i].product_id));
        napi_set_element(env, result, (uint32_t)i, o);
      }
      break;
    case WJ_INFO: result = wj_info_object(env, t->info); break;
    case WJ_MAKE:
    case WJ_HMAC: result = wj_u8(env, t->out.p, t->out.n); break;
    case WJ_CHECK_EACH: result = wj_num(env, (double)t->index); break;
    case WJ_VERIFY_PIN: napi_get_boolean(env, true, &result); break;
  }
  napi_resolve_deferred(env, t->deferred, result);
out:
  napi_delete_async_work(env, t->work);
  wj_task_free(t);
}

static int wj_arg_str(napi_env env, napi_value v, char **out, int nullable) {
  napi_valuetype type;
  size_t len = 0;
  napi_typeof(env, v, &type);
  if (nullable && (type == napi_null || type == napi_undefined)) {
    *out = NULL;
    return 1;
  }
  if (type != napi_string) return 0;
  if (napi_get_value_string_utf8(env, v, NULL, 0, &len) != napi_ok) return 0;
  *out = malloc(len + 1);
  if (*out == NULL) return 0;
  napi_get_value_string_utf8(env, v, *out, len + 1, &len);
  return 1;
}

static int wj_arg_bytes(napi_env env, napi_value v, wj_bytes *out) {
  bool is_ta = false;
  napi_typedarray_type type;
  size_t len = 0;
  void *data = NULL;
  napi_is_typedarray(env, v, &is_ta);
  if (!is_ta) return 0;
  if (napi_get_typedarray_info(env, v, &type, &len, &data, NULL, NULL) != napi_ok ||
      type != napi_uint8_array || len == 0)
    return 0;
  out->p = malloc(len);
  if (out->p == NULL) return 0;
  memcpy(out->p, data, len);
  out->n = len;
  return 1;
}

static int wj_arg_ids(napi_env env, napi_value v, wj_task *t) {
  bool is_array = false;
  uint32_t n = 0;
  napi_is_array(env, v, &is_array);
  if (!is_array || napi_get_array_length(env, v, &n) != napi_ok || n == 0 || n > WJ_MAX_IDS)
    return 0;
  for (uint32_t i = 0; i < n; i++) {
    napi_value item;
    napi_get_element(env, v, i, &item);
    if (!wj_arg_bytes(env, item, &t->ids[i])) return 0;
    t->id_count = i + 1;
  }
  return 1;
}

static napi_value wj_start(napi_env env, wj_task *t, const char *name) {
  napi_value promise, resource;
  napi_create_promise(env, &t->deferred, &promise);
  napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &resource);
  napi_create_async_work(env, NULL, resource, wj_execute, wj_complete, t, &t->work);
  napi_queue_async_work(env, t->work);
  return promise;
}

static napi_value wj_fail(napi_env env, wj_task *t, const char *message) {
  wj_task_free(t);
  napi_throw_type_error(env, NULL, message);
  return NULL;
}

static wj_task *wj_task_new(wj_op op) {
  wj_task *t = calloc(1, sizeof(*t));
  if (t != NULL) t->op = op;
  return t;
}

static napi_value wj_list(napi_env env, napi_callback_info info) {
  (void)info;
  wj_task *t = wj_task_new(WJ_LIST);
  if (t == NULL) return wj_fail(env, t, "out of memory");
  return wj_start(env, t, "wrenmi_fido2_list");
}

static napi_value wj_info(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  wj_task *t = wj_task_new(WJ_INFO);
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (t == NULL || argc < 1 || !wj_arg_str(env, argv[0], &t->path, 0))
    return wj_fail(env, t, "info(path)");
  return wj_start(env, t, "wrenmi_fido2_info");
}

static napi_value wj_make(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value argv[5];
  wj_task *t = wj_task_new(WJ_MAKE);
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (t == NULL || argc < 5 || !wj_arg_str(env, argv[0], &t->path, 0) ||
      !wj_arg_str(env, argv[1], &t->rp_id, 0) || !wj_arg_bytes(env, argv[2], &t->user_id) ||
      !wj_arg_bytes(env, argv[3], &t->client_data_hash) ||
      !wj_arg_str(env, argv[4], &t->pin, 1))
    return wj_fail(env, t, "makeCredential(path, rpId, userId, clientDataHash, pin)");
  return wj_start(env, t, "wrenmi_fido2_make");
}

#ifdef WJ_VIRTUAL_KEY
static napi_value wj_make_resident(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value argv[5];
  wj_task *t = wj_task_new(WJ_MAKE);
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (t == NULL || argc < 5 || !wj_arg_str(env, argv[0], &t->path, 0) ||
      !wj_arg_str(env, argv[1], &t->rp_id, 0) || !wj_arg_bytes(env, argv[2], &t->user_id) ||
      !wj_arg_bytes(env, argv[3], &t->client_data_hash) || !wj_arg_str(env, argv[4], &t->pin, 1))
    return wj_fail(env, t, "makeResidentCredential(path, rpId, userId, clientDataHash, pin)");
  t->resident = 1;
  return wj_start(env, t, "wrenmi_fido2_make_resident");
}
#endif

static napi_value wj_check_each(napi_env env, napi_callback_info info) {
  size_t argc = 4;
  napi_value argv[4];
  bool is_array = false;
  uint32_t n = 0;
  wj_task *t = wj_task_new(WJ_CHECK_EACH);
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (t == NULL || argc < 4 || !wj_arg_str(env, argv[0], &t->path, 0) ||
      !wj_arg_bytes(env, argv[2], &t->client_data_hash) || !wj_arg_ids(env, argv[3], t))
    return wj_fail(env, t, "checkEach(path, rpIds, clientDataHash, ids)");
  napi_is_array(env, argv[1], &is_array);
  if (!is_array || napi_get_array_length(env, argv[1], &n) != napi_ok || n != t->id_count)
    return wj_fail(env, t, "checkEach: one rpId per id");
  for (uint32_t i = 0; i < n; i++) {
    napi_value item;
    napi_get_element(env, argv[1], i, &item);
    if (!wj_arg_str(env, item, &t->rp_ids[i], 0))
      return wj_fail(env, t, "checkEach: rpIds must be strings");
  }
  return wj_start(env, t, "wrenmi_fido2_check_each");
}

static napi_value wj_hmac(napi_env env, napi_callback_info info) {
  size_t argc = 6;
  napi_value argv[6];
  wj_task *t = wj_task_new(WJ_HMAC);
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (t == NULL || argc < 6 || !wj_arg_str(env, argv[0], &t->path, 0) ||
      !wj_arg_str(env, argv[1], &t->rp_id, 0) ||
      !wj_arg_bytes(env, argv[2], &t->client_data_hash) || !wj_arg_bytes(env, argv[3], &t->ids[0]))
    return wj_fail(env, t, "hmacSecret(path, rpId, clientDataHash, id, salt, pin)");
  t->id_count = 1;
  if (!wj_arg_bytes(env, argv[4], &t->salt) || t->salt.n != 32 ||
      !wj_arg_str(env, argv[5], &t->pin, 1))
    return wj_fail(env, t, "hmacSecret(path, rpId, clientDataHash, id, salt, pin)");
  return wj_start(env, t, "wrenmi_fido2_hmac");
}

static napi_value wj_verify_pin(napi_env env, napi_callback_info info) {
  size_t argc = 5;
  napi_value argv[5];
  wj_task *t = wj_task_new(WJ_VERIFY_PIN);
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  if (t == NULL || argc < 5 || !wj_arg_str(env, argv[0], &t->path, 0) ||
      !wj_arg_str(env, argv[1], &t->rp_id, 0) ||
      !wj_arg_bytes(env, argv[2], &t->client_data_hash) || !wj_arg_bytes(env, argv[3], &t->ids[0]) ||
      !wj_arg_str(env, argv[4], &t->pin, 0))
    return wj_fail(env, t, "verifyPin(path, rpId, clientDataHash, id, pin)");
  t->id_count = 1;
  return wj_start(env, t, "wrenmi_fido2_verify_pin");
}

static napi_value wj_status(napi_env env, napi_callback_info info) {
  napi_value o, b;
  (void)info;
  napi_create_object(env, &o);
  napi_get_boolean(env, wj_waiting_touch != 0, &b);
  napi_set_named_property(env, o, "waitingForTouch", b);
  napi_set_named_property(env, o, "pin",
                          wj_str(env, wj_pin_state > 0 ? "accepted" : wj_pin_state < 0 ? "refused" : "unasked"));
  return o;
}

static napi_value wj_version(napi_env env, napi_callback_info info) {
  (void)info;
  return wj_str(env, WJ_LIBFIDO2_VERSION);
}

static napi_value wj_init(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"list", NULL, wj_list, NULL, NULL, NULL, napi_default, NULL},
      {"info", NULL, wj_info, NULL, NULL, NULL, napi_default, NULL},
      {"makeCredential", NULL, wj_make, NULL, NULL, NULL, napi_default, NULL},
      {"checkEach", NULL, wj_check_each, NULL, NULL, NULL, napi_default, NULL},
      {"hmacSecret", NULL, wj_hmac, NULL, NULL, NULL, napi_default, NULL},
      {"verifyPin", NULL, wj_verify_pin, NULL, NULL, NULL, napi_default, NULL},
      {"status", NULL, wj_status, NULL, NULL, NULL, napi_default, NULL},
      {"version", NULL, wj_version, NULL, NULL, NULL, napi_default, NULL},
  };
#ifdef WJ_VIRTUAL_KEY
  fido_init(getenv("FIDO_DEBUG") != NULL ? FIDO_DEBUG : 0);
#else
  fido_init(0);
#endif
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
  napi_set_named_property(env, exports, "sourceHash", wj_str(env, WJ_SOURCE_HASH));
#ifdef _WIN32
  wj_elevate_register(env, exports);
#endif
#ifdef WJ_VIRTUAL_KEY
  wj_vk_register(env, exports);
  {
    napi_property_descriptor extra = {"makeResidentCredential", NULL, wj_make_resident, NULL,
                                      NULL, NULL, napi_default, NULL};
    napi_define_properties(env, exports, 1, &extra);
  }
#endif
  return exports;
}

NAPI_MODULE(NODE_GYP_MODULE_NAME, wj_init)
