"""7 Live M35 — use the screen: find things by description, click, type, press keys, scroll.

How it works: take a screenshot, ask a Gemini vision model to POINT at the thing the owner
described ("the blue Save button"), turn the normalised point into screen coordinates and
post a real mouse/keyboard event (macOS CoreGraphics through ctypes: no extra packages).
Measured 12-09 on a synthetic desktop (8 targets): gemini-3.5-flash 7/7 answered (2.8 s),
gemini-3.1-flash-lite 8/8 (5.9 s), robotics-er 5/7; the key's quota is flaky, so models are
tried in order and the next one is used when one errors.

Safety (the tools that click/type/press are HIGH risk, so every action asks the owner):
  * busy(): while another approval is waiting, nothing is clicked or typed (7 must never
    click its own "Yes" button to approve something else).
  * DANGEROUS_KEYS are refused (quit app, force quit, log out, empty trash ...).
  * typed text is at most max_text characters.

POINT_PROMPT.format(target=...) is the question sent with the screenshot.

parse_point(text) -> (ny, nx, label) | None
  Find the first {"point": [y, x], ...} in the model's answer (may be wrapped in ``` fences or
  have extra words). y and x are numbers 0..1000 (normalised; y first). label = the "label"
  string or "". Returns None for [] / no point / numbers outside 0..1000 / garbage.

to_screen(ny, nx, width, height) -> (x, y)
  x = round(nx / 1000 * width), y = round(ny / 1000 * height), each clamped to 0..size-1.

parse_keys(combo) -> (mods, key)
  "cmd+shift+t" -> (["cmd", "shift"], "t"). Case-insensitive, spaces ignored, "-" also works as
  a separator ("ctrl-c"). Modifier aliases: command/cmd/⌘ -> "cmd"; control/ctrl -> "ctrl";
  option/opt/alt -> "alt"; shift -> "shift". Mods are returned in the order given, no duplicates.
  Key aliases: return/enter -> "return"; esc/escape -> "escape"; backspace/delete -> "delete";
  "space", "tab", "up", "down", "left", "right", "home", "end", "pageup", "pagedown", f1..f12,
  or exactly one character (letter/digit/punctuation). Exactly one non-modifier key is
  required; anything else -> ValueError.

combo_name(mods, key) -> canonical "cmd+shift+t" (mods sorted as cmd, ctrl, alt, shift).
DANGEROUS_KEYS holds canonical names.

ScreenController(capture, ask, backend, busy=None, models=SCREEN_MODELS, max_text=500)
  capture() -> (png_bytes, width, height)     width/height in screen points
  ask(model, png_bytes, prompt) -> str         raises on API errors
  backend: click(x, y, button, count), type_text(text), key(mods, key), scroll(dy),
           permissions() -> {"accessibility": bool, "screen_capture": bool}
  busy() -> str | None     a reason to refuse right now (None = free)

  Every method returns a dict and never raises; failures are {"ok": False, "error": str}.

  find(target)
    "" -> error "say what to find". capture() errors -> error "could not take a screenshot: ...".
    For each model in order: text = ask(model, png, POINT_PROMPT.format(target=target));
      exception -> remember it, try the next model;
      parse_point(text) is None -> {"ok": False, "error": f"not found on screen: {target}",
                                    "model": model}   (a clear answer: do not try other models)
      else -> {"ok": True, "x", "y", "label", "model", "size": [width, height]}.
    All models raised -> {"ok": False, "error": f"screen reading failed: {last error}"}.

  click(target="", x=None, y=None, button="left", double=False)
    busy() reason -> {"ok": False, "error": reason}  (checked first, before any screenshot)
    button must be "left" or "right". x and y given (ints) -> click there directly (no
    screenshot; they must be >= 0). Else target is required -> find(target) -> click its point.
    count = 2 if double else 1. -> {"ok": True, "clicked": [x, y], "label", "button", "count"}

  type(text, target="")
    busy -> refuse. text empty -> error; longer than max_text -> error "too long".
    target given -> click(target) first; a failed click is returned as it is (nothing typed).
    -> {"ok": True, "typed": len(text)} (+ "clicked" when a target was clicked).

  key(keys)
    busy -> refuse. parse_keys ValueError -> {"ok": False, "error": str(exc)}.
    combo_name in DANGEROUS_KEYS -> {"ok": False, "error": f"too risky to press {name}"}.
    -> {"ok": True, "pressed": name}

  scroll(direction="down", amount=3)
    busy -> refuse. direction "up" or "down" else error. amount -> int clamped 1..10.
    backend.scroll(+amount for up, -amount for down) -> {"ok": True, "scrolled": direction, "amount"}

  check() -> {"ok": True, "accessibility", "screen_capture", "platform": sys.platform}
    plus "fix": a short English instruction when a permission is missing
    (System Settings > Privacy & Security > Accessibility / Screen Recording).

M37c additions (2026-12-16) — ScreenController(..., kill=None, clock=None, now=time.monotonic):
  kill: a live7.kill7.KillSwitch or None. click/type/key/scroll check it FIRST (before busy and before any
    screenshot): if kill is not None and not kill.may_act(now()) -> {"ok": False, "error": kill.reason()} and nothing
    else happens (no capture, no model call, no backend call). find() is read-only and ignores kill.
  clock: a live7.clock7.Clock7Log or None. When given, every public call of find/click/type/key/scroll writes EXACTLY
    ONE record (live7.clock7.ActionTimer(action, now=now)): action = the method name ("find", "click", "type",
    "key", "scroll"), even when click/type use find internally (no extra "find" record then).
    Phases: "capture" around self.capture(), "model" around each ask() call (attempts add up), "parse" around
    parse_point + to_screen, "dispatch" around the backend call (click/type_text/key/scroll).
    Notes: model=<the model whose answer was used> and tries=<number of ask() calls> whenever find ran;
    target=<target text> when a target was given; chars=len(text) for type (NEVER the typed text itself);
    pressed=<canonical combo> for key. The record's ok/error equal the returned dict's ok/error ("" when ok).
    Refusals (kill, busy, dangerous key, bad input) are recorded too, with ok False.
  clock None and kill None -> behaviour exactly as M35 (all M35 tests still pass).

M37c2 (2026-12-16): MacInput._post(event) first sets the event field kCGEventSourceUserData (field 42) to
  OWN_EVENT_MARK (CGEventSetIntegerValueField(event, 42, OWN_EVENT_MARK)), then posts and releases as before, so the
  listen-only tap in live7.tap7 can tell 7's own events from the owner's hands.

Backends exist for real use: MacInput (CoreGraphics via ctypes) and capture_mac(); the exam
uses fakes. They must import on any OS (load frameworks lazily, inside the methods).
"""
from __future__ import annotations

