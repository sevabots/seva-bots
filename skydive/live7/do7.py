"""7 Live M37f2 — screen_do: one request -> one model call that streams a plan of line commands -> each safe
line runs the moment its newline arrives; the first risky line pauses the plan for ONE spoken yes.

Why: screen_click/type/key cost one screenshot + one model call + one owner yes PER STEP (2-6 s each, plus the
yes). screen_do does a whole "open a new tab, search for X, open the first result" in one model call.

Flow of ScreenDoer.run(request):
  1. busy (another run or a pending plan being approved)      -> {"ok": False, "error": "busy: ..."}
     kill.may_act(now()) False                                -> {"ok": False, "error": kill.reason()}
  2. shot() -> (image bytes, width, height) in screen points; els = elements() (accessibility table, may be []);
     focus = focus() (dict or None). Any of these raising -> {"ok": False, "error": "..."} (never raises).
  3. prompt = PLAN_PROMPT.format(request=request, table=ax7.format_table(els) or "(none)")
     chunks = stream(prompt, image)  (an iterable of text pieces).
  4. LineParser(width=1000, height=1000, elements=els): pixel coordinates in lines are on a 0..1000 grid across (x)
     and down (y) the screenshot; a click maps with screen7.to_screen(y, x, width, height).
  5. For each Command as it arrives (before reading further chunks):
       - more than MAX_LINES commands, or more than max_s seconds since the start -> stop, error "plan too long".
       - kill.may_act(now()) False -> stop: {"ok": False, "stopped": kill.reason(), ...ran so far}.
       - say -> appended to said; done -> remember its text, stop reading.
       - verdict = gate7.check(cmd, focus=focus, target=<element for el_click/el_type, else the AX element whose
         box contains the click point if any, else None>);
         confirmations=False makes confirm count as allow.
         deny    -> stop: {"ok": False, "error": "refused: " + reason, ...}.
         confirm -> stop running; keep reading the rest of the stream into the pending plan (this command and
                    every later command); store it under a new plan_id; return needs_approval (below).
         allow   -> execute(cmd) now; append cmd.line to ran; sleep settle_s after click/el_click/press/open;
                    a "wait" sleeps its ms (through the injected sleep).
       Rejected lines go to "skipped" as "<line> (<reason>)" and never run.
  6. Result: {"ok": True, "ran": [...lines], "said": [...], "done": "<text or ''>", "skipped": [...],
              "ms": {"first_action": ms from start to the first executed command or None, "total": ms}}
     needs_approval result: {"ok": True, "needs_approval": True, "plan_id": "...", "pending": [lines],
              "reasons": [...], "ran": [...], "said": [...], "skipped": [...], "ms": {...}}

execute(cmd):
  click     input.click(sx, sy, button, count) with (sx, sy) = to_screen(y, x, width, height)
  el_click  input.click(el["x"], el["y"], "left", 1)     (AX centres are already screen points)
  type      input.type_text(text)
  el_type   input.click(el["x"], el["y"], "left", 1) then input.type_text(text)
  press     mods, key = screen7.parse_keys(keys); input.key(mods, key)
  scroll    input.scroll(-amount if direction == "down" else amount)
  open      opener(name)
  wait      sleep(ms / 1000)
  An exception from the input layer stops the run: {"ok": False, "error": "<what failed>: <exc>", ...}.

approve(plan_id) — the owner said yes:
  unknown or expired plan_id (older than PENDING_TTL_S) -> {"ok": False, "error": "no such plan (it may have expired)"}
  kill check as in run. Re-read els2 = elements(): every el_click/el_type in the pending plan must still find an
  element with the same role and name -> otherwise {"ok": False, "error": "the screen changed: ..."} and the plan
  is dropped. Then run every pending command through gate7 again: deny still refuses; confirm now runs.
  Each plan runs at most once (removed when approve starts). Result like run's, without needs_approval.
cancel(plan_id) -> {"ok": True} and the plan is dropped (unknown id -> ok False).

register_do_tools(registry, doer):
  screen_do          {"request": "<what the owner wants, their words>"}   MEDIUM, Capability.NONE
                     (safe steps run at once; risky steps wait for screen_do_approve)
  screen_do_approve  {"plan_id": "..."}                                   HIGH, Capability.EXTERNAL_EFFECT
  screen_do_cancel   {"plan_id": "..."}                                   LOW, Capability.NONE
  Empty/missing request or plan_id -> {"ok": False, "error": ...}. Blocking work runs in asyncio.to_thread.

make_gemini_streamer(client, model=SCREEN_MODELS[0]) -> stream(prompt, image) yielding chunk.text pieces from
  client.models.generate_content_stream(model=..., contents=[Part.from_bytes(image, image_mime(image)), prompt],
  config=GenerateContentConfig(temperature=0)). Empty pieces skipped.

Also (M37f2) live7/ax7.py MacAX.focused() -> {"app": <front app name>, "role": <AXRole>, "name": <title/description/
  value placeholder>} for the front app's AXFocusedUIElement, or None when untrusted / nothing focused / any error.

M37g — three tiers, cheapest first (12-16 measured first line: no image 1.2 s, JPEG 768 2.1 s, JPEG 1280 4.7 s):
  Tier "instant" (instant=True): instant7.parse_instant(request) -> if it returns open / scroll / key, run it with NO
    model call and NO screenshot: open -> Command("open", {"name"}), scroll dy -> Command("scroll", {"direction":
    "down" if dy < 0 else "up", "amount": clamp(abs(dy) // 3, 1, 20)}), key -> parse_line("press " + combo).
    The command still goes through gate7 (a send combo still needs a yes) and the kill switch. type / click / again /
    None from parse_instant -> next tier. Result has "tier": "instant".
  Tier "text" (text_first=True and elements() is not empty): NO screenshot. prompt = TEXT_PROMPT.format(request,
    table, app=(focus or {}).get("app", "unknown"), focused=<'<role> "<name>"' of focus or "unknown">);
    stream(prompt, None). Pixel coordinates are impossible here: the first time the plan asks to `look`
    (lines7 verb) or writes a pixel `click`, stop reading this stream and go to tier "image" with
    "Already done: <ran lines joined by '; '>" appended to the image prompt when something already ran
    (lines already run are never repeated). Result "tier": "text" when it finished here.
  Tier "image": what run() did before M37g (shot + PLAN_PROMPT + image). Result "tier": "image".
  No elements (empty AX table) -> skip tier "text". A pending plan (needs_approval) records its tier in the result.
  make_gemini_streamer: image None -> contents=[prompt] only (text-only request).
  lines7 gains the verb `look` (optional quoted reason, ignored): Command("look", {}); gate7 allows it; it is not
  MUTATING. In tier "image" a `look` line is ignored (skipped as "look (already looking)").

M37k — every screen_do run is measured into clock7 (so speed levers are judged by numbers, week over week):
  ScreenDoer(..., clock=None): clock is a clock7.Clock7Log-like object with write(record) (None = no records).
  run() and approve() each write ONE record when they return (also on errors and needs_approval), built with
  clock7.ActionTimer(action) where action is "do" for run() and "do_approve" for approve():
    phases (ms): "instant" (parse_instant + building the command), "capture" (shot()), "ax" (elements() + focus()),
      "model" (time from calling stream() until the stream is exhausted or abandoned; includes executing lines that
      arrive while it streams), "dispatch" (time spent inside execute() for every command, summed).
      Enter a phase only when that step really happens (an instant run has no "model" phase).
    notes: tier, lines (len(ran)), skipped (len(skipped)), needs_approval (bool), first_action_ms (or None),
      request_chars (len(request)) - NEVER the request text or typed text.
    finish(ok=result["ok"], error=result.get("error", "")).
  clock.write() errors are swallowed (measuring never breaks a run).
  live7/__main__.py passes the same Clock7Log the ScreenController uses (create it once as screen_clock and pass
  it to both).
  clock7.PHASES becomes ("instant", "ax", "capture", "model", "parse", "dispatch") and format_table shows
  instant_p50 first among the phase columns.
"""
from __future__ import annotations

