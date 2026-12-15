#include "mem/wj_secure_mem.h"

#include <errno.h>
#include <stdint.h>
#include <string.h>

#if defined(_WIN32)
#include <windows.h>
#else
#include <sys/mman.h>
#include <unistd.h>
#endif

static bool page_range(void *addr, size_t len, void **out_addr, size_t *out_len) {
  if (addr == NULL || len == 0) return false;

#if defined(_WIN32)
  SYSTEM_INFO si;
  GetSystemInfo(&si);
  size_t page = (size_t)si.dwPageSize;
#else
  long sc = sysconf(_SC_PAGESIZE);
  if (sc <= 0) return false;
  size_t page = (size_t)sc;
#endif

  size_t start = (size_t)(uintptr_t)addr;
  size_t begin = start - (start % page);
  size_t end = start + len;
  if (end < start) return false;
  size_t aligned_end = end % page == 0 ? end : end + (page - (end % page));
  if (aligned_end < end) return false;

  *out_addr = (void *)(uintptr_t)begin;
  *out_len = aligned_end - begin;
  return true;
}

wj_secure_mem_status wj_lock_pages(void *addr, size_t len) {
  wj_secure_mem_status out;
  memset(&out, 0, sizeof out);
  out.supported = true;

  void *base;
  size_t span;
  if (!page_range(addr, len, &base, &span)) {
    out.locked = false;
    out.failed_call = "page_range";
    return out;
  }

#if defined(_WIN32)
  if (!VirtualLock(base, span)) {
    out.err = (int)GetLastError();
    out.failed_call = "VirtualLock";
    return out;
  }
#else
  if (mlock(base, span) != 0) {
    out.err = errno;
    out.failed_call = "mlock";
    return out;
  }
#endif

  out.locked = true;
  return out;
}

wj_secure_mem_status wj_unlock_pages(void *addr, size_t len) {
  wj_secure_mem_status out;
  memset(&out, 0, sizeof out);
  out.supported = true;

  void *base;
  size_t span;
  if (!page_range(addr, len, &base, &span)) {
    out.locked = false;
    out.failed_call = "page_range";
    return out;
  }

#if defined(_WIN32)
  if (!VirtualUnlock(base, span)) {
    out.err = (int)GetLastError();
    out.failed_call = "VirtualUnlock";
    return out;
  }
#else
  if (munlock(base, span) != 0) {
    out.err = errno;
    out.failed_call = "munlock";
    return out;
  }
#endif

  out.locked = true;
  return out;
}
