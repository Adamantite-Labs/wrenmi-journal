#ifndef WJ_CORE_DUMPS_H
#define WJ_CORE_DUMPS_H

#include <stdbool.h>

typedef struct {
  bool supported;
  bool disabled;
  double soft;
  double hard;
  int err;
  const char *failed_call;
} wj_core_dump_status;

wj_core_dump_status wj_disable_core_dumps(void);

#endif
