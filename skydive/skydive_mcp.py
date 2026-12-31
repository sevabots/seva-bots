#!/usr/bin/env python3
"""Sky Dive MCP link: a thin stdio MCP server over the existing live7 Python code (copied from ~/agent7, see
SOURCE_COMMIT.txt). No rewrite: the tiers (instant, controls by name, vision) are live7's own.

Run:  python3 skydive/skydive_mcp.py          (one long-lived process; the app starts it once)
No third-party package is needed for the server itself (JSON-RPC over stdio, written here). The vision and "do"
tiers need `google-genai` and GOOGLE_API_KEY; without them those two tiers answer a clear error, the rest works.

Safety is live7's own and stays on: gate7 (risky words, send keys, passwords), kill7 (Esc x2 stops, owner input
pauses), tap7 (the event tap that feeds kill7), privacy7 (frames are masked). On top of that, anything 7 would have
asked the owner about comes back as needs_approval, and runs only through sky_approve with a code the OWNER sees.
"""
from __future__ import annotations

import json
import os
import secrets
import subprocess
import sys
import threading
import time
from typing import Any, Callable, Dict, List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
if HERE not in sys.path:
    sys.path.insert(0, HERE)
os.environ.setdefault("SEVEN_GLIDE_MS", "0")  # measured: 0 ms jump, 80 ms ~87 ms click, 250 ms ~287 ms click; the overlay draws the movement

from live7 import ax7, gate7, instant7, screen7  # noqa: E402
from live7.kill7 import KillSwitch  # noqa: E402
from live7.lines7 import Command  # noqa: E402
from live7.quick_tools import SAFE_QUICK_KEYS, QuickState, run_quick  # noqa: E402
import policy  # noqa: E402
import press  # noqa: E402
from thought import Box  # noqa: E402

APPROVAL_TTL_S = 120.0
MAX_CODE_TRIES = 3
PLACE_TOL = 3  # points a control may drift between the read and the click


# ------------------------------------------------------------------------------------------ precision
def candidates(target: str, elements: List[Dict[str, Any]], threshold: float = 0.5) -> Dict[str, Any]:
    """Same scoring as ax7.match, but a tie between controls with no ordinal said is returned, not guessed."""
    toks = ax7.words(target)
    ordinal = next((ax7.ORDINALS[t] for t in toks if t in ax7.ORDINALS), None)
    role_sets = [ax7.ROLE_WORDS[t] for t in toks if t in ax7.ROLE_WORDS]
    roles = set().union(*role_sets) if role_sets else None
    content = [t for t in toks if t not in ax7.STOP and t not in ax7.ORDINALS and t not in ax7.ROLE_WORDS]
    if ordinal is not None:
        hit = ax7.match(target, elements, threshold)
        return {"kind": "found", "element": hit[0], "score": hit[1]} if hit else {"kind": "none"}
    scored = [(el, ax7.score(content, roles, el)) for el in elements or []]
    scored = [(el, s) for el, s in scored if s > 0]
    if not scored:
        return {"kind": "none"}
    best = max(s for _, s in scored)
    if best < threshold:
        return {"kind": "none"}
    top = sorted((el for el, s in scored if s == best), key=lambda e: (e.get("y", 0), e.get("x", 0)))
    if len(top) > 1:
        return {"kind": "ambiguous", "candidates": top}
    return {"kind": "found", "element": top[0], "score": best}


def still_there(el: Dict[str, Any], fresh: List[Dict[str, Any]], tol: float = PLACE_TOL) -> Optional[Dict[str, Any]]:
    """The control must still have the same name and role at the same place just before acting."""
    same = [f for f in fresh if f.get("name") == el.get("name") and f.get("role") == el.get("role")
            and abs(f.get("x", 0) - el.get("x", 0)) <= tol and abs(f.get("y", 0) - el.get("y", 0)) <= tol]
    return same[0] if len(same) == 1 else None


def _sig(els: List[Dict[str, Any]]) -> str:
    return "|".join(f"{e.get('role')}:{e.get('name')}:{round(e.get('x', 0))}:{round(e.get('y', 0))}" for e in els)


