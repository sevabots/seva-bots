"""7 Live M37c2 — the owner's hands reach the kill switch: a listen-only Mac event tap feeds live7.kill7.

Why: kill7.KillSwitch (M37a) is wired into ScreenController (M37c), but nothing told it about real key presses.
Now: Esc twice within 1 s -> 7 stops touching the screen; any real mouse/keyboard use -> 7 pauses 2 s.
The tap only LISTENS (kCGEventTapOptionListenOnly): it never changes, delays or blocks an event.

Own events: everything 7 posts (screen7.MacInput._post) carries OWN_EVENT_MARK in the event field
kCGEventSourceUserData (field number 42) — so 7's own clicks never pause or stop 7.

Constants (CoreGraphics numbers):
  FIELD_SOURCE_USER_DATA = 42        FIELD_KEYCODE = 9          ESC_KEYCODE = 53
  LEFT_DOWN = 1  RIGHT_DOWN = 3  MOUSE_MOVED = 5  LEFT_DRAGGED = 6  RIGHT_DRAGGED = 7  KEY_DOWN = 10
  SCROLL = 22  OTHER_DOWN = 25
  TAP_DISABLED_BY_TIMEOUT = 0xFFFFFFFE   TAP_DISABLED_BY_USER = 0xFFFFFFFF
  WATCHED = (LEFT_DOWN, RIGHT_DOWN, MOUSE_MOVED, LEFT_DRAGGED, RIGHT_DRAGGED, KEY_DOWN, SCROLL, OTHER_DOWN)
  OWN_EVENT_MARK lives in live7.screen7 (imported here).

classify(event_type, keycode, user_data) -> "own" | "esc" | "input" | None
  user_data == OWN_EVENT_MARK -> "own" (checked first, for every type)
  KEY_DOWN with keycode == ESC_KEYCODE -> "esc"
  any other type in WATCHED -> "input"
  anything else (key up, flags changed, the two TAP_DISABLED values, unknown numbers) -> None

class InputMonitor(kill, now=time.monotonic, on_kill=None)
  .counts: dict with keys "own", "esc", "input" (all start 0), incremented by handle()
  .error: str ("" until something fails)
  handle(event_type, keycode, user_data) -> str | None
      kind = classify(...); counts it; then
      "esc"   -> t = now(); kill.esc(t); if kill.state() == "stopped": call on_kill() ONCE per stop (not again for
                 a 3rd Esc; again only after kill.reset() and a new stop). Otherwise kill.owner_input(t)
                 (a single Esc is also the owner's hand).
      "input" -> kill.owner_input(now())
      "own"/None -> nothing.
      Returns kind. Never raises (a failing on_kill is swallowed).
  start() -> bool
      Not macOS (sys.platform != "darwin") -> error "event tap is macOS only", return False.
      Otherwise start ONE daemon thread named "7-input-tap" that, through ctypes on
      /System/Library/Frameworks/ApplicationServices.framework/ApplicationServices (CoreGraphics + CoreFoundation):
        mask = OR of (1 << t) for t in WATCHED
        tap = CGEventTapCreate(1 /*kCGSessionEventTap*/, 0 /*head*/, 1 /*ListenOnly*/, mask, callback, None)
        NULL tap -> error "could not create the event tap: allow Input Monitoring for this app in System Settings >
                   Privacy & Security > Input Monitoring", thread ends.
        source = CFMachPortCreateRunLoopSource(None, tap, 0); CFRunLoopAddSource(CFRunLoopGetCurrent(), source,
        kCFRunLoopCommonModes); CGEventTapEnable(tap, True); CFRunLoopRun().
        callback(proxy, type, event, refcon): TAP_DISABLED_* -> CGEventTapEnable(tap, True); otherwise
        handle(type, CGEventGetIntegerValueField(event, FIELD_KEYCODE) if type == KEY_DOWN else 0,
               CGEventGetIntegerValueField(event, FIELD_SOURCE_USER_DATA)); always return the event unchanged.
        Keep references to the ctypes callback object on self (or it is garbage-collected and the process crashes).
      start() waits up to 2 s for the thread to report ready or failed; returns True only when the tap runs.
      Never raises. A second start() while running returns True and starts nothing.
  stop(): CFRunLoopStop on the tap's run loop if running; safe to call any time.
  running() -> bool

register_resume_tool(registry, kill) -> None
  ToolSpec("screen_resume", fn, RiskLevel.HIGH, Capability.EXTERNAL_EFFECT): the OWNER says yes (approval card /
  spoken yes), never the model alone. fn(payload) (async): before = kill.state(); kill.reset();
  returns {"ok": True, "was": before, "now": kill.state()}.
"""
from __future__ import annotations

