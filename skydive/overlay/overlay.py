"""Sky Dive thought-box helper (macOS). Reads JSON lines on stdin, draws overlay.html in a full-screen, transparent,
click-through window (same recipe as live7/launcher.py _build_guide_window), excluded from screenshots
(NSWindowSharingNone), never key, never main. It follows the mouse position by reading it, it never moves it.
Exits when stdin closes. Own code; the freefall overlay was read for behaviour only."""
import json
import os
import sys
import threading

HERE = os.path.dirname(os.path.abspath(__file__))


def main() -> None:
    import AppKit
    import Foundation
    import WebKit
    from PyObjCTools import AppHelper

    app = AppKit.NSApplication.sharedApplication()
    app.setActivationPolicy_(AppKit.NSApplicationActivationPolicyAccessory)  # no Dock icon, never takes focus
    frame = AppKit.NSScreen.mainScreen().frame()
    win = AppKit.NSWindow.alloc().initWithContentRect_styleMask_backing_defer_(
        frame, AppKit.NSWindowStyleMaskBorderless, AppKit.NSBackingStoreBuffered, False)
    win.setOpaque_(False)
    win.setBackgroundColor_(AppKit.NSColor.clearColor())
    win.setLevel_(AppKit.NSStatusWindowLevel)
    win.setIgnoresMouseEvents_(True)
    win.setHasShadow_(False)
    win.setReleasedWhenClosed_(False)
    win.setSharingType_(AppKit.NSWindowSharingNone)  # not in screenshots or screen recordings
    win.setCollectionBehavior_(AppKit.NSWindowCollectionBehaviorCanJoinAllSpaces | AppKit.NSWindowCollectionBehaviorStationary
                               | AppKit.NSWindowCollectionBehaviorIgnoresCycle)
    web = WebKit.WKWebView.alloc().initWithFrame_configuration_(frame, WebKit.WKWebViewConfiguration.alloc().init())
    web.setValue_forKey_(False, "drawsBackground")
    win.setContentView_(web)
    html = open(os.path.join(HERE, "overlay.html"), encoding="utf-8").read()
    web.loadHTMLString_baseURL_(html, None)
    win.orderFrontRegardless()  # shown without activating the app

    height = frame.size.height

    def tick(_t=None):
        p = AppKit.NSEvent.mouseLocation()  # bottom-left origin -> page is top-left
        web.evaluateJavaScript_completionHandler_("skyCursor(%d,%d)" % (p.x - frame.origin.x, height - (p.y - frame.origin.y)), None)

    def deliver(line: str) -> None:
        try:
            safe = json.dumps(json.loads(line))  # re-encoded: pure data, ASCII-escaped
        except ValueError:
            return
        web.evaluateJavaScript_completionHandler_("skyMsg(%s)" % safe, None)

    def reader() -> None:
        for line in sys.stdin:
            AppHelper.callAfter(deliver, line)
        AppHelper.callAfter(app.terminate_, None)

    threading.Thread(target=reader, daemon=True).start()
    Foundation.NSTimer.scheduledTimerWithTimeInterval_repeats_block_(1 / 30.0, True, tick)
    AppHelper.runEventLoop()


if __name__ == "__main__":
    main()
