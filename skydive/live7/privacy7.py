"""7 Live M37d2 — screen privacy: what leaves the Mac for Gemini is only the app 7 is working in, never a password
being typed, never a sensitive app.

Before M37d2 live screen and screen_do sent the WHOLE screen (other apps, notifications, chats) to the cloud model.

Modes (owner can switch by voice with screen_privacy):
  "app"  (default) only the front app's windows are visible; everything else is painted black.
  "full" the whole screen (the old behaviour) - still with the two hard blocks below.
Hard blocks in every mode (nothing of the screen is sent):
  * the focused element is a password field: focus role "AXSecureTextField"
  * the front app is sensitive: its name, case-insensitive, is in SENSITIVE_APPS or the owner's extra list.

Geometry: AX rects are [x, y, w, h] in screen points; the image may be bigger (Retina) or smaller (thumbnail):
  scale_x = img.width / width_points, scale_y = img.height / height_points.

mask(img, rects, width, height, pad=4) -> new PIL image (RGB) of the same size: pixels inside any rect grown by pad
  points stay; everything else is (0, 0, 0). Rects partly off-screen are clipped. No rects -> all black.
lit_outside(img, rects, width, height, pad=6) -> float 0..1: share of pixels OUTSIDE the padded rects whose grey
  value (L) is above 16. Used as a guard after masking: it must be <= GUARD_LIMIT.
black_like(img) -> all-black RGB image of the same size.

class PrivacyFilter(ax, mode="app", sensitive_apps=())
  ax: has front_app() -> (pid, name) | None, focused() -> dict | None, window_rects() -> list[[x, y, w, h]]
  .mode, .blocked (str, "" when the last frame passed), .last_reason
  set_mode(mode) -> {"ok": True, "mode"} ; unknown mode -> {"ok": False, "error"}
  check() -> str : "" when frames may go out, else the reason ("password field focused", "sensitive app: <name>").
                   Any error from ax -> "privacy check failed" (fail closed).
  filter(img, width, height) -> (img2, reason)
      reason non-empty -> img2 is black_like(img) (a hard block, or in "app" mode: no windows found, or the guard
      lit_outside(masked) > GUARD_LIMIT). reason "" -> img2 is the masked image ("app") or img itself ("full").
      sets .blocked = reason.
  grab_live(grab) -> function () -> (img, w, h) for LiveScreen: grab() then filter (a blocked frame is black, so the
      live model sees nothing; LiveScreen keeps running).
  grab_jpeg(grab, max_side=1280, quality=70) -> function () -> (jpeg, w, h) for screen_do / screen tools: blocked ->
      RuntimeError("screen hidden for privacy: <reason>") so the tool answers ok False with that text.

register_privacy_tools(registry, pf):
  screen_privacy {"mode": "app"|"full"} -> set_mode result + {"blocked": pf.blocked}   LOW, Capability.NONE
  {} or no mode -> {"ok": True, "mode": pf.mode, "blocked": pf.blocked} (status)

Also live7/ax7.py MacAX.window_rects() -> [[x, y, w, h], ...] of the front app's AXWindows (AXPosition + AXSize,
  points, rounded ints), skipping minimised windows (AXMinimized true) and windows of 0 size; [] when untrusted or on
  any error. Same ctypes helpers as elements() (release every CF object).
"""
from __future__ import annotations

from typing import Any, Callable, Dict, Iterable, List, Optional, Tuple

MODES = ("app", "full")
GUARD_LIMIT = 0.005
SENSITIVE_APPS = frozenset({"1password", "1password 7", "keychain access", "passwords", "bitwarden", "lastpass",
                            "dashlane", "keepassxc", "enpass", "authy", "google authenticator"})


def _boxes(img: Any, rects: List[List[int]], width: int, height: int, pad: int) -> List[Tuple[int, int, int, int]]:
    """Padded rects in image pixels (clipped). Empty when the geometry is unusable."""
    import math
    try:
        iw, ih = img.size
    except Exception:
        return []
    if iw <= 0 or ih <= 0 or not width or not height:
        return []
    sx = float(iw) / float(width)
    sy = float(ih) / float(height)
    if sx <= 0 or sy <= 0:
        return []
    out: List[Tuple[int, int, int, int]] = []
    for rect in rects or []:
        try:
            x, y, w, h = [float(v) for v in list(rect)[:4]]
        except Exception:
            continue
        if w <= 0 or h <= 0:
            continue
        x0 = max(0, min(iw, math.floor((x - pad) * sx)))
        y0 = max(0, min(ih, math.floor((y - pad) * sy)))
        x1 = max(0, min(iw, math.ceil((x + w + pad) * sx)))
        y1 = max(0, min(ih, math.ceil((y + h + pad) * sy)))
        if x1 > x0 and y1 > y0:
            out.append((x0, y0, x1, y1))
    return out


def mask(img: Any, rects: List[List[int]], width: int, height: int, pad: int = 4) -> Any:
    from PIL import Image
    start = img.convert("RGB")
    out = Image.new("RGB", start.size, (0, 0, 0))
    for box in _boxes(start, rects, width, height, pad):
        out.paste(start.crop(box), box[:2])
    return out


