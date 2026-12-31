"""7 Live M37d-live — LIVE SCREEN: 7 watches the owner's screen continuously, like a video call (owner 2026-12-16:
"live screen chalaouni hai, photo wala process te bara slow hai").

Measured on this Mac (2026-12-16): screencapture JPEG 71 ms (PNG 225 ms), downscale to 1280 + JPEG q70 21 ms
(~130 KB instead of 1.45 MB), change gate 2 ms. Gemini pointing on the 1280 JPEG: 8/8, p50 1.2 s (PNG 2.1 s).

How it works: a background loop grabs the screen ~1x per second, skips frames that did not change (change gate +
heartbeat), encodes a small JPEG and pushes it into the running Gemini Live session (relay.handle_video), so the
model SEES the screen all the time. The newest frame stays in memory (never on disk, replaced every tick, dropped
when live screen stops) so screen_find / screen_click use it instead of taking a new screenshot.

Privacy: OFF by default. Turning it on is screen_live_on (HIGH: the owner says yes, because the screen goes to
Google while it runs). screen_live_off is LOW (stopping never needs a question). Esc x2 (kill switch) also stops it.
The page shows a badge while it runs (event {"type": "live_screen", "on": bool}).

ChangeGate(threshold=1.5, heartbeat_s=2.0, size=(96, 60))
  should_send(img, now) -> bool
    thumb = img.convert("L").resize(size). First call -> True.
    diff = mean absolute difference (0..255) between thumb and the thumbnail of the LAST SENT frame.
    diff >= threshold -> True; else now - last_sent_time >= heartbeat_s -> True; else False.
    When it returns True it remembers thumb and now as the last sent. reset() forgets everything.

encode_frame(img, max_side=1280, quality=70) -> bytes
    RGB copy, thumbnail((max_side, max_side)) (never upscales), JPEG at quality. Returns the JPEG bytes.

class LiveScreen(grab, send, gate=None, fps=1.0, now=time.monotonic, max_side=1280, max_errors=5)
  grab() -> (PIL.Image, width_points, height_points)    blocking; run in a worker thread (asyncio.to_thread)
  send(jpeg: bytes) -> awaitable bool                    True when the frame reached the model
  gate None -> ChangeGate().
  .on -> bool          True from start() until stop() (or until max_errors consecutive errors)
  .error -> str        last error text ("" if none)
  async start() -> dict      already on -> stats() and nothing new. Otherwise gate.reset(), on=True, starts ONE
                             asyncio task running the loop, returns stats().
  async stop() -> dict       on=False, cancels and awaits the task (CancelledError swallowed), drops the latest
                             frame, returns stats(). Safe when not running.
  async tick() -> str        one step of the loop (the loop calls it then sleeps 1/fps):
                               grab (in a thread) -> "error" on exception (errors += 1, consecutive += 1; when
                               consecutive reaches max_errors: on=False, error set, the loop ends)
                               gate says no -> "skipped" (skipped += 1)
                               else encode -> keep it as the latest frame (jpeg, w, h, now()) -> await send(jpeg):
                               True -> "sent" (sent += 1); False -> "dropped" (dropped += 1)
                               (send raising counts as "error" too). Any non-error result resets consecutive to 0.
                             grabbed += 1 for every successful grab. last_ms = time of the whole tick in ms (1 decimal).
  stats() -> {"on", "grabbed", "sent", "skipped", "dropped", "errors", "last_ms", "error"}
  latest(max_age_s=2.0) -> (jpeg, width_points, height_points) | None   None when there is no frame (stop() drops
                             it) or it is older than max_age_s by now(). A "skipped" tick (screen unchanged)
                             refreshes the kept frame's time, so it stays usable while the screen is still.

make_live_capture(live, fallback) -> callable() -> (bytes, w, h)
    For ScreenController(capture=...): live.latest() when it is not None, else fallback().

image_mime(data: bytes) -> "image/jpeg" if data starts with b"\\xff\\xd8" else "image/png"
    (live7.screen_tools.make_gemini_asker uses it, so JPEG frames are labelled correctly).

grab_mac() -> (PIL.Image, width_points, height_points)
    macOS: `screencapture -x -m -t jpg <tmp>` (main display, no sound), open with PIL (.load() before the temp file
    is deleted), points from CoreGraphics CGDisplayPixelsWide/High(CGMainDisplayID()) like screen7.capture_mac.
    The temp file is always deleted.

register_live_tools(registry, live, on_change=None)
    LIVE_TOOLS = ("screen_live_on", "screen_live_off", "screen_live_status")
    screen_live_on      RiskLevel.HIGH, Capability.EXTERNAL_EFFECT   -> await live.start(); on_change(True)
    screen_live_off     RiskLevel.LOW,  Capability.NONE              -> await live.stop();  on_change(False)
    screen_live_status  RiskLevel.LOW,  Capability.NONE              -> live.stats()
    Each returns dict(ok=True, **stats). on_change (async callable or None) is awaited after a change; its errors
    are swallowed.
"""
from __future__ import annotations

