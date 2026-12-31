"""7 Live M38a/b — hands7: fine hands. A cursor you can SEE move, drag, key hold, and a timed note player.

Owner (2026-12-18): "7's cursor does not move on screen" and "open any app and do fine work: video editing, play
piano, run a DJ app — without that it is a toy". Today MacInput.click jumps the cursor to the target in one event
and has no drag, no key hold and no timing. This module adds those as pure, testable logic over a small backend.

Constants
  GLIDE_MS = 250      STEP_MS = 12      MAX_GLIDE_MS = 2000
  MAX_NOTES = 2000    MAX_NOTE_MS = 10000    MAX_SCORE_MS = 10 * 60 * 1000

ease(t) -> float        smoothstep 3t^2 - 2t^3 with t clamped to [0, 1] (ease(0) = 0, ease(1) = 1, ease(.5) = .5).

glide_ms() -> int       env SEVEN_GLIDE_MS when it is an int >= 0 (capped at MAX_GLIDE_MS), else GLIDE_MS.
                        0 means "jump" (the old behaviour).

glide_path(x0, y0, x1, y1, ms, step_ms=STEP_MS) -> list[tuple[int, int]]
  The points the cursor passes, NOT including the start, always ending exactly at (x1, y1).
  ms <= 0, or the distance between the two points < 3 px -> [(x1, y1)].
  Else n = max(1, round(ms / step_ms)); point i (1..n) = (round(x0 + (x1 - x0) * ease(i / n)),
  round(y0 + (y1 - y0) * ease(i / n))); the last point is (x1, y1).

class Stopped(Exception)   raised inside Hands when stop() turns True; public methods catch it (see below).

class Hands(backend, sleep=time.sleep, clock=time.monotonic, stop=None, step_ms=STEP_MS)
  backend: any object with
    cursor() -> (x, y)                     where the mouse is now
    move(x, y)                             plain mouse move (no button)
    down(x, y, button) / up(x, y, button)  button "left" | "right"
    drag_to(x, y, button)                  mouse move while the button is held
    key_down(key, mods) / key_up(key, mods) key = a key name ("a", "return", "space" ...), mods = list of
                                           "cmd" / "ctrl" / "alt" / "shift"
  stop: callable -> bool (the kill switch); checked BEFORE every backend call; None = never stops.
  Rule for every method: a button or key that was pressed is ALWAYS released, also when stopped or when the
  backend raises (use try/finally). Results are dicts; nothing raises except ValueError for bad input.

  move_to(x, y, ms=None) -> {"ok": True, "steps": n}
      ms None -> glide_ms(). Start = backend.cursor(). For each point of glide_path: backend.move(px, py), then
      sleep(step_ms / 1000) between points (not after the last). Stopped -> {"ok": False, "stopped": True}.
  click(x, y, button="left", count=1, ms=None) -> {"ok": True}
      move_to(x, y, ms) then count times: down(x, y, button), up(x, y, button). button not left/right or
      count not in 1..3 -> ValueError.
  drag(x0, y0, x1, y1, button="left", ms=400) -> {"ok": True, "steps": n}
      move_to(x0, y0); down(x0, y0, button); for each point of glide_path(x0, y0, x1, y1, ms): drag_to(px, py,
      button) with sleep(step_ms / 1000) between points; up(x1, y1, button). Stopped mid-drag -> up() is still
      sent (at the last position reached) and {"ok": False, "stopped": True} is returned.
  hold(key, mods=(), ms=500) -> {"ok": True}
      key_down(key, list(mods)); sleep(ms / 1000); key_up(key, list(mods)). ms must be 1..MAX_NOTE_MS else
      ValueError.
  play(score) -> {"ok": True, "played": n, "seconds": float}
      score: list of notes {"at": ms from start (int/float >= 0), "key": key name (non-empty str),
             "ms": hold length (> 0 and <= MAX_NOTE_MS)}; optional "mods": list.
      Validation BEFORE anything is pressed (ValueError): not a list, more than MAX_NOTES notes, a bad note,
      or the last release (at + ms) later than MAX_SCORE_MS.
      Events: each note gives a down at `at` and an up at `at + ms`. Sorted by time; at the same time ups come
      before downs (so a repeated key is released before it is pressed again). Timing uses clock(): start =
      clock() once; before each event sleep(due - (clock() - start)) when that is > 0.
      A key that is already held (same key, an earlier note not yet released) is released first (key_up) and
      pressed again, so one key never gets two downs in a row.
      Stopped -> every key still held gets key_up, result {"ok": False, "stopped": True, "played": downs so far}.
      "played" = number of notes whose down was sent; "seconds" = clock() - start at the end, rounded to 3.

parse_melody(text, beat_ms=300) -> list[note]   (M38c) a short melody the model can write without JSON
  text: tokens split on whitespace. A token is either
    rest   : one or more "_" only ("_" = rest one beat, "__" = two beats ...)
    sound  : keys joined by "+" (played together, a chord), then zero or more "_" (each holds one more beat)
             e.g. "a"  "a__"  "a+d+g"  "a+d_"   key names lower-cased, "enter" -> "return", "esc" -> "escape"
  Every token starts where the previous token ended (a chord token takes the same time as one key).
  A sound token of b beats starting at beat k gives one note per key: {"at": k * beat_ms,
  "key": key, "ms": b * beat_ms - gap} with gap = max(1, beat_ms // 10) (so a repeated key is heard twice).
  ValueError when: beat_ms is not an int (bool is not) in 50..2000, text is empty or only rests, a key is
  unknown or empty ("a++s", "+a"), or more than MAX_NOTES notes. The result passes play()'s validation.

KEY_NAMES: the key names play() and hold() accept = the keys of live7.screen7._KEYCODES (letters, digits,
  return, tab, space, arrows, f1-f12 ...). An unknown key -> ValueError naming it.
"""
from __future__ import annotations

