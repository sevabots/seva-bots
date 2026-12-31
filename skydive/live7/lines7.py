"""7 Live M37f — line commands: the screen planner writes a short plan, one action per line, and each line can run
as soon as its newline arrives (no extra model round trip per step).

Grammar (one command per line, verbs case-insensitive):
    click X Y [right] [xN]        pixel click on the screenshot the model saw; N = 1..3 (x2 = double)
    double X Y                    same as click X Y x2
    click #N                      click element N of the accessibility table the model was shown
    type "text"                   type into whatever has focus
    type #N "text"                click element N, then type
    press KEY[+KEY]               e.g. press cmd+t, press return, press escape (keys as screen7.parse_keys)
    scroll up|down [N]            N = 1..20 (default 3)
    wait MS                       0..10000
    open "App name"               1..200 chars
    say "short reply"             spoken to the owner, never typed
    done "summary"                the plan is finished; later lines are ignored
    look ["why"]                  (M37g) the planner needs to see the screen: Command("look", {})

Leniency (what models really write): a leading bullet ("-", "*", "•", ">") or number ("1." / "2)"), backticks,
code-fence lines (``` alone, or ```text) which are skipped, commas between numbers, the call form `click(10, 20)`,
and smart quotes (“ ” ‘ ’) are accepted. Inside a quoted string the escapes \\n, \\t, \\" and \\\\ work; a string
may not run past the end of its line. A line whose first word is not a verb is prose: kept in LineParser.prose,
never an error. A line that starts with a verb but is wrong becomes a Rejected (line + reason), never an exception.

Validation:
  * X, Y integers (a decimal is rounded); with width/height given, 0 <= X < width and 0 <= Y < height.
  * "#N": with no element table -> Rejected("no element table"); N outside 1..len(table) -> Rejected.
    The table is the NAMED elements in the order ax7.format_table numbers them (numbered(elements) gives it),
    so "#3" is numbered(elements)[2].
  * type text: 1..2000 chars after unescaping. say/done text: up to 500 chars.
  * press: screen7.parse_keys must accept it; combo_name in screen7.DANGEROUS_KEYS -> Rejected("too risky ...").

API
  @dataclass Command: verb: str, args: dict, line: str
      verbs and args:
        "click"  {"x", "y", "button": "left"|"right", "count": 1..3}
        "el_click" {"id": N, "element": <element dict>}
        "type"   {"text"}
        "el_type" {"id": N, "element": <element dict>, "text"}
        "press"  {"keys": <combo_name, e.g. "cmd+t">}
        "scroll" {"direction": "up"|"down", "amount": N}
        "wait"   {"ms"}
        "open"   {"name"}
        "say"    {"text"}
        "done"   {"text"}
  @dataclass Rejected: line: str, reason: str
  numbered(elements) -> list of the named elements in table order.
  parse_line(line, width=None, height=None, elements=None) -> Command | Rejected | None (None = blank/prose/fence)
  class LineParser(width=None, height=None, elements=None)
      feed(chunk: str) -> list[Command | Rejected]   every line completed by this chunk, in order
      finish() -> list[...]                          the last line if it had no newline; then the parser is closed
      prose: list[str]                               prose lines seen
      finished: bool                                 True once a done command was produced; later input ignored
      commands: list[Command]                        every accepted command so far
  MUTATING = {"click", "el_click", "type", "el_type", "press", "scroll", "open"}
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Tuple, Union

from live7.screen7 import DANGEROUS_KEYS, combo_name, parse_keys

MUTATING = frozenset({"click", "el_click", "type", "el_type", "press", "scroll", "open"})
MAX_TYPE_CHARS = 2000
MAX_SAY_CHARS = 500
MAX_WAIT_MS = 10_000
MAX_OPEN_CHARS = 200


@dataclass
class Command:
    verb: str
    args: Dict[str, Any] = field(default_factory=dict)
    line: str = ""


@dataclass
class Rejected:
    line: str
    reason: str


_VERBS = frozenset({"click", "double", "type", "press", "scroll", "wait", "open", "say", "done", "look"})
_VERB_RE = re.compile(r"([A-Za-z]+)")
_NUMBERED_RE = re.compile(r"^\d+[.)]\s*")
_ELEMENT_REF_RE = re.compile(r"#(\d+)")
_COUNT_RE = re.compile(r"x(\d+)")
_INT_RE = re.compile(r"[+-]?\d+")
_FLOAT_RE = re.compile(r"[+-]?(?:\d+\.\d*|\.\d+)")
_QUOTE_PAIRS = {'"': '"', "\u201c": "\u201d", "\u2018": "\u2019"}
_UNESCAPE = {"n": "\n", "t": "\t", '"': '"', "\\": "\\", "'": "'"}


class _LineError(Exception):
    """A malformed quoted string on one line."""


def numbered(elements: Optional[List[Dict[str, Any]]]) -> List[Dict[str, Any]]:
    out: List[Dict[str, Any]] = []
    for el in elements or []:
        if not isinstance(el, dict):
            continue
        if str(el.get("name", "") or ""):
            out.append(el)
    return out


def _parse_num(val: str) -> Optional[float]:
    if _INT_RE.fullmatch(val):
        return int(val)
    if _FLOAT_RE.fullmatch(val):
        try:
            return float(val)
        except ValueError:
            return None
    return None


def _tokenize(text: str) -> List[Tuple[str, str]]:
    """Split one command's arguments into ("str", value) / ("word", raw) tokens."""
    tokens: List[Tuple[str, str]] = []
    i = 0
    n = len(text)
    while i < n:
        ch = text[i]
        if ch.isspace() or ch == ",":
            i += 1
            continue
        if ch in _QUOTE_PAIRS:
            close = _QUOTE_PAIRS[ch]
            smart_open = ch in "\u201c\u2018"
            i += 1
            buf: List[str] = []
            closed = False
            while i < n:
                c = text[i]
                if c == "\\":
                    if i + 1 < n:
                        nxt = text[i + 1]
                        if nxt in _UNESCAPE:
                            buf.append(_UNESCAPE[nxt])
                        else:
                            buf.append("\\")
                            buf.append(nxt)
                        i += 2
                        continue
                    buf.append("\\")
                    i += 1
                    continue
                if c == close or (smart_open and c in ('"', "'")):
                    closed = True
                    i += 1
                    break
                buf.append(c)
                i += 1
            if not closed:
                raise _LineError("unterminated quoted string")
            tokens.append(("str", "".join(buf)))
            continue
        start = i
        while i < n and not text[i].isspace() and text[i] != "," and text[i] not in _QUOTE_PAIRS:
            i += 1
        tokens.append(("word", text[start:i]))
    return tokens


