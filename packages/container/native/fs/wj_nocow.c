#include "wj_nocow.h"

#if defined(__linux__)
#include <errno.h>
#include <linux/fs.h>
#include <sys/ioctl.h>

static int unsupported(int err) { return err == ENOTTY || err == EOPNOTSUPP || err == EINVAL || err == ENOSYS; }

wj_nocow_result wj_nocow_set(int fd) {
  int flags = 0;
  if (ioctl(fd, FS_IOC_GETFLAGS, &flags) != 0) return unsupported(errno) ? WJ_NOCOW_UNSUPPORTED : WJ_NOCOW_FAILED;
  if (flags & FS_NOCOW_FL) return WJ_NOCOW_SET;
  flags |= FS_NOCOW_FL;
  if (ioctl(fd, FS_IOC_SETFLAGS, &flags) != 0) return unsupported(errno) ? WJ_NOCOW_UNSUPPORTED : WJ_NOCOW_FAILED;
  int after = 0;
  if (ioctl(fd, FS_IOC_GETFLAGS, &after) != 0) return WJ_NOCOW_FAILED;
  return (after & FS_NOCOW_FL) ? WJ_NOCOW_SET : WJ_NOCOW_UNSUPPORTED;
}

int wj_nocow_get(int fd) {
  int flags = 0;
  if (ioctl(fd, FS_IOC_GETFLAGS, &flags) != 0) return -1;
  return (flags & FS_NOCOW_FL) ? 1 : 0;
}

#else

wj_nocow_result wj_nocow_set(int fd) {
  (void)fd;
  return WJ_NOCOW_UNSUPPORTED;
}

int wj_nocow_get(int fd) {
  (void)fd;
  return -1;
}

#endif
