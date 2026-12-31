"""Direct press for named controls when macOS grants control of chosen apps only.

With "Choose Apps" (System & App Protection Override) macOS drops posted mouse and key events silently
(CGPreflightPostEventAccess() is False) but still allows an accessibility press on an allowed app.
"""
from __future__ import annotations

import sys
from typing import Any, Dict

LIMITED = ("macOS lets Seva Bots control chosen apps only, so {what} is blocked. Named buttons still work with sky_click. "
           "For the rest the owner can choose Override System Protections in Privacy & Security.")


def can_post() -> bool:
    """False only when macOS says posted events will be dropped; unknown counts as allowed (the old behaviour)."""
    if sys.platform != "darwin":
        return True
    try:
        import Quartz
        return bool(Quartz.CGPreflightPostEventAccess())
    except Exception:
        return True


def press(pid: int, el: Dict[str, Any]) -> Dict[str, Any]:
    """Press the control at el's place, only if its role still matches."""
    try:
        import ApplicationServices as A
    except Exception:
        return {"ok": False, "error": "direct press needs pyobjc"}
    app = A.AXUIElementCreateApplication(int(pid))
    err, node = A.AXUIElementCopyElementAtPosition(app, float(el["x"]), float(el["y"]), None)
    for _ in range(4):  # the hit may be a label inside the button
        if err or node is None:
            break
        if A.AXUIElementCopyAttributeValue(node, "AXRole", None)[1] == el.get("role"):
            err = A.AXUIElementPerformAction(node, "AXPress")
            if err:
                return {"ok": False, "error": f"macOS refused the press ({err})"}
            return {"ok": True, "clicked": [int(el["x"]), int(el["y"])], "button": "left", "count": 1, "via": "press"}
        err, node = A.AXUIElementCopyAttributeValue(node, "AXParent", None)
    return {"ok": False, "error": "the control could not be pressed directly"}