import ctypes
import sys
import threading
import time
from typing import Any, Callable, Dict, Optional

from live7.screen7 import OWN_EVENT_MARK

FIELD_SOURCE_USER_DATA = 42
FIELD_KEYCODE = 9
ESC_KEYCODE = 53
LEFT_DOWN = 1
RIGHT_DOWN = 3
MOUSE_MOVED = 5
LEFT_DRAGGED = 6
RIGHT_DRAGGED = 7
KEY_DOWN = 10
SCROLL = 22
OTHER_DOWN = 25
TAP_DISABLED_BY_TIMEOUT = 0xFFFFFFFE
TAP_DISABLED_BY_USER = 0xFFFFFFFF
WATCHED = (LEFT_DOWN, RIGHT_DOWN, MOUSE_MOVED, LEFT_DRAGGED, RIGHT_DRAGGED, KEY_DOWN, SCROLL, OTHER_DOWN)

_FRAMEWORK = "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices"


def classify(event_type: int, keycode: int, user_data: int) -> Optional[str]:
    if user_data == OWN_EVENT_MARK:
        return "own"
    if event_type == KEY_DOWN and keycode == ESC_KEYCODE:
        return "esc"
    if event_type in WATCHED:
        return "input"
    return None


class InputMonitor:
    def __init__(self, kill: Any, now: Callable[[], float] = time.monotonic,
                 on_kill: Optional[Callable[[], None]] = None) -> None:
        self.kill = kill
        self.now = now
        self.on_kill = on_kill
        self.counts: Dict[str, int] = {"own": 0, "esc": 0, "input": 0}
        self.error = ""
        self._was_stopped = False
        self._running = False
        self._thread: Optional[threading.Thread] = None
        self._ready = threading.Event()
        self._callback = None
        self._lib: Any = None
        self._tap: Any = None
        self._loop: Any = None

    def handle(self, event_type: int, keycode: int, user_data: int) -> Optional[str]:
        kind = classify(event_type, keycode, user_data)
        if kind is not None:
            try:
                self.counts[kind] = self.counts.get(kind, 0) + 1
            except Exception:
                pass
        try:
            if kind == "esc":
                t = self.now()
                self.kill.esc(t)
                if self.kill.state() == "stopped":
                    if not self._was_stopped:
                        self._was_stopped = True
                        if self.on_kill is not None:
                            try:
                                self.on_kill()
                            except Exception:
                                pass
                else:
                    self._was_stopped = False
                    self.kill.owner_input(t)
            elif kind == "input":
                if self.kill.state() != "stopped":
                    self._was_stopped = False
                self.kill.owner_input(self.now())
            elif kind == "own":
                pass
            elif self.kill.state() != "stopped":
                self._was_stopped = False
        except Exception:
            pass
        return kind

    def start(self) -> bool:
        try:
            if sys.platform != "darwin":
                self.error = "event tap is macOS only"
                return False
            if self.running():
                return True
            self.error = ""
            self._ready = threading.Event()
            self._thread = threading.Thread(target=self._run, name="7-input-tap", daemon=True)
            self._thread.start()
            self._ready.wait(2.0)
            return self.running()
        except Exception as exc:
            self.error = str(exc) or exc.__class__.__name__
            return False

    def _run(self) -> None:
        try:
            lib = ctypes.CDLL(_FRAMEWORK)
            CALLBACK = ctypes.CFUNCTYPE(ctypes.c_void_p, ctypes.c_void_p, ctypes.c_uint32,
                                        ctypes.c_void_p, ctypes.c_void_p)
            lib.CGEventTapCreate.restype = ctypes.c_void_p
            lib.CGEventTapCreate.argtypes = [ctypes.c_uint32, ctypes.c_uint32, ctypes.c_uint32,
                                             ctypes.c_uint64, CALLBACK, ctypes.c_void_p]
            lib.CGEventGetIntegerValueField.restype = ctypes.c_int64
            lib.CGEventGetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
            lib.CGEventTapEnable.argtypes = [ctypes.c_void_p, ctypes.c_bool]
            lib.CFMachPortCreateRunLoopSource.restype = ctypes.c_void_p
            lib.CFMachPortCreateRunLoopSource.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_long]
            lib.CFRunLoopGetCurrent.restype = ctypes.c_void_p
            lib.CFRunLoopAddSource.argtypes = [ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p]
            common_modes = ctypes.c_void_p.in_dll(lib, "kCFRunLoopCommonModes")
            lib.CFRunLoopRun.restype = None
            lib.CFRunLoopStop.argtypes = [ctypes.c_void_p]
            self._lib = lib

            holder: Dict[str, Any] = {"tap": None}

            def on_event(proxy, event_type, event, refcon):
                try:
                    etype = int(event_type)
                    if etype in (TAP_DISABLED_BY_TIMEOUT, TAP_DISABLED_BY_USER):
                        if holder["tap"]:
                            lib.CGEventTapEnable(ctypes.c_void_p(holder["tap"]), True)
                    else:
                        keycode = 0
                        if etype == KEY_DOWN:
                            keycode = lib.CGEventGetIntegerValueField(event, FIELD_KEYCODE)
                        user_data = lib.CGEventGetIntegerValueField(event, FIELD_SOURCE_USER_DATA)
                        self.handle(etype, int(keycode or 0), int(user_data or 0))
                except Exception:
                    pass
                return event

            cb = CALLBACK(on_event)
            self._callback = cb

            mask = 0
            for t in WATCHED:
                mask |= (1 << t)
            tap = lib.CGEventTapCreate(1, 0, 1, mask, cb, None)
            if not tap:
                self.error = ("could not create the event tap: allow Input Monitoring for this app in "
                              "System Settings > Privacy & Security > Input Monitoring")
                self._ready.set()
                return
            holder["tap"] = tap
            self._tap = tap
            source = lib.CFMachPortCreateRunLoopSource(None, tap, 0)
            loop = lib.CFRunLoopGetCurrent()
            self._loop = loop
            lib.CFRunLoopAddSource(loop, source, common_modes)
            lib.CGEventTapEnable(ctypes.c_void_p(tap), True)
            self._running = True
            self._ready.set()
            lib.CFRunLoopRun()
        except Exception as exc:
            self.error = str(exc) or exc.__class__.__name__
            self._ready.set()
        finally:
            self._running = False

    def stop(self) -> None:
        try:
            if self._running and self._loop and self._lib is not None:
                self._lib.CFRunLoopStop(ctypes.c_void_p(self._loop))
        except Exception:
            pass

    def running(self) -> bool:
        return bool(self._running and self._thread is not None and self._thread.is_alive())


def register_resume_tool(registry: Any, kill: Any) -> None:
    from sentinel_orchestrator import Capability, RiskLevel, ToolSpec

    async def resume(payload: Dict[str, Any]) -> Dict[str, Any]:
        before = kill.state()
        kill.reset()
        return {"ok": True, "was": before, "now": kill.state()}

    registry.register(ToolSpec("screen_resume", resume, RiskLevel.HIGH, Capability.EXTERNAL_EFFECT))
