#ifndef WJ_LOCK_H
#define WJ_LOCK_H

typedef struct wj_lock wj_lock;

typedef enum {
  WJ_LOCK_OK = 0,
  WJ_LOCK_BUSY = 1,
  WJ_LOCK_CANTOPEN = 2,
  WJ_LOCK_NOMEM = 3,
} wj_lock_result;

wj_lock_result wj_lock_acquire(const char *path, wj_lock **out);

void wj_lock_release(wj_lock *lock);

int wj_lock_held(const char *path);

#endif
