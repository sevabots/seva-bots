"""M37f2 exam — screen_do (live7/do7.py). Spec: its docstring. Fakes only: no screen, no model, no real input."""
import asyncio
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from live7.do7 import MAX_LINES, PENDING_TTL_S, ScreenDoer, make_gemini_streamer, register_do_tools  # noqa: E402
from live7.screen7 import to_screen  # noqa: E402
from sentinel_orchestrator import ActionIntent, PolicyEngine, ToolRegistry  # noqa: E402

W, H = 1512, 982
ELS = [
    {"role": "AXTextField", "name": "Search", "x": 200, "y": 60, "w": 300, "h": 24},
    {"role": "AXButton", "name": "Send", "x": 700, "y": 60, "w": 60, "h": 24},
    {"role": "AXButton", "name": "Cancel", "x": 780, "y": 60, "w": 60, "h": 24},
]
FIELD = {"app": "Safari", "role": "AXTextField", "name": "Search"}
TERM = {"app": "Terminal", "role": "AXTextArea", "name": "shell"}


class Input:
    def __init__(self, fail_on=None):
        self.log = []
        self.fail_on = fail_on

    def _rec(self, *a):
        if self.fail_on and a[0] == self.fail_on:
            raise RuntimeError("event post failed")
        self.log.append(a)

    def click(self, x, y, button="left", count=1):
        self._rec("click", x, y, button, count)

    def type_text(self, text):
        self._rec("type", text)

    def key(self, mods, key):
        self._rec("key", tuple(mods), key)

    def scroll(self, dy):
        self._rec("scroll", dy)


class Kill:
    def __init__(self):
        self.ok = True

    def may_act(self, t):
        return self.ok

    def reason(self):
        return "" if self.ok else "stopped: Esc pressed twice"


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def make(text_chunks, els=ELS, focus=FIELD, **kw):
    inp = kw.pop("inp", Input())
    opened, slept, prompts = [], [], []
    clock = kw.pop("clock", Clock())

    def stream(prompt, image):
        prompts.append((prompt, image))
        for c in text_chunks:
            yield c

    kw.setdefault("instant", False)      # M37g tiers are examined in test_m37g_tiers.py; these test the image tier
    kw.setdefault("text_first", False)
    els_box = {"v": els}
    d = ScreenDoer(shot=kw.pop("shot", lambda: (b"\xff\xd8jpeg", W, H)), elements=lambda: els_box["v"],
                   focus=lambda: focus, stream=stream, input=inp, opener=opened.append,
                   now=clock, sleep=slept.append, **kw)
    return d, inp, opened, slept, prompts, els_box, clock


def test_safe_plan_runs_everything():
    d, inp, opened, slept, prompts, _, _ = make(['open "Safari"\npress cmd+t\n', 'type #1 "ਗੁਰਬਾਣੀ"\npress return\n',
                                                 'say "searching"\ndone "searched"\n'])
    r = d.run("search gurbani")
    assert r["ok"] is True and "needs_approval" not in r
    assert r["ran"] == ['open "Safari"', "press cmd+t", 'type #1 "ਗੁਰਬਾਣੀ"', "press return"]
    assert r["said"] == ["searching"] and r["done"] == "searched" and r["skipped"] == []
    assert opened == ["Safari"]
    assert inp.log == [("key", ("cmd",), "t"), ("click", 200, 60, "left", 1), ("type", "ਗੁਰਬਾਣੀ"),
                       ("key", (), "return")]
    assert r["ms"]["first_action"] is not None and r["ms"]["total"] >= 0
    p, img = prompts[0]
    assert "search gurbani" in p and '#1 TextField "Search"' in p and img == b"\xff\xd8jpeg"


def test_lines_run_while_the_stream_is_still_coming():
    seen = []
    inp = Input()

    class Spy(Input):
        pass

    def chunks():
        yield "click #1\n"
        seen.append(("chunk2", list(inp.log)))
        yield 'done "ok"\n'
    d, _, _, _, _, _, _ = make(chunks(), inp=inp)
    d.run("x")
    assert seen == [("chunk2", [("click", 200, 60, "left", 1)])]


def test_pixel_click_maps_from_the_1000_grid():
    d, inp, *_ = make(["click 500 250\n", 'done "x"\n'])
    d.run("x")
    sx, sy = to_screen(250, 500, W, H)
    assert inp.log == [("click", sx, sy, "left", 1)]


