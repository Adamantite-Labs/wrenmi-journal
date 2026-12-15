#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include <node_api.h>

#include "lock/wj_lock.h"
#include "fs/wj_nocow.h"
#include "fs/wj_rename.h"
#include "fs/wj_exit_remove.h"
#include "clipboard/wj_clipboard.h"
#include "clipboard/wj_clipboard_x11.h"
#include "mem/wj_secure_mem.h"
#include "proc/wj_core_dumps.h"
#include "sqlite3.h"
#include "vfs/wj_vfs.h"

#define WJ_VFS_NAME "wrenmi"

#define WJ_VFS_MC_NAME "multipleciphers-" WJ_VFS_NAME

extern int sqlite3mc_vfs_create(const char *zVfsReal, int makeDefault);

#define WJ_DB_KEY_BYTES 32
#define WJ_DB_SALT_BYTES 16

/* Not memset: the compiler may remove it. */
static void wj_wipe(void *p, size_t n) {
  volatile unsigned char *q = (volatile unsigned char *)p;
  while (n-- > 0) *q++ = 0;
}

static void wj_hex(const unsigned char *in, size_t n, char *out) {
  static const char digits[] = "0123456789abcdef";
  for (size_t i = 0; i < n; i++) {
    out[i * 2] = digits[in[i] >> 4];
    out[i * 2 + 1] = digits[in[i] & 0x0f];
  }
  out[n * 2] = '\0';
}

static napi_value throw_sqlite(napi_env env, sqlite3 *db, int rc, const char *what) {
  char message[512];
  snprintf(message, sizeof message, "%s: %s (%d)", what,
           db != NULL ? sqlite3_errmsg(db) : sqlite3_errstr(rc), rc);
  napi_throw_error(env, NULL, message);
  return NULL;
}

static int get_i64(napi_env env, napi_value obj, const char *key, sqlite3_int64 *out) {
  napi_value value;
  bool has = false;
  if (napi_has_named_property(env, obj, key, &has) != napi_ok || !has) return 0;
  if (napi_get_named_property(env, obj, key, &value) != napi_ok) return 0;
  int64_t raw = 0;
  if (napi_get_value_int64(env, value, &raw) != napi_ok) return 0;
  *out = (sqlite3_int64)raw;
  return 1;
}

static napi_value wj_register(napi_env env, napi_callback_info info) {
  (void)info;
  int rc = wj_vfs_register(WJ_VFS_NAME, 0);
  if (rc != SQLITE_OK) return throw_sqlite(env, NULL, rc, "vfs registration failed");

  rc = sqlite3mc_vfs_create(WJ_VFS_NAME, 0);
  if (rc != SQLITE_OK) return throw_sqlite(env, NULL, rc, "cipher vfs shim failed");
  if (sqlite3_vfs_find(WJ_VFS_MC_NAME) == NULL) {
    napi_throw_error(env, NULL, "cipher vfs shim registered under an unexpected name");
    return NULL;
  }

  napi_value out;
  napi_get_undefined(env, &out);
  return out;
}

typedef struct {
  wj_mount *mount;
  sqlite3 *db;
} wj_handle;

static void handle_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  wj_handle *h = (wj_handle *)data;
  if (h == NULL) return;
  if (h->db != NULL) sqlite3_close(h->db);
  if (h->mount != NULL) wj_mount_close(h->mount);
  free(h);
}

typedef struct {
  wj_lock *lock;
} wj_lock_owner;

static void lock_finalize(napi_env env, void *data, void *hint) {
  (void)env;
  (void)hint;
  wj_lock_owner *owner = (wj_lock_owner *)data;
  if (owner == NULL) return;
  if (owner->lock != NULL) wj_lock_release(owner->lock);
  free(owner);
}

static napi_value wj_lock_acquire_js(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected (path)");
    return NULL;
  }

  char path[4096];
  size_t path_len = 0;
  if (napi_get_value_string_utf8(env, argv[0], path, sizeof path, &path_len) != napi_ok) {
    napi_throw_type_error(env, NULL, "path must be a string");
    return NULL;
  }

  wj_lock *lock = NULL;
  wj_lock_result rc = wj_lock_acquire(path, &lock);
  if (rc == WJ_LOCK_BUSY) {
    napi_value undefined;
    napi_get_undefined(env, &undefined);
    return undefined;
  }
  if (rc != WJ_LOCK_OK) {
    napi_throw_error(env, NULL,
                     rc == WJ_LOCK_CANTOPEN ? "container could not be opened for locking"
                                            : "no free lock slots, or the path is too long");
    return NULL;
  }

  wj_lock_owner *owner = (wj_lock_owner *)calloc(1, sizeof *owner);
  if (owner == NULL) {
    wj_lock_release(lock);
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  owner->lock = lock;

  napi_value external;
  if (napi_create_external(env, owner, lock_finalize, NULL, &external) != napi_ok) {
    wj_lock_release(lock);
    free(owner);
    napi_throw_error(env, NULL, "failed to wrap lock handle");
    return NULL;
  }
  return external;
}