import contextlib
import threading
import time
import uuid
from typing import Any, Callable, Dict, Iterable, List, Optional

from live7 import ax7, clock7, gate7, instant7, screen7
from live7.lines7 import Command, LineParser, Rejected, parse_line

MAX_LINES = 40
PENDING_TTL_S = 120.0
PLAN_PROMPT = (
    "You control a Mac for the owner. Request: {request}\n"
    "Accessibility elements of the front app (prefer these, by number):\n{table}\n"
    "Answer ONLY with commands, one per line, no other text:\n"
    "click #N | type #N \"text\" | click X Y [right] [x2] | type \"text\" | press KEY[+KEY] | "
    "scroll up|down [N] (N = 1..20 notches, 3 = a little) | wait MS | open \"App\" | say \"short reply\" | done \"what you did\"\n"
    "X Y are on a 0-1000 grid across and down the screenshot. Use as few lines as possible and end with done."
)
TEXT_PROMPT = (
    "You control a Mac for the owner. Request: {request}\n"
    "Front app: {app}. Focused: {focused}.\n"
    "Accessibility elements of the front app:\n{table}\n"
    "Answer ONLY with commands, one per line, no other text:\n"
    "click #N | type #N \"text\" | type \"text\" | press KEY[+KEY] | scroll up|down [N] (N = 1..20 notches, "
    "3 = a little) | wait MS | open \"App\" | say \"short reply\" | done \"what you did\"\n"
    "You cannot see the screen. If this list is not enough to do the request, answer only: look"
)