def test_risky_step_pauses_for_one_yes_then_approve_runs_the_rest():
    d, inp, *_ = make(['type #1 "hi"\n', "click #2\n", "click 10 10\n", 'done "sent"\n'])
    r = d.run("send it")
    assert r["ok"] is True and r["needs_approval"] is True and r["plan_id"]
    assert r["ran"] == ['type #1 "hi"'] and r["pending"] == ["click #2", "click 10 10", 'done "sent"']
    assert r["reasons"] and inp.log == [("click", 200, 60, "left", 1), ("type", "hi")]
    a = d.approve(r["plan_id"])
    assert a["ok"] is True and a["ran"] == ["click #2", "click 10 10"] and a["done"] == "sent"
    assert inp.log[2] == ("click", 700, 60, "left", 1) and len(inp.log) == 4
    again = d.approve(r["plan_id"])
    assert again["ok"] is False and "no such plan" in again["error"]


def test_pixel_click_on_a_risky_element_box_also_pauses():
    gx = round(700 / W * 1000)
    gy = round(60 / H * 1000)
    d, inp, *_ = make([f"click {gx} {gy}\n", 'done "x"\n'])
    r = d.run("x")
    assert r.get("needs_approval") is True and inp.log == []


def test_approve_refuses_when_the_screen_changed():
    d, inp, _, _, _, els_box, _ = make(["click #2\n", 'done "x"\n'])
    r = d.run("x")
    els_box["v"] = [e for e in ELS if e["name"] != "Send"]
    a = d.approve(r["plan_id"])
    assert a["ok"] is False and "screen changed" in a["error"] and inp.log == []
    assert d.approve(r["plan_id"])["ok"] is False


def test_pending_plan_expires():
    d, inp, _, _, _, _, clock = make(["click #2\n"])
    r = d.run("x")
    clock.t += PENDING_TTL_S + 1
    a = d.approve(r["plan_id"])
    assert a["ok"] is False and "expired" in a["error"] and inp.log == []


def test_cancel():
    d, inp, *_ = make(["click #2\n"])
    r = d.run("x")
    assert d.cancel(r["plan_id"]) == {"ok": True}
    assert d.approve(r["plan_id"])["ok"] is False and d.cancel("nope")["ok"] is False


def test_deny_refuses_and_types_nothing():
    d, inp, *_ = make(['type "sudo rm -rf /"\n', 'done "x"\n'], focus=TERM)
    r = d.run("clean disk")
    assert r["ok"] is False and r["error"].startswith("refused") and inp.log == []


def test_confirmations_off_runs_risky_but_deny_still_refuses():
    d, inp, *_ = make(["click #2\n", 'done "x"\n'], confirmations=False)
    r = d.run("x")
    assert r["ok"] is True and "needs_approval" not in r and inp.log == [("click", 700, 60, "left", 1)]
    d2, inp2, *_ = make(['type "sudo reboot"\n'], focus=TERM, confirmations=False)
    assert d2.run("x")["ok"] is False and inp2.log == []


def test_kill_switch_before_and_during():
    k = Kill()
    k.ok = False
    d, inp, *_ = make(["click #1\n"], kill=k)
    r = d.run("x")
    assert r["ok"] is False and "Esc" in r["error"] and inp.log == []

    k2 = Kill()

    def chunks():
        yield "click #1\n"
        k2.ok = False
        yield "click #3\n"
        yield 'done "x"\n'
    d2, inp2, *_ = make(chunks(), kill=k2)
    r2 = d2.run("x")
    assert r2["ok"] is False and "Esc" in r2["stopped"] and r2["ran"] == ["click #1"] and len(inp2.log) == 1


def test_rejected_and_prose_lines():
    d, inp, *_ = make(["Sure, here is the plan:\n", "click 5000 5\n", "press cmd+q\n", "scroll down 2\n", 'done "x"\n'])
    r = d.run("x")
    assert r["ok"] is True and r["ran"] == ["scroll down 2"] and len(r["skipped"]) == 2
    assert all("(" in s for s in r["skipped"]) and inp.log == [("scroll", -2)]


def test_wait_and_settle_use_the_injected_sleep():
    d, inp, opened, slept, *_ = make(["click #1\n", "wait 300\n", 'open "Notes"\n', "scroll up 4\n", 'done "x"\n'],
                                     settle_s=0.1)
    d.run("x")
    assert slept == [0.1, 0.3, 0.1] and inp.log[-1] == ("scroll", 4)


