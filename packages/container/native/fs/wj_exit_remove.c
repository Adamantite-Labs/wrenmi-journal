#if !defined(_WIN32) && !defined(__APPLE__)
#define _XOPEN_SOURCE 700
#endif

#include "wj_exit_remove.h"

#if defined(_WIN32)

wj_exit_remove_result wj_exit_remove(const char *dir) {
  (void)dir;
  return WJ_EXIT_REMOVE_UNSUPPORTED;
}

#else

#include <ftw.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/stat.h>
#include <unistd.h>

static char *chosen;
static pid_t owner;
static int registered;

static int remove_one(const char *path, const struct stat *st, int type, struct FTW *at) {
  (void)st;
  (void)type;
  (void)at;
  (void)remove(path);
  return 0;
}

static void remove_chosen(void) {
  /* A forked child that exits must not take the directory of the process that forked it. */
  if (chosen == NULL || getpid() != owner) return;
  (void)nftw(chosen, remove_one, 16, FTW_DEPTH | FTW_PHYS | FTW_MOUNT);
}

wj_exit_remove_result wj_exit_remove(const char *dir) {
  struct stat st;
  if (dir == NULL || dir[0] != '/' || strcmp(dir, "/") == 0) return WJ_EXIT_REMOVE_FAILED;
  if (lstat(dir, &st) == 0 && !S_ISDIR(st.st_mode)) return WJ_EXIT_REMOVE_FAILED;
  char *copy = strdup(dir);
  if (copy == NULL) return WJ_EXIT_REMOVE_FAILED;
  if (!registered) {
    if (atexit(remove_chosen) != 0) {
      free(copy);
      return WJ_EXIT_REMOVE_FAILED;
    }
    registered = 1;
  }
  free(chosen);
  chosen = copy;
  owner = getpid();
  return WJ_EXIT_REMOVE_SET;
}

#endif