static napi_value wj_lock_release_js(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  void *data = NULL;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1 ||
      napi_get_value_external(env, argv[0], &data) != napi_ok || data == NULL) {
    napi_throw_type_error(env, NULL, "expected a lock handle");
    return NULL;
  }
  wj_lock_owner *owner = (wj_lock_owner *)data;
  if (owner->lock != NULL) {
    wj_lock_release(owner->lock);
    owner->lock = NULL;
  }
  napi_value out;
  napi_get_undefined(env, &out);
  return out;
}

static int copy_bytes(napi_env env, napi_value value, size_t expected, unsigned char *out) {
  bool is_typed = false;
  napi_typedarray_type type;
  size_t length = 0;
  void *data = NULL;

  if (napi_is_typedarray(env, value, &is_typed) != napi_ok || !is_typed) return 0;
  if (napi_get_typedarray_info(env, value, &type, &length, &data, NULL, NULL) != napi_ok) return 0;
  if (type != napi_uint8_array || length != expected || data == NULL) return 0;

  memcpy(out, data, expected);
  return 1;
}

static int get_bytes(napi_env env, napi_value obj, const char *key, size_t expected,
                     unsigned char *out) {
  napi_value value;
  if (napi_get_named_property(env, obj, key, &value) != napi_ok) return 0;
  return copy_bytes(env, value, expected, out);
}

/* cipher_salt must come before key. Nothing here may read a page. */
static int apply_cipher(sqlite3 *db, const unsigned char *key, const unsigned char *salt,
                        char *errmsg, size_t errlen) {
  char key_hex[WJ_DB_KEY_BYTES * 2 + 1];
  char salt_hex[WJ_DB_SALT_BYTES * 2 + 1];
  char pragma[160];
  char *err = NULL;
  int rc;

  wj_hex(key, WJ_DB_KEY_BYTES, key_hex);
  wj_hex(salt, WJ_DB_SALT_BYTES, salt_hex);

  const char *step = "cipher";
  rc = sqlite3_exec(db, "PRAGMA cipher='sqlcipher'", NULL, NULL, &err);
  if (rc == SQLITE_OK) {
    step = "cipher_salt";
    snprintf(pragma, sizeof pragma, "PRAGMA cipher_salt='%s'", salt_hex);
    rc = sqlite3_exec(db, pragma, NULL, NULL, &err);
  }
  if (rc == SQLITE_OK) {
    step = "key";
    snprintf(pragma, sizeof pragma, "PRAGMA key=\"x'%s'\"", key_hex);
    rc = sqlite3_exec(db, pragma, NULL, NULL, &err);
  }
  if (rc == SQLITE_OK) {
    step = "page_size";
    rc = sqlite3_exec(db, "PRAGMA page_size=4096", NULL, NULL, &err);
  }
  wj_wipe(pragma, sizeof pragma);
  wj_wipe(key_hex, sizeof key_hex);
  wj_wipe(salt_hex, sizeof salt_hex);

  if (rc != SQLITE_OK) {
    snprintf(errmsg, errlen, "%s at PRAGMA %s", err != NULL ? err : sqlite3_errstr(rc), step);
  }
  sqlite3_free(err);
  return rc;
}

