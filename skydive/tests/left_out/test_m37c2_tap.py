"""M37c2 exam — listen-only event tap feeds the kill switch; 7's own events are marked (2026-12-16).
Spec: live7/tap7.py docstring and the M37c2 note in live7/screen7.py. Fakes only: no real tap, no real events."""
import asyncio
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from live7 import tap7  # noqa: E402
from live7.kill7 import KillSwitch  # noqa: E402
from live7.screen7 import OWN_EVENT_MARK, MacInput  # noqa: E402
from live7.tap7 import (  # noqa: E402
    ESC_KEYCODE, KEY_DOWN, LEFT_DOWN, MOUSE_MOVED, OTHER_DOWN, RIGHT_DOWN, SCROLL, TAP_DISABLED_BY_TIMEOUT,
    TAP_DISABLED_BY_USER, WATCHED, InputMonitor, classify, register_resume_tool,
)
from live7.tools import TOOL_PURPOSE  # noqa: E402
from sentinel_orchestrator import ActionIntent, PolicyEngine, ToolRegistry  # noqa: E402


class Clock:
    def __init__(self, t=100.0):
        self.t = t

    def __call__(self):
        return self.t


def run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


# ---------- classify ----------

def test_mark_value():
    assert OWN_EVENT_MARK == 0x7E7E0007


@pytest.mark.parametrize("etype, key, data, want", [
    (KEY_DOWN, ESC_KEYCODE, 0, "esc"),
    (KEY_DOWN, 0, 0, "input"),
    (KEY_DOWN, ESC_KEYCODE, OWN_EVENT_MARK, "own"),
    (LEFT_DOWN, 0, 0, "input"),
    (RIGHT_DOWN, 0, 0, "input"),
    (OTHER_DOWN, 0, 0, "input"),
    (SCROLL, 0, 0, "input"),
    (MOUSE_MOVED, 0, 0, "input"),
    (MOUSE_MOVED, 0, OWN_EVENT_MARK, "own"),
    (11, ESC_KEYCODE, 0, None),               # key up
    (12, 0, 0, None),                         # flags changed
    (TAP_DISABLED_BY_TIMEOUT, 0, 0, None),
    (TAP_DISABLED_BY_USER, 0, 0, None),
    (999, 0, 0, None),
])
def test_classify(etype, key, data, want):
    assert classify(etype, key, data) == want


def test_watched_types():
    assert set(WATCHED) == {1, 3, 5, 6, 7, 10, 22, 25}


# ---------- monitor -> kill switch ----------

def test_owner_mouse_pauses_and_own_events_do_not():
    clock = Clock()
    k = KillSwitch(pause_s=2.0)
    m = InputMonitor(k, now=clock)
    assert m.handle(LEFT_DOWN, 0, OWN_EVENT_MARK) == "own"
    assert k.state() == "running"
    assert m.handle(MOUSE_MOVED, 0, 0) == "input"
    assert k.state() == "paused" and not k.may_act(101.0)
    assert k.may_act(102.5)
    assert m.counts == {"own": 1, "esc": 0, "input": 1}


def test_esc_twice_stops_and_on_kill_once():
    clock = Clock()
    k = KillSwitch()
    calls = []
    m = InputMonitor(k, now=clock, on_kill=lambda: calls.append(clock()))
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    assert k.state() == "paused" and calls == []        # one Esc = the owner's hand
    clock.t = 100.4
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    assert k.state() == "stopped" and calls == [100.4]
    clock.t = 100.6
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)                  # third Esc: no second on_kill
    m.handle(LEFT_DOWN, 0, 0)
    assert k.state() == "stopped" and calls == [100.4]
    k.reset()
    clock.t = 200.0
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    clock.t = 200.5
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    assert calls == [100.4, 200.5]
    assert m.counts["esc"] == 5


def test_slow_esc_does_not_stop():
    clock = Clock()
    k = KillSwitch()
    m = InputMonitor(k, now=clock)
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    clock.t = 102.0
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    assert k.state() != "stopped"


def test_on_kill_error_is_swallowed():
    clock = Clock()
    k = KillSwitch()

    def boom():
        raise RuntimeError("x")
    m = InputMonitor(k, now=clock, on_kill=boom)
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    m.handle(KEY_DOWN, ESC_KEYCODE, 0)
    assert k.state() == "stopped"


def test_ignored_events_change_nothing():
    k = KillSwitch()
    m = InputMonitor(k, now=Clock())
    assert m.handle(11, 0, 0) is None and m.handle(TAP_DISABLED_BY_TIMEOUT, 0, 0) is None
    assert k.state() == "running" and m.counts == {"own": 0, "esc": 0, "input": 0}


def test_start_off_mac(monkeypatch):
    monkeypatch.setattr(tap7.sys, "platform", "linux")
    m = InputMonitor(KillSwitch())
    assert m.start() is False and "macOS only" in m.error and m.running() is False
    m.stop()                                            # safe


def test_fresh_monitor_state():
    m = InputMonitor(KillSwitch())
    assert m.error == "" and m.running() is False
    m.stop()


# ---------- 7's own events carry the mark ----------

class FakeCG:
    def __init__(self):
        self.calls = []

    def CGEventSetIntegerValueField(self, ev, field, value):
        self.calls.append(("set", ev, field, value))

    def CGEventPost(self, tap, ev):
        self.calls.append(("post", tap, ev))

    def CFRelease(self, ev):
        self.calls.append(("release", ev))


def test_macinput_marks_before_posting():
    m = MacInput()
    cg = FakeCG()
    m._cg = cg
    m._post("EV")
    assert cg.calls == [("set", "EV", 42, OWN_EVENT_MARK), ("post", 0, "EV"), ("release", "EV")]


# ---------- resume needs the owner's yes ----------

def test_resume_tool():
    k = KillSwitch()
    k.esc(1.0)
    k.esc(1.2)
    reg = ToolRegistry()
    register_resume_tool(reg, k)
    spec = reg.get("screen_resume")
    intent = ActionIntent(tool="screen_resume", payload={}, risk=spec.risk, capabilities=spec.capabilities)
    assert PolicyEngine().evaluate(intent).needs_approval is True
    assert run(spec.fn({})) == {"ok": True, "was": "stopped", "now": "running"}
    assert TOOL_PURPOSE.get("screen_resume")


def test_live_main_starts_the_tap():
    src = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    assert "InputMonitor" in src and "register_resume_tool" in src and ".start()" in src