# ------------------------------------------------------------------------------------------ approvals
class Approvals:
    """Pending owner questions. The bot gets an approval_id and the reason; the CODE goes to the owner only,
    through `deliver` (a macOS notification by default). approve() needs that code, which the bot can only learn
    if the owner tells it in chat. Single use, expires, 3 wrong codes drop it, executes the stored action only."""

    def __init__(self, deliver: Callable[[str, str], None], now: Callable[[], float] = time.monotonic) -> None:
        self.deliver, self.now = deliver, now
        self._items: Dict[str, Dict[str, Any]] = {}
        self._lock = threading.Lock()

    def add(self, what: str, reason: str, run: Callable[[], Dict[str, Any]],
            drop: Optional[Callable[[], None]] = None) -> Dict[str, Any]:
        aid, code = secrets.token_hex(4), f"{secrets.randbelow(10000):04d}"
        with self._lock:
            self._expire()
            self._items[aid] = {"code": code, "run": run, "drop": drop, "t": self.now(), "tries": 0, "what": what}
        try:
            self.deliver(code, f"{what} - {reason}")
        except Exception:
            pass
        return {"ok": False, "needs_approval": True, "approval_id": aid, "what": what, "reason": reason,
                "expires_s": int(APPROVAL_TTL_S),
                "how": "Ask the owner in chat. If they say yes, they read you the 4-digit code from the macOS "
                       "notification; call sky_approve with approval_id and that code."}

    def _expire(self) -> None:
        for k in [k for k, v in self._items.items() if self.now() - v["t"] > APPROVAL_TTL_S]:
            it = self._items.pop(k)
            if it["drop"]:
                it["drop"]()

    def approve(self, aid: str, code: str) -> Dict[str, Any]:
        with self._lock:
            self._expire()
            it = self._items.get(str(aid))
            if not it:
                return {"ok": False, "error": "no such approval (it may have expired)"}
            if not secrets.compare_digest(str(code or "").strip(), it["code"]):
                it["tries"] += 1
                if it["tries"] >= MAX_CODE_TRIES:
                    self._items.pop(str(aid))
                    if it["drop"]:
                        it["drop"]()
                    return {"ok": False, "error": "wrong code 3 times: the request is cancelled"}
                return {"ok": False, "error": "wrong code", "tries_left": MAX_CODE_TRIES - it["tries"]}
            self._items.pop(str(aid))
        return it["run"]()

    def cancel(self, aid: str) -> Dict[str, Any]:
        with self._lock:
            it = self._items.pop(str(aid), None)
        if not it:
            return {"ok": False, "error": "no such approval"}
        if it["drop"]:
            it["drop"]()
        return {"ok": True}

    def pending(self) -> int:
        with self._lock:
            self._expire()
            return len(self._items)


def notify_owner(code: str, text: str) -> None:
    """Show the code to the owner as a macOS notification (no window, no focus). Never printed to stdout."""
    msg = (text[:120] + f" - code {code}").replace("\\", " ").replace('"', "'")
    subprocess.run(["osascript", "-e", f'display notification "{msg}" with title "Sky Dive needs your yes"'],
                   check=False, timeout=5, capture_output=True)