import contextlib
import re
import sys
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from live7.ax7 import match
from live7.clock7 import ActionTimer

# 2026-12-16 M37c: order by the real bench (scripts/bench_screen7.py): flash-lite 8/8 at p50 1.6 s,
# gemini-3.5-flash ~20 s per point and quickly out of quota (429), robotics-er 5/8.
SCREEN_MODELS = (
    "models/gemini-3.1-flash-lite",
    "models/gemini-3.5-flash",
    "models/gemini-robotics-er-2-preview",
)
POINT_PROMPT = ('Point to {target}. Answer only JSON: [{{"point": [y, x], "label": "<what it is>"}}] '
                'with y and x normalized to 0-1000. If it is not on the screen answer [].')
DANGEROUS_KEYS = frozenset({
    "cmd+q", "cmd+alt+escape", "cmd+shift+q", "cmd+alt+shift+q", "cmd+ctrl+q",
    "cmd+delete", "cmd+shift+delete", "cmd+alt+shift+delete", "cmd+ctrl+power",
})
MODIFIERS = ("cmd", "ctrl", "alt", "shift")


_POINT_RE = re.compile(r'"point"\s*:\s*\[\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*\]')
_LABEL_RE = re.compile(r'"label"\s*:\s*"([^"]*)"')

_MOD_ALIASES = {
    "cmd": "cmd", "command": "cmd", "\u2318": "cmd",
    "ctrl": "ctrl", "control": "ctrl",
    "alt": "alt", "opt": "alt", "option": "alt",
    "shift": "shift",
}
_KEY_ALIASES = {"return": "return", "enter": "return", "esc": "escape", "escape": "escape",
                "backspace": "delete", "delete": "delete"}


def parse_point(text: str) -> Optional[Tuple[float, float, str]]:
    m = _POINT_RE.search(text or "")
    if not m:
        return None
    try:
        ny, nx = float(m.group(1)), float(m.group(2))
    except ValueError:
        return None
    if not (0 <= ny <= 1000) or not (0 <= nx <= 1000):
        return None
    label = _LABEL_RE.search(text or "")
    return ny, nx, (label.group(1) if label else "")


def to_screen(ny: float, nx: float, width: int, height: int) -> Tuple[int, int]:
    x = int(round(float(nx) / 1000 * int(width)))
    y = int(round(float(ny) / 1000 * int(height)))
    x = max(0, min(int(width) - 1, x))
    y = max(0, min(int(height) - 1, y))
    return x, y


def _split_combo(combo: str) -> List[str]:
    parts = str(combo or "").strip().lower()
    if parts == "-":
        return ["-"]
    if parts.endswith("+-"):
        raw = parts[:-1].split("+") + ["-"]
    else:
        raw = re.split(r"[+-]", parts)
    return [p.strip().lower() for p in raw if p.strip()]


