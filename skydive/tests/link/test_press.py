"""When macOS allows chosen apps only, posted events vanish: named buttons are pressed directly, the rest says so."""
from test_link import clicks, sd  # noqa: F401


def limited(s):
    pressed = []
    s.can_post = lambda: False
    s.ax.front_app = lambda: (42, "Calculator")
    s.press_ = lambda pid, el: pressed.append((pid, el["name"])) or {"ok": True, "via": "press"}
    s.table = [{"role": "AXButton", "name": "7", "x": 10, "y": 10, "w": 5, "h": 5},
               {"role": "AXButton", "name": "Buy now", "x": 90, "y": 90, "w": 5, "h": 5}]
    return pressed


def test_named_button_is_pressed_not_clicked(sd):  # noqa: F811
    p, before = limited(sd), list(clicks(sd))
    r = sd.click("7")
    assert r["ok"] and r["via"] == "press" and p == [(42, "7")] and clicks(sd) == before


def test_money_still_asks_the_owner(sd):  # noqa: F811
    p = limited(sd)
    assert sd.click("Buy now").get("needs_approval") and p == []


def test_the_rest_says_it_is_blocked(sd):  # noqa: F811
    p = limited(sd)
    for r in (sd.click(x=5, y=5), sd.click("7", double=True), sd.type("hi"), sd.key("cmd+t"), sd.quick("scroll down"), sd.do("open it")):
        assert r["ok"] is False and r["limited"] and "chosen apps" in r["error"]
    assert p == []


def test_a_stopped_sky_dive_presses_nothing(sd):  # noqa: F811
    p = limited(sd)
    sd.stop()
    assert sd.click("7")["ok"] is False and p == []