import asyncio
import contextlib
import io
import os
import subprocess
import tempfile
import time
from typing import Any, Awaitable, Callable, Optional, Tuple

LIVE_TOOLS = ("screen_live_on", "screen_live_off", "screen_live_status")


class ChangeGate:
    def __init__(self, threshold: float = 1.5, heartbeat_s: float = 2.0, size: Tuple[int, int] = (96, 60)) -> None:
        self.threshold = threshold
        self.heartbeat_s = heartbeat_s
        self.size = size
        self._last_thumb: Any = None
        self._last_time: Optional[float] = None

    def should_send(self, img: Any, now: float) -> bool:
        from PIL import ImageChops, ImageStat
        thumb = img.convert("L").resize(self.size)
        send = self._last_thumb is None
        if not send:
            diff = ImageStat.Stat(ImageChops.difference(thumb, self._last_thumb)).mean[0]
            if diff >= self.threshold:
                send = True
            elif self._last_time is not None and now - self._last_time >= self.heartbeat_s:
                send = True
        if send:
            self._last_thumb = thumb
            self._last_time = now
        return send

    def reset(self) -> None:
        self._last_thumb = None
        self._last_time = None


def encode_frame(img: Any, max_side: int = 1280, quality: int = 70) -> bytes:
    copy = img.convert("RGB").copy()
    copy.thumbnail((max_side, max_side))
    buf = io.BytesIO()
    copy.save(buf, format="JPEG", quality=quality)
    return buf.getvalue()


class LiveScreen:
    def __init__(self, grab: Callable[[], Tuple[Any, int, int]], send: Callable[[bytes], Awaitable[bool]],
                 gate: Optional[ChangeGate] = None, fps: float = 1.0, now: Callable[[], float] = time.monotonic,
                 max_side: int = 1280, max_errors: int = 5) -> None:
        self.grab = grab
        self.send = send
        self.gate = gate if gate is not None else ChangeGate()
        self.fps = fps
        self.now = now
        self.max_side = max_side
        self.max_errors = max_errors
        self.on = False
        self.error = ""
        self.grabbed = 0
        self.sent = 0
        self.skipped = 0
        self.dropped = 0
        self.errors = 0
        self.last_ms = 0.0
        self._consecutive = 0
        self._task: Optional[asyncio.Task] = None
        self._latest: Optional[Tuple[bytes, int, int, float]] = None

    async def _loop(self) -> None:
        while self.on:
            await self.tick()
            if not self.on:
                break
            await asyncio.sleep(1.0 / self.fps)

    async def start(self) -> dict:
        if self.on:
            return self.stats()
        self.gate.reset()
        self._consecutive = 0
        self.on = True
        self._task = asyncio.create_task(self._loop())
        return self.stats()

    async def stop(self) -> dict:
        self.on = False
        task = self._task
        self._task = None
        if task is not None:
            task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        self._latest = None
        return self.stats()

    async def tick(self) -> str:
        t0 = time.monotonic()
        try:
            img, w, h = await asyncio.to_thread(self.grab)
        except Exception as exc:
            return self._fail(exc, t0)
        self.grabbed += 1
        try:
            if not self.gate.should_send(img, self.now()):
                # unchanged screen: the kept frame still shows it, so it stays fresh for clicks
                if self._latest is not None:
                    jpeg0, w0, h0, _ = self._latest
                    self._latest = (jpeg0, w0, h0, self.now())
                self.skipped += 1
                self._consecutive = 0
                self.last_ms = round((time.monotonic() - t0) * 1000, 1)
                return "skipped"
            jpeg = encode_frame(img, max_side=self.max_side)
            self._latest = (jpeg, w, h, self.now())
            ok = await self.send(jpeg)
        except Exception as exc:
            return self._fail(exc, t0)
        self._consecutive = 0
        if ok:
            self.sent += 1
            result = "sent"
        else:
            self.dropped += 1
            result = "dropped"
        self.last_ms = round((time.monotonic() - t0) * 1000, 1)
        return result

    def _fail(self, exc: Exception, t0: float) -> str:
        self.errors += 1
        self._consecutive += 1
        self.error = str(exc)
        if self._consecutive >= self.max_errors:
            self.on = False
        self.last_ms = round((time.monotonic() - t0) * 1000, 1)
        return "error"

    def stats(self) -> dict:
        return {"on": self.on, "grabbed": self.grabbed, "sent": self.sent, "skipped": self.skipped,
                "dropped": self.dropped, "errors": self.errors, "last_ms": self.last_ms, "error": self.error}

    def latest(self, max_age_s: float = 2.0) -> Optional[Tuple[bytes, int, int]]:
        if self._latest is None:
            return None
        jpeg, w, h, ts = self._latest
        if self.now() - ts > max_age_s:
            return None
        return jpeg, w, h