def test_input_failure_stops_cleanly():
    d, inp, *_ = make(['type #1 "x"\n', "press return\n"], inp=Input(fail_on="type"))
    r = d.run("x")
    assert r["ok"] is False and "event post failed" in r["error"]
    assert inp.log == [("click", 200, 60, "left", 1)]


def test_plan_too_long():
    d, inp, *_ = make(["scroll down\n"] * (MAX_LINES + 5))
    r = d.run("x")
    assert r["ok"] is False and "too long" in r["error"] and len(inp.log) == MAX_LINES


def test_plan_over_time_budget():
    clock = Clock()

    def chunks():
        yield "scroll down\n"
        clock.t += 61
        yield "scroll down\n"
    d, inp, *_ = make(chunks(), clock=clock, max_s=60.0)
    r = d.run("x")
    assert r["ok"] is False and "too long" in r["error"] and len(inp.log) == 1


def test_shot_failure_never_raises():
    def bad():
        raise RuntimeError("no screen permission")
    d, *_ = make(["click #1\n"], shot=bad)
    r = d.run("x")
    assert r["ok"] is False and "no screen permission" in r["error"]


def test_busy_while_running():
    holder = {}

    def chunks():
        holder["inner"] = holder["d"].run("again")
        yield 'done "x"\n'
    d, *_ = make(chunks())
    holder["d"] = d
    d.run("x")
    assert holder["inner"]["ok"] is False and "busy" in holder["inner"]["error"]


# ---------- tools, streamer, wiring ----------

def test_tools_and_risk():
    d, inp, *_ = make(["click #2\n", 'done "x"\n'])
    reg = ToolRegistry()
    register_do_tools(reg, d)
    pe = PolicyEngine()
    asks = {n: pe.evaluate(ActionIntent(tool=n, payload={}, risk=reg.get(n).risk,
                                        capabilities=reg.get(n).capabilities)).needs_approval
            for n in ("screen_do", "screen_do_approve", "screen_do_cancel")}
    assert asks == {"screen_do": False, "screen_do_approve": True, "screen_do_cancel": False}
    run = lambda name, p: asyncio.new_event_loop().run_until_complete(reg.get(name).fn(p))  # noqa: E731
    assert run("screen_do", {})["ok"] is False and run("screen_do_approve", {})["ok"] is False
    r = run("screen_do", {"request": "send"})
    assert r["needs_approval"] is True
    assert run("screen_do_approve", {"plan_id": r["plan_id"]})["ok"] is True


def test_gemini_streamer_yields_text_pieces():
    class Chunk:
        def __init__(self, t):
            self.text = t

    class Models:
        def generate_content_stream(self, model, contents, config):
            self.model, self.contents = model, contents
            return iter([Chunk("click #1\n"), Chunk(None), Chunk(""), Chunk('done "x"\n')])

    class Client:
        models = Models()
    s = make_gemini_streamer(Client(), model="models/m")
    assert list(s("p", b"\xff\xd8x")) == ["click #1\n", 'done "x"\n']
    assert Client.models.model == "models/m" and Client.models.contents[1] == "p"


def test_wiring():
    main = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    assert "register_do_tools" in main and "ScreenDoer(" in main and "screen_do" in main
    from agent7 import TOOL_HINTS
    from live7.tools import TOOL_PURPOSE
    for n in ("screen_do", "screen_do_approve", "screen_do_cancel"):
        assert n in TOOL_HINTS and TOOL_PURPOSE.get(n), n
    from live7.ax7 import MacAX
    assert callable(getattr(MacAX, "focused", None))


# ---- 12-16 real-Mac findings ----

def test_real_mac_finding_prompt_says_scroll_is_notches():
    # flash-lite wrote "scroll down 500" (pixels) for "scroll down a little" -> rejected; the prompt now says notches
    from live7.do7 import PLAN_PROMPT
    assert "1..20 notches" in PLAN_PROMPT


def test_real_mac_finding_screen_tools_capture_jpeg_not_png():
    # JPEG 1280 q70: plan first line ~950 ms vs ~1820 ms on PNG (same answer); pointing 1188 vs 2091 ms
    main = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    assert "make_live_capture(screen_live, capture_mac)" not in main
    assert main.count("make_live_capture(screen_live, grab_jpeg_mac)") == 2
    from live7.livescreen7 import grab_jpeg_mac
    assert callable(grab_jpeg_mac)