def parse_keys(combo: str) -> Tuple[List[str], str]:
    parts = _split_combo(combo)
    if not parts:
        raise ValueError("empty key combo")
    mods: List[str] = []
    keys: List[str] = []
    for part in parts:
        if part in _MOD_ALIASES:
            mod = _MOD_ALIASES[part]
            if mod not in mods:
                mods.append(mod)
            continue
        key = _KEY_ALIASES.get(part, part)
        keys.append(key)
    if len(keys) != 1:
        raise ValueError(f"need exactly one key in {combo!r}, got {len(keys)}")
    key = keys[0]
    if key not in _KEYCODES:
        raise ValueError(f"unknown key {key!r} in {combo!r}")
    return mods, key


def combo_name(mods: List[str], key: str) -> str:
    return "+".join([m for m in MODIFIERS if m in (mods or [])] + [key])


class _NoTimer:
    """Stands in for ActionTimer when no clock is attached: records nothing."""

    def phase(self, name: str) -> Any:
        return contextlib.nullcontext()

    def note(self, **fields: Any) -> None:
        return None


class ScreenController:
    """M38c additions (fine hands as screen actions; the module rules above still apply):

    drag(x0=None, y0=None, x1=None, y1=None, from_target="", to_target="", button="left", ms=400)
      Each end comes from its target when that is non-empty (found like click: AX first, then by looking; a
      target wins over x/y), else from its x/y, which must be ints >= 0 (bool is not) -> else
      {"ok": False, "error": "say where to drag from and to"} / the find error.
      ms: int clamped to 100..3000. button left/right else error.
      Runs Hands(self.backend, stop=<kill check>).drag(...). Result
      {"ok": True, "dragged": [[x0, y0], [x1, y1]], "button": button}.
    hold(keys, ms=500)
      keys parsed with parse_keys; combo_name in DANGEROUS_KEYS -> {"ok": False, "error": "too risky to hold <name>"}.
      ms int 1..hands7.MAX_NOTE_MS else error. Result {"ok": True, "held": <combo name>, "ms": ms}.
    play(notes=None, melody="", beat_ms=300)
      Exactly one of notes (a list of hands7 notes) / melody (hands7.parse_melody text) -> else
      {"ok": False, "error": "give notes or a melody"}. Any note whose mods contain "cmd", "ctrl" or "alt" ->
      {"ok": False, "error": "play uses plain keys (and shift) only"}. ValueError from parsing / validation ->
      {"ok": False, "error": str(exc)}. Result {"ok": True, "played": n, "seconds": s}. The timing record notes
      the number of notes, never the keys.
    For all three: kill check, then busy check, FIRST (same errors as click). A backend without the hands7
      methods (cursor, move, down, up, drag_to, key_down, key_up) -> {"ok": False, "error": "this screen
      backend cannot drag, hold or play"}. The kill switch is also the Hands stop: when it trips mid-action the
      result is {"ok": False, "stopped": True, "error": self.kill.reason()} and every button / key is released.
      Each is one _timed record ("drag" / "hold" / "play"); exceptions -> {"ok": False, "error": str(exc)}.
    """
    def __init__(self, capture: Callable[[], Tuple[bytes, int, int]],
                 ask: Callable[[str, bytes, str], str], backend: Any,
                 busy: Optional[Callable[[], Optional[str]]] = None,
                 models: Tuple[str, ...] = SCREEN_MODELS, max_text: int = 500,
                 kill: Any = None, clock: Any = None,
                 now: Callable[[], float] = time.monotonic, ax: Any = None) -> None:
        self.capture = capture
        self.ask = ask
        self.backend = backend
        self.busy = busy
        self.models = tuple(models)
        self.max_text = max_text
        self.kill = kill
        self.clock = clock
        self.now = now
        self.ax = ax

    # ---------------------------------------------------------------- internals
    def _busy_error(self) -> Optional[Dict[str, Any]]:
        reason = self.busy() if self.busy else None
        if reason:
            return {"ok": False, "error": reason}
        return None

    def _kill_error(self) -> Optional[Dict[str, Any]]:
        if self.kill is not None and not self.kill.may_act(self.now()):
            return {"ok": False, "error": self.kill.reason()}
        return None

    def _shot(self) -> Tuple[bytes, int, int]:
        png, width, height = self.capture()
        return png, int(width), int(height)

    def _timed(self, action: str, run: Callable[[Any], Dict[str, Any]]) -> Dict[str, Any]:
        """Run one public action; with a clock, write exactly one record for it."""
        if self.clock is None:
            return run(_NoTimer())
        timer = ActionTimer(action, now=self.now)
        result = run(timer)
        ok = result.get("ok") is True
        try:
            self.clock.write(timer.finish(ok, "" if ok else str(result.get("error", ""))))
        except Exception:
            pass  # timing must never break an action
        return result

    # ---------------------------------------------------------------- actions
    def find(self, target: str) -> Dict[str, Any]:
        return self._timed("find", lambda t: self._find(target, t))

    def _find(self, target: str, t: Any) -> Dict[str, Any]:
        if not str(target or "").strip():
            return {"ok": False, "error": "say what to find"}
        t.note(target=target)
        if self.ax is not None:
            try:
                with t.phase("ax"):
                    hit = match(target, self.ax.elements())
            except Exception:
                hit = None
            if hit:
                el, s = hit
                t.note(model="ax", tries=0)
                return {"ok": True, "x": int(el["x"]), "y": int(el["y"]), "label": el.get("name", ""),
                        "model": "ax", "score": round(s, 2)}
        try:
            with t.phase("capture"):
                png, width, height = self._shot()
        except Exception as exc:
            return {"ok": False, "error": f"could not take a screenshot: {exc}"}
        last: Optional[Exception] = None
        tries = 0
        for model in self.models:
            tries += 1
            t.note(model=model, tries=tries)
            try:
                with t.phase("model"):
                    text = self.ask(model, png, POINT_PROMPT.format(target=target))
            except Exception as exc:
                last = exc
                continue
            with t.phase("parse"):
                point = parse_point(text)
                if point is not None:
                    ny, nx, label = point
                    x, y = to_screen(ny, nx, width, height)
            if point is None:
                return {"ok": False, "error": f"not found on screen: {target}", "model": model}
            return {"ok": True, "x": x, "y": y, "label": label, "model": model,
                    "size": [width, height]}
        return {"ok": False, "error": f"screen reading failed: {last}"}

    def click(self, target: str = "", x: Optional[int] = None, y: Optional[int] = None,
              button: str = "left", double: bool = False) -> Dict[str, Any]:
        return self._timed("click", lambda t: self._click(target, x, y, button, double, t))

    def _click(self, target: str, x: Optional[int], y: Optional[int], button: str, double: bool,
               t: Any) -> Dict[str, Any]:
        try:
            stop = self._kill_error() or self._busy_error()
            if stop:
                return stop
            if button not in ("left", "right"):
                return {"ok": False, "error": f"button must be left or right, not {button!r}"}
            count = 2 if double else 1
            label = ""
            if x is not None or y is not None:
                for value in (x, y):
                    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
                        return {"ok": False, "error": "x and y must be positive integers"}
                px, py = int(x), int(y)  # type: ignore[arg-type]
            else:
                if not str(target or "").strip():
                    return {"ok": False, "error": "say what to click, or give x and y"}
                found = self._find(target, t)
                if not found.get("ok"):
                    return found
                px, py = int(found["x"]), int(found["y"])
                label = found.get("label", "")
            with t.phase("dispatch"):
                self.backend.click(px, py, button, count)
            return {"ok": True, "clicked": [px, py], "label": label, "button": button,
                    "count": count}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def type(self, text: str, target: str = "") -> Dict[str, Any]:
        return self._timed("type", lambda t: self._type(text, target, t))

    def _type(self, text: str, target: str, t: Any) -> Dict[str, Any]:
        try:
            stop = self._kill_error() or self._busy_error()
            if stop:
                return stop
            if not text:
                return {"ok": False, "error": "nothing to type"}
            t.note(chars=len(text))  # never the text itself
            if len(text) > self.max_text:
                return {"ok": False, "error": f"too long: {len(text)} characters "
                                              f"(max {self.max_text})"}
            clicked: Optional[List[int]] = None
            label = ""
            if str(target or "").strip():
                hit = self._click(target, None, None, "left", False, t)
                if not hit.get("ok"):
                    return hit
                clicked = list(hit["clicked"])
                label = hit.get("label", "")
            with t.phase("dispatch"):
                self.backend.type_text(text)
            out: Dict[str, Any] = {"ok": True, "typed": len(text)}
            if clicked is not None:
                out["clicked"] = clicked
                if label:
                    out["label"] = label
            return out
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def key(self, keys: str) -> Dict[str, Any]:
        return self._timed("key", lambda t: self._key(keys, t))

    def _key(self, keys: str, t: Any) -> Dict[str, Any]:
        try:
            stop = self._kill_error() or self._busy_error()
            if stop:
                return stop
            try:
                mods, key = parse_keys(keys)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            name = combo_name(mods, key)
            if name in DANGEROUS_KEYS:
                return {"ok": False, "error": f"too risky to press {name}"}
            with t.phase("dispatch"):
                self.backend.key(mods, key)
            t.note(pressed=name)
            return {"ok": True, "pressed": name}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def scroll(self, direction: str = "down", amount: int = 3) -> Dict[str, Any]:
        return self._timed("scroll", lambda t: self._scroll(direction, amount, t))

    def _scroll(self, direction: str, amount: int, t: Any) -> Dict[str, Any]:
        try:
            stop = self._kill_error() or self._busy_error()
            if stop:
                return stop
            if direction not in ("up", "down"):
                return {"ok": False, "error": f"direction must be up or down, not {direction!r}"}
            count = max(1, min(10, int(amount)))
            with t.phase("dispatch"):
                self.backend.scroll(count if direction == "up" else -count)
            return {"ok": True, "scrolled": direction, "amount": count}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    # ---------------------------------------------------------------- M38c: fine hands
    _HANDS_METHODS = ("cursor", "move", "down", "up", "drag_to", "key_down", "key_up")

    def _has_hands(self) -> bool:
        return all(callable(getattr(self.backend, name, None)) for name in self._HANDS_METHODS)

    def _hands(self, hands7: Any, **kw: Any) -> Any:
        stop = lambda: self.kill is not None and not self.kill.may_act(self.now())  # noqa: E731
        return hands7.Hands(self.backend, stop=stop, **kw)

    def _stopped(self, res: Dict[str, Any]) -> Dict[str, Any]:
        reason = self.kill.reason() if self.kill is not None else "stopped"
        out: Dict[str, Any] = {"ok": False, "stopped": True, "error": reason}
        if "played" in res:
            out["played"] = res["played"]
        return out

    def drag(self, x0: Optional[int] = None, y0: Optional[int] = None, x1: Optional[int] = None,
             y1: Optional[int] = None, from_target: str = "", to_target: str = "", button: str = "left",
             ms: int = 400) -> Dict[str, Any]:
        return self._timed("drag", lambda t: self._drag(x0, y0, x1, y1, from_target, to_target,
                                                        button, ms, t))

    def _drag(self, x0: Optional[int], y0: Optional[int], x1: Optional[int], y1: Optional[int],
              from_target: str, to_target: str, button: str, ms: int, t: Any) -> Dict[str, Any]:
        try:
            stop = self._kill_error() or self._busy_error()
            if stop:
                return stop
            if not self._has_hands():
                return {"ok": False, "error": "this screen backend cannot drag, hold or play"}
            if button not in ("left", "right"):
                return {"ok": False, "error": f"button must be left or right, not {button!r}"}
            try:
                ms_v = max(100, min(3000, int(ms)))
            except (TypeError, ValueError):
                ms_v = 400
            where = "say where to drag from and to"
            src = self._end(from_target, x0, y0, where, t)
            if isinstance(src, dict):
                return src
            dst = self._end(to_target, x1, y1, where, t)
            if isinstance(dst, dict):
                return dst
            sx, sy = src
            ex, ey = dst
            from live7 import hands7
            hands = self._hands(hands7)
            with t.phase("dispatch"):
                res = hands.drag(sx, sy, ex, ey, button=button, ms=ms_v)
            if not res.get("ok"):
                if res.get("stopped"):
                    return self._stopped(res)
                return {"ok": False, "error": str(res.get("error", "drag failed"))}
            return {"ok": True, "dragged": [[sx, sy], [ex, ey]], "button": button}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    @staticmethod
    def _coord(value: Any) -> Optional[int]:
        if isinstance(value, bool) or not isinstance(value, int) or value < 0:
            return None
        return value

    def _ax_name(self, target: str, t: Any) -> Optional[Dict[str, Any]]:
        """AX element for a target: ax7.match() first, else a unique same-name element
        (match() reads words like "one" / "first" as an ordinal, so "Clip One" needs the exact name)."""
        if self.ax is None:
            return None
        try:
            with t.phase("ax"):
                els = self.ax.elements()
        except Exception:
            return None
        try:
            hit = match(target, els)
        except Exception:
            hit = None
        if hit:
            return hit[0]
        want = " ".join(str(target or "").lower().split())
        if not want:
            return None
        same = [el for el in (els or []) if isinstance(el, dict)
                and " ".join(str(el.get("name") or "").lower().split()) == want
                and el.get("x") is not None and el.get("y") is not None]
        return same[0] if len(same) == 1 else None

    def _end(self, target: str, px: Optional[int], py: Optional[int], where: str,
             t: Any) -> Any:
        """One end of a drag: (x, y) or an error dict. A description wins over x/y."""
        if str(target or "").strip():
            hit = self._ax_name(target, t)
            if hit is not None:
                t.note(model="ax", tries=0)
                return int(hit["x"]), int(hit["y"])
            found = self._find(target, t)   # by looking
            if not found.get("ok"):
                return found
            return int(found["x"]), int(found["y"])
        cx, cy = self._coord(px), self._coord(py)
        if cx is None or cy is None:
            return {"ok": False, "error": where}
        return cx, cy

    def hold(self, keys: str, ms: int = 500) -> Dict[str, Any]:
        return self._timed("hold", lambda t: self._hold(keys, ms, t))

    def _hold(self, keys: str, ms: int, t: Any) -> Dict[str, Any]:
        try:
            stop = self._kill_error() or self._busy_error()
            if stop:
                return stop
            if not self._has_hands():
                return {"ok": False, "error": "this screen backend cannot drag, hold or play"}
            try:
                mods, key = parse_keys(keys)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            name = combo_name(mods, key)
            if name in DANGEROUS_KEYS:
                return {"ok": False, "error": f"too risky to hold {name}"}
            from live7 import hands7
            if isinstance(ms, bool) or not isinstance(ms, int) or not (1 <= ms <= hands7.MAX_NOTE_MS):
                return {"ok": False, "error": f"ms must be a whole number 1..{hands7.MAX_NOTE_MS}"}
            hands = self._hands(hands7)
            with t.phase("dispatch"):
                res = hands.hold(key, mods, ms=ms)
            if not res.get("ok"):
                if res.get("stopped"):
                    return self._stopped(res)
                return {"ok": False, "error": str(res.get("error", "hold failed"))}
            return {"ok": True, "held": name, "ms": ms}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def play(self, notes: Optional[List[dict]] = None, melody: str = "", beat_ms: int = 300) -> Dict[str, Any]:
        return self._timed("play", lambda t: self._play(notes, melody, beat_ms, t))

    def _play(self, notes: Optional[List[dict]], melody: str, beat_ms: int, t: Any) -> Dict[str, Any]:
        try:
            stop = self._kill_error() or self._busy_error()
            if stop:
                return stop
            if not self._has_hands():
                return {"ok": False, "error": "this screen backend cannot drag, hold or play"}
            has_notes = notes is not None and notes != [] and notes != ""
            has_melody = bool(str(melody or "").strip())
            if has_notes == has_melody:
                return {"ok": False, "error": "give notes or a melody"}
            from live7 import hands7
            try:
                if has_melody:
                    score = hands7.parse_melody(melody, beat_ms)
                else:
                    score = notes
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            for note in (score if isinstance(score, list) else []):
                if isinstance(note, dict):
                    mods = note.get("mods") or ()
                    for m in (mods if isinstance(mods, (list, tuple)) else [mods]):
                        if m in ("cmd", "ctrl", "alt"):
                            return {"ok": False, "error": "play uses plain keys (and shift) only"}
            if not isinstance(score, list):
                return {"ok": False, "error": "score must be a list of notes"}
            t.note(notes=len(score))
            hands = self._hands(hands7)
            try:
                with t.phase("dispatch"):
                    res = hands.play(score)
            except ValueError as exc:
                return {"ok": False, "error": str(exc)}
            if not res.get("ok"):
                if res.get("stopped"):
                    return self._stopped(res)
                return {"ok": False, "error": str(res.get("error", "play failed"))}
            return {"ok": True, "played": res.get("played", 0), "seconds": res.get("seconds", 0.0)}
        except Exception as exc:
            return {"ok": False, "error": str(exc)}

    def check(self) -> Dict[str, Any]:
        try:
            perms = self.backend.permissions() or {}
            accessibility = bool(perms.get("accessibility"))
            screen_capture = bool(perms.get("screen_capture"))
            out: Dict[str, Any] = {"ok": True, "accessibility": accessibility,
                                   "screen_capture": screen_capture,
                                   "platform": sys.platform}
            missing = []
            if not accessibility:
                missing.append("Accessibility")
            if not screen_capture:
                missing.append("Screen Recording")
            if missing:
                where = " and ".join(missing)
                out["fix"] = ("Open System Settings > Privacy & Security > "
                              f"{where} and allow 7 Live.")
            return out
        except Exception as exc:
            return {"ok": False, "error": str(exc)}


