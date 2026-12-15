#include "wj_vfs.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef _WIN32
#  include <io.h>
#  include <fcntl.h>
#  include <share.h>
#  include <sys/stat.h>
#  define WJ_OPEN_RW(path, fd) _sopen_s(&(fd), (path), _O_RDWR | _O_BINARY | _O_NOINHERIT, _SH_DENYNO, _S_IREAD | _S_IWRITE)
#else
#  include <fcntl.h>
#  include <unistd.h>
#endif

static int wj_io_open(const char *path) {
#ifdef _WIN32
  int fd = -1;
  if (WJ_OPEN_RW(path, fd) != 0) return -1;
  return fd;
#else
  return open(path, O_RDWR | O_CLOEXEC);
#endif
}

static void wj_io_close(int fd) {
#ifdef _WIN32
  _close(fd);
#else
  close(fd);
#endif
}

static sqlite3_int64 wj_io_pread(int fd, void *dst, sqlite3_int64 n, sqlite3_int64 at) {
#ifdef _WIN32
  if (_lseeki64(fd, at, SEEK_SET) < 0) return -1;
  return _read(fd, dst, (unsigned int)n);
#else
  return pread(fd, dst, (size_t)n, (off_t)at);
#endif
}

static sqlite3_int64 wj_io_pwrite(int fd, const void *src, sqlite3_int64 n, sqlite3_int64 at) {
#ifdef _WIN32
  if (_lseeki64(fd, at, SEEK_SET) < 0) return -1;
  return _write(fd, src, (unsigned int)n);
#else
  return pwrite(fd, src, (size_t)n, (off_t)at);
#endif
}

static int wj_io_sync(int fd) {
#ifdef _WIN32
  return _commit(fd);
#elif defined(__APPLE__)
  if (fcntl(fd, F_FULLFSYNC) == 0) return 0;
  return fsync(fd);
#else
  return fsync(fd);
#endif
}

typedef enum { WJ_MAIN = 0, WJ_WAL = 1, WJ_JOURNAL = 2 } wj_kind;

#define WJ_MAX_MOUNTS 64
#define WJ_NAME_MAX 64

struct wj_mount {
  int in_use;
  int slot;
  int established;
  int main_settled;
  char path[4096];
  char filename[WJ_NAME_MAX];
  wj_slot_geometry geometry;
  wj_slot_sizes sizes;
  wj_region_cipher cipher;
  unsigned char p1mask[8];
  int p1masked;
  int stray;
  char last_stray[256];
};

static wj_mount g_mounts[WJ_MAX_MOUNTS];
static sqlite3_vfs *g_base;

typedef struct {
  sqlite3_file base;
  int fd;
  wj_mount *mount;
  wj_kind kind;
  sqlite3_int64 data;
  sqlite3_int64 cap;
} wj_file;

static wj_mount *mount_for(const char *name) {
  if (name == NULL) return NULL;
  for (int i = 0; i < WJ_MAX_MOUNTS; i++) {
    if (!g_mounts[i].in_use) continue;
    size_t n = strlen(g_mounts[i].filename);
    if (strncmp(name, g_mounts[i].filename, n) == 0) return &g_mounts[i];
  }
  return NULL;
}

static wj_kind kind_of_name(const char *name) {
  if (strstr(name, "-wal") != NULL) return WJ_WAL;
  if (strstr(name, "-journal") != NULL) return WJ_JOURNAL;
  return WJ_MAIN;
}

static sqlite3_int64 *size_slot(wj_mount *m, wj_kind kind) {
  switch (kind) {
    case WJ_WAL: return &m->sizes.wal;
    case WJ_JOURNAL: return &m->sizes.journal;
    default: return &m->sizes.main;
  }
}

static sqlite3_int64 reported_size(const wj_file *f) {
  wj_mount *m = f->mount;
  if (f->kind == WJ_JOURNAL || !m->established) return *size_slot(m, f->kind);
  if (f->kind == WJ_MAIN && m->main_settled) return *size_slot(m, f->kind);
  return f->cap;
}

