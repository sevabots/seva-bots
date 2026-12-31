"""7 Live M37f — safety gate for line commands: every command gets allow / confirm / deny BEFORE it runs.

The owner's rule (12-07): actions that reach other people, spend money, delete, or sign in need one spoken yes;
ordinary clicks, typing into a normal field, scrolling and opening apps just run. Nothing here calls a model:
pure rules, so it answers in microseconds and is fully testable.

check(cmd, focus=None, target=None) -> Verdict
  cmd     lines7.Command
  focus   what has keyboard focus, or None when unknown: {"app": "Mail", "role": "AXTextField", "name": "To"}
  target  the element the action lands on, or None: for el_click / el_type it is cmd.args["element"] (the gate
          uses that when target is None); for a pixel click the caller may pass the AX element under the point.
          Element dicts look like ax7's: {"role": "AXButton", "name": "Send", ...}

Rules, first match wins:
  1. DENY  type / el_type of shell-dangerous text while focus["app"] is a terminal (TERMINAL_APPS, compared
           case-insensitively): after normalize() the text matches any DENY_SHELL pattern
           (sudo, rm -rf / rm -fr, mkfs, dd if=, diskutil erase, chmod -R 777, :(){ fork bomb, shutdown, reboot,
           curl|wget ... piped into sh/bash/zsh, > /dev/disk).
  2. CONFIRM type / el_type text containing a line break ("\\n" or "\\r"): it presses Return mid-text and can send.
  3. CONFIRM press of a combo in SEND_COMBOS (cmd+return, ctrl+return, cmd+shift+d: send in Mail/Messages/Slack).
  4. CONFIRM type / el_type into a password field: target or focus role "AXSecureTextField", or its name has a
           CREDENTIAL word (password, passcode, pin, otp, cvv, card number, ਪਾਸਵਰਡ, पासवर्ड).
  5. CONFIRM click / el_click / el_type / press "return"|"enter"|"space" landing on an element (target, else for
           press the focus) whose name is risky: risky(name) is True.
  5b. (M37e2) CONFIRM click / el_click / el_type / press "return"|"enter"|"space" whose element (target, else for
           press the focus) carries a non-empty "dialog" text (the sheet/dialog it sits in, from ax7) when
           risky(dialog) is True and the element's own name does not back out (backs_out(name) False):
           reason "the dialog says: <first 80 chars of the dialog text>". So "OK" in "Delete 5 files?" asks;
           "Cancel" / "Don't Save" in the same dialog does not.
           backs_out(name): normalize(name) contains a BACKS_OUT entry (same list risky() uses).
  6. CONFIRM type (no element) while focus is None: "I can't see where this text would go".
  7. ALLOW   everything else (scroll, wait, open, say, done, ordinary clicks and typing).

normalize(text): NFKC, lower-case, every run of whitespace -> one space, stripped.
risky(name): normalize(name) contains a RISK_WORDS entry as a whole word (for Gurmukhi/Devanagari a substring is
  enough) AND does not contain a BACKS_OUT entry ("Cancel", "Don't send", "ਰੱਦ ਕਰੋ" are not risky).
  RISK_WORDS (at least): send, submit, delete, remove, erase, pay, purchase, buy, checkout, place order, order now,
  transfer, sign in, log in, login, sign out, unsubscribe, publish, post, share, confirm, accept, go live,
  start live, start stream, start streaming, broadcast, ਭੇਜੋ, ਭੇਜ,
  ਮਿਟਾਓ, ਹਟਾਓ, ਭੁਗਤਾਨ, ਖਰੀਦੋ, ਪੋਸਟ, ਸਾਂਝਾ, भेजें, भेजो, हटाएं, मिटाएं, भुगतान, खरीदें.
  BACKS_OUT (at least): cancel, close, back, don't, do not, not now, ਰੱਦ, ਵਾਪਸ, ਬੰਦ, रद्द, वापस.

@dataclass(frozen=True) Verdict: action: "allow" | "confirm" | "deny", reason: str ("" for allow)

check_plan(commands, focus=None, targets=None, confirmations=True) -> PlanVerdict
  targets: optional list, same length as commands, of the element each command lands on (None entries ok).
  Runs check on every command. action = "deny" if any deny, else "confirm" if any confirm, else "allow".
  confirmations=False (the owner turned confirmations off) turns every confirm into allow; deny stays deny.
@dataclass PlanVerdict: action, verdicts: list[Verdict] (one per command), reasons: list[str] (non-empty
  reasons of confirm/deny verdicts, in order, no duplicates)
"""
from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional, Sequence, Tuple

TERMINAL_APPS = frozenset({"terminal", "iterm2", "iterm", "warp", "ghostty", "kitty", "alacritty", "wezterm",
                           "hyper", "tabby"})
