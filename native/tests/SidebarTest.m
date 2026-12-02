#import "../Sidebar.m"
#include <assert.h>
static void verify(NSWindow *window, NSView *original) {
    assert(window.contentView==original);
    N2SidebarMaterial *material=currentMaterial;
    assert(material && material.superview==original.superview);
    assert(![original.subviews containsObject:material]);
    assert(material.autoresizingMask==(NSViewHeightSizable|NSViewMaxXMargin));
    NSRect strip=original.bounds;strip.size.width=MIN(244,NSWidth(strip));
    assert(NSEqualRects(material.frame,[original convertRect:strip toView:original.superview]));
    NSArray *siblings=original.superview.subviews;
    assert([siblings indexOfObjectIdenticalTo:material]<[siblings indexOfObjectIdenticalTo:original]);
    assert([material hitTest:NSZeroPoint]==nil);
}
@interface FlippedView : NSView @end
@implementation FlippedView
- (BOOL)isFlipped {return YES;}
@end
int main(void) { @autoreleasepool {
    [NSApplication sharedApplication];
    for (Class type in @[NSView.class,FlippedView.class]) {
        NSWindow *window=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,960,680)
            styleMask:NSWindowStyleMaskTitled|NSWindowStyleMaskResizable backing:NSBackingStoreBuffered defer:NO];
        window.releasedWhenClosed=NO;
        NSView *original=[[type alloc] initWithFrame:NSMakeRect(0,0,960,680)];
        window.contentView=original;
        n2_install_sidebar((__bridge void *)original,244);verify(window,original);
        NSView *material=currentMaterial;
        n2_install_sidebar((__bridge void *)original,244);assert(currentMaterial==material);
        [window setContentSize:NSMakeSize(1200,800)];n2_sidebar_translucent();verify(window,original);
        original.bounds=NSMakeRect(12,23,1000,700);n2_sidebar_translucent();verify(window,original);
        setenv("N2_DISABLE_GLASS","1",1);
        assert(n2_sidebar_translucent()==0 && window.opaque && currentMaterial.hidden);
        unsetenv("N2_DISABLE_GLASS");n2_sidebar_translucent();verify(window,original);
        [window close];
    }
    puts("PASS: original contentView, sibling order, conversion, autoresize, idempotence, hit testing and solid fallback; no visual-compositor assertion");
} }