static void sub_region(const wj_slot_geometry *g, wj_kind kind, sqlite3_int64 *data,
                       sqlite3_int64 *cap) {
  sqlite3_int64 base = g->region_offset + g->meta_bytes;
  switch (kind) {
    case WJ_WAL:
      *data = base + g->main_bytes;
      *cap = g->wal_bytes;
      break;
    case WJ_JOURNAL:
      *data = base + g->main_bytes + g->wal_bytes;
      *cap = g->journal_bytes;
      break;
    default:
      *data = base;
      *cap = g->main_bytes;
      break;
  }
}

#define WJ_BOUNCE_STACK 4160

static int ciphered(const wj_file *f) {
  return f->mount->cipher.enabled && f->kind != WJ_MAIN;
}

static sqlite3_int64 block_floor(sqlite3_int64 v) { return v - (v % WJ_REGION_BLOCK); }
static sqlite3_int64 block_ceil(sqlite3_int64 v) {
  sqlite3_int64 r = v % WJ_REGION_BLOCK;
  return r == 0 ? v : v + (WJ_REGION_BLOCK - r);
}

static void scrub(int fd, sqlite3_int64 at, sqlite3_int64 bytes) {
  unsigned char noise[4096];
  while (bytes > 0) {
    sqlite3_int64 n = bytes < (sqlite3_int64)sizeof noise ? bytes : (sqlite3_int64)sizeof noise;
    sqlite3_randomness((int)n, noise);
    if (wj_io_pwrite(fd, noise, n, at) != n) return;
    at += n;
    bytes -= n;
  }
}

static int wjClose(sqlite3_file *p) {
  wj_file *f = (wj_file *)p;
  if (f->fd >= 0) {
    wj_io_close(f->fd);
    f->fd = -1;
  }
  return SQLITE_OK;
}

#define WJ_P1_FROM 16
#define WJ_P1_TO 24
#define WJ_P1_MASK_KIND 3
static const unsigned char WJ_P1_CLEAR[8] = {0x10, 0x00, 0x02, 0x02, 0x50, 0x40, 0x20, 0x20};

static int p1_overlap(sqlite3_int64 ofst, sqlite3_int64 n, sqlite3_int64 *from, sqlite3_int64 *to) {
  sqlite3_int64 a = ofst > WJ_P1_FROM ? ofst : WJ_P1_FROM;
  sqlite3_int64 b = ofst + n < WJ_P1_TO ? ofst + n : WJ_P1_TO;
  if (a >= b) return 0;
  *from = a;
  *to = b;
  return 1;
}

static void page1_header_read(const wj_file *f, unsigned char *buf, sqlite3_int64 ofst, sqlite3_int64 n) {
  sqlite3_int64 a, b;
  if (f->kind != WJ_MAIN || !p1_overlap(ofst, n, &a, &b)) return;
  for (sqlite3_int64 i = a; i < b; i++) {
    unsigned char *byte = buf + (i - ofst);
    if (f->mount->established) *byte = WJ_P1_CLEAR[i - WJ_P1_FROM];
    else if (f->mount->p1masked) *byte ^= f->mount->p1mask[i - WJ_P1_FROM];
  }
}

static int wjRead(sqlite3_file *p, void *dst, int amt, sqlite3_int64 ofst) {
  wj_file *f = (wj_file *)p;
  sqlite3_int64 size = reported_size(f);

  if (ofst >= size) {
    memset(dst, 0, (size_t)amt);
    return SQLITE_IOERR_SHORT_READ;
  }
  sqlite3_int64 avail = size - ofst;
  sqlite3_int64 want = amt <= avail ? amt : avail;

  if (!ciphered(f)) {
    sqlite3_int64 got = wj_io_pread(f->fd, dst, want, f->data + ofst);
    if (got < 0) return SQLITE_IOERR_READ;
    page1_header_read(f, dst, ofst, got);
    if (got < amt) {
      memset((char *)dst + got, 0, (size_t)(amt - got));
      return SQLITE_IOERR_SHORT_READ;
    }
    return SQLITE_OK;
  }

  sqlite3_int64 a0 = block_floor(ofst);
  sqlite3_int64 a1 = block_ceil(ofst + want);
  sqlite3_int64 span = a1 - a0;

  unsigned char stackbuf[WJ_BOUNCE_STACK];
  unsigned char *bounce = stackbuf;
  if (span > (sqlite3_int64)sizeof stackbuf) {
    bounce = sqlite3_malloc64((sqlite3_uint64)span);
    if (bounce == NULL) return SQLITE_NOMEM;
  }

  int rc = SQLITE_OK;
  if (wj_io_pread(f->fd, bounce, span, f->data + a0) < span) {
    rc = SQLITE_IOERR_READ;
  } else {
    wj_region_apply(&f->mount->cipher, (int)f->kind, bounce, span, a0, 1);
    memcpy(dst, bounce + (ofst - a0), (size_t)want);
    if (want < amt) {
      memset((char *)dst + want, 0, (size_t)(amt - want));
      rc = SQLITE_IOERR_SHORT_READ;
    }
  }
  if (bounce != stackbuf) sqlite3_free(bounce);
  return rc;
}

