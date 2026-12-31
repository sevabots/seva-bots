"""Sky Dive link policy (owner rule, 2026-12-27): no yes/no questions for planned work; a yes is for money.

Applied in the link layer, on top of gate7 (gate7 is not edited). gate7 still gives allow / confirm / deny:
  deny     (shell deny list)                      -> refused, exactly as before
  confirm  password field                         -> needs_approval, exactly as before
  confirm  paying, buying, ordering               -> needs_approval, always
  confirm  sending / publishing / sharing         -> runs when the OWNER's own request names sending; else needs_approval
  confirm  deleting / removing / erasing          -> runs when the OWNER's own request names deleting; else needs_approval
  confirm  anything else (sign in, confirm, accept, "can't see where the text goes") -> runs
  allow                                           -> runs
The owner's words come only from the app's own field of the call (params._meta["skydive/owner_request"]), never from
tool arguments (a bot writes those) and never from text read off the screen.
"""
from __future__ import annotations

from typing import Iterable, Tuple

from live7 import gate7

MONEY = ("pay", "paying", "payment", "purchase", "buy", "checkout", "place order", "order now", "order", "transfer",
         "\u0a2d\u0a41\u0a17\u0a24\u0a3e\u0a28", "\u0a16\u0a30\u0a40\u0a26\u0a4b", "\u092d\u0941\u0917\u0924\u093e\u0928", "\u0916\u0930\u0940\u0926\u0947\u0902")
SEND = ("send", "submit", "publish", "post", "share", "broadcast", "go live", "start live", "start stream",
        "may send", "\u0a2d\u0a47\u0a1c\u0a4b", "\u0a2d\u0a47\u0a1c", "\u0a38\u0a3e\u0a02\u0a1d\u0a3e", "\u0a2a\u0a4b\u0a38\u0a1f",
        "\u092d\u0947\u091c\u0947\u0902", "\u092d\u0947\u091c\u094b")
DELETE = ("delete", "remove", "erase", "\u0a2e\u0a3f\u0a1f\u0a3e\u0a13", "\u0a39\u0a1f\u0a3e\u0a13", "\u0939\u091f\u093e\u090f\u0902", "\u092e\u093f\u091f\u093e\u090f\u0902")
# what the owner may say to name the action (English, romanised Punjabi, Gurmukhi)
SEND_SAID = ("send", "submit", "post", "publish", "share", "bhejo", "bhej", "\u0a2d\u0a47\u0a1c\u0a4b", "\u0a2d\u0a47\u0a1c", "\u0a38\u0a3e\u0a02\u0a1d\u0a3e")
DELETE_SAID = ("delete", "remove", "erase", "trash", "mitao", "hatao", "\u0a2e\u0a3f\u0a1f\u0a3e\u0a13", "\u0a39\u0a1f\u0a3e\u0a13")

_cache: dict = {}


def has(text: str, terms: Iterable[str]) -> bool:
    n = gate7.normalize(text or "")
    for t in terms:
        m = _cache.get(t)
        if m is None:
            m = _cache[t] = gate7._matcher(t)
        if gate7._contains(n, m):
            return True
    return False


def classify(text: str) -> str:
    """The kind of risk a gate reason or a control name stands for."""
    if "password" in gate7.normalize(text) or has(text, gate7.CREDENTIAL_WORDS):
        return "password"
    if has(text, MONEY):
        return "money"
    if has(text, DELETE):
        return "delete"
    if has(text, SEND):
        return "send"
    return "other"


def decide(reason: str, owner_request: str) -> Tuple[str, str]:
    """-> ("run" | "ask", kind). `reason` is gate7's confirm reason (it carries the control's or dialog's text)."""
    kind = classify(reason)
    if kind in ("password", "money"):
        return "ask", kind
    if kind == "send":
        return ("run" if has(owner_request, SEND_SAID) else "ask"), kind
    if kind == "delete":
        return ("run" if has(owner_request, DELETE_SAID) else "ask"), kind
    return "run", kind
