#ifndef WJ_SECURE_MEM_H
#define WJ_SECURE_MEM_H

#include <stdbool.h>
#include <stddef.h>

typedef struct {
  bool supported;
  bool locked;
  int err;
  const char *failed_call;
} wj_secure_mem_status;

wj_secure_mem_status wj_lock_pages(void *addr, size_t len);

wj_secure_mem_status wj_unlock_pages(void *addr, size_t len);

#endif
