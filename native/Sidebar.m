#import <AppKit/AppKit.h>
#import <AVKit/AVKit.h>

// The frame view retains this sibling; it only weakly references winit's view.
// Never replace contentView, change its layer, or put a child over its GL surface.
@interface N2SidebarMaterial : NSVisualEffectView
@property(nonatomic, weak) NSView *renderView;
@property(nonatomic) CGFloat sidebarWidth;
- (BOOL)refresh;
@end
static __weak N2SidebarMaterial *currentMaterial;

@implementation N2SidebarMaterial
- (NSView *)hitTest:(NSPoint)point { return nil; }
- (BOOL)refresh {
    NSView *content=self.renderView;
    NSWindow *window=content.window;
    NSView *parent=content.superview;
    BOOL hierarchy=window && window.contentView==content && parent && self.superview==parent;
    NSWorkspace *workspace=NSWorkspace.sharedWorkspace;
    BOOL enabled=hierarchy && !workspace.accessibilityDisplayShouldReduceTransparency &&
        !workspace.accessibilityDisplayShouldIncreaseContrast && !getenv("N2_DISABLE_GLASS");
    if (hierarchy) {
        NSRect strip=content.bounds;
        strip.size.width=MIN(self.sidebarWidth,NSWidth(strip));
        // Bounds are in content coordinates; frame-view origin/flipping may differ.
        NSRect frame=[content convertRect:strip toView:parent];
        if (!NSEqualRects(self.frame,frame)) self.frame=frame;
        NSArray *siblings=parent.subviews;
        enabled=enabled && [siblings indexOfObjectIdenticalTo:self]<[siblings indexOfObjectIdenticalTo:content];
    }
    self.hidden=!enabled;
    if (window) {
        window.opaque=!enabled;
        window.backgroundColor=enabled ? NSColor.clearColor :
            [NSColor colorWithSRGBRed:242.0/255 green:242.0/255 blue:244.0/255 alpha:1];
    }
    return enabled;
}
- (void)changed:(NSNotification *)notification { [self refresh]; }
- (void)dealloc {
    [NSNotificationCenter.defaultCenter removeObserver:self];
    [NSWorkspace.sharedWorkspace.notificationCenter removeObserver:self];
}
@end

int n2_sidebar_translucent(void) {
    NSCAssert(NSThread.isMainThread,@"Sidebar must be queried on the main thread");
    return [currentMaterial refresh];
}

int n2_install_sidebar(void *handle, double width) {
    NSCAssert(NSThread.isMainThread,@"Sidebar must be installed on the main thread");
    NSView *content=(__bridge NSView *)handle;
    NSWindow *window=content.window;
    if (!window) return 0;
    window.titleVisibility=NSWindowTitleHidden;
    window.titlebarAppearsTransparent=NO;
    window.appearance=[NSAppearance appearanceNamed:NSAppearanceNameAqua];
    // Default first: any unsupported hierarchy keeps the readable solid palette.
    window.backgroundColor=[NSColor colorWithSRGBRed:242.0/255 green:242.0/255 blue:244.0/255 alpha:1];
    window.opaque=YES;
    NSView *parent=content.superview;
    if (window.contentView!=content || !parent || !isfinite(width) || width<=0) return 0;
    N2SidebarMaterial *material=currentMaterial;
    if (material.renderView!=content) {
        material=[[N2SidebarMaterial alloc] initWithFrame:NSZeroRect];
        material.renderView=content;
        material.material=NSVisualEffectMaterialSidebar;
        material.blendingMode=NSVisualEffectBlendingModeBehindWindow;
        material.state=NSVisualEffectStateFollowsWindowActiveState;
        material.autoresizingMask=NSViewHeightSizable|NSViewMaxXMargin;
        [parent addSubview:material positioned:NSWindowBelow relativeTo:content];
        currentMaterial=material;
        content.postsFrameChangedNotifications=YES;
        content.postsBoundsChangedNotifications=YES;
        NSNotificationCenter *center=NSNotificationCenter.defaultCenter;
        [center addObserver:material selector:@selector(changed:) name:NSViewFrameDidChangeNotification object:content];
        [center addObserver:material selector:@selector(changed:) name:NSViewBoundsDidChangeNotification object:content];
        [center addObserver:material selector:@selector(changed:) name:NSWindowDidResizeNotification object:window];
        [center addObserver:material selector:@selector(changed:) name:NSWindowDidChangeBackingPropertiesNotification object:window];
        [NSWorkspace.sharedWorkspace.notificationCenter addObserver:material selector:@selector(changed:)
            name:NSWorkspaceAccessibilityDisplayOptionsDidChangeNotification object:nil];
    }
    material.sidebarWidth=width;
    [material refresh];
    return 1; // Installed capability; accessibility can change while running.
}