import math
import os
import time
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

GLIDE_MS = 250
STEP_MS = 12
MAX_GLIDE_MS = 2000
MAX_NOTES = 2000
MAX_NOTE_MS = 10000
MAX_SCORE_MS = 10 * 60 * 1000
WAIT_SLICE_S = 0.05   # review 12-18: long waits are sliced so stop() is seen within 50 ms

_MODS = ("cmd", "ctrl", "alt", "shift")


def _key_names():
    from live7.screen7 import _KEYCODES
    return frozenset(_KEYCODES)


def ease(t: float) -> float:
    if t <= 0:
        return 0.0
    if t >= 1:
        return 1.0
    return 3.0 * t * t - 2.0 * t * t * t


def glide_ms() -> int:
    raw = os.environ.get("SEVEN_GLIDE_MS")
    if raw is None:
        return GLIDE_MS
    try:
        v = int(str(raw).strip())
    except (TypeError, ValueError):
        return GLIDE_MS
    if v < 0:
        return GLIDE_MS
    return min(v, MAX_GLIDE_MS)


def glide_path(x0: int, y0: int, x1: int, y1: int, ms: float, step_ms: float = STEP_MS) -> List[Tuple[int, int]]:
    if ms is None or ms <= 0 or math.hypot(x1 - x0, y1 - y0) < 3:
        return [(x1, y1)]
    step = step_ms if step_ms and step_ms > 0 else STEP_MS
    n = max(1, int(round(ms / step)))
    pts: List[Tuple[int, int]] = []
    for i in range(1, n + 1):
        e = ease(i / n)
        pts.append((int(round(x0 + (x1 - x0) * e)), int(round(y0 + (y1 - y0) * e))))
    pts[-1] = (x1, y1)
    return pts