static napi_value wj_mount_js(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected an options object");
    return NULL;
  }

  char path[4096];
  size_t path_len = 0;
  napi_value value;
  if (napi_get_named_property(env, argv[0], "path", &value) != napi_ok ||
      napi_get_value_string_utf8(env, value, path, sizeof path, &path_len) != napi_ok) {
    napi_throw_type_error(env, NULL, "path must be a string");
    return NULL;
  }

  sqlite3_int64 slot = 0;
  wj_slot_geometry geometry;
  wj_slot_sizes sizes;
  memset(&geometry, 0, sizeof geometry);
  memset(&sizes, 0, sizeof sizes);

  if (!get_i64(env, argv[0], "slot", &slot) ||
      !get_i64(env, argv[0], "regionOffset", &geometry.region_offset) ||
      !get_i64(env, argv[0], "metaBytes", &geometry.meta_bytes) ||
      !get_i64(env, argv[0], "mainBytes", &geometry.main_bytes) ||
      !get_i64(env, argv[0], "walBytes", &geometry.wal_bytes) ||
      !get_i64(env, argv[0], "journalBytes", &geometry.journal_bytes)) {
    napi_throw_type_error(env, NULL, "geometry fields are required and must be integers");
    return NULL;
  }
  get_i64(env, argv[0], "dbSize", &sizes.main);
  get_i64(env, argv[0], "walSize", &sizes.wal);
  get_i64(env, argv[0], "journalSize", &sizes.journal);

  unsigned char key[WJ_DB_KEY_BYTES];
  unsigned char salt[WJ_DB_SALT_BYTES];
  if (!get_bytes(env, argv[0], "key", sizeof key, key) ||
      !get_bytes(env, argv[0], "cipherSalt", sizeof salt, salt)) {
    wj_wipe(key, sizeof key);
    wj_wipe(salt, sizeof salt);
    napi_throw_type_error(env, NULL,
                          "key must be 32 bytes and cipherSalt 16 bytes, both Uint8Array");
    return NULL;
  }

  unsigned char region_keys[WJ_REGION_KEY_BYTES];
  int have_region = 0;
  napi_value region_value;
  napi_valuetype region_type = napi_undefined;
  if (napi_get_named_property(env, argv[0], "regionKey", &region_value) == napi_ok &&
      napi_typeof(env, region_value, &region_type) == napi_ok &&
      region_type != napi_undefined && region_type != napi_null) {
    if (!copy_bytes(env, region_value, sizeof region_keys, region_keys)) {
      wj_wipe(key, sizeof key);
      wj_wipe(salt, sizeof salt);
      wj_wipe(region_keys, sizeof region_keys);
      napi_throw_type_error(env, NULL, "regionKey must be 64 bytes, a Uint8Array");
      return NULL;
    }
    have_region = 1;
  }

  if (have_region && !wj_region_selftest()) {
    wj_wipe(key, sizeof key);
    wj_wipe(salt, sizeof salt);
    wj_wipe(region_keys, sizeof region_keys);
    napi_throw_error(env, NULL, "AES self-test failed; refusing to mount");
    return NULL;
  }

  if (!wj_lock_held(path)) {
    wj_wipe(key, sizeof key);
    wj_wipe(salt, sizeof salt);
    wj_wipe(region_keys, sizeof region_keys);
    napi_throw_error(env, NULL, "container is not locked by this process");
    return NULL;
  }

  wj_handle *h = (wj_handle *)calloc(1, sizeof *h);
  if (h == NULL) {
    wj_wipe(key, sizeof key);
    wj_wipe(salt, sizeof salt);
    wj_wipe(region_keys, sizeof region_keys);
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }

  int rc = wj_mount_open(path, (int)slot, &geometry, &sizes,
                         have_region ? region_keys : NULL, &h->mount);
  wj_wipe(region_keys, sizeof region_keys);
  if (rc != SQLITE_OK) {
    wj_wipe(key, sizeof key);
    wj_wipe(salt, sizeof salt);
    free(h);
    napi_throw_error(env, NULL, rc == SQLITE_MISUSE ? "invalid mount geometry or sizes"
                                                    : "no free mount slots");
    return NULL;
  }

  rc = sqlite3_open_v2(wj_mount_filename(h->mount), &h->db,
                       SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, WJ_VFS_MC_NAME);
  if (rc != SQLITE_OK) {
    wj_wipe(key, sizeof key);
    wj_wipe(salt, sizeof salt);
    throw_sqlite(env, h->db, rc, "sqlite3_open_v2 failed");
    sqlite3_close(h->db);
    wj_mount_close(h->mount);
    free(h);
    return NULL;
  }

  char cipher_err[256] = {0};
  rc = apply_cipher(h->db, key, salt, cipher_err, sizeof cipher_err);
  wj_wipe(key, sizeof key);
  wj_wipe(salt, sizeof salt);
  if (rc != SQLITE_OK) {
    sqlite3_close(h->db);
    wj_mount_close(h->mount);
    free(h);
    char message[320];
    snprintf(message, sizeof message, "keying the slot failed: %s (%d)", cipher_err, rc);
    napi_throw_error(env, NULL, message);
    return NULL;
  }

  napi_value external;
  if (napi_create_external(env, h, handle_finalize, NULL, &external) != napi_ok) {
    sqlite3_close(h->db);
    wj_mount_close(h->mount);
    free(h);
    napi_throw_error(env, NULL, "failed to wrap handle");
    return NULL;
  }
  return external;
}

static wj_handle *unwrap(napi_env env, napi_value value) {
  void *data = NULL;
  if (napi_get_value_external(env, value, &data) != napi_ok || data == NULL) {
    napi_throw_type_error(env, NULL, "expected a mount handle");
    return NULL;
  }
  return (wj_handle *)data;
}

