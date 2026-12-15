/* A Wayland desktop takes a clipboard only from the window in front. It takes one from an X11
   program whatever is in front, so the clipboard is claimed there, holding nothing, then let go. */

#include "wj_clipboard_x11.h"

#if !defined(__linux__)

int wj_clipboard_clear_x11(void) { return 0; }

#else

#include <dlfcn.h>
#include <poll.h>
#include <stddef.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>

#define WJ_CLAIM_MS 700
/* The desktop asks what is offered, then records the owner. Letting go before that is missed. */
#define WJ_SETTLE_MS 150

/* libxcb's stable ABI, declared here so that building needs no X11 headers. */
typedef struct xcb_connection_t xcb_connection_t;
typedef struct { unsigned int sequence; } xcb_cookie;
typedef struct { uint32_t *data; int rem; int index; } xcb_screens;
typedef struct { uint8_t type, pad; uint16_t sequence; uint32_t length; uint32_t value; } xcb_reply;
typedef struct {
  uint8_t type, pad;
  uint16_t sequence;
  uint32_t time, owner, requestor, selection, target, property;
} xcb_request_event;
typedef struct {
  uint8_t type, pad;
  uint16_t sequence;
  uint32_t time, requestor, selection, target, property;
  uint8_t unused[8];
} xcb_notify_event;

#define XCB_SELECTION_REQUEST 30
#define XCB_SELECTION_NOTIFY 31
#define XCB_ATOM_ATOM 4
#define XCB_INPUT_ONLY 2

static struct {
  xcb_connection_t *(*connect)(const char *, int *);
  int (*has_error)(xcb_connection_t *);
  void (*disconnect)(xcb_connection_t *);
  const void *(*get_setup)(xcb_connection_t *);
  xcb_screens (*roots)(const void *);
  uint32_t (*generate_id)(xcb_connection_t *);
  xcb_cookie (*intern)(xcb_connection_t *, uint8_t, uint16_t, const char *);
  xcb_reply *(*intern_reply)(xcb_connection_t *, xcb_cookie, void **);
  xcb_cookie (*create_window)(xcb_connection_t *, uint8_t, uint32_t, uint32_t, int16_t, int16_t,
                              uint16_t, uint16_t, uint16_t, uint16_t, uint32_t, uint32_t, const void *);
  xcb_cookie (*set_owner)(xcb_connection_t *, uint32_t, uint32_t, uint32_t);
  xcb_cookie (*get_owner)(xcb_connection_t *, uint32_t);
  xcb_reply *(*get_owner_reply)(xcb_connection_t *, xcb_cookie, void **);
  xcb_cookie (*change_property)(xcb_connection_t *, uint8_t, uint32_t, uint32_t, uint32_t, uint8_t,
                                uint32_t, const void *);
  xcb_cookie (*send_event)(xcb_connection_t *, uint8_t, uint32_t, uint32_t, const char *);
  void *(*poll_event)(xcb_connection_t *);
  int (*fd)(xcb_connection_t *);
  int (*flush)(xcb_connection_t *);
} x;

static int wj_load(void) {
  static void *lib;
  if (lib != NULL) return 1;
  void *found = dlopen("libxcb.so.1", RTLD_NOW | RTLD_LOCAL);
  if (found == NULL) return 0;
  const struct { void *to; const char *name; } wanted[] = {
      {&x.connect, "xcb_connect"},
      {&x.has_error, "xcb_connection_has_error"},
      {&x.disconnect, "xcb_disconnect"},
      {&x.get_setup, "xcb_get_setup"},
      {&x.roots, "xcb_setup_roots_iterator"},
      {&x.generate_id, "xcb_generate_id"},
      {&x.intern, "xcb_intern_atom"},
      {&x.intern_reply, "xcb_intern_atom_reply"},
      {&x.create_window, "xcb_create_window"},
      {&x.set_owner, "xcb_set_selection_owner"},
      {&x.get_owner, "xcb_get_selection_owner"},
      {&x.get_owner_reply, "xcb_get_selection_owner_reply"},
      {&x.change_property, "xcb_change_property"},
      {&x.send_event, "xcb_send_event"},
      {&x.poll_event, "xcb_poll_for_event"},
      {&x.fd, "xcb_get_file_descriptor"},
      {&x.flush, "xcb_flush"},
  };
  for (size_t i = 0; i < sizeof wanted / sizeof wanted[0]; i++) {
    void *symbol = dlsym(found, wanted[i].name);
    if (symbol == NULL) {
      dlclose(found);
      return 0;
    }
    memcpy(wanted[i].to, &symbol, sizeof symbol);
  }
  lib = found;
  return 1;
}

