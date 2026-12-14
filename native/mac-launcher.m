#import <Cocoa/Cocoa.h>

@interface Hither : NSObject <NSApplicationDelegate>
@property BOOL receivedURL;
@property BOOL startupComplete;
@property NSUInteger activeTasks;
@end
@implementation Hither
- (void)terminateWhenIdle {
    if (self.startupComplete && self.activeTasks == 0) [NSApp terminate:nil];
}
- (void)taskFinished {
    self.activeTasks--;
    [self terminateWhenIdle];
}
- (void)showLaunchError {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"Hither couldn’t open setup";
    alert.informativeText = @"Reopen Hither. If setup still won’t open, run the setup command from hither.dev in Terminal.";
    [NSApp activateIgnoringOtherApps:YES];
    [alert runModal];
}
- (void)launch:(NSArray<NSString *> *)arguments {
    NSTask *task = [NSTask new];
    task.executableURL = [[NSBundle mainBundle].executableURL.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"Hither"];
    task.arguments = arguments;
    self.activeTasks++;
    task.terminationHandler = ^(NSTask *finishedTask) {
        dispatch_async(dispatch_get_main_queue(), ^{
            if (finishedTask.terminationReason == NSTaskTerminationReasonUncaughtSignal ||
                finishedTask.terminationStatus == 2) [self showLaunchError];
            [self taskFinished];
        });
    };
    NSError *error = nil;
    if (![task launchAndReturnError:&error]) {
        NSLog(@"Hither launch failed: %@", error);
        [self showLaunchError];
        [self taskFinished];
    }
}
- (void)applicationWillFinishLaunching:(NSNotification *)notification {
    [[NSAppleEventManager sharedAppleEventManager] setEventHandler:self andSelector:@selector(openURL:reply:) forEventClass:kInternetEventClass andEventID:kAEGetURL];
}
- (void)openURL:(NSAppleEventDescriptor *)event reply:(NSAppleEventDescriptor *)reply {
    self.receivedURL = YES;
    NSString *url = [[event paramDescriptorForKeyword:keyDirectObject] stringValue];
    if (url) [self launch:@[@"deep-link", url]];
}
- (void)applicationDidFinishLaunching:(NSNotification *)notification {
    // Let the initial Apple Event finish before choosing the no-URL path or exiting.
    dispatch_async(dispatch_get_main_queue(), ^{
        if (!self.receivedURL) [self launch:@[]];
        self.startupComplete = YES;
        [self terminateWhenIdle];
    });
}
@end
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 2 && strcmp(argv[1], "--smoke") == 0) return 0;
        NSApplication *app = [NSApplication sharedApplication];
        Hither *delegate = [Hither new];
        app.delegate = delegate;
        [app setActivationPolicy:NSApplicationActivationPolicyAccessory];
        [app run];
    }
    return 0;
}