static int bind_params(napi_env env, sqlite3_stmt *stmt, napi_value params, char *err,
                       size_t err_len) {
  bool is_array = false;
  if (napi_is_array(env, params, &is_array) != napi_ok || !is_array) {
    snprintf(err, err_len, "parameters must be an array");
    return SQLITE_MISUSE;
  }

  uint32_t count = 0;
  napi_get_array_length(env, params, &count);

  int expected = sqlite3_bind_parameter_count(stmt);
  if ((int)count != expected) {
    snprintf(err, err_len, "statement takes %d parameter(s), got %u", expected, count);
    return SQLITE_MISUSE;
  }

  for (uint32_t i = 0; i < count; i++) {
    napi_value value;
    if (napi_get_element(env, params, i, &value) != napi_ok) {
      snprintf(err, err_len, "could not read parameter %u", i);
      return SQLITE_MISUSE;
    }

    int index = (int)i + 1;
    int rc = SQLITE_OK;

    napi_valuetype type;
    napi_typeof(env, value, &type);

    bool is_typedarray = false;
    napi_is_typedarray(env, value, &is_typedarray);

    if (is_typedarray) {
      napi_typedarray_type element;
      size_t length = 0;
      void *data = NULL;
      napi_get_typedarray_info(env, value, &element, &length, &data, NULL, NULL);
      if (element != napi_uint8_array) {
        snprintf(err, err_len, "parameter %u must be a Uint8Array, not another typed array", i);
        return SQLITE_MISUSE;
      }
      rc = sqlite3_bind_blob(stmt, index, length == 0 ? "" : data, (int)length, SQLITE_TRANSIENT);
    } else {
      switch (type) {
        case napi_null:
        case napi_undefined:
          rc = sqlite3_bind_null(stmt, index);
          break;
        case napi_boolean: {
          bool flag = false;
          napi_get_value_bool(env, value, &flag);
          rc = sqlite3_bind_int(stmt, index, flag ? 1 : 0);
          break;
        }
        case napi_number: {
          double number = 0;
          napi_get_value_double(env, value, &number);
          if (number == (double)(int64_t)number && number >= -9007199254740992.0 &&
              number <= 9007199254740992.0) {
            rc = sqlite3_bind_int64(stmt, index, (int64_t)number);
          } else {
            rc = sqlite3_bind_double(stmt, index, number);
          }
          break;
        }
        case napi_bigint: {
          int64_t wide = 0;
          bool lossless = false;
          napi_get_value_bigint_int64(env, value, &wide, &lossless);
          if (!lossless) {
            snprintf(err, err_len, "parameter %u does not fit in a 64-bit integer", i);
            return SQLITE_MISUSE;
          }
          rc = sqlite3_bind_int64(stmt, index, wide);
          break;
        }
        case napi_string: {
          size_t len = 0;
          napi_get_value_string_utf8(env, value, NULL, 0, &len);
          char *text = (char *)malloc(len + 1);
          if (text == NULL) {
            snprintf(err, err_len, "out of memory binding parameter %u", i);
            return SQLITE_NOMEM;
          }
          napi_get_value_string_utf8(env, value, text, len + 1, &len);
          rc = sqlite3_bind_text(stmt, index, text, (int)len, SQLITE_TRANSIENT);
          free(text);
          break;
        }
        default:
          snprintf(err, err_len, "parameter %u is not a bindable value", i);
          return SQLITE_MISUSE;
      }
    }

    if (rc != SQLITE_OK) {
      snprintf(err, err_len, "could not bind parameter %u", i);
      return rc;
    }
  }
  return SQLITE_OK;
}

static napi_value read_column(napi_env env, sqlite3_stmt *stmt, int c) {
  napi_value cell;
  switch (sqlite3_column_type(stmt, c)) {
    case SQLITE_INTEGER:
      napi_create_int64(env, sqlite3_column_int64(stmt, c), &cell);
      break;
    case SQLITE_FLOAT:
      napi_create_double(env, sqlite3_column_double(stmt, c), &cell);
      break;
    case SQLITE_NULL:
      napi_get_null(env, &cell);
      break;
    case SQLITE_BLOB: {
      const void *bytes = sqlite3_column_blob(stmt, c);
      int length = sqlite3_column_bytes(stmt, c);
      void *copy = NULL;
      napi_value buffer;
      napi_create_arraybuffer(env, (size_t)(length < 0 ? 0 : length), &copy, &buffer);
      if (length > 0 && bytes != NULL && copy != NULL) memcpy(copy, bytes, (size_t)length);
      napi_create_typedarray(env, napi_uint8_array, (size_t)(length < 0 ? 0 : length), buffer, 0,
                             &cell);
      break;
    }
    default: {
      const unsigned char *text = sqlite3_column_text(stmt, c);
      napi_create_string_utf8(env, text != NULL ? (const char *)text : "", NAPI_AUTO_LENGTH, &cell);
      break;
    }
  }
  return cell;
}

static napi_value wj_exec(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) {
    napi_throw_type_error(env, NULL, "expected (handle, sql)");
    return NULL;
  }
  wj_handle *h = unwrap(env, argv[0]);
  if (h == NULL) return NULL;

  size_t len = 0;
  napi_get_value_string_utf8(env, argv[1], NULL, 0, &len);
  char *sql = (char *)malloc(len + 1);
  if (sql == NULL) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  napi_get_value_string_utf8(env, argv[1], sql, len + 1, &len);

  char *err = NULL;
  int rc = sqlite3_exec(h->db, sql, NULL, NULL, &err);
  free(sql);
  if (rc != SQLITE_OK) {
    char message[512];
    snprintf(message, sizeof message, "exec failed: %s", err != NULL ? err : sqlite3_errstr(rc));
    sqlite3_free(err);
    napi_throw_error(env, NULL, message);
    return NULL;
  }
  napi_value out;
  napi_get_undefined(env, &out);
  return out;
}

