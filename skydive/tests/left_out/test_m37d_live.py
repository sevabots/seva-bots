"""M37d-live exam — live screen: change-gated JPEG frames into the live session, newest frame reused for clicks.
Spec: live7/livescreen7.py docstring. Fakes only: no real screen, no network."""
import asyncio
import io
import sys
from pathlib import Path

import pytest
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from live7.livescreen7 import (  # noqa: E402
    LIVE_TOOLS, ChangeGate, LiveScreen, encode_frame, image_mime, make_live_capture, register_live_tools,
)
from live7.tools import TOOL_PURPOSE  # noqa: E402
from sentinel_orchestrator import ActionIntent, PolicyEngine, ToolRegistry  # noqa: E402


def run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


def screen(shade=200, box=None, size=(1512, 982)):
    img = Image.new("RGB", size, (shade, shade, shade))
    if box:
        ImageDraw.Draw(img).rectangle(box, fill=(0, 0, 0))
    return img


class Clock:
    def __init__(self, t=10.0):
        self.t = t

    def __call__(self):
        return self.t


# ---------- gate ----------

def test_gate_first_change_heartbeat():
    g = ChangeGate(threshold=1.5, heartbeat_s=2.0)
    a = screen()
    assert g.should_send(a, 0.0) is True              # first
    assert g.should_send(a, 0.5) is False             # same, before heartbeat
    assert g.should_send(screen(box=(0, 0, 700, 500)), 0.8) is True   # big change
    assert g.should_send(screen(box=(0, 0, 700, 500)), 1.0) is False
    assert g.should_send(screen(box=(0, 0, 700, 500)), 2.9) is True   # heartbeat (2.0 s after 0.8)
    g.reset()
    assert g.should_send(screen(box=(0, 0, 700, 500)), 3.0) is True


def test_gate_tiny_change_is_skipped():
    g = ChangeGate(threshold=1.5, heartbeat_s=99)
    g.should_send(screen(), 0.0)
    assert g.should_send(screen(box=(10, 10, 14, 14)), 0.1) is False  # a blinking cursor


# ---------- encode ----------

def test_encode_frame_small_jpeg():
    data = encode_frame(screen(box=(100, 100, 400, 300), size=(3024, 1964)))
    assert data[:2] == b"\xff\xd8"
    im = Image.open(io.BytesIO(data))
    assert max(im.size) == 1280 and im.format == "JPEG"
    small = encode_frame(screen(size=(800, 500)))
    assert Image.open(io.BytesIO(small)).size == (800, 500)          # never upscaled


@pytest.mark.parametrize("data, mime", [(b"\xff\xd8\xff\xe0abc", "image/jpeg"), (b"\x89PNG\r\n", "image/png"),
                                        (b"", "image/png")])
def test_image_mime(data, mime):
    assert image_mime(data) == mime


# ---------- loop ----------

class Feed:
    """grab() returns the frames in order, or raises an Exception item."""

    def __init__(self, items):
        self.items = list(items)

    def __call__(self):
        item = self.items.pop(0)
        if isinstance(item, Exception):
            raise item
        return item, 1512, 982


def sender(result=True):
    got = []

    async def send(jpeg):
        got.append(jpeg)
        if isinstance(result, Exception):
            raise result
        return result
    send.got = got
    return send


def test_tick_sent_skipped_dropped_and_latest():
    clock = Clock()
    s = sender(True)
    live = LiveScreen(Feed([screen(), screen(), screen(box=(0, 0, 800, 600))]), s,
                      gate=ChangeGate(heartbeat_s=60), now=clock)
    assert live.latest() is None
    assert run(live.tick()) == "sent"
    jpeg, w, h = live.latest()
    assert jpeg[:2] == b"\xff\xd8" and (w, h) == (1512, 982) and s.got == [jpeg]
    assert run(live.tick()) == "skipped"
    assert run(live.tick()) == "sent"
    st = live.stats()
    assert (st["grabbed"], st["sent"], st["skipped"], st["errors"]) == (3, 2, 1, 0)
    assert isinstance(st["last_ms"], float)


def test_latest_expires():
    clock = Clock(10.0)
    live = LiveScreen(Feed([screen()]), sender(), now=clock)
    run(live.tick())
    clock.t = 11.9
    assert live.latest() is not None
    clock.t = 12.1
    assert live.latest() is None
    assert live.latest(max_age_s=5) is not None


def test_dropped_still_keeps_latest():
    live = LiveScreen(Feed([screen()]), sender(False), now=Clock())
    assert run(live.tick()) == "dropped"
    assert live.stats()["dropped"] == 1 and live.latest() is not None


