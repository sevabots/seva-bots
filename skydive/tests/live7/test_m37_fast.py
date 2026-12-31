"""M37a exam — instant commands + kill switch (2026-12-16). Spec: live7/instant7.py and live7/kill7.py docstrings.
Pure logic only: no screen, no model, no real input."""
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))

from live7.instant7 import AGAIN_WINDOW_S, parse_instant  # noqa: E402
from live7.kill7 import KillSwitch  # noqa: E402


def strip_at(d):
    return None if d is None else {k: v for k, v in d.items() if k != "at"}


# ---------- instant commands ----------

@pytest.mark.parametrize("text, want", [
    ("open Safari", {"action": "open", "name": "Safari"}),
    ("Open Notes.", {"action": "open", "name": "Notes"}),
    ("please open Visual Studio Code", {"action": "open", "name": "Visual Studio Code"}),
    ("khol Safari", {"action": "open", "name": "Safari"}),
    ("Safari kholo ji", {"action": "open", "name": "Safari"}),
    ("ਖੋਲ੍ਹੋ Calculator", {"action": "open", "name": "Calculator"}),
    ("Calculator ਖੋਲ੍ਹੋ", {"action": "open", "name": "Calculator"}),
    ("scroll down", {"action": "scroll", "dy": -9}),
    ("scroll up", {"action": "scroll", "dy": 9}),
    ("scroll down 5", {"action": "scroll", "dy": -15}),
    ("Scroll up 1!", {"action": "scroll", "dy": 3}),
    ("scroll thalle", {"action": "scroll", "dy": -9}),
    ("thalle karo", {"action": "scroll", "dy": -9}),
    ("ਥੱਲੇ ਕਰੋ", {"action": "scroll", "dy": -9}),
    ("upar karo ji", {"action": "scroll", "dy": 9}),
    ("page down", {"action": "scroll", "dy": -30}),
    ("page up", {"action": "scroll", "dy": 30}),
    ("next tab", {"action": "key", "combo": "ctrl+tab"}),
    ("previous tab", {"action": "key", "combo": "ctrl+shift+tab"}),
    ("prev tab", {"action": "key", "combo": "ctrl+shift+tab"}),
    ("zoom in", {"action": "key", "combo": "cmd+="}),
    ("zoom out?", {"action": "key", "combo": "cmd+-"}),
    ("press Cmd + T", {"action": "key", "combo": "cmd+t"}),
    ("type Hello World", {"action": "type", "text": "Hello World"}),
    ("click", {"action": "click", "button": "left", "count": 1}),
    ("double click", {"action": "click", "button": "left", "count": 2}),
    ("right click", {"action": "click", "button": "right", "count": 1}),
])
def test_instant_matches(text, want):
    got = parse_instant(text, now=5.0)
    assert strip_at(got) == want
    assert got["at"] == 5.0


@pytest.mark.parametrize("text", [
    "", "   ", "what time is it", "click the blue Save button", "send it", "open", "khol",
    "scroll down 0", "scroll down 21", "type ", "delete everything", "again",
])
def test_instant_refuses(text):
    assert parse_instant(text, now=1.0) is None


def test_again_repeats_recent_scroll():
    first = parse_instant("scroll down 2", now=100.0)
    again = parse_instant("again", last=first, now=100.0 + AGAIN_WINDOW_S)
    assert strip_at(again) == {"action": "scroll", "dy": -6}
    assert again["at"] == 100.0 + AGAIN_WINDOW_S
    assert strip_at(parse_instant("a little more", last=first, now=101.0)) == {"action": "scroll", "dy": -6}
    assert strip_at(parse_instant("thoda hor", last=first, now=101.0)) == {"action": "scroll", "dy": -6}
    assert strip_at(parse_instant("ਥੋੜ੍ਹਾ ਹੋਰ", last=first, now=101.0)) == {"action": "scroll", "dy": -6}


def test_again_needs_recent_scroll():
    first = parse_instant("scroll up", now=0.0)
    assert parse_instant("again", last=first, now=AGAIN_WINDOW_S + 0.01) is None
    key = parse_instant("next tab", now=0.0)
    assert parse_instant("again", last=key, now=1.0) is None


# ---------- kill switch ----------

def test_starts_running():
    k = KillSwitch()
    assert k.state() == "running" and k.reason() == "" and k.may_act(0.0)


def test_esc_twice_stops():
    k = KillSwitch()
    k.esc(10.0)
    assert k.state() == "running"
    k.esc(10.9)
    assert k.state() == "stopped"
    assert k.reason() == "stopped: Esc pressed twice"
    assert not k.may_act(50.0)


def test_esc_too_slow_does_not_stop():
    k = KillSwitch()
    k.esc(10.0)
    k.esc(11.2)
    assert k.state() == "running"
    k.esc(11.9)      # pairs with 11.2
    assert k.state() == "stopped"


def test_owner_input_pauses_and_extends():
    k = KillSwitch(pause_s=2.0)
    k.owner_input(5.0)
    assert k.state() == "paused" and k.reason() == "paused: you are using the mouse or keyboard"
    assert not k.may_act(6.0)
    k.owner_input(6.5)
    assert not k.may_act(8.0)
    assert k.may_act(8.5)
    assert k.state() == "running"


def test_stop_wins_over_pause_and_reset_restarts():
    k = KillSwitch()
    k.owner_input(1.0)
    k.esc(1.1)
    k.esc(1.2)
    assert k.state() == "stopped"
    k.owner_input(1.3)
    k.tick(100.0)
    assert k.state() == "stopped"
    k.reset()
    assert k.state() == "running" and k.may_act(100.0)
    k.esc(100.5)
    assert k.state() == "running"


def test_third_press_after_stop_and_reset_counts_fresh():
    k = KillSwitch()
    k.esc(0.0)
    k.esc(0.5)
    k.reset()
    k.esc(0.9)   # the 0.5 press was cleared by stop/reset
    assert k.state() == "running"