static napi_value wj_query(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) {
    napi_throw_type_error(env, NULL, "expected (handle, sql[, params])");
    return NULL;
  }
  wj_handle *h = unwrap(env, argv[0]);
  if (h == NULL) return NULL;

  size_t len = 0;
  napi_get_value_string_utf8(env, argv[1], NULL, 0, &len);
  char *sql = (char *)malloc(len + 1);
  if (sql == NULL) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  napi_get_value_string_utf8(env, argv[1], sql, len + 1, &len);

  sqlite3_stmt *stmt = NULL;
  int rc = sqlite3_prepare_v2(h->db, sql, -1, &stmt, NULL);
  free(sql);
  if (rc != SQLITE_OK) return throw_sqlite(env, h->db, rc, "prepare failed");

  if (argc >= 3) {
    napi_valuetype given;
    napi_typeof(env, argv[2], &given);
    if (given != napi_undefined && given != napi_null) {
      char err[256];
      rc = bind_params(env, stmt, argv[2], err, sizeof err);
      if (rc != SQLITE_OK) {
        sqlite3_finalize(stmt);
        napi_throw_error(env, NULL, err);
        return NULL;
      }
    }
  }

  napi_value rows;
  napi_create_array(env, &rows);
  uint32_t row_index = 0;

  while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
    int columns = sqlite3_column_count(stmt);
    napi_value row;
    napi_create_array_with_length(env, (size_t)columns, &row);
    for (int c = 0; c < columns; c++) {
      napi_set_element(env, row, (uint32_t)c, read_column(env, stmt, c));
    }
    napi_set_element(env, rows, row_index++, row);
  }
  sqlite3_finalize(stmt);
  if (rc != SQLITE_DONE) return throw_sqlite(env, h->db, rc, "step failed");
  return rows;
}

static napi_value wj_run(napi_env env, napi_callback_info info) {
  size_t argc = 3;
  napi_value argv[3];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) {
    napi_throw_type_error(env, NULL, "expected (handle, sql[, params])");
    return NULL;
  }
  wj_handle *h = unwrap(env, argv[0]);
  if (h == NULL) return NULL;

  size_t len = 0;
  napi_get_value_string_utf8(env, argv[1], NULL, 0, &len);
  char *sql = (char *)malloc(len + 1);
  if (sql == NULL) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  napi_get_value_string_utf8(env, argv[1], sql, len + 1, &len);

  sqlite3_stmt *stmt = NULL;
  int rc = sqlite3_prepare_v2(h->db, sql, -1, &stmt, NULL);
  free(sql);
  if (rc != SQLITE_OK) return throw_sqlite(env, h->db, rc, "prepare failed");

  if (argc >= 3) {
    napi_valuetype given;
    napi_typeof(env, argv[2], &given);
    if (given != napi_undefined && given != napi_null) {
      char err[256];
      rc = bind_params(env, stmt, argv[2], err, sizeof err);
      if (rc != SQLITE_OK) {
        sqlite3_finalize(stmt);
        napi_throw_error(env, NULL, err);
        return NULL;
      }
    }
  }

  while ((rc = sqlite3_step(stmt)) == SQLITE_ROW) {
  }
  sqlite3_finalize(stmt);
  if (rc != SQLITE_DONE) return throw_sqlite(env, h->db, rc, "step failed");

  napi_value result, changes, rowid;
  napi_create_object(env, &result);
  napi_create_int64(env, sqlite3_changes64(h->db), &changes);
  napi_create_int64(env, sqlite3_last_insert_rowid(h->db), &rowid);
  napi_set_named_property(env, result, "changes", changes);
  napi_set_named_property(env, result, "lastInsertRowid", rowid);
  return result;
}

static napi_value wj_rekey(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2) {
    napi_throw_type_error(env, NULL, "expected (handle, key)");
    return NULL;
  }
  wj_handle *h = unwrap(env, argv[0]);
  if (h == NULL) return NULL;

  unsigned char key[WJ_DB_KEY_BYTES];
  if (!copy_bytes(env, argv[1], sizeof key, key)) {
    wj_wipe(key, sizeof key);
    napi_throw_type_error(env, NULL, "key must be a 32-byte Uint8Array");
    return NULL;
  }

  char key_hex[WJ_DB_KEY_BYTES * 2 + 1];
  char pragma[160];
  char *err = NULL;
  wj_hex(key, sizeof key, key_hex);
  snprintf(pragma, sizeof pragma, "PRAGMA rekey=\"x'%s'\"", key_hex);
  int rc = sqlite3_exec(h->db, pragma, NULL, NULL, &err);

  wj_wipe(pragma, sizeof pragma);
  wj_wipe(key_hex, sizeof key_hex);
  wj_wipe(key, sizeof key);

  if (rc != SQLITE_OK) {
    char message[512];
    snprintf(message, sizeof message, "rekey failed: %s (%d)",
             err != NULL ? err : sqlite3_errstr(rc), rc);
    sqlite3_free(err);
    napi_throw_error(env, NULL, message);
    return NULL;
  }
  sqlite3_free(err);

  napi_value out;
  napi_get_undefined(env, &out);
  return out;
}

