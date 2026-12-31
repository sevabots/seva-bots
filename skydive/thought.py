"""Thought box beside the cursor: the text, and a feed that never blocks or fails an action.

Text comes only from lines Sky Dive already has (plan lines, the gate/policy reason, kill state): no model call.
Punjabi (Gurmukhi) by default, English with SKYDIVE_BOX_LANG=en. Typed text, passwords and 4+ digit runs
(the approval code) are never put in a message. The helper process (overlay/overlay.py) draws it; if it is
missing, dead or slow, messages are dropped and the action is not affected.
"""
from __future__ import annotations

import json
import os
import queue
import re
import subprocess
import sys
import threading
from typing import Any, Dict, List, Optional

HERE = os.path.dirname(os.path.abspath(__file__))
MAX_NAME = 40
_DIGITS = re.compile(r"\d{4,}")
_SECRET = re.compile(r"pass(word)?|ਪਾਸਵਰਡ|secret|token|\bcode\b", re.I)

T = {  # state texts; {n} step, {of} total, {what} short control name
    "pa": {"click": "ਦਬਾ ਰਿਹਾ ਹਾਂ: {what}", "type": "ਲਿਖ ਰਿਹਾ ਹਾਂ", "key": "ਬਟਨ ਦਬਾ ਰਿਹਾ ਹਾਂ", "scroll": "ਸਕ੍ਰੋਲ ਕਰ ਰਿਹਾ ਹਾਂ",
           "open": "ਖੋਲ੍ਹ ਰਿਹਾ ਹਾਂ: {what}", "find": "ਲੱਭ ਰਿਹਾ ਹਾਂ: {what}", "work": "ਕੰਮ ਕਰ ਰਿਹਾ ਹਾਂ",
           "wait": "ਤੁਹਾਡੀ ਹਾਂ ਦੀ ਉਡੀਕ: {what}", "done": "ਹੋ ਗਿਆ", "stop": "ਰੁਕ ਗਿਆ: {what}",
           "money": "ਪੈਸੇ", "password": "ਪਾਸਵਰਡ", "send": "ਭੇਜਣਾ", "delete": "ਮਿਟਾਉਣਾ", "other": "ਇਜਾਜ਼ਤ"},
    "en": {"click": "clicking {what}", "type": "typing", "key": "pressing a key", "scroll": "scrolling",
           "open": "opening {what}", "find": "finding {what}", "work": "working",
           "wait": "waiting for your yes: {what}", "done": "done", "stop": "stopped: {what}",
           "money": "payment", "password": "password", "send": "send", "delete": "delete", "other": "permission"},
}
STOP_WHY = {"pa": {"deny": "ਮਨ੍ਹਾ ਹੈ", "kill": "ਰੋਕ ਦਿੱਤਾ ਗਿਆ", "moved": "ਕੰਟਰੋਲ ਹਿੱਲ ਗਿਆ", "ambiguous": "ਕਈ ਮਿਲਦੇ ਹਨ", "fail": "ਨਹੀਂ ਹੋਇਆ"},
            "en": {"deny": "not allowed", "kill": "stopped", "moved": "control moved", "ambiguous": "several match", "fail": "did not work"}}


def clean(name: Any) -> str:
    """A short, safe control name: no digit runs, nothing secret-looking, cut to MAX_NAME."""
    s = _DIGITS.sub("…", " ".join(str(name or "").split()))
    if _SECRET.search(s):
        return "…"
    return s[:MAX_NAME]


def verb_of(line: Any) -> str:
    w = str(line or "").strip().split(" ", 1)[0].lower()
    return {"press": "key", "hotkey": "key", "tap": "click", "say": "work"}.get(w, w if w in T["en"] else "work")


def text_for(lang: str, state: str, what: str = "") -> str:
    t = T.get(lang) or T["pa"]
    return t.get(state, t["work"]).format(what=clean(what))