static int read_block(const wj_file *f, unsigned char *block, sqlite3_int64 at) {
  if (wj_io_pread(f->fd, block, WJ_REGION_BLOCK, f->data + at) < WJ_REGION_BLOCK) return SQLITE_IOERR_READ;
  wj_region_apply(&f->mount->cipher, (int)f->kind, block, WJ_REGION_BLOCK, at, 1);
  return SQLITE_OK;
}

static int wjWrite(sqlite3_file *p, const void *src, int amt, sqlite3_int64 ofst) {
  wj_file *f = (wj_file *)p;

  /* A slot must never write into the next one. */
  if (ofst + amt > f->cap) return SQLITE_FULL;

  sqlite3_int64 m0, m1;
  if (f->kind == WJ_MAIN && f->mount->p1masked && p1_overlap(ofst, amt, &m0, &m1)) {
    unsigned char stackbuf[WJ_BOUNCE_STACK];
    unsigned char *copy = stackbuf;
    if (amt > (int)sizeof stackbuf) {
      copy = sqlite3_malloc64((sqlite3_uint64)amt);
      if (copy == NULL) return SQLITE_NOMEM;
    }
    memcpy(copy, src, (size_t)amt);
    for (sqlite3_int64 i = m0; i < m1; i++) copy[i - ofst] ^= f->mount->p1mask[i - WJ_P1_FROM];
    sqlite3_int64 wrote = wj_io_pwrite(f->fd, copy, amt, f->data + ofst);
    if (copy != stackbuf) sqlite3_free(copy);
    if (wrote != amt) return SQLITE_IOERR_WRITE;
  } else if (!ciphered(f)) {
    if (wj_io_pwrite(f->fd, src, amt, f->data + ofst) != amt) return SQLITE_IOERR_WRITE;
  } else {
    sqlite3_int64 a0 = block_floor(ofst);
    sqlite3_int64 a1 = block_ceil(ofst + amt);
    sqlite3_int64 span = a1 - a0;

    unsigned char stackbuf[WJ_BOUNCE_STACK];
    unsigned char *bounce = stackbuf;
    if (span > (sqlite3_int64)sizeof stackbuf) {
      bounce = sqlite3_malloc64((sqlite3_uint64)span);
      if (bounce == NULL) return SQLITE_NOMEM;
    }

    /* Only the first and the last block hold bytes this write keeps. */
    int rc = SQLITE_OK;
    int head = a0 != ofst;
    int tail = a1 != ofst + amt && !(head && span == WJ_REGION_BLOCK);
    if (head) rc = read_block(f, bounce, a0);
    if (rc == SQLITE_OK && tail) rc = read_block(f, bounce + (span - WJ_REGION_BLOCK), a1 - WJ_REGION_BLOCK);
    if (rc == SQLITE_OK) {
      memcpy(bounce + (ofst - a0), src, (size_t)amt);
      wj_region_apply(&f->mount->cipher, (int)f->kind, bounce, span, a0, 0);
      if (wj_io_pwrite(f->fd, bounce, span, f->data + a0) != span) rc = SQLITE_IOERR_WRITE;
    }
    if (bounce != stackbuf) sqlite3_free(bounce);
    if (rc != SQLITE_OK) return rc;
  }

  sqlite3_int64 *size = size_slot(f->mount, f->kind);
  if (ofst + amt > *size) *size = ofst + amt;
  return SQLITE_OK;
}

#define WJ_WAL_MAGIC 0x377f0682u

