#ifndef WJ_NOCOW_H
#define WJ_NOCOW_H

typedef enum {
  WJ_NOCOW_SET = 0,
  WJ_NOCOW_UNSUPPORTED = 1,
  WJ_NOCOW_FAILED = 2
} wj_nocow_result;

wj_nocow_result wj_nocow_set(int fd);

int wj_nocow_get(int fd);

#endif