static napi_value sizes_object(napi_env env, wj_handle *h) {
  wj_slot_sizes sizes;
  wj_mount_sizes(h->mount, &sizes);

  napi_value out, value;
  napi_create_object(env, &out);
  napi_create_int64(env, sizes.main, &value);
  napi_set_named_property(env, out, "dbSize", value);
  napi_create_int64(env, sizes.wal, &value);
  napi_set_named_property(env, out, "walSize", value);
  napi_create_int64(env, sizes.journal, &value);
  napi_set_named_property(env, out, "journalSize", value);
  napi_create_int32(env, wj_mount_stray_opens(h->mount), &value);
  napi_set_named_property(env, out, "strayOpens", value);
  napi_create_string_utf8(env, wj_mount_last_stray(h->mount), NAPI_AUTO_LENGTH, &value);
  napi_set_named_property(env, out, "lastStray", value);
  return out;
}

static napi_value wj_sizes(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected (handle)");
    return NULL;
  }
  wj_handle *h = unwrap(env, argv[0]);
  if (h == NULL) return NULL;
  return sizes_object(env, h);
}

static sqlite3_int64 pragma_int(sqlite3 *db, const char *sql) {
  sqlite3_stmt *stmt = NULL;
  sqlite3_int64 value = -1;
  if (sqlite3_prepare_v2(db, sql, -1, &stmt, NULL) == SQLITE_OK && sqlite3_step(stmt) == SQLITE_ROW) {
    value = sqlite3_column_int64(stmt, 0);
  }
  sqlite3_finalize(stmt);
  return value;
}

static napi_value wj_settle_length(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected (handle)");
    return NULL;
  }
  wj_handle *h = unwrap(env, argv[0]);
  if (h == NULL) return NULL;
  if (h->db == NULL || h->mount == NULL) {
    napi_throw_error(env, NULL, "settleLength on a closed mount");
    return NULL;
  }
  sqlite3_int64 pages = pragma_int(h->db, "PRAGMA page_count");
  sqlite3_int64 page_size = pragma_int(h->db, "PRAGMA page_size");
  if (pages < 0 || page_size <= 0) {
    napi_throw_error(env, NULL, "settleLength could not read the database's length");
    return NULL;
  }
  wj_mount_settle_main(h->mount, pages * page_size);

  napi_value out;
  napi_get_undefined(env, &out);
  return out;
}

/* Read the sizes after sqlite3_close. */
static napi_value wj_unmount(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_type_error(env, NULL, "expected (handle)");
    return NULL;
  }
  wj_handle *h = unwrap(env, argv[0]);
  if (h == NULL) return NULL;

  if (h->db != NULL) {
    int rc = sqlite3_close(h->db);
    if (rc != SQLITE_OK) return throw_sqlite(env, h->db, rc, "close failed");
    h->db = NULL;
  }
  napi_value out = h->mount != NULL ? sizes_object(env, h) : NULL;
  if (out == NULL) napi_get_undefined(env, &out);
  if (h->mount != NULL) {
    wj_mount_close(h->mount);
    h->mount = NULL;
  }
  return out;
}

static napi_value wj_disable_core_dumps_js(napi_env env, napi_callback_info info) {
  (void)info;
  wj_core_dump_status st = wj_disable_core_dumps();

  napi_value out, v;
  if (napi_create_object(env, &out) != napi_ok) {
    napi_throw_error(env, NULL, "failed to build result");
    return NULL;
  }

#define WJ_SET(name, expr)                                        \
  do {                                                            \
    if ((expr) != napi_ok ||                                      \
        napi_set_named_property(env, out, (name), v) != napi_ok) { \
      napi_throw_error(env, NULL, "failed to build result");      \
      return NULL;                                                \
    }                                                             \
  } while (0)

  WJ_SET("supported", napi_get_boolean(env, st.supported, &v));
  WJ_SET("disabled", napi_get_boolean(env, st.disabled, &v));
  WJ_SET("soft", napi_create_double(env, st.soft, &v));
  WJ_SET("hard", napi_create_double(env, st.hard, &v));
  WJ_SET("errno", napi_create_int32(env, st.err, &v));
  if (st.failed_call == NULL) {
    WJ_SET("failedCall", napi_get_null(env, &v));
  } else {
    WJ_SET("failedCall", napi_create_string_utf8(env, st.failed_call, NAPI_AUTO_LENGTH, &v));
  }

#undef WJ_SET
  return out;
}

