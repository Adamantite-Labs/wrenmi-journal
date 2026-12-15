#include "proc/wj_core_dumps.h"

#include <errno.h>
#include <string.h>

#if defined(_WIN32)

wj_core_dump_status wj_disable_core_dumps(void) {
  wj_core_dump_status out;
  memset(&out, 0, sizeof out);
  out.supported = false;
  out.disabled = false;
  out.soft = -1;
  out.hard = -1;
  out.err = 0;
  out.failed_call = NULL;
  return out;
}

#else

#include <sys/resource.h>
#include <sys/time.h>

static double limit_to_double(rlim_t v) { return v == RLIM_INFINITY ? -1.0 : (double)v; }

wj_core_dump_status wj_disable_core_dumps(void) {
  wj_core_dump_status out;
  memset(&out, 0, sizeof out);
  out.supported = true;
  out.soft = -1;
  out.hard = -1;

  struct rlimit zero;
  zero.rlim_cur = 0;
  zero.rlim_max = 0;

  if (setrlimit(RLIMIT_CORE, &zero) != 0) {
    out.err = errno;
    out.failed_call = "setrlimit";
    return out;
  }

  struct rlimit observed;
  if (getrlimit(RLIMIT_CORE, &observed) != 0) {
    out.err = errno;
    out.failed_call = "getrlimit";
    return out;
  }

  out.soft = limit_to_double(observed.rlim_cur);
  out.hard = limit_to_double(observed.rlim_max);
  out.disabled = observed.rlim_cur == 0 && observed.rlim_max == 0;
  return out;
}

#endif