# ------------------------------------------------------------------------------------------ the core
class SkyDive:
    def __init__(self, controller: Any, doer: Any, ax: Any, kill: KillSwitch, input_: Any,
                 deliver: Callable[[str, str], None] = notify_owner, now: Callable[[], float] = time.monotonic,
                 box: Optional[Box] = None, can_post: Callable[[], bool] = lambda: True,
                 press_: Callable[[int, Dict[str, Any]], Dict[str, Any]] = press.press) -> None:
        self.can_post, self.press_ = can_post, press_
        self.c, self.doer, self.ax, self.kill, self.input, self.now = controller, doer, ax, kill, input_, now
        self.quick_state = QuickState()
        self.approvals = Approvals(deliver, now)
        self.box = box if box is not None else Box()
        if hasattr(doer, "reset_steps"):
            doer.get_box = lambda: self.box  # follows a box swapped later
        self.owner = ""  # the owner's own words for THIS call, from the app's _meta field only

    # -- reads (no approval) --
    def parse(self, said: str) -> Dict[str, Any]:
        r = instant7.parse_instant(said, last=self.quick_state.last, now=self.now())
        return {"ok": True, "instant": r is not None, "parsed": r}

    def controls(self, query: str = "", limit: int = 60) -> Dict[str, Any]:
        t = time.perf_counter()
        els = self.ax.elements()
        q = (query or "").strip().lower()
        if q:
            els = [e for e in els if q in str(e.get("name", "")).lower()]
        return {"ok": True, "count": len(els), "controls": els[:max(1, min(int(limit or 60), 200))],
                "ms": round((time.perf_counter() - t) * 1000, 1)}

    def find(self, target: str) -> Dict[str, Any]:
        if not str(target or "").strip():
            return {"ok": False, "error": "say what to find"}
        f = candidates(target, self.ax.elements())
        if f["kind"] == "found":
            e = f["element"]
            return {"ok": True, "tier": "controls", "element": e, "x": e.get("x"), "y": e.get("y"), "score": f["score"]}
        if f["kind"] == "ambiguous":
            return {"ok": False, "ambiguous": True, "candidates": f["candidates"],
                    "error": "several controls fit: name one (say first/second, or the exact label)"}
        r = self.c.find(target)  # tier 3: vision (model), only when the control table has nothing
        return dict(r, tier="vision") if isinstance(r, dict) else r

    # -- quick: safe instant actions run now, anything else asks --
    def _limited(self, what: str) -> Optional[Dict[str, Any]]:
        return None if self.can_post() else {"ok": False, "limited": True, "error": press.LIMITED.format(what=what)}

    def quick(self, said: str) -> Dict[str, Any]:
        lim = self._limited("scrolling and keys")
        if lim:
            return lim
        out = run_quick(self.c, said, self.quick_state, self.now())
        if out.get("needs_approval"):
            use, args = out.get("use"), dict(out.get("args") or {})
            if use == "screen_key":
                return self.key(args.get("keys", ""))
            if use == "screen_type":
                return self.type(args.get("text", ""))
            return {"ok": False, "instant": True, "error": "not run: use sky_click/sky_do for this", "use": use}
        return out

    # -- acting: gate7 decides, the link policy (policy.py) says whether the owner is asked --
    def _gate(self, verb: str, args: Dict[str, Any], line: str, target: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        """-> {"go": True} to run, {"deny": reason}, or {"ask": reason, "kind": ...}."""
        v = gate7.check(Command(verb, args, line), self.ax.focused(), target)
        if v.action == "deny":
            return {"deny": v.reason}
        if v.action == "confirm":
            how, kind = policy.decide(v.reason, self.owner)
            if how == "ask":
                return {"ask": v.reason, "kind": kind}
        return {"go": True}

    def _act(self, what: str, g: Dict[str, Any], run: Callable[[], Dict[str, Any]]) -> Dict[str, Any]:
        if "deny" in g:
            self.box.stop("deny")
            return {"ok": False, "error": "refused: " + g["deny"]}
        if "ask" in g:
            self.box.wait(g["kind"])
            return dict(self.approvals.add(what, g["ask"], run), kind=g["kind"])
        self.box.step(what)
        out = run()
        self.box.done() if out.get("ok") else self.box.stop("fail")
        return out

    def click(self, target: str = "", x: Any = None, y: Any = None, button: str = "left", double: bool = False) -> Dict[str, Any]:
        if self.kill is not None and not self.kill.may_act(self.now()):
            self.box.stop("kill")
            return {"ok": False, "error": self.kill.reason()}
        chosen: Optional[Dict[str, Any]] = None
        if target:
            f = candidates(target, self.ax.elements())
            if f["kind"] == "ambiguous":
                self.box.stop("ambiguous")
                return {"ok": False, "ambiguous": True, "candidates": f["candidates"],
                        "error": "several controls fit: name one (say first/second, or the exact label)"}
            if f["kind"] == "found":
                chosen = f["element"]
            else:
                r = self.c.find(target)
                if not r.get("ok"):
                    return r
                x, y = r["x"], r["y"]
        if chosen is None and (x is None or y is None):
            return {"ok": False, "error": "give a target or x and y"}
        what = f"click \"{chosen.get('name')}\"" if chosen is not None else f"click at {x},{y}"
        g = self._gate("click", {}, what, chosen)
        return self._act(what, g, lambda: self._do_click(chosen, x, y, button, double))

    def _do_click(self, el: Optional[Dict[str, Any]], x: Any, y: Any, button: str, double: bool) -> Dict[str, Any]:
        before = self.ax.elements()
        if el is not None:  # precision: same name, role and place, just before acting
            now_el = still_there(el, before)
            if now_el is None:
                self.box.stop("moved")
                return {"ok": False, "moved": True, "error": f"\"{el.get('name')}\" is no longer at the same place; nothing clicked"}
            cx, cy = int(now_el["x"]), int(now_el["y"])
        else:
            cx, cy = int(x), int(y)
        self.box.ring(cx, cy)  # drawn by the helper in parallel; the click itself does not wait for it
        if self.can_post():
            out = self.c.click(x=cx, y=cy, button=button, double=bool(double))
        else:  # chosen apps only: a posted click would vanish, so press the named control itself
            front = self.ax.front_app()
            if el is None or button != "left" or double or not front:
                return {"ok": False, "limited": True, "error": press.LIMITED.format(what="this click")}
            if self.kill is not None and not self.kill.may_act(self.now()):
                return {"ok": False, "error": self.kill.reason()}
            out = self.press_(front[0], now_el)
        if out.get("ok"):
            try:
                out["confirmed"] = _sig(self.ax.elements()) != _sig(before)
            except Exception:
                out["confirmed"] = False
            if not out["confirmed"]:
                out["note"] = "not confirmed: the controls did not change"
        return out

    def type(self, text: str, target: str = "") -> Dict[str, Any]:
        if not text:
            return {"ok": False, "error": "no text"}
        lim = self._limited("typing")
        if lim:
            return lim
        el = None
        if target:
            f = candidates(target, self.ax.elements())
            if f["kind"] == "ambiguous":
                return {"ok": False, "ambiguous": True, "candidates": f["candidates"], "error": "several controls fit: name one"}
            el = f.get("element")
        g = self._gate("type", {"text": text}, "type", el)
        what = f"type {len(text)} characters" + (f" into \"{target}\"" if target else "")
        return self._act(what, g, lambda: self.c.type(text, target))

    def key(self, keys: str) -> Dict[str, Any]:
        try:
            mods, k = screen7.parse_keys(keys)
        except ValueError as exc:
            return {"ok": False, "error": str(exc)}
        lim = self._limited("pressing keys")
        if lim:
            return lim
        name = screen7.combo_name(mods, k)
        g = {"go": True} if name in SAFE_QUICK_KEYS else self._gate("press", {"keys": name}, "press " + name, None)
        return self._act(f"press {name}", g, lambda: self.c.key(name))

    # -- do: a whole request; live7's gate decides what must wait --
    def do(self, request: str) -> Dict[str, Any]:
        if not str(request or "").strip():
            return {"ok": False, "error": "say what to do"}
        lim = self._limited("a whole request")
        if lim:
            return lim
        self._b(lambda: self.box.show("work"))
        if hasattr(self.doer, "reset_steps"):
            self.doer.reset_steps()
        r = self.doer.run(request)
        if not r.get("needs_approval"):
            self._b(lambda: self.box.done() if r.get("ok") else self.box.stop("fail"))
        if r.get("needs_approval"):
            plan = r.pop("plan_id")
            reasons = [str(x) for x in (r.get("reasons") or [])]
            decisions = [policy.decide(x, self.owner) for x in reasons] or [("run", "other")]
            asks = [(x, d[1]) for x, d in zip(reasons, decisions) if d[0] == "ask"]
            if not asks:  # nothing here is money, a password, or an unnamed send/delete: carry on
                out = self.doer.approve(plan)
                out["ran"] = (r.get("ran") or []) + (out.get("ran") or [])
                return out
            pend = r.get("pending") or []
            ask = self.approvals.add("do: " + "; ".join(_safe_line(p) for p in pend[:3]), "; ".join(a for a, _ in asks[:2]),
                                     lambda: self.doer.approve(plan), lambda: self.doer.cancel(plan))
            self._b(lambda: self.box.wait(asks[0][1], len(pend)))
            return dict(ask, kind=asks[0][1], ran=r.get("ran"), said=r.get("said"), ms=r.get("ms"), tier=r.get("tier"))
        return r

    def _b(self, fn: Callable[[], None]) -> None:
        """Box calls inside do() go through the doer's ordered queue so they never overtake a step."""
        t = getattr(self.doer, "_tell", None)
        try:
            t(fn) if t else fn()
        except Exception:
            pass

    def approve(self, approval_id: str, code: str) -> Dict[str, Any]:
        return self.approvals.approve(approval_id, code)

    def cancel(self, approval_id: str) -> Dict[str, Any]:
        return self.approvals.cancel(approval_id)

    def stop(self) -> Dict[str, Any]:
        self.kill.stop("stopped by a tool call")
        self.box.stop("kill")
        return {"ok": True, "state": self.kill.state()}

    def resume(self) -> Dict[str, Any]:
        # a stopped Sky Dive must not be restarted by the bot that was stopped: needs the owner's code
        return self.approvals.add("resume Sky Dive", "it was stopped", lambda: (self.kill.reset(), {"ok": True, "state": self.kill.state()})[1])


def _safe_line(line: Any) -> str:
    """Pending lines are shown to the bot; never echo typed text."""
    s = str(line)
    if s.startswith("type"):
        return "type <text hidden>"
    return s[:80]


# ------------------------------------------------------------------------------------------ real wiring (macOS)
def build_real() -> SkyDive:
    if sys.platform != "darwin":
        raise RuntimeError("Sky Dive's screen control is macOS only for now")
    from live7.clock7 import Clock7Log
    from live7.do7 import make_gemini_streamer
    from boxed_doer import BoxedDoer as ScreenDoer
    from live7.livescreen7 import grab_jpeg_mac, grab_mac
    from live7.privacy7 import PrivacyFilter
    from live7.screen7 import MacInput, ScreenController
    from live7.tap7 import InputMonitor
    state = os.path.expanduser(os.environ.get("SEVEN_STATE_DIR", "~/.seven"))
    kill = KillSwitch()
    ax = ax7.MacAX()
    privacy = PrivacyFilter(ax)
    jpeg = privacy.grab_jpeg(grab_mac)
    inp = MacInput()
    clock = Clock7Log(os.path.join(state, "clock7", "live.jsonl"))
    ask = stream = None
    key = os.environ.get("GOOGLE_API_KEY") or _env_file_key()
    if key:
        try:
            from google import genai
            from live7.screen_tools import make_gemini_asker  # noqa: F401  (not copied: vision uses the local asker below)
        except Exception:
            pass
        try:
            from google import genai
            client = genai.Client(api_key=key)
            ask = _asker(client)
            stream = make_gemini_streamer(client)
        except Exception:
            ask = stream = None
    no_model = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("vision needs google-genai and GOOGLE_API_KEY"))  # noqa: E731
    controller = ScreenController(jpeg, ask or no_model, inp, kill=kill, clock=clock, ax=ax)
    doer = ScreenDoer(shot=jpeg, elements=ax.elements, focus=ax.focused, stream=stream or no_model, input=inp,
                      opener=lambda n: subprocess.run(["open", "-a", n], check=True, timeout=10, capture_output=True),
                      kill=kill, clock=clock)
    tap = InputMonitor(kill)
    tap.start()  # the owner's hands pause 7; Esc x2 stops. Off (and said) when macOS has not granted it.
    return SkyDive(controller, doer, ax, kill, inp, can_post=press.can_post)