def _clean_line(line: str) -> Tuple[str, str]:
    """Strip decoration (bullets, numbers, backticks, fences); return (text, kind)."""
    s = line.strip()
    if not s:
        return "", "blank"
    if s.startswith("```"):
        return "", "fence"
    for _ in range(4):
        s = s.strip()
        if not s:
            return "", "blank"
        if s.startswith("```"):
            return "", "fence"
        before = s
        if s[0] in "-\u2022*>":
            s = s[1:]
            continue
        m = _NUMBERED_RE.match(s)
        if m and m.end() < len(s):
            s = s[m.end():]
            continue
        if s.startswith("`"):
            s = s.lstrip("`")
            continue
        if s.endswith("`"):
            s = s.rstrip("`")
            continue
        if s == before:
            break
    return s.strip(), "text"


def _element_for(n: int, elements: Optional[List[Dict[str, Any]]]) -> Tuple[Optional[Dict[str, Any]], str]:
    table = numbered(elements)
    if not table:
        return None, "no element table"
    if n < 1 or n > len(table):
        return None, f"element #{n} is not in the table (1..{len(table)})"
    return table[n - 1], ""


def _build(verb: str, rest: str, line: str, width: Optional[int], height: Optional[int],
           elements: Optional[List[Dict[str, Any]]]) -> Tuple[str, Union[Command, Rejected]]:
    def reject(reason: str) -> Tuple[str, Rejected]:
        return "rejected", Rejected(line, reason)

    tokens = _tokenize(rest)

    if verb in ("click", "double"):
        default_count = 2 if verb == "double" else 1
        if not tokens:
            return reject("click needs X Y or #N")
        first_kind, first_val = tokens[0]
        if first_kind == "word" and first_val.startswith("#"):
            m = _ELEMENT_REF_RE.fullmatch(first_val)
            if not m:
                return reject(f"bad element reference {first_val!r}")
            if len(tokens) > 1:
                return reject("unexpected text after element reference")
            n = int(m.group(1))
            el, err = _element_for(n, elements)
            if el is None:
                return reject(err)
            return "cmd", Command("el_click", {"id": n, "element": el}, line)
        nums: List[float] = []
        button = "left"
        count = default_count
        seen_button = False
        seen_count = False
        for kind, val in tokens:
            if kind != "word":
                return reject("unexpected quoted text in click")
            low = val.lower()
            if low in ("left", "right"):
                if seen_button:
                    return reject("click button given twice")
                button = low
                seen_button = True
                continue
            mc = _COUNT_RE.fullmatch(low)
            if mc:
                if seen_count:
                    return reject("click count given twice")
                n2 = int(mc.group(1))
                if not 1 <= n2 <= 3:
                    return reject("click count must be 1..3")
                count = n2
                seen_count = True
                continue
            num = _parse_num(val)
            if num is None:
                return reject(f"bad click argument {val!r}")
            nums.append(num)
        if len(nums) != 2:
            return reject("click needs X Y")
        x = int(round(nums[0]))
        y = int(round(nums[1]))
        if x < 0 or y < 0:
            return reject("click coordinates must be >= 0")
        if width is not None and x >= int(width):
            return reject(f"click X {x} is outside the screen width {width}")
        if height is not None and y >= int(height):
            return reject(f"click Y {y} is outside the screen height {height}")
        return "cmd", Command("click", {"x": x, "y": y, "button": button, "count": count}, line)

    if verb == "type":
        if not tokens:
            return reject("type needs quoted text")
        first_kind, first_val = tokens[0]
        if first_kind == "word" and first_val.startswith("#"):
            m = _ELEMENT_REF_RE.fullmatch(first_val)
            if not m:
                return reject(f"bad element reference {first_val!r}")
            if len(tokens) != 2 or tokens[1][0] != "str":
                return reject("type #N needs quoted text")
            n = int(m.group(1))
            el, err = _element_for(n, elements)
            if el is None:
                return reject(err)
            text = tokens[1][1]
            if not 1 <= len(text) <= MAX_TYPE_CHARS:
                return reject(f"type text must be 1..{MAX_TYPE_CHARS} characters")
            return "cmd", Command("el_type", {"id": n, "element": el, "text": text}, line)
        if len(tokens) != 1 or tokens[0][0] != "str":
            return reject("type needs quoted text")
        text = tokens[0][1]
        if not 1 <= len(text) <= MAX_TYPE_CHARS:
            return reject(f"type text must be 1..{MAX_TYPE_CHARS} characters")
        return "cmd", Command("type", {"text": text}, line)

    if verb == "press":
        if len(tokens) > 1 and all(k == "word" for k, _ in tokens):   # "cmd + t" -> "cmd+t" (12-16 review)
            joined = "".join(v for _, v in tokens)
            if "+" in joined and not joined.startswith("#"):
                tokens = [("word", joined)]
        if len(tokens) != 1 or tokens[0][0] != "word":
            return reject("press needs one key combo")
        raw = tokens[0][1]
        try:
            mods, key = parse_keys(raw)
        except ValueError as exc:
            return reject(f"bad key combo {raw!r}: {exc}")
        combo = combo_name(mods, key)
        if combo in DANGEROUS_KEYS:
            return reject(f"too risky key combo: {combo}")
        return "cmd", Command("press", {"keys": combo}, line)

    if verb == "scroll":
        if not tokens or tokens[0][0] != "word":
            return reject("scroll needs up or down")
        direction = tokens[0][1].lower()
        if direction not in ("up", "down"):
            return reject(f"scroll direction must be up or down, got {tokens[0][1]!r}")
        if len(tokens) > 2:
            return reject("scroll takes only a direction and an amount")
        amount = 3
        if len(tokens) == 2:
            if tokens[1][0] != "word":
                return reject("scroll amount must be a number")
            num = _parse_num(tokens[1][1])
            if num is None or num != int(num):
                return reject(f"bad scroll amount {tokens[1][1]!r}")
            amount = int(num)
            if not 1 <= amount <= 20:
                return reject("scroll amount must be 1..20")
        return "cmd", Command("scroll", {"direction": direction, "amount": amount}, line)

    if verb == "wait":
        if len(tokens) != 1 or tokens[0][0] != "word":
            return reject("wait needs milliseconds")
        num = _parse_num(tokens[0][1])
        if num is None:
            return reject(f"bad wait time {tokens[0][1]!r}")
        ms = int(round(num))
        if not 0 <= ms <= MAX_WAIT_MS:
            return reject(f"wait must be 0..{MAX_WAIT_MS} ms")
        return "cmd", Command("wait", {"ms": ms}, line)

    if verb == "open":
        if len(tokens) != 1 or tokens[0][0] != "str":
            return reject("open needs a quoted app name")
        name = tokens[0][1]
        if not 1 <= len(name) <= MAX_OPEN_CHARS:
            return reject(f"open name must be 1..{MAX_OPEN_CHARS} characters")
        return "cmd", Command("open", {"name": name}, line)

    if verb == "look":   # M37g: the planner needs to see the screen
        if tokens and (len(tokens) > 1 or tokens[0][0] != "str"):
            return reject("look takes only an optional quoted reason")
        return "cmd", Command("look", {}, line)

    # say / done
    if len(tokens) != 1 or tokens[0][0] != "str":
        return reject(f"{verb} needs quoted text")
    text = tokens[0][1]
    if len(text) > MAX_SAY_CHARS:
        return reject(f"{verb} text must be at most {MAX_SAY_CHARS} characters")
    return "cmd", Command(verb, {"text": text}, line)


