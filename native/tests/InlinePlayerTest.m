#import "../Sidebar.m"
#include <assert.h>
int main(int argc,const char **argv){@autoreleasepool{
    assert(argc==2);[NSApplication sharedApplication];
    NSWindow *window=[[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,900,650) styleMask:NSWindowStyleMaskTitled backing:NSBackingStoreBuffered defer:NO];
    NSView *original=window.contentView;assert(n2_install_sidebar((__bridge void*)original,244));
    assert(n2_inline_player(argv[1],.3,.2,.5,.4,0,0,1)>=0);
    assert(studioPlayer.window==window&&studioPlayer.superview==original.superview&&window.contentView==original);
    assert(studioPlayer.controlsStyle==AVPlayerViewControlsStyleNone&&!studioPlayer.hidden);
    NSRect expected=[original convertRect:NSMakeRect(270,260,450,260) toView:original.superview];
    assert(fabs(studioPlayer.frame.origin.x-expected.origin.x)<1&&fabs(studioPlayer.frame.origin.y-expected.origin.y)<1&&fabs(studioPlayer.frame.size.width-expected.size.width)<1&&fabs(studioPlayer.frame.size.height-expected.size.height)<1);
    n2_inline_player(argv[1],.3,.2,.5,.4,1,0,1);
    n2_inline_player(argv[1],.3,.2,.5,.4,3,0,.5);
    n2_inline_player(argv[1],.3,.2,.5,.4,2,1,.5);
    n2_inline_player(argv[1],.3,.2,0,0,0,0,1);assert(studioPlayer.hidden);
    n2_inline_player(NULL,0,0,0,0,0,0,1);assert(studioPlayer==nil&&studioPlayerPath==nil&&!n2_inline_player_playing());
    assert(n2_inline_player("/nonexistent/invalid.mov",0,0,.5,.5,1,0,1)<0&&studioPlayer==nil);
    puts("PASS: inline player uses Studio window; sizing, commands, hidden clipping, disposal and invalid paths checked");
}}
