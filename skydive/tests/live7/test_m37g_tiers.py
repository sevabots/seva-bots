"""M37g exam — screen_do tiers: instant (no model, no screenshot) -> text (AX table, no screenshot) -> image.
Spec: the M37g section of live7/do7.py. Fakes only."""
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from live7.do7 import TEXT_PROMPT, ScreenDoer, make_gemini_streamer  # noqa: E402
from live7.gate7 import check  # noqa: E402
from live7.lines7 import MUTATING, Command, parse_line  # noqa: E402

W, H = 1512, 982
ELS = [{"role": "AXTextField", "name": "Search", "x": 200, "y": 60, "w": 300, "h": 24},
       {"role": "AXButton", "name": "Send", "x": 700, "y": 60, "w": 60, "h": 24}]
FIELD = {"app": "Safari", "role": "AXTextField", "name": "Search"}


class Input:
    def __init__(self):
        self.log = []

    def click(self, x, y, button="left", count=1):
        self.log.append(("click", x, y, button, count))

    def type_text(self, text):
        self.log.append(("type", text))

    def key(self, mods, key):
        self.log.append(("key", tuple(mods), key))

    def scroll(self, dy):
        self.log.append(("scroll", dy))


def make(answers, els=ELS, focus=FIELD, **kw):
    """answers: list of chunk-lists, one per stream() call, in order."""
    calls, shots, opened = [], [], []
    inp = Input()

    def stream(prompt, image):
        calls.append((prompt, image))
        for c in answers[len(calls) - 1]:
            yield c

    def shot():
        shots.append(1)
        return b"\xff\xd8jpeg", W, H
    kw.setdefault("app_exists", lambda n: n in ("Safari", "Notes"))
    d = ScreenDoer(shot=shot, elements=lambda: els, focus=lambda: focus, stream=stream, input=inp,
                   opener=opened.append, now=lambda: 0.0, sleep=lambda s: None, **kw)
    return d, inp, calls, shots, opened


def test_look_verb():
    c = parse_line("look")
    assert isinstance(c, Command) and c.verb == "look" and c.args == {}
    assert parse_line('look "need to see the page"').verb == "look"
    assert "look" not in MUTATING and check(c).action == "allow"


def test_instant_tier_no_model_no_screenshot():
    for said, want in (("open Safari", None), ("scroll down", ("scroll", -3)), ("scroll up 5", ("scroll", 5)),
                       ("next tab", ("key", ("ctrl",), "tab")), ("zoom in", ("key", ("cmd",), "="))):
        d, inp, calls, shots, opened = make([])
        r = d.run(said)
        assert r["ok"] is True and r["tier"] == "instant", (said, r)
        assert calls == [] and shots == []
        if want is None:
            assert opened == ["Safari"] and inp.log == []
        else:
            assert inp.log == [want], (said, inp.log)


def test_instant_send_combo_still_needs_a_yes():
    d, inp, calls, shots, _ = make([])
    r = d.run("press cmd+return")
    assert r.get("needs_approval") is True and r["tier"] == "instant" and inp.log == [] and calls == []
    a = d.approve(r["plan_id"])
    assert a["ok"] is True and inp.log == [("key", ("cmd",), "return")]


def test_instant_type_and_click_go_to_the_model():
    d, inp, calls, shots, _ = make([['type #1 "hi"\n', 'done "x"\n']])
    r = d.run("type hi")
    assert r["tier"] == "text" and len(calls) == 1


def test_instant_off():
    d, inp, calls, shots, _ = make([['done "x"\n']], instant=False)
    d.run("scroll down")
    assert len(calls) == 1


def test_text_tier_runs_without_a_screenshot():
    d, inp, calls, shots, _ = make([['type #1 "gurbani"\n', "press return\n", 'done "searched"\n']])
    r = d.run("search gurbani")
    assert r["ok"] is True and r["tier"] == "text" and shots == []
    prompt, image = calls[0]
    assert image is None and "search gurbani" in prompt and '#1 TextField "Search"' in prompt
    assert "Safari" in prompt and 'TextField "Search"' in prompt and "look" in prompt
    assert inp.log == [("click", 200, 60, "left", 1), ("type", "gurbani"), ("key", (), "return")]