/* True when this mount wrote no log and the area does not begin as one: SQLite reads it as empty. */
static int log_absent(wj_mount *m, int fd, wj_kind kind, sqlite3_int64 data) {
  unsigned char head[WJ_REGION_BLOCK];
  if (kind != WJ_WAL || *size_slot(m, kind) != 0) return 0;
  if (wj_io_pread(fd, head, (sqlite3_int64)sizeof head, data) != (sqlite3_int64)sizeof head) return 0;
  wj_region_apply(&m->cipher, (int)kind, head, (long long)sizeof head, 0, 1);
  unsigned magic = ((unsigned)head[0] << 24) | ((unsigned)head[1] << 16) | ((unsigned)head[2] << 8) |
                   (unsigned)head[3];
  return (magic & 0xFFFFFFFEu) != WJ_WAL_MAGIC;
}

#define WJ_WAL_HEADER 32
#define WJ_WAL_FRAME (24 + 4096)

/* Where the frames a killed session left end. They follow one another from the start of the area,
   and this mount knows only how far its own writes reached. */
static sqlite3_int64 frames_end(wj_mount *m, int fd, sqlite3_int64 data, sqlite3_int64 cap, sqlite3_int64 from) {
  const unsigned long pages = (unsigned long)(m->geometry.main_bytes / 4096);
  sqlite3_int64 end = from;
  sqlite3_int64 at = from <= WJ_WAL_HEADER
                         ? WJ_WAL_HEADER
                         : WJ_WAL_HEADER + ((from - WJ_WAL_HEADER + WJ_WAL_FRAME - 1) / WJ_WAL_FRAME) * WJ_WAL_FRAME;
  unsigned char block[WJ_REGION_BLOCK];
  for (; at + WJ_WAL_FRAME <= cap; at += WJ_WAL_FRAME) {
    sqlite3_int64 start = block_floor(at);
    if (wj_io_pread(fd, block, (sqlite3_int64)sizeof block, data + start) != (sqlite3_int64)sizeof block) break;
    wj_region_apply(&m->cipher, (int)WJ_WAL, block, (long long)sizeof block, start, 1);
    const unsigned char *h = block + (at - start);
    unsigned long page = ((unsigned long)h[0] << 24) | ((unsigned long)h[1] << 16) | ((unsigned long)h[2] << 8) | h[3];
    unsigned long size = ((unsigned long)h[4] << 24) | ((unsigned long)h[5] << 16) | ((unsigned long)h[6] << 8) | h[7];
    /* A frame names a page of this database and a database size. Noise rarely does, and then only more noise is written. */
    if (page == 0 || page > pages || size > pages) break;
    end = at + WJ_WAL_FRAME;
  }
  return end;
}

static void discard(wj_mount *m, int fd, wj_kind kind, sqlite3_int64 data, sqlite3_int64 cap) {
  if (kind == WJ_MAIN) {
    unsigned char noise[32];
    sqlite3_randomness((int)sizeof noise, noise);
    wj_io_pwrite(fd, noise, (sqlite3_int64)sizeof noise, data);
    return;
  }
  /* A session that wrote nothing changes no byte of the file. */
  if (log_absent(m, fd, kind, data)) return;
  sqlite3_int64 used = *size_slot(m, kind);
  if (used < 32) used = 32;
  if (kind == WJ_WAL) used = frames_end(m, fd, data, cap, used);
  if (used > cap) used = cap;
  scrub(fd, data, used);
}

static int wjTruncate(sqlite3_file *p, sqlite3_int64 bytes) {
  wj_file *f = (wj_file *)p;
  if (bytes > f->cap) return SQLITE_FULL;
  sqlite3_int64 *size = size_slot(f->mount, f->kind);
  if (bytes == 0) {
    discard(f->mount, f->fd, f->kind, f->data, f->cap);
  } else if (f->kind == WJ_MAIN && bytes < *size) {
    /* The pages a shorter database leaves behind still open with its key. */
    scrub(f->fd, f->data + bytes, *size - bytes);
  }
  *size = bytes;
  return SQLITE_OK;
}

static int wjSync(sqlite3_file *p, int flags) {
  (void)flags;
  return wj_io_sync(((wj_file *)p)->fd) == 0 ? SQLITE_OK : SQLITE_IOERR_FSYNC;
}