# ---------------------------------------------------------------- real backends (macOS)
# Written by Claude (not part of the Hermes exam). Frameworks load lazily so this module
# imports on every OS.

_KEYCODES = {
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
    "6": 22, "5": 23, "=": 24, "9": 25, "7": 26, "-": 27, "8": 28, "0": 29, "]": 30, "o": 31,
    "u": 32, "[": 33, "i": 34, "p": 35, "l": 37, "j": 38, "'": 39, "k": 40, ";": 41, "\\": 42,
    ",": 43, "/": 44, "n": 45, "m": 46, ".": 47, "`": 50,
    "return": 36, "tab": 48, "space": 49, "delete": 51, "escape": 53, "home": 115,
    "pageup": 116, "end": 119, "pagedown": 121, "left": 123, "right": 124, "down": 125, "up": 126,
    "f1": 122, "f2": 120, "f3": 99, "f4": 118, "f5": 96, "f6": 97, "f7": 98, "f8": 100,
    "f9": 101, "f10": 109, "f11": 103, "f12": 111,
}
_FLAGS = {"shift": 1 << 17, "ctrl": 1 << 18, "alt": 1 << 19, "cmd": 1 << 20}
# M37c2: every event 7 posts carries this in kCGEventSourceUserData (field 42); live7.tap7 ignores them.
OWN_EVENT_MARK = 0x7E7E0007