def parse_melody(text: str, beat_ms: int = 300) -> List[Dict[str, Any]]:
    if isinstance(beat_ms, bool) or not isinstance(beat_ms, int) or not (50 <= beat_ms <= 2000):
        raise ValueError(f"beat_ms must be a whole number 50..2000, got {beat_ms!r}")
    tokens = str(text or "").split()
    if not tokens:
        raise ValueError("empty melody")
    from live7.screen7 import _KEY_ALIASES
    keys = _key_names()
    gap = max(1, beat_ms // 10)
    notes: List[Dict[str, Any]] = []
    beat = 0
    for tok in tokens:
        low = tok.lower()
        if set(low) == {"_"}:          # rest: one beat per "_"
            beat += len(low)
            continue
        holds = len(low) - len(low.rstrip("_"))
        body = low[:len(low) - holds] if holds else low
        names: List[str] = []
        for part in body.split("+"):
            if not part:
                raise ValueError(f"empty key in {tok!r}")
            key = _KEY_ALIASES.get(part, part)
            if key not in keys:
                raise ValueError(f"unknown key {part!r}")
            names.append(key)
        beats = 1 + holds
        at = beat * beat_ms
        ms = beats * beat_ms - gap
        if ms <= 0:
            raise ValueError(f"note too short for beat_ms {beat_ms}")
        if ms > MAX_NOTE_MS:
            raise ValueError(f"note too long: {ms} ms > {MAX_NOTE_MS}")
        if at + ms > MAX_SCORE_MS:
            raise ValueError(f"melody too long: release at {at + ms} ms is after MAX_SCORE_MS ({MAX_SCORE_MS})")
        for key in names:
            if len(notes) >= MAX_NOTES:
                raise ValueError(f"too many notes: more than {MAX_NOTES}")
            notes.append({"at": at, "key": key, "ms": ms})
        beat += beats
    if not notes:
        raise ValueError("melody has only rests")
    return notes


class Stopped(Exception):
    pass


def _num(v: Any) -> bool:
    return isinstance(v, (int, float)) and not isinstance(v, bool)


class Hands:
    def __init__(self, backend: Any, sleep: Callable[[float], None] = time.sleep,
                 clock: Callable[[], float] = time.monotonic, stop: Optional[Callable[[], bool]] = None,
                 step_ms: float = STEP_MS) -> None:
        self.backend = backend
        self.sleep = sleep
        self.clock = clock
        self.stop = stop
        self.step_ms = step_ms

    def _check(self) -> None:
        if self.stop is not None and self.stop():
            raise Stopped()

    def _wait(self, seconds: float) -> None:
        """Sleep in slices of at most WAIT_SLICE_S, checking stop between them, so the kill switch also
        works in the middle of a long rest or a held key (not only at the next note)."""
        left = float(seconds)
        while left > 0:
            part = min(WAIT_SLICE_S, left)
            self.sleep(part)
            left -= part
            if left > 0:
                self._check()

    def _glide(self, x: int, y: int, ms: Optional[float]) -> int:
        """Move the cursor to (x, y); raises Stopped / backend errors. Returns number of steps."""
        self._check()
        x0, y0 = self.backend.cursor()
        total = glide_ms() if ms is None else ms
        path = glide_path(x0, y0, x, y, total, self.step_ms)
        n = len(path)
        for i, (px, py) in enumerate(path):
            self._check()
            self.backend.move(px, py)
            if i < n - 1:
                self._wait(self.step_ms / 1000)
        return n

    def move_to(self, x: int, y: int, ms: Optional[float] = None) -> Dict[str, Any]:
        try:
            steps = self._glide(x, y, ms)
        except Stopped:
            return {"ok": False, "stopped": True}
        return {"ok": True, "steps": steps}

    def click(self, x: int, y: int, button: str = "left", count: int = 1, ms: Optional[float] = None) -> Dict[str, Any]:
        if button not in ("left", "right"):
            raise ValueError(f"bad button {button!r}")
        if isinstance(count, bool) or not isinstance(count, int) or not (1 <= count <= 3):
            raise ValueError(f"bad count {count!r}")
        try:
            self._glide(x, y, ms)
            for _ in range(count):
                pressed = False
                self._check()
                try:
                    pressed = True
                    self.backend.down(x, y, button)
                    self._check()
                    self.backend.up(x, y, button)
                    pressed = False
                finally:
                    if pressed:
                        self.backend.up(x, y, button)
        except Stopped:
            return {"ok": False, "stopped": True}
        return {"ok": True}

    def drag(self, x0: int, y0: int, x1: int, y1: int, button: str = "left", ms: float = 400) -> Dict[str, Any]:
        if button not in ("left", "right"):
            raise ValueError(f"bad button {button!r}")
        try:
            self._glide(x0, y0, None)
            path = glide_path(x0, y0, x1, y1, ms, self.step_ms)
            last = (x0, y0)
            pressed = False
            self._check()
            try:
                pressed = True
                self.backend.down(x0, y0, button)
                n = len(path)
                for i, (px, py) in enumerate(path):
                    self._check()
                    self.backend.drag_to(px, py, button)
                    last = (px, py)
                    if i < n - 1:
                        self._wait(self.step_ms / 1000)
            finally:
                if pressed:
                    self.backend.up(last[0], last[1], button)
        except Stopped:
            return {"ok": False, "stopped": True}
        return {"ok": True, "steps": len(path)}

    def hold(self, key: str, mods: Sequence[str] = (), ms: float = 500) -> Dict[str, Any]:
        keys = _key_names()
        if not isinstance(key, str) or not key or key not in keys:
            raise ValueError(f"unknown key {key!r}")
        if not _num(ms) or not (1 <= ms <= MAX_NOTE_MS):
            raise ValueError(f"bad hold ms {ms!r} (need 1..{MAX_NOTE_MS})")
        mods_list = self._clean_mods(mods, "hold")
        held = False
        try:
            self._check()
            held = True
            self.backend.key_down(key, list(mods_list))
            try:
                self._wait(ms / 1000)
                self._check()
            finally:
                if held:
                    self.backend.key_up(key, list(mods_list))
                    held = False
        except Stopped:
            return {"ok": False, "stopped": True}
        return {"ok": True}

    @staticmethod
    def _clean_mods(mods: Any, where: str) -> List[str]:
        if mods is None:
            return []
        if isinstance(mods, str) or not isinstance(mods, (list, tuple)):
            raise ValueError(f"{where}: bad mods {mods!r}")
        out: List[str] = []
        for m in mods:
            if m not in _MODS:
                raise ValueError(f"{where}: unknown modifier {m!r}")
            out.append(m)
        return out

    def _validate_score(self, score: Any) -> List[Dict[str, Any]]:
        if not isinstance(score, list):
            raise ValueError("score must be a list of notes")
        if len(score) > MAX_NOTES:
            raise ValueError(f"too many notes: {len(score)} > {MAX_NOTES}")
        keys = _key_names()
        notes: List[Dict[str, Any]] = []
        for i, note in enumerate(score):
            if not isinstance(note, dict):
                raise ValueError(f"note {i} is not a dict")
            at = note.get("at")
            key = note.get("key")
            ms = note.get("ms")
            if not _num(at) or at < 0:
                raise ValueError(f"note {i}: bad 'at' {at!r}")
            if not isinstance(key, str) or not key or key not in keys:
                raise ValueError(f"note {i}: unknown key {key!r}")
            if not _num(ms) or not (0 < ms <= MAX_NOTE_MS):
                raise ValueError(f"note {i}: bad 'ms' {ms!r} (need 0 < ms <= {MAX_NOTE_MS})")
            mods = self._clean_mods(note.get("mods", ()), f"note {i}")
            if at + ms > MAX_SCORE_MS:
                raise ValueError(f"note {i}: release at {at + ms} ms is after MAX_SCORE_MS ({MAX_SCORE_MS})")
            notes.append({"at": at, "key": key, "ms": ms, "mods": mods})
        return notes

    def play(self, score: List[dict]) -> Dict[str, Any]:
        notes = self._validate_score(score)
        events: List[Tuple[float, int, int, str, str, List[str]]] = []
        for i, n in enumerate(notes):
            events.append((float(n["at"]), 1, i, "down", n["key"], n["mods"]))
            events.append((float(n["at"]) + float(n["ms"]), 0, i, "up", n["key"], n["mods"]))
        events.sort(key=lambda e: (e[0], e[1], e[2]))
        held: Dict[str, Tuple[int, List[str]]] = {}   # key -> (index of the note holding it, mods)
        played = 0
        start = self.clock()
        try:
            for due_ms, _order, _idx, kind, key, mods in events:
                wait = due_ms / 1000.0 - (self.clock() - start)
                if wait > 0:
                    self._wait(wait)
                if kind == "down":
                    self._check()
                    if key in held:
                        _prev_idx, prev = held[key]
                        self._check()
                        self.backend.key_up(key, list(prev))
                        held.pop(key, None)
                        self._check()
                    self.backend.key_down(key, list(mods))
                    held[key] = (_idx, mods)
                    played += 1
                else:
                    # only the note that holds the key releases it (an earlier, cut-off note must not
                    # end a later note of the same key early)
                    if key in held and held[key][0] == _idx:
                        _prev_idx, prev = held[key]
                        self._check()
                        self.backend.key_up(key, list(prev))
                        held.pop(key, None)
        except Stopped:
            return {"ok": False, "stopped": True, "played": played}
        finally:
            for key, (_i, mods) in list(held.items()):
                held.pop(key, None)
                try:
                    self.backend.key_up(key, list(mods))
                except Exception:
                    pass
        return {"ok": True, "played": played, "seconds": round(self.clock() - start, 3)}
