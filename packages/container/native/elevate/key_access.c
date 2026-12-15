#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <stdlib.h>
#include <string.h>
#include <wchar.h>

#include "wj_product.h"

#define WJ_PIPE_HEX 32
#define WJ_TOKEN_HEX 64

static int wj_all_hex(const wchar_t *s, size_t n) {
  if (wcslen(s) != n) return 0;
  for (size_t i = 0; i < n; i++) {
    wchar_t c = s[i];
    if (!((c >= L'0' && c <= L'9') || (c >= L'a' && c <= L'f'))) return 0;
  }
  return 1;
}

static int wj_all_digits(const wchar_t *s) {
  size_t n = wcslen(s);
  if (n == 0 || n > 10) return 0;
  for (size_t i = 0; i < n; i++)
    if (s[i] < L'0' || s[i] > L'9') return 0;
  return 1;
}

static size_t wj_env_copy(wchar_t *block, size_t at, size_t cap, const wchar_t *name) {
  wchar_t value[1024];
  DWORD n = GetEnvironmentVariableW(name, value, (DWORD)(sizeof(value) / sizeof(value[0])));
  if (n == 0 || n >= sizeof(value) / sizeof(value[0])) return at;
  int written = _snwprintf_s(block + at, cap - at, _TRUNCATE, L"%s=%s", name, value);
  return written < 0 ? at : at + (size_t)written + 1;
}

static size_t wj_env_set(wchar_t *block, size_t at, size_t cap, const wchar_t *pair) {
  int written = _snwprintf_s(block + at, cap - at, _TRUNCATE, L"%s", pair);
  return written < 0 ? at : at + (size_t)written + 1;
}

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE previous, PWSTR line, int show) {
  (void)instance;
  (void)previous;
  (void)line;
  (void)show;
  SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);

  int argc = 0;
  wchar_t **argv = CommandLineToArgvW(GetCommandLineW(), &argc);
#ifdef WJ_KEY_ACCESS_DEV
  if (argv == NULL || argc != 7) return 2;
#else
  if (argv == NULL || argc != 5) return 2;
#endif
  if (!wj_all_hex(argv[1], WJ_PIPE_HEX) || !wj_all_hex(argv[2], WJ_TOKEN_HEX) ||
      !wj_all_hex(argv[3], WJ_TOKEN_HEX) || !wj_all_digits(argv[4]))
    return 2;

  wchar_t exe[MAX_PATH * 2], script[MAX_PATH * 2], dir[MAX_PATH * 2];
#ifdef WJ_KEY_ACCESS_DEV
  if (wcslen(argv[5]) >= MAX_PATH * 2 || wcslen(argv[6]) >= MAX_PATH * 2) return 2;
  wcscpy_s(exe, MAX_PATH * 2, argv[5]);
  wcscpy_s(script, MAX_PATH * 2, argv[6]);
  wcscpy_s(dir, MAX_PATH * 2, exe);
  wchar_t *cut = wcsrchr(dir, L'\\');
  if (cut == NULL) return 2;
  *cut = 0;
#else
  DWORD n = GetModuleFileNameW(NULL, dir, MAX_PATH * 2);
  if (n == 0 || n >= MAX_PATH * 2) return 2;
  wchar_t *cut = wcsrchr(dir, L'\\');
  if (cut == NULL) return 2;
  *cut = 0;
  if (_snwprintf_s(exe, MAX_PATH * 2, _TRUNCATE, L"%s\\%s", dir, WJ_PROGRAM) < 0) return 2;
  if (_snwprintf_s(script, MAX_PATH * 2, _TRUNCATE, L"%s\\resources\\app.asar\\apps\\desktop\\dist\\key-helper.js",
                   dir) < 0)
    return 2;
#endif
  if (GetFileAttributesW(exe) == INVALID_FILE_ATTRIBUTES) return 3;

  wchar_t command[MAX_PATH * 6];
  if (_snwprintf_s(command, sizeof(command) / sizeof(command[0]), _TRUNCATE, L"\"%s\" \"%s\" %s %s %s %s", exe,
                   script, argv[1], argv[2], argv[3], argv[4]) < 0)
    return 2;

  static wchar_t env[8192];
  size_t at = 0, cap = sizeof(env) / sizeof(env[0]) - 1;
  at = wj_env_copy(env, at, cap, L"SystemRoot");
  at = wj_env_copy(env, at, cap, L"windir");
  at = wj_env_copy(env, at, cap, L"SystemDrive");
  at = wj_env_copy(env, at, cap, L"TEMP");
  at = wj_env_copy(env, at, cap, L"TMP");
  wchar_t root[MAX_PATH];
  if (GetEnvironmentVariableW(L"SystemRoot", root, MAX_PATH) > 0) {
    wchar_t path[MAX_PATH * 2 + 16];
    _snwprintf_s(path, sizeof(path) / sizeof(path[0]), _TRUNCATE, L"PATH=%s\\System32;%s", root, root);
    at = wj_env_set(env, at, cap, path);
  }
  at = wj_env_set(env, at, cap, L"ELECTRON_RUN_AS_NODE=1");
  env[at] = 0;

  STARTUPINFOW si;
  PROCESS_INFORMATION pi;
  memset(&si, 0, sizeof(si));
  si.cb = sizeof(si);
  memset(&pi, 0, sizeof(pi));
  if (!CreateProcessW(exe, command, NULL, NULL, FALSE, CREATE_NO_WINDOW | CREATE_UNICODE_ENVIRONMENT, env, dir, &si,
                      &pi))
    return 4;
  CloseHandle(pi.hThread);
  CloseHandle(pi.hProcess);
  LocalFree(argv);
  return 0;
}
