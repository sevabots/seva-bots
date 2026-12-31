"""M37k exam — screen_do runs are measured into clock7 (spec: M37k section of live7/do7.py). Fakes only."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from live7.clock7 import PHASES, format_table, summary  # noqa: E402
from live7.do7 import ScreenDoer  # noqa: E402

ELS = [{"role": "AXTextField", "name": "Search", "x": 200, "y": 60, "w": 300, "h": 24},
       {"role": "AXButton", "name": "Send", "x": 700, "y": 60, "w": 60, "h": 24}]
FIELD = {"app": "Safari", "role": "AXTextField", "name": "Search"}


class Input:
    def __init__(self):
        self.log = []

    def click(self, *a):
        self.log.append(a)

    def type_text(self, t):
        self.log.append(t)

    def key(self, m, k):
        self.log.append((m, k))

    def scroll(self, dy):
        self.log.append(dy)


class Log:
    def __init__(self, fail=False):
        self.records, self.fail = [], fail

    def write(self, r):
        if self.fail:
            raise OSError("disk full")
        self.records.append(r)


def make(answers, clock, **kw):
    calls = []

    def stream(prompt, image):
        calls.append(1)
        yield from answers[len(calls) - 1]
    return ScreenDoer(shot=lambda: (b"\xff\xd8j", 1512, 982), elements=lambda: ELS, focus=lambda: FIELD,
                      stream=stream, input=Input(), opener=lambda n: None, sleep=lambda s: None,
                      app_exists=lambda n: n == "Safari", clock=clock, **kw)


def test_phases_constant():
    assert PHASES == ("instant", "ax", "capture", "model", "parse", "dispatch")


def test_instant_run_record():
    log = Log()
    r = make([], log).run("open Safari")
    assert r["tier"] == "instant" and len(log.records) == 1
    rec = log.records[0]
    assert rec["action"] == "do" and rec["ok"] is True and rec["tier"] == "instant" and rec["lines"] == 1
    assert "instant" in rec["phases"] and "model" not in rec["phases"] and "capture" not in rec["phases"]
    assert rec["request_chars"] == len("open Safari") and rec["needs_approval"] is False
    assert "open Safari" not in str(rec)


def test_text_tier_record_has_model_and_dispatch_never_text():
    log = Log()
    make([['type #1 "secret words"\n', 'done "x"\n']], log).run("type secret words in search")
    rec = log.records[0]
    assert rec["tier"] == "text" and {"ax", "model", "dispatch"} <= set(rec["phases"])
    assert "capture" not in rec["phases"] and rec["first_action_ms"] is not None
    assert "secret words" not in str(rec)


def test_image_tier_has_capture_and_approval_record():
    log = Log()
    d = make([["click #2\n", 'done "x"\n']], log, text_first=False)
    r = d.run("send it")
    assert r["needs_approval"] is True
    rec = log.records[0]
    assert rec["tier"] == "image" and "capture" in rec["phases"] and rec["needs_approval"] is True
    d.approve(r["plan_id"])
    assert log.records[1]["action"] == "do_approve" and log.records[1]["ok"] is True


def test_errors_are_recorded_and_clock_failures_ignored():
    log = Log()
    d = ScreenDoer(shot=lambda: (_ for _ in ()).throw(RuntimeError("no screen")), elements=lambda: [],
                   focus=lambda: None, stream=lambda p, i: iter(()), input=Input(), opener=lambda n: None,
                   sleep=lambda s: None, clock=log, instant=False)
    r = d.run("x")
    assert r["ok"] is False and log.records[0]["ok"] is False and "no screen" in log.records[0]["error"]
    ok = make([['done "x"\n']], Log(fail=True)).run("x")
    assert ok["ok"] is True


def test_summary_and_table_include_do():
    log = Log()
    d = make([], log)
    for _ in range(3):
        d.run("open Safari")
    s = summary(log.records)
    assert s["do"]["n"] == 3 and "instant" in s["do"]
    table = format_table(s)
    header = table.splitlines()[0].split()
    assert header.index("instant_p50") < header.index("ax_p50")


def test_wiring():
    main = (ROOT / "live7" / "__main__.py").read_text(encoding="utf-8")
    assert "screen_clock" in main and "clock=screen_clock" in main