class MacInput:
    """Real mouse/keyboard events on macOS through CoreGraphics (ctypes)."""

    def __init__(self) -> None:
        self._cg = None
        self._click_n = 0
        self._last_btn = None
        self._last_pos = None
        self._last_up_t = -1e9

    def _lib(self):
        if self._cg is None:
            import ctypes
            import ctypes.util
            cg = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreGraphics"))

            class _Point(ctypes.Structure):
                _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]
            cg.CGEventCreate.restype = ctypes.c_void_p
            cg.CGEventCreate.argtypes = [ctypes.c_void_p]
            cg.CGEventGetLocation.restype = _Point
            cg.CGEventGetLocation.argtypes = [ctypes.c_void_p]
            cg.CGEventCreateMouseEvent.restype = ctypes.c_void_p
            cg.CGEventCreateMouseEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, _Point, ctypes.c_uint32]
            cg.CGEventCreateKeyboardEvent.restype = ctypes.c_void_p
            cg.CGEventCreateKeyboardEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint16, ctypes.c_bool]
            cg.CGEventCreateScrollWheelEvent.restype = ctypes.c_void_p
            cg.CGEventCreateScrollWheelEvent.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_uint32, ctypes.c_int32]
            cg.CGEventPost.argtypes = [ctypes.c_uint32, ctypes.c_void_p]
            cg.CGEventSetFlags.argtypes = [ctypes.c_void_p, ctypes.c_uint64]
            cg.CGEventSetIntegerValueField.argtypes = [ctypes.c_void_p, ctypes.c_uint32, ctypes.c_int64]
            cg.CGEventKeyboardSetUnicodeString.argtypes = [ctypes.c_void_p, ctypes.c_ulong, ctypes.c_void_p]
            cg.CFRelease = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreFoundation")).CFRelease
            cg.CFRelease.argtypes = [ctypes.c_void_p]
            cg.CGPreflightScreenCaptureAccess.restype = ctypes.c_bool
            self._point = _Point
            self._ctypes = ctypes
            self._cg = cg
        return self._cg

    def _post(self, event) -> None:
        cg = self._lib()
        cg.CGEventSetIntegerValueField(event, 42, OWN_EVENT_MARK)  # kCGEventSourceUserData
        cg.CGEventPost(0, event)  # kCGHIDEventTap
        cg.CFRelease(event)

    # --- M38a/b: hands7 backend (cursor, move, down/up, drag_to, key_down/key_up, gliding click) ---

    @staticmethod
    def _mouse_button(button: str):
        """(down_event_type, up_event_type, button_number) for "left" / "right"."""
        if button == "left":
            return 1, 2, 0
        if button == "right":
            return 3, 4, 1
        raise ValueError(f"no mouse button {button!r}")

    def cursor(self) -> Tuple[int, int]:
        cg = self._lib()
        ev = cg.CGEventCreate(None)
        if not ev:
            return (0, 0)
        try:
            p = cg.CGEventGetLocation(ev)
        finally:
            cg.CFRelease(ev)
        return (int(p.x), int(p.y))

    def move(self, x: int, y: int) -> None:
        cg = self._lib()
        pt = self._point(float(x), float(y))
        self._post(cg.CGEventCreateMouseEvent(None, 5, pt, 0))  # kCGEventMouseMoved

    def down(self, x: int, y: int, button: str = "left") -> None:
        down_t, _up_t, btn = self._mouse_button(button)
        cg = self._lib()
        pt = self._point(float(x), float(y))
        now = time.monotonic()
        same = (self._last_btn == button and self._last_pos is not None
                and abs(self._last_pos[0] - x) <= 4 and abs(self._last_pos[1] - y) <= 4
                and now - self._last_up_t <= 0.6)
        self._click_n = (self._click_n + 1) if same else 1
        ev = cg.CGEventCreateMouseEvent(None, down_t, pt, btn)
        cg.CGEventSetIntegerValueField(ev, 1, self._click_n)  # kCGMouseEventClickState
        self._post(ev)

    def up(self, x: int, y: int, button: str = "left") -> None:
        _down_t, up_t, btn = self._mouse_button(button)
        cg = self._lib()
        pt = self._point(float(x), float(y))
        ev = cg.CGEventCreateMouseEvent(None, up_t, pt, btn)
        cg.CGEventSetIntegerValueField(ev, 1, max(1, self._click_n))  # kCGMouseEventClickState
        self._post(ev)
        self._last_btn = button
        self._last_pos = (x, y)
        self._last_up_t = time.monotonic()

    def drag_to(self, x: int, y: int, button: str = "left") -> None:
        cg = self._lib()
        pt = self._point(float(x), float(y))
        if button == "left":
            kind, btn = 6, 0  # kCGEventLeftMouseDragged
        elif button == "right":
            kind, btn = 7, 1  # kCGEventRightMouseDragged
        else:
            raise ValueError(f"no mouse button {button!r}")
        ev = cg.CGEventCreateMouseEvent(None, kind, pt, btn)
        cg.CGEventSetIntegerValueField(ev, 1, max(1, self._click_n))  # kCGMouseEventClickState
        self._post(ev)

    def _key_event(self, key: str, mods, is_down: bool) -> None:
        cg = self._lib()
        code = _KEYCODES.get(key)
        if code is None:
            raise ValueError(f"no key code for {key!r}")
        flags = 0
        for m in mods or ():
            if m not in _FLAGS:
                raise ValueError(f"no modifier {m!r}")
            flags |= _FLAGS[m]
        ev = cg.CGEventCreateKeyboardEvent(None, code, bool(is_down))
        if flags:
            cg.CGEventSetFlags(ev, flags)
        self._post(ev)

    def key_down(self, key: str, mods=()) -> None:
        self._key_event(key, mods, True)

    def key_up(self, key: str, mods=()) -> None:
        self._key_event(key, mods, False)

    def click(self, x: int, y: int, button: str = "left", count: int = 1) -> None:
        from live7.hands7 import Hands
        Hands(self).click(x, y, button=button, count=count)

    def type_text(self, text: str) -> None:
        import time
        cg = self._lib()
        ct = self._ctypes
        for ch in str(text):
            units = ch.encode("utf-16-le")
            buf = ct.create_string_buffer(units)
            for is_down in (True, False):
                ev = cg.CGEventCreateKeyboardEvent(None, 0, is_down)
                cg.CGEventKeyboardSetUnicodeString(ev, len(units) // 2, buf)
                self._post(ev)
            time.sleep(0.008)

    def key(self, mods: List[str], key: str) -> None:
        cg = self._lib()
        code = _KEYCODES.get(key)
        if code is None:
            raise ValueError(f"no key code for {key!r}")
        flags = 0
        for m in mods:
            flags |= _FLAGS[m]
        for is_down in (True, False):
            ev = cg.CGEventCreateKeyboardEvent(None, code, is_down)
            if flags:
                cg.CGEventSetFlags(ev, flags)
            self._post(ev)

    def scroll(self, dy: int) -> None:
        cg = self._lib()
        self._post(cg.CGEventCreateScrollWheelEvent(None, 0, 1, int(dy) * 3))  # line units

    def permissions(self) -> Dict[str, bool]:
        import ctypes
        import ctypes.util
        ax = ctypes.cdll.LoadLibrary(ctypes.util.find_library("ApplicationServices"))
        ax.AXIsProcessTrusted.restype = ctypes.c_bool
        return {"accessibility": bool(ax.AXIsProcessTrusted()),
                "screen_capture": bool(self._lib().CGPreflightScreenCaptureAccess())}


def capture_mac(max_side: int = 1600) -> Tuple[bytes, int, int]:
    """Screenshot of the main display (no sound), scaled to max_side pixels on the long side.
    Returns (png, width_points, height_points). Coordinates are in points, as clicks need."""
    import ctypes
    import ctypes.util
    import os
    import subprocess
    import tempfile
    cg = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreGraphics"))
    cg.CGMainDisplayID.restype = ctypes.c_uint32
    cg.CGDisplayPixelsWide.argtypes = [ctypes.c_uint32]
    cg.CGDisplayPixelsHigh.argtypes = [ctypes.c_uint32]
    display = cg.CGMainDisplayID()
    width, height = int(cg.CGDisplayPixelsWide(display)), int(cg.CGDisplayPixelsHigh(display))
    fd, path = tempfile.mkstemp(suffix=".png", prefix="seven-screen-")
    os.close(fd)
    try:
        subprocess.run(["screencapture", "-x", "-m", "-t", "png", path], check=True, timeout=15)
        subprocess.run(["sips", "-Z", str(int(max_side)), path], check=False, timeout=15,
                       stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        with open(path, "rb") as f:
            png = f.read()
    finally:
        try:
            os.unlink(path)
        except OSError:
            pass
    return png, width, height


__all__ = ["ScreenController", "MacInput", "capture_mac", "parse_point", "to_screen",
           "parse_keys", "combo_name", "SCREEN_MODELS", "POINT_PROMPT", "DANGEROUS_KEYS"]
_ = sys  # sys.platform is used by ScreenController.check()
