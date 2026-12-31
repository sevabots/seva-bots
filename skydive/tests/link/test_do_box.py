"""The box follows a whole `do` request from the link layer; do7.py is untouched."""
import hashlib
import os
import sys
import time

HERE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import skydive_mcp as m  # noqa: E402
import thought  # noqa: E402
from boxed_doer import BoxedDoer  # noqa: E402
from live7.kill7 import KillSwitch  # noqa: E402
from test_link import TABLE  # noqa: E402

AGENT7 = os.path.expanduser("~/agent7/live7/do7.py")
W, H = 1512, 982


class Inp:
    def __init__(self): self.log = []
    def click(self, x, y, button="left", count=1): self.log.append(("click", x, y))
    def type_text(self, t): self.log.append(("type", t))
    def key(self, mods, k): self.log.append(("key", k))
    def scroll(self, dy): pass


class FakeBox:
    def __init__(self, mode=None): self.sent, self.mode, self.enabled = [], mode, True
    def _x(self, m):
        if self.mode == "raise": raise RuntimeError("box broke")
        if self.mode == "hang": time.sleep(3)
        self.sent.append(m)
    def numbered(self, n, verb, what=""): self._x(("step", n, thought.text_for("en", verb, what)))
    def show(self, *a, **k): self._x(("show",) + a)
    def done(self): self._x(("done",))
    def stop(self, w): self._x(("stop", w))
    def wait(self, k, r=0): self._x(("wait", k, r))
    def step(self, *a, **k): self._x(("s",))
    def ring(self, *a): pass


def make(chunks, box):
    inp = Inp()
    def stream(prompt, image):
        for c in chunks: yield c
    d = BoxedDoer(shot=lambda: (b"\xff\xd8j", W, H), elements=lambda: [dict(e) for e in TABLE], focus=lambda: {"app": "Fixture", "role": "AXWindow", "name": "F"},
                  stream=stream, input=inp, opener=lambda n: None, instant=False, text_first=False, sleep=lambda s: None, kill=KillSwitch())
    class AX:
        def elements(self): return [dict(e) for e in TABLE]
        def focused(self): return {"app": "Fixture", "role": "AXWindow", "name": "F"}
    sd = m.SkyDive(None, d, AX(), d.kill, inp, box=box)
    return sd, inp


def settle():
    time.sleep(0.15)


def test_do7_is_byte_for_byte_the_source():
    if os.path.exists(AGENT7):
        h = lambda p: hashlib.sha256(open(p, "rb").read()).hexdigest()  # noqa: E731
        assert h(AGENT7) == h(os.path.join(HERE, "live7", "do7.py"))


def test_three_line_plan_shows_steps_in_order_without_total():
    b = FakeBox()
    sd, inp = make(['open "Safari"\npress cmd+t\n', 'click #3\n', 'done "ok"\n'], b)
    r = sd.do("do three things")
    settle()
    steps = [x for x in b.sent if x[0] == "step"]
    assert [s[1] for s in steps] == [1, 2, 3]
    assert steps[0][2] == "opening Safari" and steps[1][2] == "pressing a key"
    assert b.sent[-1] == ("done",) and r["ok"]


def test_steps_reset_per_request():
    b = FakeBox()
    sd, _ = make(['click #3\n', 'done "x"\n'], b)
    sd.do("one"); settle(); sd.do("two"); settle()
    assert [x[1] for x in b.sent if x[0] == "step"] == [1, 1]


def test_typed_text_never_appears():
    b = FakeBox()
    sd, inp = make(['type #9 "hunter2-secret 998877"\n', 'done "x"\n'], b)
    sd.do("fill the name"); settle()
    assert "hunter2" not in repr(b.sent) and "998877" not in repr(b.sent)
    assert any(x[0] == "step" and x[2] == "typing" for x in b.sent)


def test_box_that_raises_or_hangs_does_not_change_result():
    ref, _ = make(['open "Safari"\nclick #3\n', 'done "ok"\n'], None)
    base = ref.do("go")
    for mode in ("raise", "hang"):
        sd, inp = make(['open "Safari"\nclick #3\n', 'done "ok"\n'], FakeBox(mode))
        t = time.perf_counter(); r = sd.do("go"); dt = time.perf_counter() - t
        assert r["ran"] == base["ran"] and r["ok"] == base["ok"] and dt < 1.0, (mode, dt)


def test_waiting_plan_shows_real_total():
    b = FakeBox()
    sd, _ = make(['click #3\n', 'click #6\n', 'click #4\n', 'done "x"\n'], b)  # #6 = Pay now
    r = sd.do("tidy up"); settle()
    assert r.get("needs_approval") and b.sent[-1][0] == "wait" and b.sent[-1][2] >= 2


def test_on_off_timing_for_do_run_under_5ms_p50(tmp_path):
    stub = tmp_path / "s.py"; stub.write_text("import sys\nfor l in sys.stdin: pass\n")
    def run(on):
        box = thought.Box(enabled=on, cmd=[sys.executable, str(stub)])
        sd, _ = make(['open "Safari"\nclick #3\npress return\n', 'done "ok"\n'], box)
        ts = []
        for _ in range(40):
            t = time.perf_counter(); sd.do("go"); ts.append((time.perf_counter() - t) * 1000)
        ts.sort(); return ts[len(ts) // 2]
    run(True)
    off, on = run(False), run(True)
    assert on - off < 5.0, (on, off)
