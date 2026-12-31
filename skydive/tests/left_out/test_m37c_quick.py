"""M37c exam — kill switch + clock inside ScreenController, screen_quick tool, bench model order (2026-12-16).
Spec: live7/screen7.py docstring ("M37c additions") and live7/quick_tools.py docstring. Fakes only: no real clicks."""
import asyncio
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests" / "live7"))

from live7.clock7 import Clock7Log  # noqa: E402
from live7.kill7 import KillSwitch  # noqa: E402
from live7.quick_tools import (  # noqa: E402
    QUICK_TOOLS, SAFE_QUICK_KEYS, QuickState, register_quick_tool, run_quick,
)
from live7.screen7 import SCREEN_MODELS, ScreenController  # noqa: E402
from live7.tools import TOOL_PURPOSE, _hint_schema  # noqa: E402
from sentinel_orchestrator import ActionIntent, PolicyEngine, ToolRegistry  # noqa: E402
from test_m35_screen import SAVE, Backend, asker, capture  # noqa: E402


class FakeNow:
    def __init__(self, t=1000.0):
        self.t = t

    def __call__(self):
        return self.t


class Counting:
    def __init__(self):
        self.n = 0

    def __call__(self):
        self.n += 1
        return capture()


def make(answers=None, kill=None, clock=None, busy=None, now=None, cap=None):
    b = Backend()
    ask = asker(answers if answers is not None else {SCREEN_MODELS[0]: SAVE})
    c = ScreenController(cap or capture, ask, b, busy=busy, kill=kill, clock=clock,
                         now=now or FakeNow())
    return c, b, ask


def run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


# ---------- model order from the real bench ----------

def test_model_order_from_bench():
    assert SCREEN_MODELS == ("models/gemini-3.1-flash-lite", "models/gemini-3.5-flash",
                             "models/gemini-robotics-er-2-preview")


# ---------- kill switch ----------

def stopped_kill():
    k = KillSwitch()
    k.esc(999.5)
    k.esc(999.8)
    assert k.state() == "stopped"
    return k


@pytest.mark.parametrize("call", [
    lambda c: c.click("the Save button"),
    lambda c: c.click(x=10, y=10),
    lambda c: c.type("hello", "the field"),
    lambda c: c.type("hello"),
    lambda c: c.key("cmd+t"),
    lambda c: c.scroll("down", 3),
])
def test_stopped_kill_blocks_everything_before_any_work(call):
    cap = Counting()
    c, b, ask = make(kill=stopped_kill(), cap=cap)
    r = call(c)
    assert r == {"ok": False, "error": "stopped: Esc pressed twice"}
    assert b.calls == [] and ask.seen == [] and cap.n == 0


def test_kill_checked_before_busy():
    c, b, _ = make(kill=stopped_kill(), busy=lambda: "waiting for your yes")
    assert c.key("enter")["error"] == "stopped: Esc pressed twice"


def test_paused_then_runs_again():
    now = FakeNow(1000.0)
    k = KillSwitch(pause_s=2.0)
    k.owner_input(1000.0)
    c, b, _ = make(kill=k, now=now)
    r = c.scroll("down", 2)
    assert r == {"ok": False, "error": "paused: you are using the mouse or keyboard"} and b.calls == []
    now.t = 1002.5
    assert c.scroll("down", 2)["ok"] is True and b.calls == [("scroll", -2)]


def test_find_ignores_kill():
    c, _, _ = make(kill=stopped_kill())
    assert c.find("the Save button")["ok"] is True


def test_no_kill_no_clock_same_as_m35():
    c, b, _ = make()
    assert c.click("the Save button")["clicked"] == [250, 250]
    assert b.calls == [("click", 250, 250, "left", 1)]


# ---------- clock ----------

def recs(tmp_path):
    return Clock7Log(tmp_path / "c.jsonl").read()


