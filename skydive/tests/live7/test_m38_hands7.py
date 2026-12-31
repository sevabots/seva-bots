"""Exam M38a/b hands7 — fine hands (written by Claude; Hermes must not edit this file)."""
import inspect

import pytest

from live7 import hands7
from live7.hands7 import Hands, ease, glide_ms, glide_path


class FakeClock:
    def __init__(self):
        self.t = 0.0

    def clock(self):
        return self.t

    def sleep(self, s):
        assert s >= 0
        self.t += s


class Backend:
    def __init__(self, at=(0, 0), fail_on=None):
        self.pos = at
        self.log = []
        self.fail_on = fail_on

    def _rec(self, *ev):
        if self.fail_on and ev[0] == self.fail_on:
            raise RuntimeError("backend broke")
        self.log.append(ev)

    def cursor(self):
        return self.pos

    def move(self, x, y):
        self._rec("move", x, y)
        self.pos = (x, y)

    def down(self, x, y, button):
        self._rec("down", x, y, button)

    def up(self, x, y, button):
        self._rec("up", x, y, button)

    def drag_to(self, x, y, button):
        self._rec("drag", x, y, button)
        self.pos = (x, y)

    def key_down(self, key, mods):
        self._rec("kd", key, tuple(mods))

    def key_up(self, key, mods):
        self._rec("ku", key, tuple(mods))


def hands(backend=None, stop=None):
    c = FakeClock()
    return Hands(backend or Backend(), sleep=c.sleep, clock=c.clock, stop=stop), c


# ---------------------------------------------------------------- path
def test_ease():
    assert ease(0) == 0 and ease(1) == 1 and ease(0.5) == pytest.approx(0.5)
    assert ease(-1) == 0 and ease(2) == 1
    assert ease(0.25) < 0.25 and ease(0.75) > 0.75


def test_glide_path_ends_exactly_and_is_smooth():
    pts = glide_path(0, 0, 300, 120, 240, step_ms=12)
    assert len(pts) == 20 and pts[-1] == (300, 120)
    xs = [p[0] for p in pts]
    assert xs == sorted(xs)
    steps = [b - a for a, b in zip([0] + xs, xs)]
    assert max(steps) > steps[0] and max(steps) > steps[-1]   # slow start, fast middle, slow end


def test_glide_path_jump_cases():
    assert glide_path(0, 0, 500, 500, 0) == [(500, 500)]
    assert glide_path(10, 10, 11, 12, 300) == [(11, 12)]
    assert glide_path(0, 0, 100, 0, 5, step_ms=12) == [(100, 0)]


def test_glide_ms_env(monkeypatch):
    monkeypatch.delenv("SEVEN_GLIDE_MS", raising=False)
    assert glide_ms() == hands7.GLIDE_MS
    monkeypatch.setenv("SEVEN_GLIDE_MS", "0")
    assert glide_ms() == 0
    monkeypatch.setenv("SEVEN_GLIDE_MS", "99999")
    assert glide_ms() == hands7.MAX_GLIDE_MS
    monkeypatch.setenv("SEVEN_GLIDE_MS", "fast")
    assert glide_ms() == hands7.GLIDE_MS
    monkeypatch.setenv("SEVEN_GLIDE_MS", "-5")
    assert glide_ms() == hands7.GLIDE_MS


# ---------------------------------------------------------------- move / click
def test_move_to_glides_from_where_the_cursor_is():
    b = Backend(at=(100, 100))
    h, c = hands(b)
    r = h.move_to(400, 100, ms=120)
    moves = [e for e in b.log if e[0] == "move"]
    assert r == {"ok": True, "steps": 10} and len(moves) == 10
    assert moves[-1] == ("move", 400, 100) and moves[0][1] > 100
    assert c.t == pytest.approx(9 * 0.012)            # sleeps between points, not after the last


def test_click_moves_then_clicks():
    b = Backend(at=(0, 0))
    h, _ = hands(b)
    assert h.click(200, 50, ms=60)["ok"] is True
    kinds = [e[0] for e in b.log]
    assert kinds[-2:] == ["down", "up"] and kinds.count("move") == 5
    assert b.log[-1] == ("up", 200, 50, "left")
    b.log.clear()
    h.click(200, 50, button="right", count=2, ms=0)
    assert [e[0] for e in b.log] == ["move", "down", "up", "down", "up"] and b.log[1][3] == "right"


def test_click_bad_input():
    h, _ = hands()
    with pytest.raises(ValueError):
        h.click(1, 1, button="middle")
    with pytest.raises(ValueError):
        h.click(1, 1, count=4)


# ---------------------------------------------------------------- drag
def test_drag_holds_button_along_the_path():
    b = Backend(at=(0, 0))
    h, _ = hands(b)
    r = h.drag(10, 10, 210, 10, ms=120)
    assert r["ok"] is True
    kinds = [e[0] for e in b.log]
    i_down, i_up = kinds.index("down"), kinds.index("up")
    assert all(k == "move" for k in kinds[:i_down])
    assert all(k == "drag" for k in kinds[i_down + 1:i_up]) and i_up == len(kinds) - 1
    assert b.log[i_down] == ("down", 10, 10, "left") and b.log[-1] == ("up", 210, 10, "left")
    assert b.log[i_up - 1] == ("drag", 210, 10, "left")