def _env_file_key() -> str:
    try:
        for line in open(os.path.expanduser("~/.hermes/.env"), encoding="utf-8"):
            if line.startswith("GOOGLE_API_KEY="):
                return line.split("=", 1)[1].strip().strip("'\"")
    except OSError:
        pass
    return ""


def _asker(client: Any) -> Callable[[str, bytes, str], str]:
    def ask(model: str, png: bytes, prompt: str) -> str:
        from google.genai import types
        from live7.livescreen7 import image_mime
        resp = client.models.generate_content(model=model, contents=[types.Part.from_bytes(data=png, mime_type=image_mime(png)), prompt],
                                              config=types.GenerateContentConfig(temperature=0))
        return str(getattr(resp, "text", "") or "")
    return ask


# ------------------------------------------------------------------------------------------ MCP over stdio
S = {"type": "string"}
TOOLS: List[Dict[str, Any]] = [
    {"name": "sky_parse", "description": "Parse a short command with no model and no action (English, romanised Punjabi, Gurmukhi).", "inputSchema": {"type": "object", "properties": {"said": S}, "required": ["said"]}},
    {"name": "sky_quick", "description": "Instant tier: scroll and safe keys run at once; other keys/typing need the owner's yes.", "inputSchema": {"type": "object", "properties": {"said": S}, "required": ["said"]}},
    {"name": "sky_controls", "description": "List the front app's controls (name, role, place). Optional name filter.", "inputSchema": {"type": "object", "properties": {"query": S, "limit": {"type": "integer"}}}},
    {"name": "sky_find", "description": "Find a control by name (controls tier), vision only if the name is not in the table. Ambiguous names return candidates.", "inputSchema": {"type": "object", "properties": {"target": S}, "required": ["target"]}},
    {"name": "sky_click", "description": "Click a control by name or x,y. Money, passwords and an unnamed send/delete return needs_approval.", "inputSchema": {"type": "object", "properties": {"target": S, "x": {"type": "integer"}, "y": {"type": "integer"}, "button": S, "double": {"type": "boolean"}}}},
    {"name": "sky_type", "description": "Type text (optionally into a named control). Money, passwords and an unnamed send/delete return needs_approval.", "inputSchema": {"type": "object", "properties": {"text": S, "target": S}, "required": ["text"]}},
    {"name": "sky_key", "description": "Press a key combo. Safe tab/zoom keys run; others return needs_approval.", "inputSchema": {"type": "object", "properties": {"keys": S}, "required": ["keys"]}},
    {"name": "sky_do", "description": "Do a whole request in one go (instant, then controls, then vision). Risky steps return needs_approval.", "inputSchema": {"type": "object", "properties": {"request": S}, "required": ["request"]}},
    {"name": "sky_approve", "description": "Run a pending action. Needs the 4-digit code the OWNER sees in a macOS notification; only use it after the owner said yes in chat.", "inputSchema": {"type": "object", "properties": {"approval_id": S, "code": S}, "required": ["approval_id", "code"]}},
    {"name": "sky_cancel", "description": "Drop a pending action.", "inputSchema": {"type": "object", "properties": {"approval_id": S}, "required": ["approval_id"]}},
    {"name": "sky_stop", "description": "Stop all Sky Dive actions now.", "inputSchema": {"type": "object", "properties": {}}},
    {"name": "sky_box", "description": "Thought box beside the cursor: on/off and language (pa or en). Shows plan and step only, never typed text.", "inputSchema": {"type": "object", "properties": {"on": {"type": "boolean"}, "lang": {"type": "string", "enum": ["pa", "en"]}}}},
    {"name": "sky_resume", "description": "Resume after a stop. Returns needs_approval: the owner must approve.", "inputSchema": {"type": "object", "properties": {}}},
]