static int64_t wj_now_ms(void) {
  struct timespec t;
  clock_gettime(CLOCK_MONOTONIC, &t);
  return (int64_t)t.tv_sec * 1000 + t.tv_nsec / 1000000;
}

static uint32_t wj_atom(xcb_connection_t *c, const char *name) {
  xcb_reply *reply = x.intern_reply(c, x.intern(c, 0, (uint16_t)strlen(name), name), NULL);
  uint32_t atom = reply == NULL ? 0 : reply->value;
  free(reply);
  return atom;
}

static uint32_t wj_owner(xcb_connection_t *c, uint32_t selection) {
  xcb_reply *reply = x.get_owner_reply(c, x.get_owner(c, selection), NULL);
  uint32_t owner = reply == NULL ? 0 : reply->value;
  free(reply);
  return owner;
}

/* Answers what is offered with a type of text, and any request for the text with nothing. */
static void wj_answer(xcb_connection_t *c, const xcb_request_event *asked, uint32_t targets, uint32_t utf8) {
  uint32_t property = asked->property != 0 ? asked->property : asked->target;
  if (asked->target == targets) {
    const uint32_t offered[2] = {targets, utf8};
    x.change_property(c, 0, asked->requestor, property, XCB_ATOM_ATOM, 32, 2, offered);
  } else if (asked->target == utf8) {
    x.change_property(c, 0, asked->requestor, property, utf8, 8, 0, "");
  } else {
    property = 0;
  }
  xcb_notify_event told;
  memset(&told, 0, sizeof told);
  told.type = XCB_SELECTION_NOTIFY;
  told.time = asked->time;
  told.requestor = asked->requestor;
  told.selection = asked->selection;
  told.target = asked->target;
  told.property = property;
  x.send_event(c, 0, asked->requestor, 0, (const char *)&told);
  x.flush(c);
}

static int wj_clear_on(xcb_connection_t *c) {
  xcb_screens screens = x.roots(x.get_setup(c));
  if (screens.rem < 1) return 0;
  const uint32_t root = screens.data[0];
  const uint32_t clipboard = wj_atom(c, "CLIPBOARD");
  const uint32_t targets = wj_atom(c, "TARGETS");
  const uint32_t utf8 = wj_atom(c, "UTF8_STRING");
  if (clipboard == 0 || targets == 0 || utf8 == 0) return 0;

  const uint32_t window = x.generate_id(c);
  x.create_window(c, 0, window, root, 0, 0, 1, 1, 0, XCB_INPUT_ONLY, 0, 0, NULL);
  x.set_owner(c, window, clipboard, 0);
  if (wj_owner(c, clipboard) != window) return 0;

  int asked = 0;
  int64_t until = wj_now_ms() + WJ_CLAIM_MS;
  for (;;) {
    x.flush(c);
    xcb_request_event *event;
    while ((event = x.poll_event(c)) != NULL) {
      if ((event->type & 0x7f) == XCB_SELECTION_REQUEST) {
        wj_answer(c, event, targets, utf8);
        if (!asked && event->target == targets) {
          asked = 1;
          until = wj_now_ms() + WJ_SETTLE_MS;
        }
      }
      free(event);
    }
    if (x.has_error(c)) return 0;
    const int64_t left = until - wj_now_ms();
    if (left <= 0) break;
    struct pollfd ready = {x.fd(c), POLLIN, 0};
    (void)poll(&ready, 1, (int)left);
  }

  /* Somebody else's copy in the meantime is theirs to keep. */
  if (wj_owner(c, clipboard) == window) {
    x.set_owner(c, 0, clipboard, 0);
    (void)wj_owner(c, clipboard);
  }
  return asked && !x.has_error(c);
}

int wj_clipboard_clear_x11(void) {
  if (!wj_load()) return 0;
  xcb_connection_t *c = x.connect(NULL, NULL);
  if (c == NULL) return 0;
  const int cleared = x.has_error(c) ? 0 : wj_clear_on(c);
  x.disconnect(c);
  return cleared;
}

#endif
