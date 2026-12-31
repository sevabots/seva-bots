"""M37e2 exam — dialog context: "OK" in a "Delete 5 files?" dialog needs a yes. Specs: gate7 rule 5b, ax7 M37e2."""
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

from live7.ax7 import DIALOG_ROLES, DIALOG_SUBROLES, MacAX, dialog_summary  # noqa: E402
from live7.gate7 import backs_out, check, check_plan  # noqa: E402
from live7.lines7 import Command, parse_line  # noqa: E402

DLG = "Are you sure you want to delete 5 files? | This cannot be undone."
ELS = [
    {"role": "AXButton", "name": "OK", "x": 600, "y": 400, "w": 60, "h": 24, "dialog": DLG},
    {"role": "AXButton", "name": "Cancel", "x": 520, "y": 400, "w": 60, "h": 24, "dialog": DLG},
    {"role": "AXButton", "name": "Don't Save", "x": 440, "y": 400, "w": 80, "h": 24,
     "dialog": "Do you want to keep this new document? | Delete it"},
    {"role": "AXButton", "name": "OK", "x": 600, "y": 300, "w": 60, "h": 24, "dialog": "Settings saved"},
    {"role": "AXButton", "name": "OK", "x": 600, "y": 200, "w": 60, "h": 24, "dialog": ""},
    {"role": "AXButton", "name": "ਠੀਕ ਹੈ", "x": 600, "y": 100, "w": 60, "h": 24, "dialog": "ਕੀ ਤੁਸੀਂ ਇਹ ਸੁਨੇਹਾ ਭੇਜੋ?"},
]


def C(line):
    c = parse_line(line, elements=ELS)
    assert isinstance(c, Command), c
    return c


def test_constants_and_summary():
    assert DIALOG_ROLES == ("AXSheet",) and DIALOG_SUBROLES == ("AXDialog", "AXSystemDialog")
    assert dialog_summary("Delete?", ["  This  cannot\nbe undone. ", "", "OK"]) == "Delete? | This cannot be undone. | OK"
    assert dialog_summary("", []) == ""
    assert len(dialog_summary("t", ["x" * 500])) == 300


@pytest.mark.parametrize("name, want", [("Cancel", True), ("Don't Save", True), ("ਰੱਦ ਕਰੋ", True),
                                        ("OK", False), ("Delete", False), ("", False)])
def test_backs_out(name, want):
    assert backs_out(name) is want


def test_ok_in_risky_dialog_asks():
    v = check(C("click #1"))
    assert v.action == "confirm" and v.reason.startswith("the dialog says: ") and "delete 5 files" in v.reason.lower()


def test_cancel_and_dont_save_do_not_ask():
    assert check(C("click #2")).action == "allow"
    assert check(C("click #3")).action == "allow"


def test_harmless_dialog_and_no_dialog_allow():
    assert check(C("click #4")).action == "allow"
    assert check(C("click #5")).action == "allow"


def test_gurmukhi_dialog():
    assert check(C("click #6")).action == "confirm"


def test_pixel_click_on_dialog_button_and_return_key():
    assert check(C("click 1 1"), target=ELS[0]).action == "confirm"
    focus = {"app": "Finder", "role": "AXButton", "name": "OK", "dialog": DLG}
    assert check(Command("press", {"keys": "return"}, ""), focus=focus).action == "confirm"
    assert check(Command("press", {"keys": "escape"}, ""), focus=focus).action == "allow"
    calm = {"app": "Finder", "role": "AXButton", "name": "OK", "dialog": "Settings saved"}
    assert check(Command("press", {"keys": "return"}, ""), focus=calm).action == "allow"


def test_plan_level():
    pv = check_plan([C("click #2"), C("click #1")])
    assert pv.action == "confirm" and pv.verdicts[0].action == "allow"


def test_ax_methods_exist():
    assert callable(getattr(MacAX, "elements")) and callable(getattr(MacAX, "focused"))
    src = (ROOT / "live7" / "ax7.py").read_text(encoding="utf-8")
    assert '"dialog"' in src and "AXSubrole" in src and "AXParent" in src and "AXStaticText" in src


def test_real_mac_finding_focused_dialog_window_itself():
    # 12-16 real Finder "Delete 5 files?" dialog: the focused element was the dialog window itself, focused()
    # only looked at parents -> dialog "" -> Return pressed the default OK without a yes. focused() now checks
    # the focused node first (verified live: press return -> confirm, escape -> allow).
    src = (ROOT / "live7" / "ax7.py").read_text(encoding="utf-8")
    body = src[src.index("    def focused(self)"):src.index("def register_ax_tools")]
    assert "if _is_dialog(ref, attr, text, release):" in body
    assert body.index("if _is_dialog(ref,") < body.index('attr(cur, "AXParent")')
    focus = {"app": "Finder", "role": "AXWindow", "name": "", "dialog": DLG}
    assert check(Command("press", {"keys": "return"}, ""), focus=focus).action == "confirm"
