#ifndef WJ_EXIT_REMOVE_H
#define WJ_EXIT_REMOVE_H

typedef enum {
  WJ_EXIT_REMOVE_SET = 0,
  WJ_EXIT_REMOVE_UNSUPPORTED = 1,
  WJ_EXIT_REMOVE_FAILED = 2
} wj_exit_remove_result;

/* Removes the directory when this process exits, after Chromium has written its last files. */
wj_exit_remove_result wj_exit_remove(const char *dir);

#endif