APP_DIRS = ("/Applications", "/System/Applications", "/System/Applications/Utilities", "/Applications/Utilities",
            "~/Applications")
_APPS_CACHE: Dict[str, Any] = {"at": 0.0, "names": frozenset()}


def installed_app(name: str, dirs: Iterable[str] = APP_DIRS, ttl_s: float = 300.0) -> bool:
    """True when an app called `name` (case-insensitive, ".app" optional) is in one of the app folders.
    The folder listing is cached for ttl_s seconds (a listing costs a few ms)."""
    import os
    want = str(name or "").strip().lower()
    if want.endswith(".app"):
        want = want[:-4]
    if not want:
        return False
    now = time.monotonic()
    if dirs is not APP_DIRS or now - _APPS_CACHE["at"] > ttl_s:
        names = set()
        for d in dirs:
            try:
                for entry in os.listdir(os.path.expanduser(d)):
                    if entry.lower().endswith(".app"):
                        names.add(entry[:-4].lower())
            except OSError:
                continue
        if dirs is not APP_DIRS:
            return want in names
        _APPS_CACHE.update(at=now, names=frozenset(names))
    return want in _APPS_CACHE["names"]


class ScreenDoer:
    def __init__(self, shot: Callable[[], Any], elements: Callable[[], List[Dict[str, Any]]],
                 focus: Callable[[], Optional[Dict[str, Any]]], stream: Callable[[str, bytes], Iterable[str]],
                 input: Any, opener: Callable[[str], None], kill: Any = None, confirmations: bool = True,
                 settle_s: float = 0.12, max_s: float = 60.0, now: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep, instant: bool = True, text_first: bool = True,
                 app_exists: Optional[Callable[[str], bool]] = None, clock: Any = None) -> None:
        # 12-16 real-Mac finding: "open a new tab in the front app" was taken as an app name by the instant tier.
        # The instant tier opens only apps that are really installed; anything else goes to the model.
        self.app_exists = app_exists or installed_app
        self.shot = shot
        self.elements = elements
        self.focus = focus
        self.stream = stream
        self.input = input
        self.opener = opener
        self.kill = kill
        self.confirmations = confirmations
        self.settle_s = settle_s
        self.max_s = max_s
        self.now = now
        self.sleep = sleep
        self.instant = bool(instant)
        self.text_first = bool(text_first)
        self.clock = clock
        self._busy = threading.Lock()
        self._pending: Dict[str, Dict[str, Any]] = {}

    # ---------------------------------------------------------------- measuring (M37k)
    @staticmethod
    def _phase(timer: Optional[clock7.ActionTimer], name: str):
        return timer.phase(name) if timer is not None else contextlib.nullcontext()

    def _write_clock(self, timer: Optional[clock7.ActionTimer], result: Dict[str, Any],
                     request_chars: int) -> None:
        if self.clock is None or timer is None:
            return
        try:
            raw_ms = result.get("ms")
            ms = raw_ms if isinstance(raw_ms, dict) else {}
            timer.note(tier=result.get("tier"), lines=len(result.get("ran") or []),
                       skipped=len(result.get("skipped") or []),
                       needs_approval=bool(result.get("needs_approval")),
                       first_action_ms=ms.get("first_action"), request_chars=int(request_chars or 0))
            record = timer.finish(bool(result.get("ok")), str(result.get("error", "") or ""))
            self.clock.write(record)
        except Exception:
            pass

    # ---------------------------------------------------------------- internals
    def _kill_reason(self) -> Optional[str]:
        if self.kill is None:
            return None
        try:
            if self.kill.may_act(self.now()):
                return None
            return str(self.kill.reason() or "stopped")
        except Exception:
            return "stopped"

    def _target_for(self, cmd: Command, els: List[Dict[str, Any]], width: int,
                    height: int) -> Optional[Dict[str, Any]]:
        args = cmd.args if isinstance(cmd.args, dict) else {}
        if cmd.verb in ("el_click", "el_type"):
            el = args.get("element")
            return el if isinstance(el, dict) else None
        if cmd.verb == "click":
            try:
                sx, sy = screen7.to_screen(args.get("y", 0), args.get("x", 0), width, height)
            except Exception:
                return None
            for el in els or []:
                if not isinstance(el, dict) or "x" not in el or "y" not in el:
                    continue
                try:
                    if (abs(sx - el["x"]) <= (el.get("w", 0) or 0) / 2
                            and abs(sy - el["y"]) <= (el.get("h", 0) or 0) / 2):
                        return el
                except (TypeError, ValueError):
                    continue
        return None

    def _execute(self, cmd: Command, width: int, height: int) -> None:
        args = cmd.args if isinstance(cmd.args, dict) else {}
        verb = cmd.verb
        if verb == "click":
            sx, sy = screen7.to_screen(args.get("y", 0), args.get("x", 0), width, height)
            self.input.click(sx, sy, str(args.get("button", "left") or "left"), int(args.get("count", 1) or 1))
        elif verb == "el_click":
            el = args.get("element") or {}
            self.input.click(el["x"], el["y"], "left", 1)
        elif verb == "type":
            self.input.type_text(str(args.get("text", "") or ""))
        elif verb == "el_type":
            el = args.get("element") or {}
            self.input.click(el["x"], el["y"], "left", 1)
            self.input.type_text(str(args.get("text", "") or ""))
        elif verb == "press":
            mods, key = screen7.parse_keys(str(args.get("keys", "") or ""))
            self.input.key(mods, key)
        elif verb == "scroll":
            amount = int(args.get("amount", 3) or 3)
            self.input.scroll(-amount if str(args.get("direction", "down")) == "down" else amount)
        elif verb == "open":
            self.opener(str(args.get("name", "") or ""))
        elif verb == "wait":
            self.sleep(int(args.get("ms", 0) or 0) / 1000.0)

    def _find_same(self, els: List[Dict[str, Any]], role: str,
                   name: str) -> Optional[Dict[str, Any]]:
        for el in els or []:
            if not isinstance(el, dict):
                continue
            if str(el.get("role", "") or "") == role and str(el.get("name", "") or "") == name:
                return el
        return None

    # ---------------------------------------------------------------- run
    def run(self, request: str) -> Dict[str, Any]:
        req = request if isinstance(request, str) else str(request or "")
        timer = clock7.ActionTimer("do")
        result: Dict[str, Any]
        if not self._busy.acquire(blocking=False):
            result = {"ok": False, "error": "busy: another screen_do is running or waiting for approval",
                      "tier": None}
        else:
            try:
                result = self._run_locked(req, timer)
            except Exception as exc:
                result = {"ok": False, "error": str(exc), "tier": None}
            finally:
                self._busy.release()
        self._write_clock(timer, result, len(req))
        return result

    def _instant_command(self, act: Dict[str, Any]) -> Any:
        action = str(act.get("action", "") or "")
        if action == "open":
            name = act.get("name")
            if not isinstance(name, str) or not name.strip():
                return None
            try:
                if not self.app_exists(name.strip()):
                    return None
            except Exception:
                return None
            return Command("open", {"name": name}, 'open "' + name + '"')
        if action == "scroll":
            try:
                dy = int(act.get("dy", 0) or 0)
            except (TypeError, ValueError):
                return None
            amount = max(1, min(20, abs(dy) // 3))
            direction = "down" if dy < 0 else "up"
            return Command("scroll", {"direction": direction, "amount": amount},
                           f"scroll {direction} {amount}")
        if action == "key":
            combo = str(act.get("combo", "") or "").strip()
            if not combo:
                return None
            cmd = parse_line("press " + combo)
            if isinstance(cmd, (Command, Rejected)):
                return cmd
            return None
        return None

    def _run_locked(self, request: str, timer: Optional[clock7.ActionTimer] = None) -> Dict[str, Any]:
        t0 = self.now()
        reason = self._kill_reason()
        if reason is not None:
            return {"ok": False, "error": reason, "tier": None}
        tier: Optional[str] = None
        ran: List[str] = []
        said: List[str] = []
        skipped: List[str] = []
        pending_cmds: List[Command] = []
        reasons: List[str] = []
        done_text = ""
        first_action: Optional[float] = None
        paused = False
        stop_reading = False
        count = 0

        def ms_now(t: float) -> float:
            return round((self.now() - t) * 1000.0, 1)

        def fail(msg: str) -> Dict[str, Any]:
            return {"ok": False, "error": msg, "ran": ran, "said": said, "done": done_text,
                    "skipped": skipped, "tier": tier,
                    "ms": {"first_action": first_action, "total": ms_now(t0)}}

        def finish_ok(width: int, height: int, focus: Optional[Dict[str, Any]]) -> Dict[str, Any]:
            if paused:
                plan_id = uuid.uuid4().hex[:12]
                self._pending[plan_id] = {"commands": pending_cmds, "at": self.now(), "focus": focus,
                                          "width": width, "height": height, "tier": tier}
                return {"ok": True, "needs_approval": True, "plan_id": plan_id,
                        "pending": [c.line for c in pending_cmds], "reasons": reasons,
                        "ran": ran, "said": said, "skipped": skipped, "done": done_text,
                        "tier": tier, "ms": {"first_action": first_action, "total": ms_now(t0)}}
            return {"ok": True, "ran": ran, "said": said, "done": done_text, "skipped": skipped,
                    "tier": tier, "ms": {"first_action": first_action, "total": ms_now(t0)}}

        def handle_items(items: List[Any], els: List[Dict[str, Any]], focus: Optional[Dict[str, Any]],
                         width: int, height: int, mode: str) -> Optional[Any]:
            nonlocal done_text, first_action, paused, stop_reading, count
            for item in items:
                if isinstance(item, Rejected):
                    skipped.append(f"{item.line} ({item.reason})")
                    continue
                if not isinstance(item, Command):
                    continue
                cmd = item
                count += 1
                if count > MAX_LINES:
                    return fail("plan too long")
                if self.now() - t0 > self.max_s:
                    return fail("plan too long")
                reason_now = self._kill_reason()
                if reason_now is not None:
                    out = fail(reason_now)
                    out["stopped"] = reason_now
                    return out
                if paused:
                    pending_cmds.append(cmd)
                    if cmd.verb == "done":
                        done_text = str(cmd.args.get("text", "") or "")
                        stop_reading = True
                    continue
                if mode == "text" and cmd.verb in ("look", "click"):
                    return "look"   # the text tier cannot see: go to the image tier
                if cmd.verb == "look":
                    skipped.append(f"{cmd.line} (already looking)")
                    continue
                if cmd.verb == "say":
                    said.append(str(cmd.args.get("text", "") or ""))
                    continue
                if cmd.verb == "done":
                    done_text = str(cmd.args.get("text", "") or "")
                    stop_reading = True
                    continue
                target = self._target_for(cmd, els, width, height)
                verdict = gate7.check(cmd, focus=focus, target=target)
                action = verdict.action
                if action == "confirm" and not self.confirmations:
                    action = "allow"
                if action == "deny":
                    return fail("refused: " + str(verdict.reason or ""))
                if action == "confirm":
                    paused = True
                    pending_cmds.append(cmd)
                    if verdict.reason and verdict.reason not in reasons:
                        reasons.append(verdict.reason)
                    continue
                if first_action is None:
                    first_action = ms_now(t0)
                try:
                    with self._phase(timer, "dispatch"):
                        self._execute(cmd, width, height)
                except Exception as exc:
                    return fail(f"{cmd.verb} failed: {exc}")
                ran.append(cmd.line)
                if cmd.verb in ("click", "el_click", "press", "open"):
                    self.sleep(self.settle_s)
            return None

        def consume(prompt: str, image: Any, els: List[Dict[str, Any]],
                    focus: Optional[Dict[str, Any]], width: int, height: int, mode: str) -> Optional[Any]:
            with self._phase(timer, "model"):
                try:
                    stream = self.stream(prompt, image)
                    iterator = iter(stream)
                except Exception as exc:
                    return fail(f"plan failed: {exc}")
                parser = LineParser(width=1000 if mode == "image" else None,
                                    height=1000 if mode == "image" else None, elements=els)
                while not stop_reading and not parser.finished:
                    try:
                        piece = next(iterator)
                    except StopIteration:
                        break
                    except Exception as exc:
                        return fail(f"plan failed: {exc}")
                    result = handle_items(parser.feed(str(piece or "")), els, focus, width, height, mode)
                    if result is not None:
                        return result
                if not stop_reading and not parser.finished:
                    result = handle_items(parser.finish(), els, focus, width, height, mode)
                    if result is not None:
                        return result
                return None

        # ---- tier 1: instant (no model call, no screenshot)
        if self.instant:
            with self._phase(timer, "instant"):
                try:
                    act = instant7.parse_instant(request)
                except Exception:
                    act = None
                cmd = self._instant_command(act) if isinstance(act, dict) else None
            if cmd is not None:
                tier = "instant"
                try:
                    with self._phase(timer, "ax"):
                        focus_i = self.focus()
                    focus_i = focus_i if isinstance(focus_i, dict) else None
                except Exception as exc:
                    return fail(f"could not read the focus: {exc}")
                if isinstance(cmd, Rejected):
                    skipped.append(f"{cmd.line} ({cmd.reason})")
                    return fail("refused: " + str(cmd.reason or ""))
                verdict = gate7.check(cmd, focus=focus_i, target=None)
                action = verdict.action
                if action == "confirm" and not self.confirmations:
                    action = "allow"
                if action == "deny":
                    return fail("refused: " + str(verdict.reason or ""))
                if action == "confirm":
                    paused = True
                    pending_cmds.append(cmd)
                    if verdict.reason and verdict.reason not in reasons:
                        reasons.append(verdict.reason)
                    return finish_ok(0, 0, focus_i)
                first_action = ms_now(t0)
                try:
                    with self._phase(timer, "dispatch"):
                        self._execute(cmd, 0, 0)
                except Exception as exc:
                    return fail(f"{cmd.verb} failed: {exc}")
                ran.append(cmd.line)
                if cmd.verb in ("click", "el_click", "press", "open"):
                    self.sleep(self.settle_s)
                return finish_ok(0, 0, focus_i)

        try:
            with self._phase(timer, "ax"):
                focus = self.focus()
            focus = focus if isinstance(focus, dict) else None
        except Exception as exc:
            return fail(f"could not read the focus: {exc}")
        try:
            with self._phase(timer, "ax"):
                els = [e for e in (self.elements() or []) if isinstance(e, dict)]
        except Exception as exc:
            return fail(f"could not read the screen: {exc}")

        # ---- tier 2: text (AX table only, no screenshot)
        if self.text_first and els:
            tier = "text"
            app_name = str((focus or {}).get("app", "") or "unknown")
            focused = "unknown"
            if focus:
                focused = f'{focus.get("role", "")} "{focus.get("name", "")}"'
            prompt = TEXT_PROMPT.format(request=request, table=ax7.format_table(els) or "(none)",
                                        app=app_name, focused=focused)
            out = consume(prompt, None, els, focus, 0, 0, "text")
            if isinstance(out, dict):
                return out
            if out != "look":
                return finish_ok(0, 0, focus)   # finished in the text tier; else go on to "image"

        # ---- tier 3: image (what run() did before M37g)
        tier = "image"
        try:
            with self._phase(timer, "capture"):
                image, width, height = self.shot()
            width, height = int(width), int(height)
        except Exception as exc:
            return fail(f"could not take a screenshot: {exc}")
        prompt = PLAN_PROMPT.format(request=request, table=ax7.format_table(els) or "(none)")
        if ran:
            prompt += "\nAlready done: " + "; ".join(ran)
        out = consume(prompt, image, els, focus, width, height, "image")
        if isinstance(out, dict):
            return out
        return finish_ok(width, height, focus)

    # ---------------------------------------------------------------- approve / cancel
    def approve(self, plan_id: str) -> Dict[str, Any]:
        timer = clock7.ActionTimer("do_approve")
        result: Dict[str, Any]
        if not self._busy.acquire(blocking=False):
            result = {"ok": False, "error": "busy: another screen_do is running or waiting for approval"}
        else:
            try:
                result = self._approve_locked(plan_id if isinstance(plan_id, str) else str(plan_id or ""),
                                              timer)
            except Exception as exc:
                result = {"ok": False, "error": str(exc)}
            finally:
                self._busy.release()
        self._write_clock(timer, result, 0)
        return result

    def _approve_locked(self, plan_id: str, timer: Optional[clock7.ActionTimer] = None) -> Dict[str, Any]:
        t0 = self.now()
        plan = self._pending.pop(plan_id, None)
        if plan is None:
            return {"ok": False, "error": "no such plan (it may have expired)"}
        if self.now() - float(plan.get("at", 0.0)) > PENDING_TTL_S:
            return {"ok": False, "error": "no such plan (it may have expired)"}
        reason = self._kill_reason()
        if reason is not None:
            return {"ok": False, "error": reason}
        try:
            with self._phase(timer, "ax"):
                els2 = [e for e in (self.elements() or []) if isinstance(e, dict)]
        except Exception as exc:
            return {"ok": False, "error": f"could not read the screen: {exc}"}
        stored_focus = plan.get("focus") if isinstance(plan.get("focus"), dict) else None
        try:
            with self._phase(timer, "ax"):
                focus = self.focus()
            focus = focus if isinstance(focus, dict) else stored_focus
        except Exception:
            focus = stored_focus
        width = int(plan.get("width", 0) or 0)
        height = int(plan.get("height", 0) or 0)
        plan_tier = plan.get("tier")

        cmds: List[Command] = []
        for cmd in plan.get("commands", []):
            if cmd.verb in ("el_click", "el_type"):
                old = cmd.args.get("element") if isinstance(cmd.args, dict) else None
                old = old if isinstance(old, dict) else {}
                role = str(old.get("role", "") or "")
                name = str(old.get("name", "") or "")
                found = self._find_same(els2, role, name)
                if found is None:
                    return {"ok": False, "error": f"the screen changed: control {name!r} is gone",
                            "tier": plan_tier}
                args = dict(cmd.args)
                args["element"] = found
                cmds.append(Command(cmd.verb, args, cmd.line))
            else:
                cmds.append(cmd)

        ran: List[str] = []
        said: List[str] = []
        skipped: List[str] = []
        done_text = ""
        first_action: Optional[float] = None

        def ms_now(t: float) -> float:
            return round((self.now() - t) * 1000.0, 1)

        def fail(msg: str) -> Dict[str, Any]:
            return {"ok": False, "error": msg, "ran": ran, "said": said, "done": done_text,
                    "skipped": skipped, "tier": plan_tier,
                    "ms": {"first_action": first_action, "total": ms_now(t0)}}

        for cmd in cmds:
            if cmd.verb == "say":
                said.append(str(cmd.args.get("text", "") or ""))
                continue
            if cmd.verb == "done":
                done_text = str(cmd.args.get("text", "") or "")
                break
            if cmd.verb == "look":
                skipped.append(f"{cmd.line} (already looking)")
                continue
            reason = self._kill_reason()
            if reason is not None:
                out = fail(reason)
                out["stopped"] = reason
                return out
            target = self._target_for(cmd, els2, width, height)
            verdict = gate7.check(cmd, focus=focus, target=target)
            if verdict.action == "deny":
                return fail("refused: " + str(verdict.reason or ""))
            if first_action is None:
                first_action = ms_now(t0)
            try:
                with self._phase(timer, "dispatch"):
                    self._execute(cmd, width, height)
            except Exception as exc:
                return fail(f"{cmd.verb} failed: {exc}")
            ran.append(cmd.line)
            if cmd.verb in ("click", "el_click", "press", "open"):
                self.sleep(self.settle_s)
        return {"ok": True, "ran": ran, "said": said, "done": done_text, "skipped": skipped,
                "tier": plan_tier, "ms": {"first_action": first_action, "total": ms_now(t0)}}

    def cancel(self, plan_id: str) -> Dict[str, Any]:
        key = plan_id if isinstance(plan_id, str) else str(plan_id or "")
        if self._pending.pop(key, None) is None:
            return {"ok": False, "error": "no such plan (it may have expired)"}
        return {"ok": True}


def make_gemini_streamer(client: Any, model: Optional[str] = None) -> Callable[[str, bytes], Iterable[str]]:
    chosen = model or screen7.SCREEN_MODELS[0]

    def stream(prompt: str, image: Optional[bytes]) -> Iterable[str]:
        from google.genai import types
        from live7.livescreen7 import image_mime
        if image is None:
            contents: List[Any] = [prompt]
        else:
            contents = [types.Part.from_bytes(data=image, mime_type=image_mime(image)), prompt]
        pieces = client.models.generate_content_stream(
            model=chosen,
            contents=contents,
            config=types.GenerateContentConfig(temperature=0))
        for chunk in pieces:
            text = getattr(chunk, "text", None)
            if text:
                yield text
    return stream


def register_do_tools(registry: Any, doer: ScreenDoer) -> None:
    import asyncio
    from sentinel_orchestrator import Capability, RiskLevel, ToolSpec

    def payload_dict(payload: Any) -> Dict[str, Any]:
        return payload if isinstance(payload, dict) else {}

    async def screen_do(payload: Any) -> Dict[str, Any]:
        request = str(payload_dict(payload).get("request") or "").strip()
        if not request:
            return {"ok": False, "error": "say what to do on the screen"}
        return await asyncio.to_thread(doer.run, request)

    async def screen_do_approve(payload: Any) -> Dict[str, Any]:
        plan_id = str(payload_dict(payload).get("plan_id") or "").strip()
        if not plan_id:
            return {"ok": False, "error": "need the plan_id from screen_do"}
        return await asyncio.to_thread(doer.approve, plan_id)

    async def screen_do_cancel(payload: Any) -> Dict[str, Any]:
        plan_id = str(payload_dict(payload).get("plan_id") or "").strip()
        if not plan_id:
            return {"ok": False, "error": "need the plan_id from screen_do"}
        return await asyncio.to_thread(doer.cancel, plan_id)

    registry.register(ToolSpec("screen_do", screen_do, RiskLevel.MEDIUM, Capability.NONE))
    registry.register(ToolSpec("screen_do_approve", screen_do_approve, RiskLevel.HIGH,
                               Capability.EXTERNAL_EFFECT))
    registry.register(ToolSpec("screen_do_cancel", screen_do_cancel, RiskLevel.LOW, Capability.NONE))
