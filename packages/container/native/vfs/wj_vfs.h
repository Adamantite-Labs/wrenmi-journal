#ifndef WJ_VFS_H
#define WJ_VFS_H

#include "sqlite3.h"
#include "wj_region.h"

typedef struct {
  sqlite3_int64 region_offset;
  sqlite3_int64 meta_bytes;
  sqlite3_int64 main_bytes;
  sqlite3_int64 wal_bytes;
  sqlite3_int64 journal_bytes;
} wj_slot_geometry;

typedef struct {
  sqlite3_int64 main;
  sqlite3_int64 wal;
  sqlite3_int64 journal;
} wj_slot_sizes;

typedef struct wj_mount wj_mount;

int wj_vfs_register(const char *name, int make_default);

int wj_mount_open(const char *container_path, int slot, const wj_slot_geometry *geometry,
                  const wj_slot_sizes *sizes, const unsigned char *region_keys, wj_mount **out);

void wj_mount_sizes(const wj_mount *mount, wj_slot_sizes *out);

void wj_mount_settle_main(wj_mount *mount, sqlite3_int64 bytes);

const char *wj_mount_filename(const wj_mount *mount);

void wj_mount_close(wj_mount *mount);

int wj_mount_stray_opens(const wj_mount *mount);

const char *wj_mount_last_stray(const wj_mount *mount);

#endif