def lit_outside(img: Any, rects: List[List[int]], width: int, height: int, pad: int = 6) -> float:
    from PIL import Image, ImageChops
    try:
        grey = img.convert("L")
    except Exception:
        return 1.0
    keep = Image.new("L", grey.size, 0)
    for box in _boxes(grey, rects, width, height, pad):
        keep.paste(255, box)
    outside = keep.point(lambda v: 0 if v else 255)
    lit = grey.point(lambda v: 255 if v > 16 else 0)
    leaked = ImageChops.multiply(lit, outside)
    outside_count = outside.histogram()[255]
    if not outside_count:
        return 0.0
    return leaked.histogram()[255] / float(outside_count)


def black_like(img: Any) -> Any:
    from PIL import Image
    try:
        size = img.size
    except Exception:
        size = (0, 0)
    return Image.new("RGB", size, (0, 0, 0))


class PrivacyFilter:
    def __init__(self, ax: Any, mode: str = "app", sensitive_apps: Iterable[str] = ()) -> None:
        self.ax = ax
        self.mode = mode if mode in MODES else "app"
        extra = set()
        for name in sensitive_apps or ():
            text = str(name or "").strip().lower()
            if text:
                extra.add(text)
        self.sensitive_apps = set(SENSITIVE_APPS) | extra
        self.blocked = ""
        self.last_reason = ""

    def set_mode(self, mode: str) -> Dict[str, Any]:
        name = str(mode or "").strip().lower()
        if name not in MODES:
            return {"ok": False, "error": f"unknown mode: {mode}"}
        self.mode = name
        return {"ok": True, "mode": name}

    def check(self) -> str:
        try:
            foc = self.ax.focused()
            if isinstance(foc, dict) and str(foc.get("role", "") or "") == "AXSecureTextField":
                self.last_reason = "password field focused"
                return self.last_reason
            found = self.ax.front_app()
            name = ""
            if found:
                try:
                    name = str(found[1] or "")
                except Exception:
                    name = ""
            if not name and isinstance(foc, dict):
                name = str(foc.get("app", "") or "")
            if name and name.strip().lower() in self.sensitive_apps:
                self.last_reason = f"sensitive app: {name}"
                return self.last_reason
            self.last_reason = ""
            return ""
        except Exception:
            self.last_reason = "privacy check failed"
            return self.last_reason

    def filter(self, img: Any, width: int, height: int) -> Tuple[Any, str]:
        reason = self.check()
        if reason:
            out = black_like(img)
            self.blocked = reason
            self.last_reason = reason
            return out, reason
        if self.mode == "full":
            self.blocked = ""
            return img, ""
        try:
            rects = self.ax.window_rects() or []
        except Exception:
            reason = "privacy check failed"
            self.blocked = reason
            self.last_reason = reason
            return black_like(img), reason
        if not rects:
            reason = "no app windows found"
            self.blocked = reason
            self.last_reason = reason
            return black_like(img), reason
        masked = mask(img, rects, width, height)
        try:
            leak = lit_outside(masked, rects, width, height)
        except Exception:
            leak = 1.0
        if leak > GUARD_LIMIT:
            reason = "privacy guard tripped"
            self.blocked = reason
            self.last_reason = reason
            return black_like(img), reason
        self.blocked = ""
        self.last_reason = ""
        return masked, ""

    def grab_live(self, grab: Callable[[], Tuple[Any, int, int]]) -> Callable[[], Tuple[Any, int, int]]:
        def live_grab() -> Tuple[Any, int, int]:
            img, width, height = grab()
            out, _reason = self.filter(img, width, height)
            return out, width, height
        return live_grab

    def grab_jpeg(self, grab: Callable[[], Tuple[Any, int, int]], max_side: int = 1280,
                  quality: int = 70) -> Callable[[], Tuple[bytes, int, int]]:
        from live7.livescreen7 import encode_frame

        def jpeg_grab() -> Tuple[bytes, int, int]:
            img, width, height = grab()
            out, reason = self.filter(img, width, height)
            if reason:
                raise RuntimeError(f"screen hidden for privacy: {reason}")
            return encode_frame(out, max_side=max_side, quality=quality), width, height
        return jpeg_grab


def register_privacy_tools(registry: Any, pf: PrivacyFilter) -> None:
    from sentinel_orchestrator import Capability, RiskLevel, ToolSpec

    async def screen_privacy(payload: Any) -> Dict[str, Any]:
        data = payload if isinstance(payload, dict) else {}
        mode = str(data.get("mode", "") or "").strip()
        if not mode:
            return {"ok": True, "mode": pf.mode, "blocked": pf.blocked}
        out = dict(pf.set_mode(mode))
        out["blocked"] = pf.blocked
        return out

    registry.register(ToolSpec("screen_privacy", screen_privacy, RiskLevel.LOW, Capability.NONE))
