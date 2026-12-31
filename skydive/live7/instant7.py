"""7 Live M37a — instant commands: plain requests that run with NO model call (about 1 ms instead of seconds).

Why: most screen requests are tiny ("scroll down", "next tab", "zoom in", "open Safari"). Sending a screenshot to a
model for those costs 3-30 s. A small grammar answers them at once; anything it does not understand returns None and
goes to the normal (model) path.

parse_instant(text, last=None, now=0.0) -> dict | None
  text: what the owner said (English, romanised Punjabi or Gurmukhi). Matching ignores case, leading/trailing spaces,
  a final ".", "!" or "?", and the polite words "please", "ji", "ਜੀ" anywhere.
  last: the previous instant result (dict) or None; now: seconds (monotonic) for "again".
  Returns one action dict (keys exactly as below) or None:

    open <name>                         -> {"action": "open", "name": "<name as said, original case>"}
      also: "khol <name>", "kholo <name>", "<name> khol", "<name> kholo", "ਖੋਲ੍ਹੋ <name>", "<name> ਖੋਲ੍ਹੋ"
    scroll down|up [N]                  -> {"action": "scroll", "dy": -3*N | +3*N}   (N = 1..20, default 3 -> dy -9/+9)
      down is negative, up is positive. Words: "thalle"/"ਥੱਲੇ" = down, "upar"/"ਉੱਪਰ" = up
      ("scroll thalle", "thalle karo", "ਥੱਲੇ ਕਰੋ", "upar karo").
    page down | page up                 -> {"action": "scroll", "dy": -30 | +30}
    next tab | previous tab | prev tab  -> {"action": "key", "combo": "ctrl+tab" | "ctrl+shift+tab"}
    zoom in | zoom out                  -> {"action": "key", "combo": "cmd+=" | "cmd+-"}
    press <combo>                       -> {"action": "key", "combo": "<combo lowercased, spaces removed>"}
    type <text>                         -> {"action": "type", "text": "<text as said>"}   (text must not be empty)
    click | double click | right click  -> {"action": "click", "button": "left"|"left"|"right", "count": 1|2|1}
    again | a little more | thoda hor | ਥੋੜ੍ਹਾ ਹੋਰ
        -> if last is a scroll result and now - last["at"] <= AGAIN_WINDOW_S: a copy of last (same dy)
           else None.
  Every returned dict also has "at": now (so it can be the next call's `last`).

  Anything else (questions, "click the blue Save button", "send it", empty text) -> None.
  "open" with an empty name -> None. N outside 1..20 -> None.

AGAIN_WINDOW_S = 15.0
"""
from __future__ import annotations

from typing import Any, Dict, Optional

AGAIN_WINDOW_S = 15.0


def _normalise(text: str) -> str:
    s = text.strip()
    if s and s[-1] in ".!?":
        s = s[:-1].strip()
    tokens = [tok for tok in s.split() if tok.lower() not in ("please", "ji", "ਜੀ")]
    return " ".join(tokens)


def parse_instant(text: str, last: Optional[Dict[str, Any]] = None, now: float = 0.0) -> Optional[Dict[str, Any]]:
    if not isinstance(text, str):
        return None
    norm = _normalise(text)
    if not norm:
        return None
    low = norm.lower()

    if low in ("again", "a little more", "thoda hor", "ਥੋੜ੍ਹਾ ਹੋਰ"):
        if (
            isinstance(last, dict)
            and last.get("action") == "scroll"
            and "dy" in last
            and "at" in last
            and (now - last["at"]) <= AGAIN_WINDOW_S
        ):
            return {"action": "scroll", "dy": last["dy"], "at": now}
        return None

    if low == "page down":
        return {"action": "scroll", "dy": -30, "at": now}
    if low == "page up":
        return {"action": "scroll", "dy": 30, "at": now}

    if low == "next tab":
        return {"action": "key", "combo": "ctrl+tab", "at": now}
    if low in ("previous tab", "prev tab"):
        return {"action": "key", "combo": "ctrl+shift+tab", "at": now}

    if low == "zoom in":
        return {"action": "key", "combo": "cmd+=", "at": now}
    if low == "zoom out":
        return {"action": "key", "combo": "cmd+-", "at": now}

    if low.startswith("press "):
        combo = norm[6:].strip().lower().replace(" ", "")
        if combo:
            return {"action": "key", "combo": combo, "at": now}
        return None

    if low.startswith("type "):
        typed = norm[5:].strip()
        if typed:
            return {"action": "type", "text": typed, "at": now}
        return None

    if low == "click":
        return {"action": "click", "button": "left", "count": 1, "at": now}
    if low == "double click":
        return {"action": "click", "button": "left", "count": 2, "at": now}
    if low == "right click":
        return {"action": "click", "button": "right", "count": 1, "at": now}

    parts = low.split()
    # 12-16 real-Mac finding: "scroll down a little" went to the model (4.7 s). Amount words -> N.
    _AMOUNT = {"a little": 1, "a bit": 1, "little": 1, "thoda": 1, "ਥੋੜ੍ਹਾ": 1, "a lot": 10, "lot": 10,
               "bahut": 10, "ਬਹੁਤ": 10}
    if parts[0] == "scroll" and len(parts) >= 3 and " ".join(parts[2:]) in _AMOUNT:
        parts = parts[:2] + [str(_AMOUNT[" ".join(parts[2:])])]
    if parts[0] == "scroll" and len(parts) in (2, 3) and parts[1] in ("down", "up", "thalle", "upar", "ਥੱਲੇ", "ਉੱਪਰ"):
        direction = -1 if parts[1] in ("down", "thalle", "ਥੱਲੇ") else 1
        if len(parts) == 3:
            if not parts[2].isdigit():
                return None
            n = int(parts[2])
            if not (1 <= n <= 20):
                return None
        else:
            n = 3
        return {"action": "scroll", "dy": direction * 3 * n, "at": now}

    if len(parts) == 2 and parts[0] in ("thalle", "upar", "ਥੱਲੇ", "ਉੱਪਰ") and parts[1] in ("karo", "ਕਰੋ"):
        direction = -1 if parts[0] in ("thalle", "ਥੱਲੇ") else 1
        return {"action": "scroll", "dy": direction * 9, "at": now}

    orig_parts = norm.split()
    if len(orig_parts) >= 2:
        if orig_parts[0].lower() in ("open", "khol", "kholo", "ਖੋਲ੍ਹੋ"):
            return {"action": "open", "name": " ".join(orig_parts[1:]), "at": now}
        if orig_parts[-1].lower() in ("khol", "kholo", "ਖੋਲ੍ਹੋ"):
            return {"action": "open", "name": " ".join(orig_parts[:-1]), "at": now}

    return None