def _parse_line_kind(line: str, width: Optional[int], height: Optional[int],
                     elements: Optional[List[Dict[str, Any]]]) -> Tuple[str, Union[Command, Rejected, None]]:
    raw_line = line if isinstance(line, str) else str(line or "")
    cleaned, kind = _clean_line(raw_line)
    if kind != "text":
        return kind, None
    m = _VERB_RE.match(cleaned)
    if not m:
        return "prose", None
    verb = m.group(1).lower()
    if verb not in _VERBS:
        return "prose", None
    after = cleaned[m.end():]
    if after.startswith("("):
        after = after[1:]
        stripped = after.rstrip()
        if stripped.endswith(")"):
            after = stripped[:-1]
        rest = after
    elif after == "" or after[0].isspace():
        rest = after
    else:
        return "prose", None
    try:
        return _build(verb, rest, raw_line, width, height, elements)
    except _LineError as exc:
        return "rejected", Rejected(raw_line, str(exc))


def parse_line(line: str, width: Optional[int] = None, height: Optional[int] = None,
               elements: Optional[List[Dict[str, Any]]] = None) -> Union[Command, Rejected, None]:
    _, value = _parse_line_kind(line, width, height, elements)
    return value


class LineParser:
    def __init__(self, width: Optional[int] = None, height: Optional[int] = None,
                 elements: Optional[List[Dict[str, Any]]] = None) -> None:
        self.width = width
        self.height = height
        self.elements = elements
        self._buf = ""
        self._closed = False
        self.prose: List[str] = []
        self.finished: bool = False
        self.commands: List[Command] = []

    def _handle(self, line: str) -> Union[Command, Rejected, None]:
        if self.finished:
            return None
        kind, value = _parse_line_kind(line, self.width, self.height, self.elements)
        if kind == "prose":
            self.prose.append(line.strip())
            return None
        if kind == "cmd":
            cmd = value
            assert isinstance(cmd, Command)
            self.commands.append(cmd)
            if cmd.verb == "done":
                self.finished = True
            return cmd
        if kind == "rejected":
            return value
        return None

    def feed(self, chunk: str) -> List[Union[Command, Rejected]]:
        out: List[Union[Command, Rejected]] = []
        if self._closed or self.finished:
            return out
        self._buf += chunk or ""
        while "\n" in self._buf and not self.finished:
            idx = self._buf.index("\n")
            line = self._buf[:idx]
            self._buf = self._buf[idx + 1:]
            if line.endswith("\r"):
                line = line[:-1]
            value = self._handle(line)
            if value is not None:
                out.append(value)
        return out

    def finish(self) -> List[Union[Command, Rejected]]:
        out: List[Union[Command, Rejected]] = []
        if self._closed:
            return out
        self._closed = True
        if self.finished:
            self._buf = ""
            return out
        if self._buf:
            line = self._buf
            self._buf = ""
            if line.endswith("\r"):
                line = line[:-1]
            value = self._handle(line)
            if value is not None:
                out.append(value)
        return out