def test_look_first_goes_to_image_tier():
    d, inp, calls, shots, _ = make([["look\n"], ["click 500 500\n", 'done "x"\n']])
    r = d.run("click the red icon")
    assert r["ok"] is True and r["tier"] == "image" and len(calls) == 2 and shots == [1]
    assert calls[0][1] is None and calls[1][1] == b"\xff\xd8jpeg"
    assert "Already done" not in calls[1][0] and len(inp.log) == 1


def test_pixel_click_in_text_tier_means_look():
    d, inp, calls, shots, _ = make([["click 10 10\n"], ['done "x"\n']])
    r = d.run("x")
    assert r["tier"] == "image" and len(calls) == 2 and inp.log == []


def test_look_after_actions_continues_without_repeating():
    d, inp, calls, shots, _ = make([['type #1 "abc"\n', "look\n", "type #1 \"never\"\n"],
                                    ["click 500 500\n", 'done "x"\n']])
    r = d.run("x")
    assert r["tier"] == "image" and "Already done" in calls[1][0] and 'type #1 "abc"' in calls[1][0]
    assert inp.log[:2] == [("click", 200, 60, "left", 1), ("type", "abc")] and ("type", "never") not in inp.log
    assert r["ran"][0] == 'type #1 "abc"' and len(r["ran"]) == 2


def test_no_elements_skips_text_tier():
    d, inp, calls, shots, _ = make([["click 500 500\n", 'done "x"\n']], els=[])
    r = d.run("x")
    assert r["tier"] == "image" and len(calls) == 1 and calls[0][1] is not None


def test_text_first_off():
    d, inp, calls, shots, _ = make([['done "x"\n']], text_first=False)
    r = d.run("x")
    assert r["tier"] == "image" and calls[0][1] is not None


def test_look_in_image_tier_is_skipped():
    d, inp, calls, shots, _ = make([["look\n", "scroll down\n", 'done "x"\n']], text_first=False)
    r = d.run("x")
    assert any(s.startswith("look") for s in r["skipped"]) and inp.log == [("scroll", -3)]


def test_risky_in_text_tier_pending_records_tier():
    d, inp, calls, shots, _ = make([["click #2\n", 'done "sent"\n']])
    r = d.run("send it")
    assert r["needs_approval"] is True and r["tier"] == "text" and shots == []


def test_text_prompt_format():
    p = TEXT_PROMPT.format(request="r", table="#1 Button \"A\"", app="Mail", focused='TextField "To"')
    assert "cannot see the screen" in p and "look" in p


def test_streamer_text_only():
    class Chunk:
        def __init__(self, t):
            self.text = t

    class Models:
        def generate_content_stream(self, model, contents, config):
            self.contents = contents
            return iter([Chunk("look\n")])

    class Client:
        models = Models()
    s = make_gemini_streamer(Client(), model="m")
    assert list(s("p", None)) == ["look\n"] and Client.models.contents == ["p"]


# ---- 12-16 real-Mac findings ----

def test_real_mac_finding_instant_open_only_installed_apps():
    d, inp, calls, shots, opened = make([['press cmd+t\n', 'done "x"\n']], app_exists=lambda n: n == "Safari")
    r = d.run("open a new tab in the front app")
    assert r["tier"] == "text" and opened == [] and len(calls) == 1
    d2, _, calls2, _, opened2 = make([], app_exists=lambda n: n == "Safari")
    assert d2.run("open Safari")["tier"] == "instant" and opened2 == ["Safari"] and calls2 == []


def test_installed_app_scans_folders(tmp_path):
    from live7.do7 import installed_app
    (tmp_path / "Notes.app").mkdir()
    (tmp_path / "readme.txt").write_text("x")
    assert installed_app("notes", dirs=[str(tmp_path)]) and installed_app("Notes.app", dirs=[str(tmp_path)])
    assert not installed_app("a new tab", dirs=[str(tmp_path)]) and not installed_app("", dirs=[str(tmp_path)])


def test_real_mac_finding_scroll_amount_words_are_instant():
    from live7.instant7 import parse_instant
    assert parse_instant("scroll down a little")["dy"] == -3
    assert parse_instant("scroll up a lot")["dy"] == 30
    assert parse_instant("scroll thalle thoda")["dy"] == -3
    assert parse_instant("scroll down a banana") is None