static int wjFileSize(sqlite3_file *p, sqlite3_int64 *out) {
  wj_file *f = (wj_file *)p;
  *out = reported_size(f);
  return SQLITE_OK;
}

static int wjLock(sqlite3_file *p, int level) { (void)p; (void)level; return SQLITE_OK; }
static int wjUnlock(sqlite3_file *p, int level) { (void)p; (void)level; return SQLITE_OK; }
static int wjCheckReservedLock(sqlite3_file *p, int *out) { (void)p; *out = 0; return SQLITE_OK; }
static int wjFileControl(sqlite3_file *p, int op, void *arg) {
  (void)p; (void)op; (void)arg;
  return SQLITE_NOTFOUND;
}
static int wjSectorSize(sqlite3_file *p) { (void)p; return 4096; }
static int wjDeviceCharacteristics(sqlite3_file *p) { (void)p; return 0; }

static const sqlite3_io_methods WJ_IO_METHODS = {
    1, wjClose, wjRead, wjWrite, wjTruncate, wjSync, wjFileSize,
    wjLock, wjUnlock, wjCheckReservedLock, wjFileControl,
    wjSectorSize, wjDeviceCharacteristics,
    0, 0, 0, 0, 0, 0,
};

static int wjOpen(sqlite3_vfs *vfs, const char *name, sqlite3_file *p, int flags, int *outFlags) {
  (void)vfs;
  wj_file *f = (wj_file *)p;
  memset(f, 0, sizeof *f);
  f->fd = -1;

  wj_mount *m = mount_for(name);
  if (m == NULL) return SQLITE_CANTOPEN;

  wj_kind kind;
  if (flags & SQLITE_OPEN_MAIN_DB) {
    kind = WJ_MAIN;
  } else if (flags & SQLITE_OPEN_WAL) {
    kind = WJ_WAL;
  } else if (flags & SQLITE_OPEN_MAIN_JOURNAL) {
    kind = WJ_JOURNAL;
  } else {
    m->stray++;
    snprintf(m->last_stray, sizeof m->last_stray, "%s (flags=0x%x)", name, flags);
    return SQLITE_CANTOPEN;
  }

  f->fd = wj_io_open(m->path);
  if (f->fd < 0) return SQLITE_CANTOPEN;

  f->mount = m;
  f->kind = kind;
  sub_region(&m->geometry, kind, &f->data, &f->cap);
  f->base.pMethods = &WJ_IO_METHODS;
  if (outFlags != NULL) *outFlags = flags;
  return SQLITE_OK;
}

static int wjDelete(sqlite3_vfs *vfs, const char *name, int sync) {
  (void)vfs;
  (void)sync;
  wj_mount *m = mount_for(name);
  if (m == NULL) return SQLITE_OK;

  wj_kind kind = kind_of_name(name);
  sqlite3_int64 data = 0, cap = 0;
  sub_region(&m->geometry, kind, &data, &cap);
  int fd = wj_io_open(m->path);
  if (fd >= 0) {
    discard(m, fd, kind, data, cap);
    wj_io_close(fd);
  }
  *size_slot(m, kind) = 0;
  return SQLITE_OK;
}

static int wjAccess(sqlite3_vfs *vfs, const char *name, int flags, int *out) {
  (void)vfs;
  *out = 0;
  wj_mount *m = mount_for(name);
  if (m == NULL) return SQLITE_OK;

  if (flags == SQLITE_ACCESS_READWRITE || flags == SQLITE_ACCESS_READ) {
    *out = 1;
    return SQLITE_OK;
  }

  wj_kind kind = kind_of_name(name);
  if (kind != WJ_JOURNAL && m->established) {
    *out = 1;
    return SQLITE_OK;
  }
  *out = *size_slot(m, kind) > 0;
  return SQLITE_OK;
}

static int wjFullPathname(sqlite3_vfs *vfs, const char *in, int n, char *out) {
  (void)vfs;
  snprintf(out, (size_t)n, "%s", in);
  return SQLITE_OK;
}

