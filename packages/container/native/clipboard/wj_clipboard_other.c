#include "wj_clipboard.h"

wj_clipboard_result wj_clipboard_mark_concealed(const char *text, size_t length) {
  (void)text;
  (void)length;
  return WJ_CLIPBOARD_UNSUPPORTED;
}
