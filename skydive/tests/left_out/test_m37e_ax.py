"""M37e exam — Accessibility first: find controls by name with no screenshot and no model (2026-12-16).
Spec: live7/ax7.py docstring. Fakes only (no real AX calls except a harmless trusted()/import check)."""
import asyncio
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT / "tests" / "live7"))

from live7 import ax7  # noqa: E402
from live7.ax7 import AX_TOOLS, MacAX, format_table, match, register_ax_tools, score, words  # noqa: E402
from live7.clock7 import PHASES, Clock7Log  # noqa: E402
from live7.screen7 import SCREEN_MODELS, ScreenController  # noqa: E402
from live7.tools import TOOL_PURPOSE  # noqa: E402
from sentinel_orchestrator import ActionIntent, PolicyEngine, ToolRegistry  # noqa: E402
from test_m35_screen import SAVE, Backend, asker  # noqa: E402


def el(role, name, x, y, w=80, h=24):
    return {"role": role, "name": name, "x": x, "y": y, "w": w, "h": h}


WINDOW = [
    el("AXMenuBarItem", "File", 70, 11),
    el("AXMenuBarItem", "Edit", 110, 11),
    el("AXTextField", "Search", 600, 90, 400, 30),
    el("AXButton", "Save", 1250, 865),
    el("AXButton", "Delete", 1075, 865),
    el("AXButton", "Send", 1410, 780),
    el("AXCheckBox", "Remember me", 700, 488),
    el("AXStaticText", "Results", 400, 200),
    el("AXRow", "Result one", 400, 240, 600, 30),
    el("AXRow", "Result two", 400, 280, 600, 30),
    el("AXRow", "Result three", 400, 320, 600, 30),
    el("AXButton", "", 20, 20),
    el("AXButton", "Hidden", 50, 50, 0, 0),
    el("AXButton", "ਸੇਵ ਕਰੋ", 900, 700),
]


# ---------- words / score ----------

def test_words():
    assert words("Click the Buttons, please!") == ["click", "the", "button", "please"]
    assert words("glass") == ["glass"]
    assert words("ਸੇਵ ਕਰੋ") == ["ਸੇਵ", "ਕਰੋ"]


def test_score_rules():
    save = el("AXButton", "Save", 0, 0)
    assert score(["save"], None, save) == 1.0
    assert score(["sav"], None, save) == 1.0                     # prefix
    assert score(["save"], ax7.TEXT_ROLES, save) == 0.5          # wrong role halves
    assert score([], ax7.BUTTON_ROLES, save) == pytest.approx(0.9)       # 0.6 + right role 0.3
    assert score(["save"], None, el("AXButton", "Save", 0, 0, 0, 10)) == 0.0
    assert score(["result"], None, el("AXStaticText", "Results", 0, 0)) == pytest.approx(0.6)


# ---------- match ----------

@pytest.mark.parametrize("target, name", [
    ("the Save button", "Save"),
    ("Delete", "Delete"),
    ("the search field", "Search"),
    ("File menu", "File"),
    ("the checkbox that says Remember me", "Remember me"),
    ("send", "Send"),
    ("ਸੇਵ ਕਰੋ", "ਸੇਵ ਕਰੋ"),
    ("the second result", "Result two"),
    ("the last result", "Result three"),
    ("first result", "Result one"),
])
def test_match_finds(target, name):
    got = match(target, WINDOW)
    assert got is not None and got[0]["name"] == name, (target, got)


@pytest.mark.parametrize("target", ["the purple elephant", "", "Hidden", "the fifth result"])
def test_match_none(target):
    assert match(target, WINDOW) is None


def test_window_menu_and_role_only_ambiguity():
    menus = [el("AXMenuBarItem", n, x, 11) for n, x in (("Apple", 27), ("Shell", 144), ("Window", 400))]
    assert match("the Window menu", menus)[0]["name"] == "Window"
    assert match("the menu", menus) is None                       # only a role, 3 fit: vision decides
    assert match("the menu", menus[:1])[0]["name"] == "Apple"     # only one fits: fine


def test_match_tie_prefers_top_left():
    els = [el("AXButton", "OK", 500, 400), el("AXButton", "OK", 100, 400), el("AXButton", "OK", 900, 100)]
    assert match("OK", els)[0]["x"] == 900