/* Use g_base: sqlite3_vfs_find(NULL) can return this VFS. */
static int wjRandomness(sqlite3_vfs *v, int n, char *out) {
  (void)v;
  return g_base->xRandomness(g_base, n, out);
}
static int wjSleep(sqlite3_vfs *v, int us) {
  (void)v;
  return g_base->xSleep(g_base, us);
}
static int wjCurrentTime(sqlite3_vfs *v, double *out) {
  (void)v;
  return g_base->xCurrentTime(g_base, out);
}
static int wjGetLastError(sqlite3_vfs *v, int n, char *out) {
  (void)v; (void)n; (void)out;
  return 0;
}

static sqlite3_vfs WJ_VFS = {
    3, sizeof(wj_file), 512, 0, "wrenmi", 0,
    wjOpen, wjDelete, wjAccess, wjFullPathname,
    0, 0, 0, 0,
    wjRandomness, wjSleep, wjCurrentTime, wjGetLastError,
    0, 0, 0,
};

int wj_vfs_register(const char *name, int make_default) {
  if (name != NULL) WJ_VFS.zName = name;
  if (g_base == NULL) {
    g_base = sqlite3_vfs_find(NULL);
    if (g_base == NULL || g_base == &WJ_VFS) return SQLITE_ERROR;
  }
  return sqlite3_vfs_register(&WJ_VFS, make_default);
}

int wj_mount_open(const char *container_path, int slot, const wj_slot_geometry *geometry,
                  const wj_slot_sizes *sizes, const unsigned char *region_keys, wj_mount **out) {
  if (container_path == NULL || geometry == NULL || sizes == NULL || out == NULL) {
    return SQLITE_MISUSE;
  }
  if (geometry->main_bytes <= 0 || geometry->wal_bytes <= 0 || geometry->journal_bytes <= 0) {
    return SQLITE_MISUSE;
  }
  if (sizes->main > geometry->main_bytes || sizes->wal > geometry->wal_bytes ||
      sizes->journal > geometry->journal_bytes) {
    return SQLITE_MISUSE;
  }

  for (int i = 0; i < WJ_MAX_MOUNTS; i++) {
    if (g_mounts[i].in_use) continue;
    wj_mount *m = &g_mounts[i];
    memset(m, 0, sizeof *m);
    m->in_use = 1;
    m->slot = slot;
    snprintf(m->path, sizeof m->path, "%s", container_path);
    snprintf(m->filename, sizeof m->filename, "wj-%d-%d", i, slot);
    m->geometry = *geometry;
    m->sizes = *sizes;
    wj_region_init(&m->cipher, region_keys);
    if (m->cipher.enabled) {
      unsigned char block[WJ_REGION_BLOCK];
      memset(block, 0, sizeof block);
      wj_region_apply(&m->cipher, WJ_P1_MASK_KIND, block, (long long)sizeof block, 0, 0);
      memcpy(m->p1mask, block, sizeof m->p1mask);
      m->p1masked = 1;
    }
    m->established = sizes->main > 0;
    *out = m;
    return SQLITE_OK;
  }
  return SQLITE_NOMEM;
}

void wj_mount_sizes(const wj_mount *mount, wj_slot_sizes *out) { *out = mount->sizes; }
void wj_mount_settle_main(wj_mount *mount, sqlite3_int64 bytes) {
  if (mount == NULL || bytes < 0 || bytes > mount->geometry.main_bytes) return;
  /* Shorter than when it was last closed: it was shortened and the process died before the old pages went. */
  if (mount->established && bytes > 0 && bytes < mount->sizes.main) {
    sqlite3_int64 data = 0, cap = 0;
    sub_region(&mount->geometry, WJ_MAIN, &data, &cap);
    int fd = wj_io_open(mount->path);
    if (fd >= 0) {
      scrub(fd, data + bytes, mount->sizes.main - bytes);
      wj_io_sync(fd);
      wj_io_close(fd);
    }
  }
  mount->sizes.main = bytes;
  mount->main_settled = 1;
}
const char *wj_mount_filename(const wj_mount *mount) { return mount->filename; }
void wj_mount_close(wj_mount *mount) {
  if (mount == NULL) return;
  wj_region_wipe(&mount->cipher);
  memset(mount->p1mask, 0, sizeof mount->p1mask);
  mount->p1masked = 0;
  mount->in_use = 0;
}
int wj_mount_stray_opens(const wj_mount *mount) { return mount->stray; }
const char *wj_mount_last_stray(const wj_mount *mount) { return mount->last_stray; }