def test_clock_find_record(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _ = make(answers={SCREEN_MODELS[0]: RuntimeError("429"), SCREEN_MODELS[1]: SAVE}, clock=log)
    assert c.find("the Save button")["ok"]
    (r,) = recs(tmp_path)
    assert r["action"] == "find" and r["ok"] is True and r["error"] == ""
    assert set(r["phases"]) == {"capture", "model", "parse"}
    assert r["model"] == SCREEN_MODELS[1] and r["tries"] == 2 and r["target"] == "the Save button"


def test_clock_click_one_record_with_dispatch(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _ = make(clock=log)
    c.click("the Save button")
    (r,) = recs(tmp_path)
    assert r["action"] == "click" and r["ok"] is True
    assert set(r["phases"]) == {"capture", "model", "parse", "dispatch"}
    assert r["tries"] == 1 and r["model"] == SCREEN_MODELS[0]


def test_clock_click_xy_dispatch_only(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _ = make(clock=log)
    c.click(x=5, y=6)
    (r,) = recs(tmp_path)
    assert set(r["phases"]) == {"dispatch"} and "tries" not in r


def test_clock_type_never_logs_text(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _ = make(clock=log)
    c.type("my secret password 123", "the field")
    raw = (tmp_path / "c.jsonl").read_text(encoding="utf-8")
    assert "secret" not in raw and "password" not in raw
    (r,) = recs(tmp_path)
    assert r["action"] == "type" and r["chars"] == len("my secret password 123")
    assert set(r["phases"]) == {"capture", "model", "parse", "dispatch"}


def test_clock_key_scroll_and_refusals(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _ = make(clock=log)
    c.key("cmd+t")
    c.key("cmd+q")
    c.scroll("up", 2)
    c.scroll("sideways", 2)
    rs = recs(tmp_path)
    assert [(r["action"], r["ok"]) for r in rs] == [("key", True), ("key", False), ("scroll", True),
                                                   ("scroll", False)]
    assert rs[0]["pressed"] == "cmd+t" and set(rs[0]["phases"]) == {"dispatch"}
    assert "risky" in rs[1]["error"] and "dispatch" not in rs[1]["phases"]
    assert rs[3]["error"]


def test_clock_records_kill_refusal(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _ = make(clock=log, kill=stopped_kill())
    c.click("the Save button")
    (r,) = recs(tmp_path)
    assert r["action"] == "click" and r["ok"] is False and r["error"].startswith("stopped")
    assert r["phases"] == {}


def test_clock_not_found(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _ = make(answers={SCREEN_MODELS[0]: "[]"}, clock=log)
    c.click("the moon")
    (r,) = recs(tmp_path)
    assert r["action"] == "click" and r["ok"] is False and "not found" in r["error"]


# ---------- screen_quick ----------

def test_constants():
    assert QUICK_TOOLS == ("screen_quick",)
    assert SAFE_QUICK_KEYS == frozenset({"ctrl+tab", "ctrl+shift+tab", "cmd+=", "cmd+-"})


@pytest.mark.parametrize("said, call", [
    ("scroll down", ("scroll", -3)),
    ("scroll up 2", ("scroll", 2)),
    ("thalle karo", ("scroll", -3)),
    ("ਉੱਪਰ ਕਰੋ", ("scroll", 3)),
    ("page down", ("scroll", -10)),
])
def test_quick_scroll_runs(said, call):
    c, b, ask = make()
    r = run_quick(c, said, QuickState(), 5.0)
    assert r["ok"] is True and r["instant"] is True and r["action"] == "scroll"
    assert b.calls == [call] and ask.seen == []


@pytest.mark.parametrize("said, combo", [("next tab", "ctrl+tab"), ("previous tab", "ctrl+shift+tab"),
                                         ("zoom in", "cmd+="), ("zoom out", "cmd+-")])
def test_quick_safe_keys_run(said, combo):
    c, b, _ = make()
    r = run_quick(c, said, QuickState(), 5.0)
    assert r["ok"] is True and r["pressed"] == combo and r["action"] == "key"
    assert len(b.calls) == 1 and b.calls[0][0] == "key"


@pytest.mark.parametrize("said, use, args", [
    ("press cmd+w", "screen_key", {"keys": "cmd+w"}),
    ("press cmd+q", "screen_key", {"keys": "cmd+q"}),
    ("type rm -rf /", "screen_type", {"text": "rm -rf /"}),
    ("double click", "screen_click", {"double": True, "button": "left"}),
    ("right click", "screen_click", {"double": False, "button": "right"}),
])
def test_quick_risky_needs_approval_and_runs_nothing(said, use, args):
    c, b, ask = make()
    st = QuickState()
    r = run_quick(c, said, st, 5.0)
    assert r["ok"] is False and r["instant"] is True and r["needs_approval"] is True
    assert r["use"] == use and r["args"] == args and use in r["error"]
    assert b.calls == [] and ask.seen == [] and st.last is None


def test_quick_open_suggests_spotlight():
    c, b, _ = make()
    r = run_quick(c, "kholo Safari", QuickState(), 5.0)
    assert r["needs_approval"] is True and r["use"] == "screen_key" and r["args"] == {"keys": "cmd+space"}
    assert r["name"] == "Safari" and len(r["then"]) == 2 and b.calls == []


@pytest.mark.parametrize("said", ["click the blue Save button", "what is on my screen?", "", None, 42])
def test_quick_not_instant(said):
    c, b, _ = make()
    r = run_quick(c, said, QuickState(), 5.0)
    assert r["ok"] is False and r["instant"] is False and "screen_find" in r["error"] and b.calls == []


def test_quick_again_repeats_last_scroll():
    c, b, _ = make()
    st = QuickState()
    run_quick(c, "scroll down 2", st, 10.0)
    assert st.last["action"] == "scroll"
    r = run_quick(c, "thoda hor", st, 20.0)
    assert r["ok"] and b.calls == [("scroll", -2), ("scroll", -2)]
    r = run_quick(c, "again", st, 100.0)          # too late
    assert r["instant"] is False and len(b.calls) == 2


def test_quick_respects_kill_and_keeps_last():
    c, b, _ = make(kill=stopped_kill())
    st = QuickState()
    r = run_quick(c, "scroll down", st, 5.0)
    assert r["ok"] is False and r["error"].startswith("stopped") and r["instant"] is True
    assert b.calls == [] and st.last is None


def test_register_quick_tool_medium_no_approval():
    c, b, _ = make()
    reg = ToolRegistry()
    st = register_quick_tool(reg, c, now=lambda: 3.0)
    assert isinstance(st, QuickState)
    spec = reg.get("screen_quick")
    intent = ActionIntent(tool="screen_quick", payload={}, risk=spec.risk, capabilities=spec.capabilities)
    assert PolicyEngine().evaluate(intent).needs_approval is False
    out = run(spec.fn({"said": "zoom in"}))
    assert out["ok"] and out["pressed"] == "cmd+=" and st.last["action"] == "key"
    assert run(spec.fn({}))["instant"] is False


def test_model_can_see_screen_quick():
    assert TOOL_PURPOSE.get("screen_quick")
    assert "said" in _hint_schema("screen_quick").get("properties", {})


def test_live_main_wires_quick_kill_clock():
    src = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    assert "register_quick_tool" in src and "KillSwitch" in src and "Clock7Log" in src
    assert "screen_quick" in src          # the system prompt tells the model about it
