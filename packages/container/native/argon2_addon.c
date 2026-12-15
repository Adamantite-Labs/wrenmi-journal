#include <stdlib.h>
#include <string.h>

#include <node_api.h>

#include "argon2.h"

#define WJ_CHECK(env, call)                                    \
  do {                                                         \
    if ((call) != napi_ok) {                                   \
      napi_throw_error((env), NULL, "napi call failed");       \
      return NULL;                                             \
    }                                                          \
  } while (0)

typedef struct {
  uint8_t *password;
  size_t password_len;
  uint8_t *salt;
  size_t salt_len;
  uint32_t m_cost_kib;
  uint32_t t_cost;
  uint32_t parallelism;
  uint32_t out_len;
  uint8_t *out;
  int rc;

  napi_deferred deferred;
  napi_async_work work;
} wj_argon2_task;

static void wj_task_free(wj_argon2_task *task) {
  if (task == NULL) return;
  if (task->password != NULL) {
    memset(task->password, 0, task->password_len);
    free(task->password);
  }
  free(task->salt);
  if (task->out != NULL) {
    memset(task->out, 0, task->out_len);
    free(task->out);
  }
  free(task);
}

static void wj_execute(napi_env env, void *data) {
  (void)env;
  wj_argon2_task *task = (wj_argon2_task *)data;
  task->rc = argon2id_hash_raw(task->t_cost, task->m_cost_kib, task->parallelism,
                               task->password, task->password_len, task->salt,
                               task->salt_len, task->out, task->out_len);
}

static void wj_complete(napi_env env, napi_status status, void *data) {
  wj_argon2_task *task = (wj_argon2_task *)data;

  if (status == napi_ok && task->rc == ARGON2_OK) {
    napi_value result;
    void *buffer = NULL;
    if (napi_create_arraybuffer(env, task->out_len, &buffer, &result) == napi_ok) {
      memcpy(buffer, task->out, task->out_len);
      napi_value view;
      if (napi_create_typedarray(env, napi_uint8_array, task->out_len, result, 0, &view) == napi_ok) {
        napi_resolve_deferred(env, task->deferred, view);
      } else {
        napi_value err;
        napi_create_string_utf8(env, "failed to allocate result view", NAPI_AUTO_LENGTH, &err);
        napi_reject_deferred(env, task->deferred, err);
      }
    } else {
      napi_value err;
      napi_create_string_utf8(env, "failed to allocate result buffer", NAPI_AUTO_LENGTH, &err);
      napi_reject_deferred(env, task->deferred, err);
    }
  } else {
    const char *message = (status != napi_ok) ? "argon2 async work was cancelled"
                                              : argon2_error_message(task->rc);
    napi_value err_msg, err;
    napi_create_string_utf8(env, message, NAPI_AUTO_LENGTH, &err_msg);
    napi_create_error(env, NULL, err_msg, &err);
    napi_reject_deferred(env, task->deferred, err);
  }

  napi_delete_async_work(env, task->work);
  wj_task_free(task);
}

static bool wj_copy_bytes(napi_env env, napi_value value, uint8_t **out, size_t *out_len) {
  bool is_typedarray = false;
  if (napi_is_typedarray(env, value, &is_typedarray) != napi_ok || !is_typedarray) return false;

  napi_typedarray_type type;
  size_t length = 0;
  void *data = NULL;
  if (napi_get_typedarray_info(env, value, &type, &length, &data, NULL, NULL) != napi_ok) return false;
  if (type != napi_uint8_array) return false;

  *out = (uint8_t *)malloc(length == 0 ? 1 : length);
  if (*out == NULL) return false;
  if (length > 0) memcpy(*out, data, length);
  *out_len = length;
  return true;
}

static napi_value wj_argon2id(napi_env env, napi_callback_info info) {
  size_t argc = 6;
  napi_value argv[6];
  WJ_CHECK(env, napi_get_cb_info(env, info, &argc, argv, NULL, NULL));

  if (argc < 6) {
    napi_throw_type_error(env, NULL, "expected (password, salt, m, t, p, dkLen)");
    return NULL;
  }

  wj_argon2_task *task = (wj_argon2_task *)calloc(1, sizeof(wj_argon2_task));
  if (task == NULL) {
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }

  if (!wj_copy_bytes(env, argv[0], &task->password, &task->password_len) ||
      !wj_copy_bytes(env, argv[1], &task->salt, &task->salt_len)) {
    wj_task_free(task);
    napi_throw_type_error(env, NULL, "password and salt must be Uint8Array");
    return NULL;
  }

  if (napi_get_value_uint32(env, argv[2], &task->m_cost_kib) != napi_ok ||
      napi_get_value_uint32(env, argv[3], &task->t_cost) != napi_ok ||
      napi_get_value_uint32(env, argv[4], &task->parallelism) != napi_ok ||
      napi_get_value_uint32(env, argv[5], &task->out_len) != napi_ok) {
    wj_task_free(task);
    napi_throw_type_error(env, NULL, "m, t, p and dkLen must be unsigned integers");
    return NULL;
  }

  if (task->out_len == 0) {
    wj_task_free(task);
    napi_throw_range_error(env, NULL, "dkLen must be greater than zero");
    return NULL;
  }

  task->out = (uint8_t *)calloc(task->out_len, 1);
  if (task->out == NULL) {
    wj_task_free(task);
    napi_throw_error(env, NULL, "out of memory");
    return NULL;
  }

  napi_value promise;
  if (napi_create_promise(env, &task->deferred, &promise) != napi_ok) {
    wj_task_free(task);
    napi_throw_error(env, NULL, "failed to create promise");
    return NULL;
  }

  napi_value name;
  napi_create_string_utf8(env, "wrenmi:argon2id", NAPI_AUTO_LENGTH, &name);
  if (napi_create_async_work(env, NULL, name, wj_execute, wj_complete, task, &task->work) != napi_ok ||
      napi_queue_async_work(env, task->work) != napi_ok) {
    wj_task_free(task);
    napi_throw_error(env, NULL, "failed to queue argon2 work");
    return NULL;
  }

  return promise;
}

static napi_value wj_build_variant(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value result;
#if defined(WJ_ARGON2_OPT)
  const char *variant = "opt";
#else
  const char *variant = "ref";
#endif
  WJ_CHECK(env, napi_create_string_utf8(env, variant, NAPI_AUTO_LENGTH, &result));
  return result;
}

NAPI_MODULE_INIT() {
  napi_value fn;

  if (napi_create_function(env, "argon2id", NAPI_AUTO_LENGTH, wj_argon2id, NULL, &fn) != napi_ok ||
      napi_set_named_property(env, exports, "argon2id", fn) != napi_ok) {
    napi_throw_error(env, NULL, "failed to export argon2id");
    return NULL;
  }

  if (napi_create_function(env, "buildVariant", NAPI_AUTO_LENGTH, wj_build_variant, NULL, &fn) != napi_ok ||
      napi_set_named_property(env, exports, "buildVariant", fn) != napi_ok) {
    napi_throw_error(env, NULL, "failed to export buildVariant");
    return NULL;
  }

  napi_value hash;
  if (napi_create_string_utf8(env, WJ_SOURCE_HASH, NAPI_AUTO_LENGTH, &hash) != napi_ok ||
      napi_set_named_property(env, exports, "sourceHash", hash) != napi_ok) {
    napi_throw_error(env, NULL, "failed to export sourceHash");
    return NULL;
  }

  return exports;
}
