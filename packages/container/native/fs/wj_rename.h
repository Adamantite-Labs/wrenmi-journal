#ifndef WJ_RENAME_H
#define WJ_RENAME_H

typedef enum {
  WJ_RENAME_DONE = 0,
  WJ_RENAME_UNSUPPORTED = 1,
  WJ_RENAME_FAILED = 2
} wj_rename_result;

wj_rename_result wj_rename_replace(const char *from, const char *to, unsigned long *error);

#endif