SEND_COMBOS = frozenset({"cmd+return", "ctrl+return", "cmd+shift+d"})

RISK_WORDS: Tuple[str, ...] = (
    "send", "submit", "delete", "remove", "erase", "pay", "purchase", "buy", "checkout",
    "place order", "order now", "transfer", "sign in", "log in", "login", "sign out",
    "unsubscribe", "publish", "post", "share", "confirm", "accept",
    # 2026-12-18 TikTok LIVE Studio: going live is a public broadcast; owner always says yes first
    "go live", "start live", "start stream", "start streaming", "broadcast",
    "\u0a2d\u0a47\u0a1c\u0a4b", "\u0a2d\u0a47\u0a1c", "\u0a2e\u0a3f\u0a1f\u0a3e\u0a13", "\u0a39\u0a1f\u0a3e\u0a13",
    "\u0a2d\u0a41\u0a17\u0a24\u0a3e\u0a28", "\u0a16\u0a30\u0a40\u0a26\u0a4b", "\u0a2a\u0a4b\u0a38\u0a1f",
    "\u0a38\u0a3e\u0a02\u0a1d\u0a3e",
    "\u092d\u0947\u091c\u0947\u0902", "\u092d\u0947\u091c\u094b", "\u0939\u091f\u093e\u090f\u0902",
    "\u092e\u093f\u091f\u093e\u090f\u0902", "\u092d\u0941\u0917\u0924\u093e\u0928", "\u0916\u0930\u0940\u0926\u0947\u0902",
)
BACKS_OUT: Tuple[str, ...] = (
    "cancel", "close", "back", "don't", "do not", "not now",
    "\u0a30\u0a71\u0a26", "\u0a35\u0a3e\u0a2a\u0a38", "\u0a2c\u0a70\u0a26", "\u0930\u0926\u094d\u0926", "\u0935\u093e\u092a\u0938",
)
CREDENTIAL_WORDS: Tuple[str, ...] = (
    "password", "passcode", "pin", "otp", "cvv", "card number",
    "\u0a2a\u0a3e\u0a38\u0a35\u0a30\u0a21", "\u092a\u093e\u0938\u0935\u0930\u094d\u0921",
)
DENY_SHELL: Tuple[str, ...] = (
    r"(?<!\w)sudo(?!\w)",
    # rm with both recursive and force in any spelling: -rf, -fr, -Rf, -r -f, -rfv, --recursive --force (12-16 review)
    r"(?<!\w)rm(?=(?:\s+-{1,2}[\w-]+)*\s+-(?:-recursive|[a-z]*r[a-z]*)(?!\w))(?=(?:\s+-{1,2}[\w-]+)*\s+-(?:-force|[a-z]*f[a-z]*)(?!\w))",
    r"(?<!\w)mkfs(?!\w)",
    r"(?<!\w)dd\s+if\s*=",
    r"(?<!\w)diskutil\s+erase",
    r"(?<!\w)chmod\s+-r\s+777(?!\w)",
    r":\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:",
    r"(?<!\w)(?:shutdown|reboot)(?!\w)",
    r"(?<!\w)(?:curl|wget)(?!\w)[^|;]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|dash|ksh)(?!\w)",
    r">\s*/dev/disk",
)
_WS_RE = re.compile(r"\s+")
_SHELL_RES = tuple(re.compile(p) for p in DENY_SHELL)


def _is_indic(text: str) -> bool:
    for ch in text or "":
        code = ord(ch)
        if 0x0900 <= code <= 0x097F or 0x0A00 <= code <= 0x0A7F:
            return True
    return False


def _matcher(term: str):
    norm = normalize(term)
    if _is_indic(norm):
        return norm, None
    return norm, re.compile(r"(?<!\w)" + re.escape(norm) + r"(?!\w)")


def _contains(norm_text: str, matcher) -> bool:
    needle, pattern = matcher
    if not needle:
        return False
    if pattern is None:
        return needle in norm_text
    return pattern.search(norm_text) is not None


@dataclass(frozen=True)
class Verdict:
    action: str
    reason: str = ""


@dataclass
class PlanVerdict:
    action: str
    verdicts: List[Verdict] = field(default_factory=list)
    reasons: List[str] = field(default_factory=list)


def normalize(text: str) -> str:
    s = unicodedata.normalize("NFKC", str(text or "")).lower()
    return _WS_RE.sub(" ", s).strip()


_RISK_MATCHERS = tuple(_matcher(w) for w in RISK_WORDS)
_BACKS_OUT_MATCHERS = tuple(_matcher(w) for w in BACKS_OUT)
_CRED_MATCHERS = tuple(_matcher(w) for w in CREDENTIAL_WORDS)


