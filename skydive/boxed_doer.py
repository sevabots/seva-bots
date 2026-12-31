"""ScreenDoer that tells the thought box what each command is, from the link layer. live7/do7.py is unchanged.

All three run paths of ScreenDoer (instant, text, image tier) go through _execute, so one override sees every step.
Steps are numbered as they arrive ("step 2: opening Safari"); no total is invented, because the plan streams in.
Box calls go through one ordered, non-blocking queue to a daemon thread: a box that raises or hangs cannot reach
_execute, change its result, or slow it."""
from __future__ import annotations

import queue
import threading
from typing import Any, Callable, Optional

from live7.do7 import ScreenDoer
from thought import clean, verb_of

SHOWN = {"click", "double", "el_click", "type", "el_type", "press", "scroll", "open"}


class BoxedDoer(ScreenDoer):
    get_box: Callable[[], Any] = staticmethod(lambda: None)
    step_n = 0

    def reset_steps(self) -> None:
        self.step_n = 0

    def _tell(self, fn: Callable[[], None]) -> None:
        q = self.__dict__.get("_boxq")
        if q is None:
            q = self.__dict__["_boxq"] = queue.Queue(maxsize=64)

            def pump() -> None:
                while True:
                    f = q.get()
                    try:
                        f()
                    except Exception:
                        pass
            threading.Thread(target=pump, daemon=True).start()
        try:
            q.put_nowait(fn)
        except queue.Full:
            pass

    def _name_of(self, cmd: Any) -> str:
        a = cmd.args if isinstance(cmd.args, dict) else {}
        if cmd.verb in ("type", "el_type", "press", "scroll"):
            return ""  # typed text and keys are never shown
        if cmd.verb == "open":
            return clean(a.get("name", ""))
        el = a.get("element") or {}
        return clean(el.get("name", "")) if isinstance(el, dict) else ""

    def _execute(self, cmd, width, height):  # type: ignore[override]
        try:
            if cmd.verb in SHOWN:
                self.step_n += 1
                n, verb, what = self.step_n, verb_of({"el_click": "click", "double": "click", "el_type": "type"}.get(cmd.verb, cmd.verb)), self._name_of(cmd)
                box = self.get_box()
                if box is not None:
                    self._tell(lambda: box.numbered(n, verb, what))
        except Exception:
            pass
        return super()._execute(cmd, width, height)