def dispatch(sd: SkyDive, name: str, a: Dict[str, Any], owner: str = "") -> Dict[str, Any]:
    sd.owner = str(owner or "")
    m = {"sky_parse": lambda: sd.parse(a.get("said", "")), "sky_quick": lambda: sd.quick(a.get("said", "")),
         "sky_controls": lambda: sd.controls(a.get("query", ""), a.get("limit", 60)), "sky_find": lambda: sd.find(a.get("target", "")),
         "sky_click": lambda: sd.click(a.get("target", ""), a.get("x"), a.get("y"), a.get("button", "left"), bool(a.get("double"))),
         "sky_type": lambda: sd.type(a.get("text", ""), a.get("target", "")), "sky_key": lambda: sd.key(a.get("keys", "")),
         "sky_do": lambda: sd.do(a.get("request", "")), "sky_approve": lambda: sd.approve(a.get("approval_id", ""), a.get("code", "")),
         "sky_cancel": lambda: sd.cancel(a.get("approval_id", "")), "sky_stop": sd.stop, "sky_box": lambda: sd.box.set(a.get("on"), a.get("lang")), "sky_resume": sd.resume}
    if name not in m:
        return {"ok": False, "error": f"unknown tool {name}"}
    try:
        return m[name]()
    except Exception as exc:  # never raise to the client
        return {"ok": False, "error": f"{type(exc).__name__}: {exc}"}