static napi_value wj_secure_mem_js(napi_env env, napi_callback_info info, bool lock) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1) {
    napi_throw_error(env, NULL, "expected a TypedArray");
    return NULL;
  }

  bool is_typedarray = false;
  if (napi_is_typedarray(env, argv[0], &is_typedarray) != napi_ok || !is_typedarray) {
    napi_throw_error(env, NULL, "expected a TypedArray");
    return NULL;
  }

  napi_typedarray_type type;
  size_t length = 0;
  void *data = NULL;
  napi_value arraybuffer;
  size_t offset = 0;
  if (napi_get_typedarray_info(env, argv[0], &type, &length, &data, &arraybuffer, &offset) !=
      napi_ok) {
    napi_throw_error(env, NULL, "could not read the TypedArray");
    return NULL;
  }

  size_t bytes = length;
  if (type != napi_uint8_array && type != napi_uint8_clamped_array) {
    napi_throw_error(env, NULL, "expected a Uint8Array");
    return NULL;
  }

  wj_secure_mem_status st = lock ? wj_lock_pages(data, bytes) : wj_unlock_pages(data, bytes);

  napi_value out, v;
  if (napi_create_object(env, &out) != napi_ok) {
    napi_throw_error(env, NULL, "failed to build result");
    return NULL;
  }

#define WJ_SET(name, expr)                                        \
  do {                                                            \
    if ((expr) != napi_ok ||                                      \
        napi_set_named_property(env, out, (name), v) != napi_ok) { \
      napi_throw_error(env, NULL, "failed to build result");      \
      return NULL;                                                \
    }                                                             \
  } while (0)

  WJ_SET("supported", napi_get_boolean(env, st.supported, &v));
  WJ_SET("locked", napi_get_boolean(env, st.locked, &v));
  WJ_SET("errno", napi_create_int32(env, st.err, &v));
  if (st.failed_call == NULL) {
    WJ_SET("failedCall", napi_get_null(env, &v));
  } else {
    WJ_SET("failedCall", napi_create_string_utf8(env, st.failed_call, NAPI_AUTO_LENGTH, &v));
  }

#undef WJ_SET
  return out;
}

static int wj_fd_arg(napi_env env, napi_callback_info info, int32_t *fd) {
  size_t argc = 1;
  napi_value argv[1];
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1 ||
      napi_get_value_int32(env, argv[0], fd) != napi_ok) {
    napi_throw_type_error(env, NULL, "expected a file descriptor");
    return 0;
  }
  return 1;
}

static napi_value wj_nocow_set_js(napi_env env, napi_callback_info info) {
  int32_t fd;
  if (!wj_fd_arg(env, info, &fd)) return NULL;
  wj_nocow_result rc = wj_nocow_set(fd);
  const char *word = rc == WJ_NOCOW_SET ? "set" : rc == WJ_NOCOW_UNSUPPORTED ? "unsupported" : "failed";
  napi_value out;
  if (napi_create_string_utf8(env, word, NAPI_AUTO_LENGTH, &out) != napi_ok) return NULL;
  return out;
}

static napi_value wj_nocow_get_js(napi_env env, napi_callback_info info) {
  int32_t fd;
  if (!wj_fd_arg(env, info, &fd)) return NULL;
  napi_value out;
  if (napi_create_int32(env, wj_nocow_get(fd), &out) != napi_ok) return NULL;
  return out;
}

static int wj_path_arg(napi_env env, napi_value value, char **out) {
  size_t length = 0;
  *out = NULL;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok) return 0;
  *out = malloc(length + 1);
  if (*out == NULL) return 0;
  if (napi_get_value_string_utf8(env, value, *out, length + 1, &length) != napi_ok) {
    free(*out);
    *out = NULL;
    return 0;
  }
  return 1;
}

static napi_value wj_rename_replace_js(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  char *from = NULL;
  char *to = NULL;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 2 ||
      !wj_path_arg(env, argv[0], &from) || !wj_path_arg(env, argv[1], &to)) {
    free(from);
    napi_throw_type_error(env, NULL, "expected two paths");
    return NULL;
  }
  unsigned long error = 0;
  wj_rename_result rc = wj_rename_replace(from, to, &error);
  free(from);
  free(to);
  if (rc == WJ_RENAME_FAILED) {
    char message[64];
    snprintf(message, sizeof message, "rename refused: Windows error %lu", error);
    napi_throw_error(env, "WJ_RENAME_FAILED", message);
    return NULL;
  }
  napi_value out;
  if (napi_create_string_utf8(env, rc == WJ_RENAME_DONE ? "done" : "unsupported", NAPI_AUTO_LENGTH,
                              &out) != napi_ok)
    return NULL;
  return out;
}

static napi_value wj_exit_remove_js(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  char dir[4096];
  size_t length = 0;
  napi_value out;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1 ||
      napi_get_value_string_utf8(env, argv[0], dir, sizeof dir, &length) != napi_ok || length >= sizeof dir - 1) {
    napi_throw_type_error(env, NULL, "removeAtExit needs a path");
    return NULL;
  }
  wj_exit_remove_result rc = wj_exit_remove(dir);
  const char *word = rc == WJ_EXIT_REMOVE_SET ? "set" : rc == WJ_EXIT_REMOVE_UNSUPPORTED ? "unsupported" : "failed";
  if (napi_create_string_utf8(env, word, NAPI_AUTO_LENGTH, &out) != napi_ok) return NULL;
  return out;
}

