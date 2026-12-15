#ifndef WJ_CLIPBOARD_H
#define WJ_CLIPBOARD_H

#include <stddef.h>

typedef enum {
  WJ_CLIPBOARD_MARKED = 0,
  WJ_CLIPBOARD_UNSUPPORTED = 1,
  WJ_CLIPBOARD_CHANGED = 2,
  WJ_CLIPBOARD_FAILED = 3
} wj_clipboard_result;

wj_clipboard_result wj_clipboard_mark_concealed(const char *text, size_t length);

#endif