def test_errors_stop_after_max():
    live = LiveScreen(Feed([RuntimeError("no permission")] * 3), sender(), now=Clock(), max_errors=3)
    live.on = True
    assert [run(live.tick()) for _ in range(3)] == ["error", "error", "error"]
    assert live.on is False and "no permission" in live.error and live.stats()["errors"] == 3


def test_error_count_resets_on_success():
    feed = Feed([RuntimeError("x"), screen(), RuntimeError("y"), RuntimeError("z")])
    live = LiveScreen(feed, sender(), now=Clock(), max_errors=3)
    live.on = True
    for _ in range(4):
        run(live.tick())
    assert live.on is True


def test_send_raising_is_an_error():
    live = LiveScreen(Feed([screen()]), sender(RuntimeError("socket closed")), now=Clock())
    assert run(live.tick()) == "error"


def test_start_stop_runs_loop():
    async def scenario():
        live = LiveScreen(Feed([screen(shade=s) for s in range(0, 250, 10)]), sender(), fps=50.0)
        st = await live.start()
        assert st["on"] is True and live.on
        again = await live.start()                     # no second loop
        assert again["on"] is True
        await asyncio.sleep(0.15)
        st = await live.stop()
        assert st["on"] is False and st["sent"] >= 2
        n = st["grabbed"]
        await asyncio.sleep(0.1)
        assert live.stats()["grabbed"] == n            # loop really stopped
        assert live.latest() is None                   # frame dropped on stop
        await live.stop()                              # safe twice
    run(scenario())


# ---------- capture for ScreenController ----------

def test_make_live_capture_prefers_live_frame():
    calls = []

    def fallback():
        calls.append(1)
        return b"PNG", 10, 20
    live = LiveScreen(Feed([screen()]), sender(), now=Clock())
    cap = make_live_capture(live, fallback)
    assert cap() == (b"PNG", 10, 20) and calls == [1]
    run(live.tick())
    data, w, h = cap()
    assert data[:2] == b"\xff\xd8" and (w, h) == (1512, 982) and calls == [1]


def test_gemini_asker_labels_jpeg():
    from live7.screen_tools import make_gemini_asker
    seen = {}

    class Models:
        def generate_content(self, model, contents, config):
            seen["mime"] = contents[0].inline_data.mime_type
            return type("R", (), {"text": "[]"})()

    class Client:
        models = Models()
    ask = make_gemini_asker(Client())
    ask("m", b"\xff\xd8\xff\xe0jpeg", "p")
    assert seen["mime"] == "image/jpeg"
    ask("m", b"\x89PNG....", "p")
    assert seen["mime"] == "image/png"


# ---------- tools ----------

def test_live_tools_risk_and_calls():
    changes = []

    async def on_change(on):
        changes.append(on)
    live = LiveScreen(Feed([screen()] * 50), sender(), fps=50.0)
    reg = ToolRegistry()
    register_live_tools(reg, live, on_change=on_change)
    assert LIVE_TOOLS == ("screen_live_on", "screen_live_off", "screen_live_status")
    policy = PolicyEngine()
    asks = {}
    for name in LIVE_TOOLS:
        spec = reg.get(name)
        asks[name] = policy.evaluate(ActionIntent(tool=name, payload={}, risk=spec.risk,
                                                  capabilities=spec.capabilities)).needs_approval
        assert TOOL_PURPOSE.get(name), name
    assert asks == {"screen_live_on": True, "screen_live_off": False, "screen_live_status": False}

    async def scenario():
        on = await reg.get("screen_live_on").fn({})
        assert on["ok"] is True and on["on"] is True
        st = await reg.get("screen_live_status").fn({})
        assert st["ok"] is True and st["on"] is True
        off = await reg.get("screen_live_off").fn({})
        assert off["ok"] is True and off["on"] is False
    run(scenario())
    assert changes == [True, False]


# ---------- wiring ----------

def test_live_main_and_page_wired():
    src = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    for needle in ("LiveScreen(", "grab_mac", "make_live_capture", "register_live_tools", "screen_live_on",
                   "live_screen"):
        assert needle in src, needle
    page = (ROOT / "static" / "live.html").read_text(encoding="utf-8")
    assert 'case "live_screen"' in page


def test_unchanged_screen_keeps_latest_fresh():
    clock = Clock(10.0)
    live = LiveScreen(Feed([screen(), screen(), screen()]), sender(), gate=ChangeGate(heartbeat_s=60), now=clock)
    run(live.tick())
    clock.t = 11.5
    assert run(live.tick()) == "skipped"
    clock.t = 13.0                     # 3 s after the send, 1.5 s after the unchanged tick
    assert live.latest() is not None
    clock.t = 16.0
    assert live.latest() is None


def test_esc_stop_turns_the_badge_off():
    src = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    i = src.index("def _on_live_kill")
    assert "_live_changed(False)" in src[i:i + 600]