static napi_value wj_clipboard_mark_js(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  size_t length = 0;
  if (napi_get_cb_info(env, info, &argc, argv, NULL, NULL) != napi_ok || argc < 1 ||
      napi_get_value_string_utf8(env, argv[0], NULL, 0, &length) != napi_ok) {
    napi_throw_type_error(env, NULL, "expected the copied text");
    return NULL;
  }
  char *text = malloc(length + 1);
  if (text == NULL) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  wj_clipboard_result rc = WJ_CLIPBOARD_FAILED;
  if (napi_get_value_string_utf8(env, argv[0], text, length + 1, &length) == napi_ok) {
    rc = wj_clipboard_mark_concealed(text, length);
  }
  wj_wipe(text, length + 1);
  free(text);
  const char *word = rc == WJ_CLIPBOARD_MARKED ? "marked"
                   : rc == WJ_CLIPBOARD_UNSUPPORTED ? "unsupported"
                   : rc == WJ_CLIPBOARD_CHANGED ? "changed"
                   : "failed";
  napi_value out;
  if (napi_create_string_utf8(env, word, NAPI_AUTO_LENGTH, &out) != napi_ok) return NULL;
  return out;
}

typedef struct {
  napi_deferred deferred;
  napi_async_work work;
  int cleared;
} wj_clear_task;

static void wj_clear_execute(napi_env env, void *data) {
  (void)env;
  ((wj_clear_task *)data)->cleared = wj_clipboard_clear_x11();
}

static void wj_clear_complete(napi_env env, napi_status status, void *data) {
  wj_clear_task *task = data;
  napi_value out;
  if (napi_get_boolean(env, status == napi_ok && task->cleared, &out) == napi_ok) {
    napi_resolve_deferred(env, task->deferred, out);
  }
  napi_delete_async_work(env, task->work);
  free(task);
}

static napi_value wj_clipboard_clear_x11_js(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value promise, name;
  wj_clear_task *task = calloc(1, sizeof *task);
  if (task == NULL) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }
  if (napi_create_promise(env, &task->deferred, &promise) != napi_ok) {
    free(task);
    napi_throw_error(env, NULL, "could not clear the clipboard");
    return NULL;
  }
  if (napi_create_string_utf8(env, "wj_clipboard_clear", NAPI_AUTO_LENGTH, &name) != napi_ok ||
      napi_create_async_work(env, NULL, name, wj_clear_execute, wj_clear_complete, task, &task->work) != napi_ok) {
    free(task);
    napi_throw_error(env, NULL, "could not clear the clipboard");
    return NULL;
  }
  if (napi_queue_async_work(env, task->work) != napi_ok) {
    napi_delete_async_work(env, task->work);
    free(task);
    napi_throw_error(env, NULL, "could not clear the clipboard");
    return NULL;
  }
  return promise;
}

static napi_value wj_lock_pages_js(napi_env env, napi_callback_info info) {
  return wj_secure_mem_js(env, info, true);
}

static napi_value wj_unlock_pages_js(napi_env env, napi_callback_info info) {
  return wj_secure_mem_js(env, info, false);
}

NAPI_MODULE_INIT() {
  const struct {
    const char *name;
    napi_callback fn;
  } exports_table[] = {
      {"register", wj_register},
      {"mount", wj_mount_js},
      {"exec", wj_exec},
      {"query", wj_query},
      {"run", wj_run},
      {"sizes", wj_sizes},
      {"settleLength", wj_settle_length},
      {"rekey", wj_rekey},
      {"unmount", wj_unmount},
      {"lockAcquire", wj_lock_acquire_js},
      {"lockRelease", wj_lock_release_js},
      {"disableCoreDumps", wj_disable_core_dumps_js},
      {"lockPages", wj_lock_pages_js},
      {"unlockPages", wj_unlock_pages_js},
      {"noCowSet", wj_nocow_set_js},
      {"noCowGet", wj_nocow_get_js},
      {"markClipboardConcealed", wj_clipboard_mark_js},
      {"clearClipboardThroughX11", wj_clipboard_clear_x11_js},
      {"removeAtExit", wj_exit_remove_js},
      {"renameReplace", wj_rename_replace_js},
  };

  for (size_t i = 0; i < sizeof exports_table / sizeof exports_table[0]; i++) {
    napi_value fn;
    if (napi_create_function(env, exports_table[i].name, NAPI_AUTO_LENGTH, exports_table[i].fn,
                             NULL, &fn) != napi_ok ||
        napi_set_named_property(env, exports, exports_table[i].name, fn) != napi_ok) {
      napi_throw_error(env, NULL, "failed to build exports");
      return NULL;
    }
  }
  napi_value hash;
  if (napi_create_string_utf8(env, WJ_SOURCE_HASH, NAPI_AUTO_LENGTH, &hash) != napi_ok ||
      napi_set_named_property(env, exports, "sourceHash", hash) != napi_ok) {
    napi_throw_error(env, NULL, "failed to build exports");
    return NULL;
  }
  return exports;
}
