"""Thought box: text, privacy, never-fail feed, off switch, and the same action with the box on and off."""
import json
import os
import sys
import time

HERE = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import thought  # noqa: E402
from test_link import TABLE, sd  # noqa: E402,F401

STUB = "import sys\nfor l in sys.stdin: pass\n"


def box(**k):
    b = thought.Box(cmd=None, **k)
    b.sent = []
    b._send = lambda m: (b.sent.append(m), setattr(b, "last", m))  # capture instead of a helper
    return b


def test_punjabi_default_and_english_option():
    b = box(lang=None)
    b.step('click "Help"')
    assert any("\u0a00" <= ch <= "\u0a7f" for ch in b.sent[-1]["text"])  # Gurmukhi
    e = box(lang="en")
    e.step('click "Help"', 1, 3)
    assert e.sent[-1]["text"] == 'clicking "Help"' and e.sent[-1]["n"] == 1 and e.sent[-1]["of"] == 3


def test_waiting_done_and_stop_texts():
    e = box(lang="en")
    e.wait("send"); assert e.sent[-1]["state"] == "wait" and "yes" in e.sent[-1]["text"]
    e.done(); assert e.sent[-1]["text"] == "done"
    e.stop("kill"); assert e.sent[-1]["state"] == "stop" and "stopped" in e.sent[-1]["text"]


def test_typed_text_password_and_code_never_shown():
    e = box(lang="en")
    e.step("type hunter2-secret into Password")
    e.step('click "Pay 123456"')
    e.step('click "Password"')
    blob = json.dumps(e.sent)
    assert "hunter2" not in blob and "123456" not in blob and "Password" not in blob


def test_off_switch_sends_nothing(sd):
    sd.box = box(lang="en")
    sd.box.set(on=False)
    n = len(sd.box.sent)
    sd.click("help")
    assert len(sd.box.sent) == n


def test_dead_or_missing_helper_never_breaks_the_action(sd):
    sd.box = thought.Box(cmd=["/no/such/helper"])
    assert sd.click("help")["ok"]
    time.sleep(0.3)
    assert sd.box._dead
    assert sd.click("help")["ok"]


def test_full_queue_drops_and_does_not_block():
    b = thought.Box(cmd=[sys.executable, "-c", "import time; time.sleep(3)"])
    t = time.perf_counter()
    for _ in range(500):
        b.step("click x")
    assert time.perf_counter() - t < 0.5
    b.close()


def test_ask_and_stop_show(sd):
    sd.box = box(lang="en")
    sd.click("pay now")
    assert sd.box.sent[-1]["state"] == "wait"
    sd.stop()
    assert sd.box.sent[-1]["state"] == "stop"


def test_ambiguous_shows_stop(sd):
    sd.box = box(lang="en")
    sd.click("save")
    assert sd.box.sent[-1]["state"] == "stop"


def test_sky_box_tool_sets_lang_and_switch(sd):
    import skydive_mcp as m
    assert m.dispatch(sd, "sky_box", {"lang": "en", "on": False}) == {"ok": True, "on": False, "lang": "en"}


def test_server_default_glide_is_zero():
    import skydive_mcp  # noqa: F401
    assert os.environ["SEVEN_GLIDE_MS"] == "0"


def test_on_off_overhead_under_5ms_p50(sd, tmp_path):
    stub = tmp_path / "stub.py"
    stub.write_text(STUB)

    def run(on):
        sd.box = thought.Box(enabled=on, lang="pa", cmd=[sys.executable, str(stub)])
        ts = []
        for _ in range(60):
            t = time.perf_counter(); sd.click("help"); ts.append((time.perf_counter() - t) * 1000)
        ts.sort(); return ts[len(ts) // 2]
    run(True)
    off, on = run(False), run(True)
    assert on - off < 5.0, (on, off)