def make_live_capture(live: LiveScreen, fallback: Callable[[], Tuple[bytes, int, int]]):
    def capture() -> Tuple[bytes, int, int]:
        frame = live.latest()
        if frame is not None:
            return frame
        return fallback()
    return capture


def image_mime(data: bytes) -> str:
    return "image/jpeg" if bytes(data).startswith(b"\xff\xd8") else "image/png"


def grab_mac() -> Tuple[Any, int, int]:
    import ctypes
    import ctypes.util
    from PIL import Image
    cg = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreGraphics"))
    cg.CGMainDisplayID.restype = ctypes.c_uint32
    cg.CGDisplayPixelsWide.argtypes = [ctypes.c_uint32]
    cg.CGDisplayPixelsHigh.argtypes = [ctypes.c_uint32]
    display = cg.CGMainDisplayID()
    width, height = int(cg.CGDisplayPixelsWide(display)), int(cg.CGDisplayPixelsHigh(display))
    fd, path = tempfile.mkstemp(suffix=".jpg", prefix="seven-live-")
    os.close(fd)
    try:
        subprocess.run(["screencapture", "-x", "-m", "-t", "jpg", path], check=True, timeout=15)
        img = Image.open(path)
        img.load()
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    return img, width, height


def grab_jpeg_mac(max_side: int = 1280, quality: int = 70) -> Tuple[bytes, int, int]:
    """One JPEG screenshot (max_side px, quality) with the screen size in points - the fallback capture for
    screen tools when live screen is off. 12-16 measured: Gemini flash-lite answers the screen_do plan in ~950 ms
    on this JPEG (111 KB) vs ~1820 ms on the 1.4 MB PNG, with the same answer."""
    img, width, height = grab_mac()
    return encode_frame(img, max_side=max_side, quality=quality), width, height


def register_live_tools(registry: Any, live: LiveScreen, on_change: Optional[Callable[[bool], Awaitable[None]]] = None) -> None:
    from sentinel_orchestrator import Capability, RiskLevel, ToolSpec

    async def _notify(on: bool) -> None:
        if on_change is not None:
            try:
                await on_change(bool(on))
            except Exception:
                pass

    async def on(payload: Any) -> dict:
        st = await live.start()
        await _notify(True)
        return dict(ok=True, **st)

    async def off(payload: Any) -> dict:
        st = await live.stop()
        await _notify(False)
        return dict(ok=True, **st)

    async def status(payload: Any) -> dict:
        return dict(ok=True, **live.stats())

    registry.register(ToolSpec("screen_live_on", on, RiskLevel.HIGH, Capability.EXTERNAL_EFFECT))
    registry.register(ToolSpec("screen_live_off", off, RiskLevel.LOW, Capability.NONE))
    registry.register(ToolSpec("screen_live_status", status, RiskLevel.LOW, Capability.NONE))
