"""7 Live M37c — screen_quick: the owner's short screen requests WITHOUT a screenshot or a vision model.

Why (measured 2026-12-16, scripts/bench_screen7.py): every screen_find costs a 0.2 s screenshot + 1.6-20 s of Gemini.
"scroll down" or "next tab" needs neither. live7.instant7.parse_instant understands them in ~1 ms.

Safety (owner's rule 12-07 stays): only actions that change nothing and are undone by the opposite command run
here without a question — scrolling and the four keys in SAFE_QUICK_KEYS (tab switch, zoom). Everything else the
grammar understands (open, press <any combo>, type, click) is NOT run: the reply says which approved tool to use,
so the owner still says yes each time. Kill switch, busy-approval and DANGEROUS_KEYS checks happen inside
ScreenController (scroll/key), so they hold here too.

SAFE_QUICK_KEYS = frozenset({"ctrl+tab", "ctrl+shift+tab", "cmd+=", "cmd+-"})
QUICK_TOOLS = ("screen_quick",)

class QuickState:  remembers the last quick action that RAN, for "again" / "thoda hor".
  .last: dict | None   (starts None)

run_quick(controller, said, state, now) -> dict
  said: the owner's words (str; anything else counts as "").
  r = parse_instant(said, last=state.last, now=now)
  r is None ->
      {"ok": False, "instant": False, "error": "not a quick command: use screen_find / screen_click"}
  r["action"] == "scroll" ->
      direction = "down" if r["dy"] < 0 else "up";  amount = min(10, max(1, round(abs(r["dy"]) / 3)))
      out = controller.scroll(direction, amount)
  r["action"] == "key" and r["combo"] in SAFE_QUICK_KEYS ->
      out = controller.key(r["combo"])
  anything else (open, other key, type, click) -> nothing runs, return
      {"ok": False, "instant": True, "needs_approval": True, "use": <tool>, "args": <args>,
       "error": "needs the owner's yes: call <tool>"}
      key   -> use "screen_key",   args {"keys": combo}
      type  -> use "screen_type",  args {"text": text}
      click -> use "screen_click", args {"double": count == 2, "button": button}
               (no target: the model must say what to click)
      open  -> use "screen_key",   args {"keys": "cmd+space"}  and also "then": ["screen_type <name>", "screen_key enter"]
               ("name" key holds the app name as said)
  When something ran: return dict(out, instant=True, action=r["action"]).
    If out["ok"] is True -> state.last = r (so "again" repeats it); otherwise state.last is left unchanged.

register_quick_tool(registry, controller, state=None, now=time.monotonic) -> QuickState
  Registers ToolSpec("screen_quick", fn, RiskLevel.MEDIUM, Capability.NONE); fn(payload) is async and runs
  run_quick(controller, str(payload.get("said") or ""), state, now()) in a worker thread (asyncio.to_thread).
  state None -> a new QuickState. Returns the state used.
"""
from __future__ import annotations

import asyncio
import time
from typing import Any, Callable, Dict, Optional

from live7.instant7 import parse_instant

SAFE_QUICK_KEYS = frozenset({"ctrl+tab", "ctrl+shift+tab", "cmd+=", "cmd+-"})
QUICK_TOOLS = ("screen_quick",)


class QuickState:
    def __init__(self) -> None:
        self.last: Optional[Dict[str, Any]] = None


def run_quick(controller: Any, said: Any, state: QuickState, now: float) -> Dict[str, Any]:
    text = said if isinstance(said, str) else ""
    r = parse_instant(text, last=state.last, now=now)
    if r is None:
        return {"ok": False, "instant": False,
                "error": "not a quick command: use screen_find / screen_click"}
    action = r["action"]
    if action == "scroll":
        direction = "down" if r["dy"] < 0 else "up"
        amount = min(10, max(1, round(abs(r["dy"]) / 3)))
        out = controller.scroll(direction, amount)
        if out.get("ok") is True:
            state.last = r
        return dict(out, instant=True, action=action)
    if action == "key" and r["combo"] in SAFE_QUICK_KEYS:
        out = controller.key(r["combo"])
        if out.get("ok") is True:
            state.last = r
        return dict(out, instant=True, action=action)

    if action == "key":
        use = "screen_key"
        args: Dict[str, Any] = {"keys": r["combo"]}
    elif action == "type":
        use = "screen_type"
        args = {"text": r["text"]}
    elif action == "click":
        use = "screen_click"
        args = {"double": r["count"] == 2, "button": r["button"]}
    else:
        use = "screen_key"
        args = {"keys": "cmd+space"}

    res: Dict[str, Any] = {
        "ok": False,
        "instant": True,
        "needs_approval": True,
        "use": use,
        "args": args,
        "error": f"needs the owner's yes: call {use}",
    }
    if action == "open":
        res["name"] = r["name"]
        res["then"] = [f"screen_type {r['name']}", "screen_key enter"]
    return res


def register_quick_tool(registry: Any, controller: Any, state: Optional[QuickState] = None,
                        now: Callable[[], float] = time.monotonic) -> QuickState:
    from sentinel_orchestrator import Capability, RiskLevel, ToolSpec

    st = state if state is not None else QuickState()

    async def quick(payload: Dict[str, Any]) -> Dict[str, Any]:
        return await asyncio.to_thread(
            run_quick, controller, str((payload or {}).get("said") or ""), st, now()
        )

    registry.register(ToolSpec("screen_quick", quick, RiskLevel.MEDIUM, Capability.NONE))
    return st