def test_drag_stopped_still_releases():
    b = Backend(at=(0, 0))
    calls = {"n": 0}

    def stop():
        calls["n"] += 1
        return any(e[0] == "drag" for e in b.log) and len([e for e in b.log if e[0] == "drag"]) >= 3

    h, _ = hands(b, stop=stop)
    r = h.drag(0, 0, 500, 0, ms=240)
    assert r == {"ok": False, "stopped": True}
    assert b.log[-1][0] == "up" and [e[0] for e in b.log].count("down") == 1
    last_drag = [e for e in b.log if e[0] == "drag"][-1]
    assert b.log[-1][1:3] == last_drag[1:3]


def test_drag_backend_error_still_releases():
    b = Backend(at=(0, 0), fail_on="drag")
    h, _ = hands(b)
    with pytest.raises(RuntimeError):
        h.drag(0, 0, 100, 0, ms=60)
    assert b.log[-1][0] == "up"


# ---------------------------------------------------------------- keys
def test_hold():
    b = Backend()
    h, c = hands(b)
    assert h.hold("space", ["shift"], ms=800) == {"ok": True}
    assert b.log == [("kd", "space", ("shift",)), ("ku", "space", ("shift",))]
    assert c.t == pytest.approx(0.8)
    with pytest.raises(ValueError):
        h.hold("space", ms=0)
    with pytest.raises(ValueError):
        h.hold("not-a-key", ms=10)


def test_play_timing_and_order():
    b = Backend()
    h, c = hands(b)
    times = []
    orig = b._rec

    def rec(*ev):
        times.append((round(c.t, 3), ev[0], ev[1]))
        orig(*ev)
    b._rec = rec
    score = [{"at": 0, "key": "a", "ms": 200}, {"at": 200, "key": "a", "ms": 100}, {"at": 100, "key": "s", "ms": 300}]
    r = h.play(score)
    assert r["ok"] is True and r["played"] == 3 and r["seconds"] == pytest.approx(0.4)
    assert times == [(0.0, "kd", "a"), (0.1, "kd", "s"), (0.2, "ku", "a"), (0.2, "kd", "a"), (0.3, "ku", "a"),
                     (0.4, "ku", "s")]


def test_play_overlapping_same_key_never_double_down():
    b = Backend()
    h, _ = hands(b)
    h.play([{"at": 0, "key": "d", "ms": 500}, {"at": 100, "key": "d", "ms": 100}])
    held = 0
    for e in b.log:
        held += 1 if e[0] == "kd" else -1
        assert held in (0, 1)
    assert held == 0


def test_play_validation_presses_nothing():
    b = Backend()
    h, _ = hands(b)
    bad = [
        "not a list",
        [{"at": -1, "key": "a", "ms": 10}],
        [{"at": 0, "key": "", "ms": 10}],
        [{"at": 0, "key": "a", "ms": 0}],
        [{"at": 0, "key": "a", "ms": hands7.MAX_NOTE_MS + 1}],
        [{"at": hands7.MAX_SCORE_MS, "key": "a", "ms": 10}],
        [{"at": 0, "key": "zzz", "ms": 10}],
        [{"at": i, "key": "a", "ms": 1} for i in range(hands7.MAX_NOTES + 1)],
    ]
    for score in bad:
        with pytest.raises(ValueError):
            h.play(score)
    assert b.log == []


def test_play_stop_releases_every_held_key():
    b = Backend()
    state = {"downs": 0}

    def stop():
        return state["downs"] >= 2

    orig = b.key_down

    def kd(key, mods):
        state["downs"] += 1
        orig(key, mods)
    b.key_down = kd
    h, _ = hands(b, stop=stop)
    r = h.play([{"at": 0, "key": "a", "ms": 1000}, {"at": 10, "key": "s", "ms": 1000},
                {"at": 20, "key": "d", "ms": 1000}])
    assert r == {"ok": False, "stopped": True, "played": 2}
    downs = {e[1] for e in b.log if e[0] == "kd"}
    ups = {e[1] for e in b.log if e[0] == "ku"}
    assert downs == {"a", "s"} and ups == {"a", "s"}


# ---------------------------------------------------------------- MacInput wiring
def test_macinput_is_a_hands_backend_and_click_glides():
    from live7.screen7 import MacInput
    for name in ("cursor", "move", "down", "up", "drag_to", "key_down", "key_up", "click"):
        assert callable(getattr(MacInput, name, None)), name
    src = inspect.getsource(MacInput.click)
    assert "Hands(" in src or "move_to(" in src
    MacInput()   # constructing still loads nothing


def test_review_cut_off_note_does_not_end_the_later_note_early():
    b = Backend()
    h, c = hands(b)
    times = []
    orig = b._rec

    def rec(*ev):
        times.append((round(c.t, 3), ev[0], ev[1]))
        orig(*ev)
    b._rec = rec
    h.play([{"at": 0, "key": "d", "ms": 500}, {"at": 100, "key": "d", "ms": 500}])
    assert times == [(0.0, "kd", "d"), (0.1, "ku", "d"), (0.1, "kd", "d"), (0.6, "ku", "d")]


def test_review_kill_is_seen_inside_a_long_hold_and_a_long_rest():
    b = Backend()
    c = FakeClock()
    h = Hands(b, sleep=c.sleep, clock=c.clock, stop=lambda: c.t >= 0.2)
    assert h.hold("space", ms=5000) == {"ok": False, "stopped": True}
    assert c.t < 0.3 and b.log[-1] == ("ku", "space", ())
    b2 = Backend()
    c2 = FakeClock()
    h2 = Hands(b2, sleep=c2.sleep, clock=c2.clock, stop=lambda: c2.t >= 0.2)
    r = h2.play([{"at": 0, "key": "a", "ms": 100}, {"at": 5000, "key": "s", "ms": 100}])
    assert r["stopped"] is True and r["played"] == 1 and c2.t < 0.3
