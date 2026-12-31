"""7 Live M37a — the owner's hands always win: Esc twice stops everything, touching the mouse/keyboard pauses.

KillSwitch(double_window_s=1.0, pause_s=2.0)
  Pure state machine (no OS calls; the Mac event tap feeds it). Times are seconds from a monotonic clock.

  state() -> "running" | "paused" | "stopped"        starts "running"
  esc(t)          Owner pressed Escape at time t. Two esc() calls within double_window_s (t2 - t1 <= window)
                  -> "stopped". A single esc only remembers t (state unchanged). After a stop, a further esc does
                  nothing. A third press does not count twice: after stopping, the remembered time is cleared.
  owner_input(t)  Owner moved the mouse / clicked / typed (events 7 itself posted must NOT be fed here).
                  While "running" or "paused" -> "paused" until t + pause_s (each new input extends it).
                  While "stopped" -> stays "stopped".
  tick(t)         If "paused" and t >= pause_until -> "running". Otherwise no change.
  may_act(t)      tick(t) then True only when state() == "running".
  reset()         Owner started a new task: back to "running", clears the esc memory and the pause.
  reason() -> str ""                            while running
                  "paused: you are using the mouse or keyboard"   while paused
                  "stopped: Esc pressed twice"   while stopped
"""
from __future__ import annotations


from typing import Optional


class KillSwitch:
    def __init__(self, double_window_s: float = 1.0, pause_s: float = 2.0):
        self._double_window_s = float(double_window_s)
        self._pause_s = float(pause_s)
        self._state = "running"
        self._last_esc: Optional[float] = None
        self._pause_until: float = 0.0
        self._stop_reason: str = ""

    def state(self) -> str:
        return self._state

    def esc(self, t: float) -> None:
        if self._state == "stopped":
            return
        if self._last_esc is not None and (t - self._last_esc) <= self._double_window_s:
            self._state = "stopped"
            self._last_esc = None
            self._stop_reason = "stopped: Esc pressed twice"
        else:
            self._last_esc = t

    def stop(self, reason: str = "stopped") -> None:
        self._state = "stopped"
        self._last_esc = None
        self._stop_reason = reason or "stopped"

    def owner_input(self, t: float) -> None:
        if self._state == "stopped":
            return
        self._state = "paused"
        self._pause_until = t + self._pause_s

    def tick(self, t: float) -> None:
        if self._state == "paused" and t >= self._pause_until:
            self._state = "running"

    def may_act(self, t: float) -> bool:
        self.tick(t)
        return self._state == "running"

    def reset(self) -> None:
        self._state = "running"
        self._last_esc = None
        self._pause_until = 0.0
        self._stop_reason = ""

    def reason(self) -> str:
        if self._state == "paused":
            return "paused: you are using the mouse or keyboard"
        if self._state == "stopped":
            return self._stop_reason or "stopped: Esc pressed twice"
        return ""
