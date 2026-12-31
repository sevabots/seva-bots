"""M37b exam — clock7: per-phase timing of screen actions (2026-12-16). Spec: live7/clock7.py docstring."""
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from live7.clock7 import PHASES, ActionTimer, Clock7Log, format_table, summary  # noqa: E402


class FakeNow:
    def __init__(self, t=100.0):
        self.t = t

    def __call__(self):
        return self.t

    def add(self, seconds):
        self.t += seconds


def test_phases_constant():
    assert PHASES == ("instant", "ax", "capture", "model", "parse", "dispatch")  # M37e ax; M37k instant first


def test_timer_records_phases_and_total():
    now = FakeNow()
    t = ActionTimer("click", now=now)
    with t.phase("capture"):
        now.add(0.180)
    with t.phase("model"):
        now.add(2.5)
    with t.phase("model"):          # second attempt adds up
        now.add(0.5)
    with t.phase("parse"):
        now.add(0.0001)
    now.add(0.01)
    with t.phase("dispatch"):
        now.add(0.004)
    t.note(model="m1", tries=2)
    t.note(model="m2")
    rec = t.finish(True)
    assert rec["action"] == "click" and rec["ok"] is True and rec["error"] == ""
    assert rec["phases"] == {"capture": 180.0, "model": 3000.0, "parse": 0.1, "dispatch": 4.0}
    assert list(rec["phases"]) == ["capture", "model", "parse", "dispatch"]
    assert rec["total_ms"] == 3194.1
    assert rec["model"] == "m2" and rec["tries"] == 2


def test_phase_records_time_even_on_error():
    now = FakeNow()
    t = ActionTimer("find", now=now)
    with pytest.raises(RuntimeError):
        with t.phase("model"):
            now.add(1.0)
            raise RuntimeError("boom")
    rec = t.finish(False, error="boom")
    assert rec["phases"] == {"model": 1000.0} and rec["ok"] is False and rec["error"] == "boom"


def test_finish_twice_returns_same_record():
    now = FakeNow()
    t = ActionTimer("key", now=now)
    first = t.finish(True)
    now.add(5)
    assert t.finish(False) == first
    assert first["phases"] == {} and first["total_ms"] == 0.0


def test_log_write_read(tmp_path):
    p = tmp_path / "deep" / "clock7.jsonl"
    log = Clock7Log(p)
    assert log.read() == []
    log.write({"action": "find", "ok": True, "total_ms": 1.0, "phases": {}, "label": "ਸੇਵ"})
    log.write({"action": "key", "ok": False, "total_ms": 2.0, "phases": {}})
    with open(p, "a", encoding="utf-8") as fh:
        fh.write("\n{broken\n")
    got = log.read()
    assert [r["action"] for r in got] == ["find", "key"]
    assert "ਸੇਵ" in p.read_text(encoding="utf-8")
    assert json.loads(p.read_text(encoding="utf-8").splitlines()[0])["label"] == "ਸੇਵ"


def _rec(action, total, ok=True, **phases):
    return {"action": action, "ok": ok, "error": "", "total_ms": total, "phases": phases}


def test_summary_stats():
    recs = [_rec("find", float(v), capture=10.0, model=float(v - 10)) for v in range(20, 220, 10)]  # 20 records
    recs.append(_rec("key", 5.0, ok=False, dispatch=1.0))
    recs.append({"total_ms": 9})      # ignored
    s = summary(recs)
    f = s["find"]
    assert f["n"] == 20 and f["ok"] == 20
    assert f["total"] == {"n": 20, "p50": 115.0, "p95": 200.0, "max": 210.0}
    assert f["capture"] == {"n": 20, "p50": 10.0, "p95": 10.0, "max": 10.0}
    assert f["model"]["p50"] == 105.0
    assert "dispatch" not in f
    k = s["key"]
    assert k["n"] == 1 and k["ok"] == 0 and k["dispatch"]["p95"] == 1.0
    assert set(s) == {"find", "key"}


def test_format_table():
    s = summary([_rec("find", 3200.4, capture=180.2, model=3000.0, parse=0.1),
                 _rec("click", 3300.0, capture=181.0, model=3010.0, parse=0.2, dispatch=4.0)])
    lines = format_table(s).splitlines()
    assert lines[0].split() == ["action", "n", "ok", "total_p50", "total_p95", "instant_p50", "ax_p50", "capture_p50",
                                "model_p50", "parse_p50", "dispatch_p50"]
    assert lines[1].split() == ["click", "1", "1", "3300", "3300", "-", "-", "181", "3010", "0", "4"]
    assert lines[2].split() == ["find", "1", "1", "3200", "3200", "-", "-", "180", "3000", "0", "-"]