def handle(sd: SkyDive, msg: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    mid, method = msg.get("id"), msg.get("method")
    if mid is None:
        return None  # notification
    if method == "initialize":
        res: Dict[str, Any] = {"protocolVersion": msg.get("params", {}).get("protocolVersion", "2025-03-26"),
                               "capabilities": {"tools": {}}, "serverInfo": {"name": "skydive", "version": "0.1.0"}}
    elif method == "tools/list":
        res = {"tools": TOOLS}
    elif method == "tools/call":
        p = msg.get("params") or {}
        meta = p.get("_meta") or {}
        out = dispatch(sd, p.get("name", ""), p.get("arguments") or {}, meta.get("skydive/owner_request", ""))
        res = {"content": [{"type": "text", "text": json.dumps(out, ensure_ascii=False)}], "isError": False}
    elif method == "ping":
        res = {}
    else:
        return {"jsonrpc": "2.0", "id": mid, "error": {"code": -32601, "message": f"method not found: {method}"}}
    return {"jsonrpc": "2.0", "id": mid, "result": res}


def serve(sd: SkyDive, fin=sys.stdin, fout=sys.stdout) -> None:
    for line in fin:
        line = line.strip()
        if not line:
            continue
        try:
            reply = handle(sd, json.loads(line))
        except json.JSONDecodeError:
            reply = {"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": "parse error"}}
        if reply is not None:
            fout.write(json.dumps(reply, ensure_ascii=False) + "\n")
            fout.flush()