void n2_recording_visibility(int recording) {
    if (recording) {
        [NSApp hide:nil];
    } else if (NSApp.isHidden) {
        [NSApp unhide:nil];
        [NSApp activateIgnoringOtherApps:YES];
    }
}

static AVPlayerView *studioPlayer;
static NSString *studioPlayerPath;
double n2_inline_player(const char *path, double x, double y, double width, double height, int action, double seek, float rate) {
    NSCAssert(NSThread.isMainThread,@"Player must be used on the main thread");
    if (!path) {
        [studioPlayer.player pause];[studioPlayer removeFromSuperview];studioPlayer=nil;studioPlayerPath=nil;return 0;
    }
    NSView *content=currentMaterial.renderView;
    if (!content.window || !content.superview) return -1;
    NSString *file=[NSString stringWithUTF8String:path];
    if (!file || ![NSFileManager.defaultManager fileExistsAtPath:file]) {
        [studioPlayer.player pause];[studioPlayer removeFromSuperview];studioPlayer=nil;studioPlayerPath=nil;return -1;
    }
    if (!studioPlayer) {
        studioPlayer=[[AVPlayerView alloc] initWithFrame:NSZeroRect];
        studioPlayer.controlsStyle=AVPlayerViewControlsStyleNone;
        studioPlayer.showsFullScreenToggleButton=NO;
        studioPlayer.videoGravity=AVLayerVideoGravityResizeAspect;
        [content.superview addSubview:studioPlayer positioned:NSWindowAbove relativeTo:content];
    }
    if (![studioPlayerPath isEqualToString:file]) {
        [studioPlayer.player pause];studioPlayer.player=[AVPlayer playerWithURL:[NSURL fileURLWithPath:file]];studioPlayerPath=[file copy];
    }
    NSRect bounds=content.bounds;
    NSRect rect=NSMakeRect(bounds.origin.x+x*bounds.size.width,content.isFlipped ? bounds.origin.y+y*bounds.size.height : NSMaxY(bounds)-(y+height)*bounds.size.height,width*bounds.size.width,height*bounds.size.height);
    studioPlayer.frame=[content convertRect:rect toView:content.superview];studioPlayer.hidden=width<=0||height<=0;
    AVPlayer *player=studioPlayer.player;
    if (action==1) {
        if (player.rate!=0) [player pause];
        else {double duration=CMTimeGetSeconds(player.currentItem.duration);if (isfinite(duration)&&CMTimeGetSeconds(player.currentTime)>=duration-0.05) [player seekToTime:kCMTimeZero];[player playImmediatelyAtRate:rate];}
    }
    if (action==2&&isfinite(seek)&&seek>=0) [player seekToTime:CMTimeMakeWithSeconds(seek,600) toleranceBefore:kCMTimeZero toleranceAfter:kCMTimeZero];
    if (action==3&&player.rate!=0) player.rate=rate;
    if (player.currentItem.status==AVPlayerItemStatusFailed) return -1;
    double current=CMTimeGetSeconds(player.currentTime);return isfinite(current)?current:0;
}
int n2_inline_player_playing(void){return studioPlayer.player.rate!=0;}
