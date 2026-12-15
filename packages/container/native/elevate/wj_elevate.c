#ifdef _WIN32

#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <objbase.h>
#include <shellapi.h>
#include <stdlib.h>
#include <string.h>

#include <node_api.h>

#include "wj_elevate.h"

static int wj_is_elevated(void) {
  HANDLE token = NULL;
  TOKEN_ELEVATION elevation;
  DWORD size = 0;
  int result = 0;
  if (!OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &token)) return 0;
  if (GetTokenInformation(token, TokenElevation, &elevation, sizeof(elevation), &size))
    result = elevation.TokenIsElevated != 0;
  CloseHandle(token);
  return result;
}

static napi_value wj_elevated_js(napi_env env, napi_callback_info info) {
  (void)info;
  napi_value out;
  napi_get_boolean(env, wj_is_elevated(), &out);
  return out;
}

typedef struct {
  wchar_t *file;
  wchar_t *parameters;
  DWORD error;
  DWORD pid;
  napi_deferred deferred;
  napi_async_work work;
} wj_launch;

static wchar_t *wj_wide(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, NULL, 0, &length) != napi_ok || length == 0 || length > 32767)
    return NULL;
  char *utf8 = malloc(length + 1);
  if (utf8 == NULL) return NULL;
  napi_get_value_string_utf8(env, value, utf8, length + 1, &length);
  int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, (int)length, NULL, 0);
  wchar_t *wide = n > 0 ? calloc((size_t)n + 1, sizeof(wchar_t)) : NULL;
  if (wide != NULL) MultiByteToWideChar(CP_UTF8, 0, utf8, (int)length, wide, n);
  free(utf8);
  return wide;
}

static void wj_launch_free(wj_launch *l) {
  if (l == NULL) return;
  free(l->file);
  free(l->parameters);
  free(l);
}

static void wj_launch_execute(napi_env env, void *data) {
  (void)env;
  wj_launch *l = data;
  HRESULT com = CoInitializeEx(NULL, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE);
  SHELLEXECUTEINFOW sei;
  memset(&sei, 0, sizeof(sei));
  sei.cbSize = sizeof(sei);
  sei.fMask = SEE_MASK_NOCLOSEPROCESS | SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
  sei.lpVerb = L"runas";
  sei.lpFile = l->file;
  sei.lpParameters = l->parameters;
  sei.nShow = SW_HIDE;
  if (ShellExecuteExW(&sei)) {
    l->error = 0;
    l->pid = sei.hProcess != NULL ? GetProcessId(sei.hProcess) : 0;
    if (sei.hProcess != NULL) CloseHandle(sei.hProcess);
  } else {
    l->error = GetLastError();
    if (l->error == 0) l->error = ERROR_GEN_FAILURE;
  }
  if (SUCCEEDED(com)) CoUninitialize();
}

static void wj_launch_complete(napi_env env, napi_status status, void *data) {
  (void)status;
  wj_launch *l = data;
  if (l->error == 0) {
    napi_value pid;
    napi_create_uint32(env, l->pid, &pid);
    napi_resolve_deferred(env, l->deferred, pid);
  } else {
    napi_value message, code, error, winerror;
    const char *name = l->error == ERROR_CANCELLED ? "WJ_ELEVATION_REFUSED" : "WJ_ELEVATION_FAILED";
    napi_create_string_utf8(env,
                            l->error == ERROR_CANCELLED ? "Windows' permission was not given"
                                                        : "Windows could not start the key helper",
                            NAPI_AUTO_LENGTH, &message);
    napi_create_string_utf8(env, name, NAPI_AUTO_LENGTH, &code);
    napi_create_error(env, code, message, &error);
    napi_create_uint32(env, l->error, &winerror);
    napi_set_named_property(env, error, "winError", winerror);
    napi_reject_deferred(env, l->deferred, error);
  }
  napi_delete_async_work(env, l->work);
  wj_launch_free(l);
}

static napi_value wj_launch_elevated_js(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2], promise, resource;
  napi_get_cb_info(env, info, &argc, argv, NULL, NULL);
  wj_launch *l = calloc(1, sizeof(*l));
  if (l == NULL || argc < 2 || (l->file = wj_wide(env, argv[0])) == NULL ||
      (l->parameters = wj_wide(env, argv[1])) == NULL) {
    wj_launch_free(l);
    napi_throw_type_error(env, NULL, "launchElevated(file, parameters)");
    return NULL;
  }
  napi_create_promise(env, &l->deferred, &promise);
  napi_create_string_utf8(env, "wrenmi:launchElevated", NAPI_AUTO_LENGTH, &resource);
  napi_create_async_work(env, NULL, resource, wj_launch_execute, wj_launch_complete, l, &l->work);
  napi_queue_async_work(env, l->work);
  return promise;
}

void wj_elevate_register(napi_env env, napi_value exports) {
  napi_property_descriptor props[] = {
      {"elevated", NULL, wj_elevated_js, NULL, NULL, NULL, napi_default, NULL},
      {"launchElevated", NULL, wj_launch_elevated_js, NULL, NULL, NULL, napi_default, NULL},
  };
  napi_define_properties(env, exports, sizeof(props) / sizeof(props[0]), props);
}

#endif
