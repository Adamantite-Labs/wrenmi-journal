#ifndef WJ_CLIPBOARD_X11_H
#define WJ_CLIPBOARD_X11_H

/* Empties the clipboard of a Wayland desktop through its X11 server. Returns 1 once it has let go
   of a clipboard the desktop took from it, 0 otherwise. Blocks for up to a second. */
int wj_clipboard_clear_x11(void);

#endif
