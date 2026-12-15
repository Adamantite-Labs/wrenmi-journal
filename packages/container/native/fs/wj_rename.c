#include "wj_rename.h"

#ifdef _WIN32
#  define WIN32_LEAN_AND_MEAN
#  include <windows.h>
#  include <stddef.h>
#  include <stdlib.h>
#  include <string.h>
#  include <wchar.h>

typedef struct {
  DWORD Flags;
  HANDLE RootDirectory;
  DWORD FileNameLength;
  WCHAR FileName[1];
} wj_rename_info;

#  define WJ_FILE_RENAME_INFO_EX 22
#  define WJ_RENAME_REPLACE_IF_EXISTS 0x00000001
#  define WJ_RENAME_POSIX_SEMANTICS 0x00000002

static WCHAR *wj_wide(const char *utf8) {
  int n = MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, NULL, 0);
  if (n <= 0) return NULL;
  WCHAR *out = malloc((size_t)n * sizeof(WCHAR));
  if (out != NULL && MultiByteToWideChar(CP_UTF8, MB_ERR_INVALID_CHARS, utf8, -1, out, n) != n) {
    free(out);
    out = NULL;
  }
  return out;
}

wj_rename_result wj_rename_replace(const char *from, const char *to, unsigned long *error) {
  *error = 0;
  WCHAR *wfrom = wj_wide(from);
  WCHAR *wto = wj_wide(to);
  wj_rename_info *info = NULL;
  wj_rename_result rc = WJ_RENAME_FAILED;
  HANDLE h = INVALID_HANDLE_VALUE;

  if (wfrom == NULL || wto == NULL) {
    *error = ERROR_NO_UNICODE_TRANSLATION;
    goto done;
  }

  h = CreateFileW(wfrom, DELETE | GENERIC_WRITE,
                  FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL, OPEN_EXISTING,
                  FILE_ATTRIBUTE_NORMAL, NULL);
  if (h == INVALID_HANDLE_VALUE) {
    *error = GetLastError();
    goto done;
  }

  size_t name_bytes = wcslen(wto) * sizeof(WCHAR);
  size_t size = offsetof(wj_rename_info, FileName) + name_bytes + sizeof(WCHAR);
  info = calloc(1, size);
  if (info == NULL) {
    *error = ERROR_NOT_ENOUGH_MEMORY;
    goto done;
  }
  info->Flags = WJ_RENAME_REPLACE_IF_EXISTS | WJ_RENAME_POSIX_SEMANTICS;
  info->RootDirectory = NULL;
  info->FileNameLength = (DWORD)name_bytes;
  memcpy(info->FileName, wto, name_bytes);

  if (!SetFileInformationByHandle(h, (FILE_INFO_BY_HANDLE_CLASS)WJ_FILE_RENAME_INFO_EX, info,
                                  (DWORD)size)) {
    *error = GetLastError();
    rc = (*error == ERROR_INVALID_PARAMETER || *error == ERROR_NOT_SUPPORTED ||
          *error == ERROR_INVALID_FUNCTION)
             ? WJ_RENAME_UNSUPPORTED
             : WJ_RENAME_FAILED;
    goto done;
  }

  FlushFileBuffers(h);
  rc = WJ_RENAME_DONE;

done:
  if (h != INVALID_HANDLE_VALUE) CloseHandle(h);
  free(info);
  free(wfrom);
  free(wto);
  return rc;
}

#else

wj_rename_result wj_rename_replace(const char *from, const char *to, unsigned long *error) {
  (void)from;
  (void)to;
  *error = 0;
  return WJ_RENAME_UNSUPPORTED;
}

#endif
