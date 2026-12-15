#import <AppKit/AppKit.h>

#include "wj_clipboard.h"

static NSString *const WJ_CONCEALED_TYPE = @"org.nspasteboard.ConcealedType";

wj_clipboard_result wj_clipboard_mark_concealed(const char *text, size_t length) {
  @autoreleasepool {
    NSString *expected = [[[NSString alloc] initWithBytes:text length:length encoding:NSUTF8StringEncoding] autorelease];
    if (expected == nil) return WJ_CLIPBOARD_FAILED;

    NSPasteboard *board = [NSPasteboard generalPasteboard];
    NSString *now = [board stringForType:NSPasteboardTypeString];
    if (now == nil || ![now isEqualToString:expected]) return WJ_CLIPBOARD_CHANGED;

    [board addTypes:@[ WJ_CONCEALED_TYPE ] owner:nil];
    static const unsigned char one = 1;
    if (![board setData:[NSData dataWithBytes:&one length:1] forType:WJ_CONCEALED_TYPE]) return WJ_CLIPBOARD_FAILED;

    NSString *after = [board stringForType:NSPasteboardTypeString];
    BOOL marked = [[board types] containsObject:WJ_CONCEALED_TYPE];
    return (marked && after != nil && [after isEqualToString:expected]) ? WJ_CLIPBOARD_MARKED : WJ_CLIPBOARD_FAILED;
  }
}