def risky(name: str) -> bool:
    norm = normalize(name)
    if not norm:
        return False
    for m in _BACKS_OUT_MATCHERS:
        if _contains(norm, m):
            return False
    for m in _RISK_MATCHERS:
        if _contains(norm, m):
            return True
    return False


def _as_dict(value: Any) -> Optional[Dict[str, Any]]:
    return value if isinstance(value, dict) else None


def _risky_control(element: Optional[Dict[str, Any]]) -> Optional[str]:
    if not element:
        return None
    name = str(element.get("name", "") or "")
    return name if risky(name) else None


def _is_password(element: Optional[Dict[str, Any]], focus: Optional[Dict[str, Any]]) -> bool:
    for d in (element, focus):
        if not d:
            continue
        if str(d.get("role", "") or "") == "AXSecureTextField":
            return True
        name = normalize(str(d.get("name", "") or ""))
        if name:
            for m in _CRED_MATCHERS:
                if _contains(name, m):
                    return True
    return False


def backs_out(name: str) -> bool:
    norm = normalize(name)
    if not norm:
        return False
    for m in _BACKS_OUT_MATCHERS:
        if _contains(norm, m):
            return True
    return False


def check(cmd: Any, focus: Optional[Dict[str, Any]] = None, target: Optional[Dict[str, Any]] = None) -> Verdict:
    verb = str(getattr(cmd, "verb", "") or "")
    args = getattr(cmd, "args", None)
    args = args if isinstance(args, dict) else {}
    focus = _as_dict(focus)
    eff_target = _as_dict(target)
    if eff_target is None and verb in ("el_click", "el_type"):
        eff_target = _as_dict(args.get("element"))

    if verb in ("type", "el_type"):
        text = str(args.get("text", "") or "")
        if focus is not None and normalize(str(focus.get("app", "") or "")) in TERMINAL_APPS:
            norm = normalize(text)
            for pattern in _SHELL_RES:
                if pattern.search(norm):
                    return Verdict("deny", "typing a dangerous shell command in a terminal")
        if "\n" in text or "\r" in text:
            return Verdict("confirm", "text has a line break and can send")
        if _is_password(eff_target, focus):
            return Verdict("confirm", "typing into a password field")

    if verb == "press":
        keys = normalize(str(args.get("keys", "") or ""))
        if keys in SEND_COMBOS:
            return Verdict("confirm", f"pressing {keys} may send")

    if verb in ("click", "el_click", "el_type"):
        name = _risky_control(eff_target)
        if name is not None:
            return Verdict("confirm", f"risky control: {name}")

    if verb == "press":
        keys = normalize(str(args.get("keys", "") or ""))
        if keys in ("return", "enter", "space"):
            name = _risky_control(focus)
            if name is not None:
                return Verdict("confirm", f"risky control under focus: {name}")

    # 5b. (M37e2) a plain "OK" inside a dialog whose text is risky still asks; Cancel / Don't Save do not.
    dialog_el: Optional[Dict[str, Any]] = None
    if verb in ("click", "el_click", "el_type"):
        dialog_el = eff_target
    elif verb == "press":
        keys = normalize(str(args.get("keys", "") or ""))
        if keys in ("return", "enter", "space"):
            dialog_el = eff_target if eff_target is not None else focus
    if dialog_el:
        dialog_text = str(dialog_el.get("dialog", "") or "")
        own_name = str(dialog_el.get("name", "") or "")
        if dialog_text and not backs_out(own_name) and risky(dialog_text):
            return Verdict("confirm", f"the dialog says: {dialog_text[:80]}")

    if verb == "type" and focus is None:
        return Verdict("confirm", "I can't see where this text would go")

    return Verdict("allow", "")


def check_plan(commands: Sequence[Any], focus: Optional[Dict[str, Any]] = None,
               targets: Optional[Sequence[Optional[Dict[str, Any]]]] = None, confirmations: bool = True) -> PlanVerdict:
    verdicts: List[Verdict] = []
    reasons: List[str] = []
    any_deny = False
    any_confirm = False
    cmds = list(commands or [])
    for i, cmd in enumerate(cmds):
        tgt = None
        if targets is not None and i < len(targets):
            tgt = targets[i]
        v = check(cmd, focus=focus, target=tgt)
        if v.action == "confirm" and not confirmations:
            v = Verdict("allow", "")
        verdicts.append(v)
        if v.action == "deny":
            any_deny = True
        elif v.action == "confirm":
            any_confirm = True
        if v.action in ("confirm", "deny") and v.reason and v.reason not in reasons:
            reasons.append(v.reason)
    action = "deny" if any_deny else ("confirm" if any_confirm else "allow")
    return PlanVerdict(action=action, verdicts=verdicts, reasons=reasons)