def main() -> None:
    sd = build_fake() if os.environ.get("SKYDIVE_FAKE") else build_real()
    serve(sd)


def build_fake() -> SkyDive:
    """Test/benchmark wiring: a fixed control table from the JSON file named in SKYDIVE_FAKE; clicks go nowhere."""
    table = json.load(open(os.environ["SKYDIVE_FAKE"], encoding="utf-8"))

    class FakeAX:
        def elements(self): return [dict(e) for e in table]
        def focused(self): return {"app": "Fixture", "role": "AXWindow", "name": "Fixture"}

    class FakeInput:
        log: List[Any] = []
        def click(self, x, y, button="left", count=1): self.log.append(("click", x, y)); return None
        def type_text(self, t): self.log.append(("type", len(t)))
        def key(self, mods, key): self.log.append(("key", mods, key))
        def scroll(self, dy): self.log.append(("scroll", dy))
        def permissions(self): return {"accessibility": True, "screen_capture": True}

    ax, inp, kill = FakeAX(), FakeInput(), KillSwitch()
    blank = lambda: (b"", 1000, 1000)  # noqa: E731
    boom = lambda *a, **k: (_ for _ in ()).throw(RuntimeError("no model in fake mode"))  # noqa: E731
    from boxed_doer import BoxedDoer as ScreenDoer
    c = screen7.ScreenController(blank, boom, inp, kill=kill, ax=ax)
    doer = ScreenDoer(shot=blank, elements=ax.elements, focus=ax.focused, stream=boom, input=inp, opener=lambda n: None, kill=kill, sleep=lambda s: None)
    import shlex
    cmd = shlex.split(os.environ["SKYDIVE_BOX_CMD"]) if os.environ.get("SKYDIVE_BOX_CMD") else None  # fake mode never opens a window
    return SkyDive(c, doer, ax, kill, inp, deliver=lambda code, text: open(os.environ.get("SKYDIVE_CODE_FILE", os.devnull), "w").write(code),
                   box=Box(cmd=cmd))


if __name__ == "__main__":
    main()