class Box:
    """Non-blocking feed to the overlay helper. Everything here is best effort."""

    def __init__(self, enabled: Optional[bool] = None, lang: Optional[str] = None, cmd: Optional[List[str]] = None) -> None:
        env_off = os.environ.get("SKYDIVE_BOX", "").lower() in ("0", "off", "no", "false")
        self.enabled = (not env_off) if enabled is None else bool(enabled)
        self.lang = lang or ("en" if os.environ.get("SKYDIVE_BOX_LANG", "").lower().startswith("en") else "pa")
        self.cmd = cmd if cmd is not None else ([sys.executable, os.path.join(HERE, "overlay", "overlay.py")] if sys.platform == "darwin" else None)
        self.q: "queue.Queue[Optional[Dict[str, Any]]]" = queue.Queue(maxsize=32)
        self.dropped = 0
        self._proc: Optional[subprocess.Popen] = None
        self._thread: Optional[threading.Thread] = None
        self._dead = False
        self.last: Dict[str, Any] = {}

    def set(self, on: Optional[bool] = None, lang: Optional[str] = None) -> Dict[str, Any]:
        if on is not None:
            self.enabled = bool(on)
            if not self.enabled:
                self._send({"t": "off"})
        if lang in ("pa", "en"):
            self.lang = lang
        return {"ok": True, "on": self.enabled, "lang": self.lang}

    def _send(self, msg: Dict[str, Any]) -> None:
        self.last = msg
        if self._dead or self.cmd is None:
            return
        if self._thread is None:
            self._thread = threading.Thread(target=self._pump, daemon=True)
            self._thread.start()
        try:
            self.q.put_nowait(msg)
        except queue.Full:
            self.dropped += 1  # a full overlay is ignored

    def _pump(self) -> None:
        try:
            self._proc = subprocess.Popen(self.cmd, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, text=True, bufsize=1)
        except Exception:
            self._dead = True
            return
        while True:
            m = self.q.get()
            if m is None:
                return
            try:
                self._proc.stdin.write(json.dumps(m, ensure_ascii=False) + "\n")
                self._proc.stdin.flush()
            except Exception:
                self._dead = True  # helper died: ignore from now on
                return

    # -- what the server says --
    def show(self, state: str, what: str = "", n: int = 0, of: int = 0, kind: str = "") -> None:
        if not self.enabled:
            return
        self._send({"t": "box", "state": state, "n": n, "of": of, "kind": kind,
                    "text": text_for(self.lang, state, what)})

    def step(self, line: Any, n: int = 1, of: int = 1) -> None:
        v = verb_of(line)
        s = str(line or "")
        what = "" if v in ("type", "key") or " " not in s else s.split(" ", 1)[1]
        if self.enabled:
            self._send({"t": "box", "state": "run", "n": n, "of": of, "text": text_for(self.lang, v, what)})

    def numbered(self, n: int, verb: str, what: str = "") -> None:
        """"step 2: opening Safari": a step number and the action; no total (the plan streams in)."""
        if self.enabled:
            pre = ("ਕਦਮ %d: " if self.lang == "pa" else "step %d: ") % n
            self._send({"t": "box", "state": "run", "n": 0, "of": 0, "text": pre + text_for(self.lang, verb, what)})

    def ring(self, x: Any, y: Any) -> None:
        if self.enabled:
            try:
                self._send({"t": "ring", "x": int(x), "y": int(y)})
            except (TypeError, ValueError):
                pass

    def wait(self, kind: str, remaining: int = 0) -> None:
        """remaining = lines of the plan still waiting: a real total, so it shows as 1/N."""
        self.show("wait", text_for(self.lang, kind if kind in T["en"] else "other"), 1 if remaining > 1 else 0,
                  remaining if remaining > 1 else 0, kind=kind)

    def done(self) -> None:
        self.show("done")

    def stop(self, why: str) -> None:
        self.show("stop", STOP_WHY[self.lang].get(why, STOP_WHY[self.lang]["fail"]))

    def close(self) -> None:
        try:
            self.q.put_nowait(None)
            if self._proc:
                self._proc.stdin.close()
        except Exception:
            pass
