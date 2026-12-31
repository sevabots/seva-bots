"""M37d2 exam — screen privacy (live7/privacy7.py). Spec: its docstring. Synthetic images only."""
import asyncio
import io
import sys
from pathlib import Path

import pytest
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from live7.privacy7 import (  # noqa: E402
    GUARD_LIMIT, MODES, SENSITIVE_APPS, PrivacyFilter, black_like, lit_outside, mask, register_privacy_tools,
)
from sentinel_orchestrator import ActionIntent, PolicyEngine, ToolRegistry  # noqa: E402

W, H = 1000, 500            # screen points
IMG = (2000, 1000)          # Retina pixels (scale 2)


def white():
    return Image.new("RGB", IMG, (255, 255, 255))


class AX:
    def __init__(self, app="Safari", role="AXTextField", rects=([100, 50, 300, 200],), fail=False):
        self.app, self.role, self.rects, self.fail = app, role, [list(r) for r in rects], fail

    def front_app(self):
        if self.fail:
            raise RuntimeError("ax died")
        return (42, self.app)

    def focused(self):
        if self.fail:
            raise RuntimeError("ax died")
        return {"app": self.app, "role": self.role, "name": "x"}

    def window_rects(self):
        if self.fail:
            raise RuntimeError("ax died")
        return self.rects


def test_constants():
    assert MODES == ("app", "full") and GUARD_LIMIT == 0.005 and "1password" in SENSITIVE_APPS


def test_mask_keeps_only_the_window_in_retina_pixels():
    m = mask(white(), [[100, 50, 300, 200]], W, H, pad=0)
    assert m.size == IMG and m.mode == "RGB"
    assert m.getpixel((250, 150)) == (255, 255, 255)        # inside: point (125, 75) * 2
    # pixel (900, 700) = point (450, 350): outside the rect (x 100..400, y 50..250)
    assert m.getpixel((900, 700)) == (0, 0, 0)
    assert m.getpixel((10, 10)) == (0, 0, 0) and m.getpixel((1999, 999)) == (0, 0, 0)
    assert lit_outside(m, [[100, 50, 300, 200]], W, H) == 0.0


def test_mask_scales_down_for_thumbnails_and_clips():
    small = Image.new("RGB", (500, 250), (255, 255, 255))     # scale 0.5
    m = mask(small, [[900, 400, 500, 500]], W, H, pad=0)       # runs off the bottom-right corner
    assert m.getpixel((499, 249)) == (255, 255, 255) and m.getpixel((440, 190)) == (0, 0, 0)


def test_mask_no_rects_is_black_and_black_like():
    assert mask(white(), [], W, H).getbbox() is None
    b = black_like(white())
    assert b.size == IMG and b.getbbox() is None


def test_lit_outside_measures_share():
    img = Image.new("RGB", IMG, (0, 0, 0))
    img.paste((255, 255, 255), (0, 0, 1000, 1000))            # left half of the image lit
    share = lit_outside(img, [[0, 0, 100, 100]], W, H, pad=0)
    assert 0.45 < share < 0.5


def test_filter_app_mode_masks():
    pf = PrivacyFilter(AX())
    out, reason = pf.filter(white(), W, H)
    assert reason == "" and pf.blocked == "" and out.getpixel((10, 10)) == (0, 0, 0)
    assert out.getpixel((250, 150)) == (255, 255, 255)


def test_filter_full_mode_passes_whole_screen():
    pf = PrivacyFilter(AX(), mode="full")
    img = white()
    out, reason = pf.filter(img, W, H)
    assert reason == "" and out.getpixel((10, 10)) == (255, 255, 255)


@pytest.mark.parametrize("mode", ["app", "full"])
def test_password_field_blocks_every_mode(mode):
    pf = PrivacyFilter(AX(role="AXSecureTextField"), mode=mode)
    out, reason = pf.filter(white(), W, H)
    assert "password" in reason and out.getbbox() is None and pf.blocked == reason


@pytest.mark.parametrize("app", ["1Password", "Keychain Access", "Bitwarden", "My Bank"])
def test_sensitive_apps_block(app):
    pf = PrivacyFilter(AX(app=app), mode="full", sensitive_apps=["My Bank"])
    out, reason = pf.filter(white(), W, H)
    assert reason.startswith("sensitive app") and out.getbbox() is None


def test_fail_closed():
    pf = PrivacyFilter(AX(fail=True), mode="full")
    out, reason = pf.filter(white(), W, H)
    assert reason == "privacy check failed" and out.getbbox() is None
    pf2 = PrivacyFilter(AX(rects=()))
    out2, reason2 = pf2.filter(white(), W, H)
    assert reason2 and out2.getbbox() is None


def test_guard_trips_when_mask_leaks(monkeypatch):
    import live7.privacy7 as p7
    monkeypatch.setattr(p7, "mask", lambda img, rects, w, h, pad=4: img)   # a broken mask
    pf = PrivacyFilter(AX())
    out, reason = pf.filter(white(), W, H)
    assert reason and out.getbbox() is None


def test_set_mode():
    pf = PrivacyFilter(AX())
    assert pf.set_mode("full") == {"ok": True, "mode": "full"} and pf.mode == "full"
    bad = pf.set_mode("none")
    assert bad["ok"] is False and pf.mode == "full"


def test_grab_live_and_grab_jpeg():
    pf = PrivacyFilter(AX())
    g = pf.grab_live(lambda: (white(), W, H))
    img, w, h = g()
    assert (w, h) == (W, H) and img.getpixel((10, 10)) == (0, 0, 0)
    j = pf.grab_jpeg(lambda: (white(), W, H), max_side=640)
    jpeg, w2, h2 = j()
    assert jpeg[:2] == b"\xff\xd8" and (w2, h2) == (W, H)
    assert max(Image.open(io.BytesIO(jpeg)).size) == 640
    blocked = PrivacyFilter(AX(role="AXSecureTextField")).grab_jpeg(lambda: (white(), W, H))
    with pytest.raises(RuntimeError, match="screen hidden for privacy: password"):
        blocked()
    img_b, _, _ = PrivacyFilter(AX(role="AXSecureTextField")).grab_live(lambda: (white(), W, H))()
    assert img_b.getbbox() is None


def test_tool():
    pf = PrivacyFilter(AX())
    reg = ToolRegistry()
    register_privacy_tools(reg, pf)
    spec = reg.get("screen_privacy")
    assert not PolicyEngine().evaluate(ActionIntent(tool="screen_privacy", payload={}, risk=spec.risk,
                                                    capabilities=spec.capabilities)).needs_approval
    run = lambda p: asyncio.new_event_loop().run_until_complete(spec.fn(p))  # noqa: E731
    assert run({}) == {"ok": True, "mode": "app", "blocked": ""}
    assert run({"mode": "full"})["mode"] == "full" and pf.mode == "full"
    assert run({"mode": "x"})["ok"] is False


def test_wiring():
    main = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    assert "PrivacyFilter(" in main and "register_privacy_tools" in main
    assert "grab_live(" in main and "grab_jpeg(" in main
    assert "LiveScreen(grab_mac" not in main                       # live frames go through the filter
    from agent7 import TOOL_HINTS
    from live7.tools import TOOL_PURPOSE
    assert "screen_privacy" in TOOL_HINTS and TOOL_PURPOSE.get("screen_privacy")
    from live7.ax7 import MacAX
    assert callable(getattr(MacAX, "window_rects", None))
