#include "wj_lock.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#  include <windows.h>
#else
#  include <fcntl.h>
#  include <sys/file.h>
#  include <unistd.h>
#endif

#define WJ_LOCK_MAX 16
#define WJ_LOCK_PATH_MAX 4096

struct wj_lock {
  int in_use;
  char path[WJ_LOCK_PATH_MAX];
#ifdef _WIN32
  HANDLE handle;
#else
  int fd;
#endif
};

static wj_lock g_locks[WJ_LOCK_MAX];

#ifdef _WIN32
#  define WJ_LOCK_BYTE_LOW 0x00000000u
#  define WJ_LOCK_BYTE_HIGH 0x40000000u
#endif

wj_lock_result wj_lock_acquire(const char *path, wj_lock **out) {
  if (path == NULL || out == NULL) return WJ_LOCK_CANTOPEN;
  if (strlen(path) >= WJ_LOCK_PATH_MAX) return WJ_LOCK_NOMEM;

  wj_lock *slot = NULL;
  for (int i = 0; i < WJ_LOCK_MAX; i++) {
    if (!g_locks[i].in_use) {
      slot = &g_locks[i];
      break;
    }
  }
  if (slot == NULL) return WJ_LOCK_NOMEM;

  memset(slot, 0, sizeof *slot);
  snprintf(slot->path, sizeof slot->path, "%s", path);

#ifdef _WIN32
  slot->handle = CreateFileA(path, GENERIC_READ | GENERIC_WRITE,
                             FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, NULL,
                             OPEN_EXISTING,
                             FILE_ATTRIBUTE_NORMAL, NULL);
  if (slot->handle == INVALID_HANDLE_VALUE) return WJ_LOCK_CANTOPEN;

  OVERLAPPED ov;
  memset(&ov, 0, sizeof ov);
  ov.Offset = WJ_LOCK_BYTE_LOW;
  ov.OffsetHigh = WJ_LOCK_BYTE_HIGH;
  if (!LockFileEx(slot->handle, LOCKFILE_EXCLUSIVE_LOCK | LOCKFILE_FAIL_IMMEDIATELY, 0, 1, 0,
                  &ov)) {
    CloseHandle(slot->handle);
    slot->handle = INVALID_HANDLE_VALUE;
    return WJ_LOCK_BUSY;
  }
#else
  slot->fd = open(path, O_RDWR | O_CLOEXEC);
  if (slot->fd < 0) return WJ_LOCK_CANTOPEN;

  if (flock(slot->fd, LOCK_EX | LOCK_NB) != 0) {
    close(slot->fd);
    slot->fd = -1;
    return WJ_LOCK_BUSY;
  }
#endif

  slot->in_use = 1;
  *out = slot;
  return WJ_LOCK_OK;
}

void wj_lock_release(wj_lock *lock) {
  if (lock == NULL || !lock->in_use) return;
#ifdef _WIN32
  if (lock->handle != INVALID_HANDLE_VALUE) {
    OVERLAPPED ov;
    memset(&ov, 0, sizeof ov);
    ov.Offset = WJ_LOCK_BYTE_LOW;
    ov.OffsetHigh = WJ_LOCK_BYTE_HIGH;
    UnlockFileEx(lock->handle, 0, 1, 0, &ov);
    CloseHandle(lock->handle);
    lock->handle = INVALID_HANDLE_VALUE;
  }
#else
  if (lock->fd >= 0) {
    flock(lock->fd, LOCK_UN);
    close(lock->fd);
    lock->fd = -1;
  }
#endif
  lock->in_use = 0;
  memset(lock->path, 0, sizeof lock->path);
}

int wj_lock_held(const char *path) {
  if (path == NULL) return 0;
  for (int i = 0; i < WJ_LOCK_MAX; i++) {
    if (g_locks[i].in_use && strcmp(g_locks[i].path, path) == 0) return 1;
  }
  return 0;
}
