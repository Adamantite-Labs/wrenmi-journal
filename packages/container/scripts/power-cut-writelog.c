#define _GNU_SOURCE
#include <dlfcn.h>
#include <fcntl.h>
#include <limits.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/types.h>
#include <sys/uio.h>
#include <unistd.h>

static pthread_mutex_t lock = PTHREAD_MUTEX_INITIALIZER;
static int log_fd = -1;
static char target[PATH_MAX];
static char marker[PATH_MAX];

static ssize_t (*real_pwrite64)(int, const void *, size_t, off_t);
static ssize_t (*real_pwrite)(int, const void *, size_t, off_t);
static ssize_t (*real_write)(int, const void *, size_t);
static ssize_t (*real_pwritev)(int, const struct iovec *, int, off_t);
static ssize_t (*real_pwritev2)(int, const struct iovec *, int, off_t, int);
static ssize_t (*real_writev)(int, const struct iovec *, int);
static int (*real_fsync)(int);
static int (*real_fdatasync)(int);

static void init(void) {
  static int done = 0;
  if (done) return;
  done = 1;
  real_pwrite64 = dlsym(RTLD_NEXT, "pwrite64");
  real_pwrite = dlsym(RTLD_NEXT, "pwrite");
  real_write = dlsym(RTLD_NEXT, "write");
  real_pwritev = dlsym(RTLD_NEXT, "pwritev");
  real_pwritev2 = dlsym(RTLD_NEXT, "pwritev2");
  real_writev = dlsym(RTLD_NEXT, "writev");
  real_fsync = dlsym(RTLD_NEXT, "fsync");
  real_fdatasync = dlsym(RTLD_NEXT, "fdatasync");
  const char *t = getenv("WJ_WL_TARGET");
  const char *m = getenv("WJ_WL_MARKER");
  const char *l = getenv("WJ_WL_LOG");
  if (t) snprintf(target, sizeof target, "%s", t);
  if (m) snprintf(marker, sizeof marker, "%s", m);
  if (l) log_fd = open(l, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
}

static char kind_of(int fd) {
  if (log_fd < 0 || fd == log_fd) return 0;
  char link[64], path[PATH_MAX];
  snprintf(link, sizeof link, "/proc/self/fd/%d", fd);
  ssize_t n = readlink(link, path, sizeof path - 1);
  if (n <= 0) return 0;
  path[n] = 0;
  if (target[0] && strcmp(path, target) == 0) return 'W';
  if (marker[0] && strcmp(path, marker) == 0) return 'M';
  return 0;
}

static void emit(char kind, uint64_t offset, const void *bytes, uint32_t length) {
  unsigned char head[13];
  head[0] = (unsigned char)kind;
  for (int i = 0; i < 8; i++) head[1 + i] = (unsigned char)(offset >> (8 * i));
  for (int i = 0; i < 4; i++) head[9 + i] = (unsigned char)(length >> (8 * i));
  real_write(log_fd, head, sizeof head);
  if (length > 0) real_write(log_fd, bytes, length);
}

static void emit_iov(char kind, uint64_t offset, const struct iovec *iov, int count, ssize_t written) {
  if (written <= 0) return;
  size_t total = (size_t)written;
  char *flat = malloc(total);
  if (flat == NULL) abort();
  size_t at = 0;
  for (int i = 0; i < count && at < total; i++) {
    size_t take = iov[i].iov_len < total - at ? iov[i].iov_len : total - at;
    memcpy(flat + at, iov[i].iov_base, take);
    at += take;
  }
  emit(kind, offset, flat, (uint32_t)total);
  free(flat);
}

static ssize_t logged_pwrite(ssize_t (*real)(int, const void *, size_t, off_t), int fd,
                             const void *buf, size_t count, off_t offset) {
  init();
  pthread_mutex_lock(&lock);
  char kind = kind_of(fd);
  ssize_t n = real(fd, buf, count, offset);
  if (kind && n > 0) emit(kind, (uint64_t)offset, buf, (uint32_t)n);
  pthread_mutex_unlock(&lock);
  return n;
}

ssize_t pwrite64(int fd, const void *buf, size_t count, off_t offset) {
  init();
  return logged_pwrite(real_pwrite64, fd, buf, count, offset);
}

ssize_t pwrite(int fd, const void *buf, size_t count, off_t offset) {
  init();
  return logged_pwrite(real_pwrite, fd, buf, count, offset);
}

ssize_t write(int fd, const void *buf, size_t count) {
  init();
  pthread_mutex_lock(&lock);
  char kind = kind_of(fd);
  off_t at = kind ? lseek(fd, 0, SEEK_CUR) : 0;
  ssize_t n = real_write(fd, buf, count);
  if (kind && n > 0) emit(kind, (uint64_t)(at < 0 ? 0 : at), buf, (uint32_t)n);
  pthread_mutex_unlock(&lock);
  return n;
}

ssize_t pwritev(int fd, const struct iovec *iov, int count, off_t offset) {
  init();
  pthread_mutex_lock(&lock);
  char kind = kind_of(fd);
  ssize_t n = real_pwritev(fd, iov, count, offset);
  if (kind) emit_iov(kind, (uint64_t)offset, iov, count, n);
  pthread_mutex_unlock(&lock);
  return n;
}

ssize_t pwritev2(int fd, const struct iovec *iov, int count, off_t offset, int flags) {
  init();
  pthread_mutex_lock(&lock);
  char kind = kind_of(fd);
  off_t at = offset;
  if (kind && offset == -1) at = lseek(fd, 0, SEEK_CUR);
  ssize_t n = real_pwritev2(fd, iov, count, offset, flags);
  if (kind) emit_iov(kind, (uint64_t)(at < 0 ? 0 : at), iov, count, n);
  pthread_mutex_unlock(&lock);
  return n;
}

ssize_t writev(int fd, const struct iovec *iov, int count) {
  init();
  pthread_mutex_lock(&lock);
  char kind = kind_of(fd);
  off_t at = kind ? lseek(fd, 0, SEEK_CUR) : 0;
  ssize_t n = real_writev(fd, iov, count);
  if (kind) emit_iov(kind, (uint64_t)(at < 0 ? 0 : at), iov, count, n);
  pthread_mutex_unlock(&lock);
  return n;
}

static int logged_sync(int (*real)(int), int fd) {
  init();
  pthread_mutex_lock(&lock);
  char kind = kind_of(fd);
  int rc = real(fd);
  if (kind == 'W' && rc == 0) emit('S', 0, NULL, 0);
  pthread_mutex_unlock(&lock);
  return rc;
}

int fsync(int fd) { return logged_sync(real_fsync, fd); }
int fdatasync(int fd) { return logged_sync(real_fdatasync, fd); }