def test_format_table():
    t = format_table(WINDOW, limit=3)
    assert t.splitlines() == ['#1 MenuBarItem "File"', '#2 MenuBarItem "Edit"', '#3 TextField "Search"']
    assert '"Hidden"' in format_table(WINDOW)
    assert 'Button ""' not in format_table(WINDOW)
    assert format_table([]) == ""


# ---------- reader is safe everywhere ----------

def test_macax_never_raises_off_mac(monkeypatch):
    monkeypatch.setattr(ax7.sys, "platform", "linux", raising=False)
    a = MacAX()
    assert a.trusted() is False and a.elements() == [] and a.front_app() is None


def test_macax_defaults():
    a = MacAX()
    assert isinstance(a.trusted(), bool)
    assert a.last_ms == 0.0 and a.last_app == ""


# ---------- ScreenController: AX first ----------

class FakeAX:
    def __init__(self, els=None, error=None):
        self.els = els or []
        self.error = error
        self.calls = 0
        self.last_ms = 3.0
        self.last_app = "FixtureApp"

    def elements(self):
        self.calls += 1
        if self.error:
            raise self.error
        return list(self.els)


class CountCap:
    def __init__(self):
        self.n = 0

    def __call__(self):
        self.n += 1
        return b"PNG", 1000, 500


def make(ax, clock=None):
    cap = CountCap()
    b = Backend()
    ask = asker({SCREEN_MODELS[0]: SAVE})
    return ScreenController(cap, ask, b, ax=ax, clock=clock), b, ask, cap


def test_ax_hit_skips_screenshot_and_model():
    c, b, ask, cap = make(FakeAX(WINDOW))
    r = c.find("the Save button")
    assert r == {"ok": True, "x": 1250, "y": 865, "label": "Save", "model": "ax", "score": 1.0}
    assert cap.n == 0 and ask.seen == []
    r = c.click("the Delete button")
    assert r["ok"] and b.calls == [("click", 1075, 865, "left", 1)] and ask.seen == []


def test_ax_miss_falls_back_to_vision():
    c, b, ask, cap = make(FakeAX(WINDOW))
    r = c.find("the purple elephant")
    assert r["ok"] is True and r["model"] == SCREEN_MODELS[0] and cap.n == 1 and len(ask.seen) == 1


def test_ax_error_falls_back_to_vision():
    c, b, ask, cap = make(FakeAX(error=RuntimeError("AX timeout")))
    assert c.find("the Save button")["model"] == SCREEN_MODELS[0]


def test_no_ax_same_as_before():
    c, b, ask, cap = make(None)
    assert c.find("the Save button")["model"] == SCREEN_MODELS[0]


def test_clock_records_ax_phase(tmp_path):
    log = Clock7Log(tmp_path / "c.jsonl")
    c, _, _, _ = make(FakeAX(WINDOW), clock=log)
    c.click("Save")
    c.find("the purple elephant")
    hit, miss = log.read()
    assert set(hit["phases"]) == {"ax", "dispatch"} and hit["model"] == "ax" and hit["tries"] == 0
    assert {"ax", "capture", "model", "parse"} <= set(miss["phases"])
    assert PHASES.index("ax") < PHASES.index("capture")  # M37k put "instant" first; ax still before capture


# ---------- tool ----------

def run(coro):
    return asyncio.new_event_loop().run_until_complete(coro)


def test_screen_elements_tool():
    reg = ToolRegistry()
    register_ax_tools(reg, FakeAX(WINDOW))
    assert AX_TOOLS == ("screen_elements",)
    spec = reg.get("screen_elements")
    assert PolicyEngine().evaluate(ActionIntent(tool="screen_elements", payload={}, risk=spec.risk,
                                                capabilities=spec.capabilities)).needs_approval is False
    out = run(spec.fn({}))
    assert out["ok"] and out["app"] == "FixtureApp" and out["count"] == len(WINDOW) and out["ms"] == 3.0
    assert '#4 Button "Save"' in out["table"]
    reg2 = ToolRegistry()
    register_ax_tools(reg2, FakeAX([]))
    empty = run(reg2.get("screen_elements").fn({}))
    assert empty["ok"] and empty["count"] == 0 and "screen_find" in empty["hint"]
    assert TOOL_PURPOSE.get("screen_elements")


def test_live_main_wires_ax():
    src = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    assert "MacAX(" in src and "register_ax_tools" in src and "ax=" in src
