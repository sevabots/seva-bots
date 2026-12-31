"""7 Live M37e — find buttons and fields through macOS Accessibility (AX): no screenshot, no model, a few hundred ms.

Measured 2026-12-16 (probe on this Mac, Terminal in front): AXIsProcessTrusted True; 19 controls (tabs, buttons, menu
bar) read in 183 ms. Gemini pointing on a screenshot: ~1,500 ms. So ScreenController asks AX FIRST and falls back to
the vision model only when AX has no good match (web pages and canvas apps often expose little).

Element = dict {"role": "AXButton", "name": "Save", "x": centre_x, "y": centre_y, "w": width, "h": height}
  (screen points, the same space as clicks). name = AXTitle, else AXDescription, else AXPlaceholderValue, else
  AXValue when it is a short string (<= 60 chars), else "".

---- matching (pure) ----------------------------------------------------------------------------------------------
words(text) -> list[str]: lowercase [a-z0-9]+ runs, plus every run of Gurmukhi letters (U+0A00-U+0A7F) as one word;
  a final "s" is dropped from words longer than 3 letters that do not end in "ss" ("buttons" -> "button").
ROLE_WORDS: field/box/input/textbox/searchbox/bar -> TEXT_ROLES; button -> BUTTON_ROLES; link -> {"AXLink"};
  checkbox -> {"AXCheckBox"}; tab -> {"AXTab", "AXRadioButton"}; menu -> {"AXMenuItem", "AXMenuButton",
  "AXPopUpButton", "AXMenuBarItem"}
  TEXT_ROLES = {"AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"}
  BUTTON_ROLES = {"AXButton", "AXMenuButton", "AXPopUpButton", "AXLink", "AXCheckBox", "AXRadioButton", "AXTab",
                  "AXMenuItem"}
  INTERACTIVE = TEXT_ROLES | BUTTON_ROLES | {"AXMenuBarItem", "AXCell", "AXRow", "AXDisclosureTriangle"}
ORDINALS: first/1st=1 second/2nd=2 third/3rd=3 fourth/4th=4 fifth/5th=5 last=-1
STOP: the a an on in of to at for please that this it one item element named called labeled with screen
  click open press tap        ("window" is NOT a stop word: every Mac app has a "Window" menu)
score(content_words, roles, el) -> float 0..1
  el words = words(el["name"]). No content words -> 0.6 if roles else 0.0. Otherwise hits / len(content_words)
  where a content word hits if it is in el words, or some el word longer than 2 letters starts with it or it starts
  with that el word. roles given: +0.3 when el role is in roles, else x0.5. Role not in INTERACTIVE: x0.6.
  w <= 0 or h <= 0 -> 0.0. Capped at 1.0.
match(target, elements, threshold=0.5) -> (element, score) | None
  toks = words(target); ordinal = first token in ORDINALS (or None); roles = union of ROLE_WORDS for tokens that are
  role words (None if none); content = tokens not in STOP, ORDINALS or ROLE_WORDS.
  Keep elements with score > 0; best = max score; best < threshold -> None.
  No ordinal -> the highest score; ties -> the one with the smallest y, then smallest x. BUT when there are no
  content words (only a role, e.g. "the menu") and more than one element has the best score -> None (ambiguous:
  the vision path decides instead of guessing).
  Ordinal -> among elements with score >= best - 0.15, keep the most common role, sort by (round(y / 8), x) and take
  the ordinal-th (last = -1); out of range -> None. Returns (element, best).
format_table(elements, limit=60) -> str
  one line per element, in the given order, at most `limit`: '#<n> <role without "AX"> "<name>"' (n from 1), e.g.
  '#1 Button "Save"'. Elements without a name are left out (they cannot be asked for by name). Empty -> "".

---- reading (macOS, ctypes on ApplicationServices + CoreFoundation; never raises) --------------------------------
DIALOG_ROLES = ("AXSheet",)
DIALOG_SUBROLES = ("AXDialog", "AXSystemDialog")


def dialog_summary(title: str, texts) -> str:
    raise NotImplementedError


class MacAX(skip_pids=None, skip_names=("7 Live",), max_depth=14, max_count=500, budget_s=0.8)
  trusted() -> bool          AXIsProcessTrusted(); False off macOS or on any error.
  front_app() -> (pid, name) | None
      The frontmost app that is NOT 7 itself: walk `lsappinfo visibleProcessList` (front to back); for each ASN read
      `lsappinfo info -only pid -only name <ASN>` (parse 'pid = <n>' / '"name"' / 'name="..."'); skip pid ==
      os.getpid(), pids in skip_pids and names in skip_names; first other app wins.
  elements() -> list[Element]
      app = AXUIElementCreateApplication(pid of front_app()); messaging timeout 0.5 s
      (AXUIElementSetMessagingTimeout). Walk AXFocusedWindow (else the first of AXWindows) and AXMenuBar depth-first
      through AXChildren, up to max_depth levels, max_count elements and budget_s seconds (stop early, return what
      was found). Keep an element when its role is in INTERACTIVE and AXPosition/AXSize give w > 0 and h > 0 and the
      centre has y >= 0. AXPosition / AXSize are AXValue (kAXValueCGPointType = 1, kAXValueCGSizeType = 2) read with
      AXValueGetValue. Release every CF object you copied (CFRelease) except the borrowed array items.
      Not trusted / not macOS / no app / any error -> [].
  last_ms -> float   time of the last elements() call in ms (1 decimal); last_app -> str  name of the app read.

---- tool --------------------------------------------------------------------------------------------------------
register_ax_tools(registry, ax)
  AX_TOOLS = ("screen_elements",)
  screen_elements  RiskLevel.LOW, Capability.NONE (read-only): runs ax.elements() in a worker thread and returns
    {"ok": True, "app": ax.last_app, "count": len(elements), "ms": ax.last_ms, "table": format_table(elements)}
    so the model can name a control exactly ("click the Save button"). No elements -> ok True, count 0, and
    "hint": "no accessible controls in this app; use screen_find (vision) instead".

ScreenController integration (live7/screen7.py): ScreenController(..., ax=None). When ax is not None, _find first
  runs `els = self.ax.elements()` inside t.phase("ax") and `match(target, els)`; a match returns
    {"ok": True, "x": el["x"], "y": el["y"], "label": el["name"], "model": "ax", "score": round(score, 2)}
  with t.note(model="ax", tries=0), and NO screenshot and NO model call. No match, or ax raising -> the vision path
  exactly as before (the "ax" phase time is still recorded). live7.clock7.PHASES gains "ax" in front.

M37e2 — dialog context:
  DIALOG_ROLES = ("AXSheet",); DIALOG_SUBROLES = ("AXDialog", "AXSystemDialog").
  dialog_summary(title, texts) -> str: title and texts joined with " | " (empty parts skipped), whitespace collapsed,
    cut to 300 chars.
  elements(): when the walk enters a node whose role is in DIALOG_ROLES, or whose AXSubrole is in DIALOG_SUBROLES,
    it first collects that node's AXTitle and the AXValue/AXTitle/AXDescription of up to 8 AXStaticText
    descendants (depth <= 6, each cut to 120 chars), and every element appended inside it gets
    "dialog": dialog_summary(...). Elements outside any dialog get "dialog": "".
  focused(): adds "dialog": the summary of the nearest sheet/dialog ancestor (AXParent, up to 12 levels), else "".
"""
from __future__ import annotations

import sys
import time
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

TEXT_ROLES = frozenset({"AXTextField", "AXTextArea", "AXSearchField", "AXComboBox"})
BUTTON_ROLES = frozenset({"AXButton", "AXMenuButton", "AXPopUpButton", "AXLink", "AXCheckBox", "AXRadioButton",
                          "AXTab", "AXMenuItem"})
INTERACTIVE = TEXT_ROLES | BUTTON_ROLES | {"AXMenuBarItem", "AXCell", "AXRow", "AXDisclosureTriangle"}
ROLE_WORDS: Dict[str, frozenset] = {
    "field": TEXT_ROLES, "box": TEXT_ROLES, "input": TEXT_ROLES, "textbox": TEXT_ROLES, "searchbox": TEXT_ROLES,
    "bar": TEXT_ROLES, "button": BUTTON_ROLES, "link": frozenset({"AXLink"}),
    "checkbox": frozenset({"AXCheckBox"}), "tab": frozenset({"AXTab", "AXRadioButton"}),
    "menu": frozenset({"AXMenuItem", "AXMenuButton", "AXPopUpButton", "AXMenuBarItem"}),
}
ORDINALS = {"first": 1, "1st": 1, "second": 2, "2nd": 2, "third": 3, "3rd": 3, "fourth": 4, "4th": 4,
            "fifth": 5, "5th": 5, "last": -1}
STOP = frozenset({"the", "a", "an", "on", "in", "of", "to", "at", "for", "please", "that", "this", "it", "one",
                  "item", "element", "named", "called", "labeled", "with", "screen", "click", "open",
                  "press", "tap"})
AX_TOOLS = ("screen_elements",)

DIALOG_ROLES = ("AXSheet",)
DIALOG_SUBROLES = ("AXDialog", "AXSystemDialog")


def dialog_summary(title: str, texts) -> str:
    parts: List[str] = []
    for part in [title] + list(texts or []):
        s = " ".join(str(part or "").split())
        if s:
            parts.append(s)
    return " | ".join(parts)[:300]


def _is_dialog(node, attr, text, release) -> bool:
    role_ref = attr(node, "AXRole")
    role = text(role_ref)
    release(role_ref)
    if role in DIALOG_ROLES:
        return True
    sub_ref = attr(node, "AXSubrole")
    sub = text(sub_ref)
    release(sub_ref)
    return sub in DIALOG_SUBROLES


def _collect_dialog(node, attr, text, release, array_items, deadline) -> str:
    """Dialog node AXTitle plus up to 8 AXStaticText descendants (depth <= 6, each cut to 120 chars)."""
    try:
        title_ref = attr(node, "AXTitle")
        title = text(title_ref)
        release(title_ref)
        texts: List[str] = []

        def visit(n, depth: int) -> None:
            if n is None or depth > 6 or len(texts) >= 8 or time.perf_counter() > deadline:
                return
            role_ref = attr(n, "AXRole")
            role = text(role_ref)
            release(role_ref)
            if role == "AXStaticText":
                val = ""
                for aname in ("AXValue", "AXTitle", "AXDescription"):
                    ref = attr(n, aname)
                    val = text(ref)
                    release(ref)
                    if val:
                        break
                if val:
                    texts.append(val[:120])
                if len(texts) >= 8:
                    return
            kids_ref = attr(n, "AXChildren")
            if kids_ref:
                try:
                    for kid in array_items(kids_ref):
                        if len(texts) >= 8 or time.perf_counter() > deadline:
                            break
                        visit(kid, depth + 1)
                finally:
                    release(kids_ref)

        kids_ref = attr(node, "AXChildren")
        if kids_ref:
            try:
                for kid in array_items(kids_ref):
                    if len(texts) >= 8 or time.perf_counter() > deadline:
                        break
                    visit(kid, 1)
            finally:
                release(kids_ref)
        return dialog_summary(title, texts)
    except Exception:
        return ""


def words(text: str) -> List[str]:
    import re
    found = re.findall(r"[a-z0-9]+|[\u0a00-\u0a7f]+", str(text or "").lower())
    out: List[str] = []
    for w in found:
        if len(w) > 3 and w.endswith("s") and not w.endswith("ss"):
            w = w[:-1]
        out.append(w)
    return out


def score(content: Sequence[str], roles: Optional[Iterable[str]], el: Dict[str, Any]) -> float:
    try:
        w = float(el.get("w", 0) or 0)
        h = float(el.get("h", 0) or 0)
    except (TypeError, ValueError):
        return 0.0
    if w <= 0 or h <= 0:
        return 0.0
    el_words = words(str(el.get("name", "") or ""))
    content_list = list(content or [])
    roles_set = set(roles) if roles is not None else None
    if not content_list:
        base = 0.6 if roles_set else 0.0
    else:
        hits = 0
        for cw in content_list:
            if cw in el_words or any(
                len(ew) > 2 and (ew.startswith(cw) or cw.startswith(ew)) for ew in el_words
            ):
                hits += 1
        base = hits / len(content_list)
    if roles_set is not None:
        if el.get("role") in roles_set:
            base += 0.3
        else:
            base *= 0.5
    if el.get("role") not in INTERACTIVE:
        base *= 0.6
    return max(0.0, min(1.0, base))


def match(target: str, elements: List[Dict[str, Any]], threshold: float = 0.5) -> Optional[Tuple[Dict[str, Any], float]]:
    toks = words(target)
    ordinal: Optional[int] = None
    for tok in toks:
        if tok in ORDINALS:
            ordinal = ORDINALS[tok]
            break
    role_sets = [ROLE_WORDS[tok] for tok in toks if tok in ROLE_WORDS]
    roles: Optional[Iterable[str]] = None
    if role_sets:
        merged: set = set()
        for rs in role_sets:
            merged |= set(rs)
        roles = merged
    content = [tok for tok in toks
               if tok not in STOP and tok not in ORDINALS and tok not in ROLE_WORDS]
    scored: List[Tuple[Dict[str, Any], float]] = []
    for el in elements or []:
        s = score(content, roles, el)
        if s > 0:
            scored.append((el, s))
    if not scored:
        return None
    best = max(s for _, s in scored)
    if best < threshold:
        return None
    if ordinal is None:
        top = [(el, s) for el, s in scored if s == best]
        if not content and len(top) > 1:
            return None  # only a role was named and several controls fit: do not guess
        top.sort(key=lambda pair: (pair[0].get("y", 0), pair[0].get("x", 0)))
        return top[0]
    pool = [(el, s) for el, s in scored if s >= best - 0.15]
    counts: Dict[Any, int] = {}
    for el, _ in pool:
        r = el.get("role")
        counts[r] = counts.get(r, 0) + 1
    top_role = max(counts.items(), key=lambda kv: kv[1])[0]
    pool = [(el, s) for el, s in pool if el.get("role") == top_role]
    pool.sort(key=lambda pair: (round(pair[0].get("y", 0) / 8), pair[0].get("x", 0)))
    index = ordinal - 1 if ordinal > 0 else ordinal
    try:
        el, _ = pool[index]
    except IndexError:
        return None
    return el, best


def format_table(elements: List[Dict[str, Any]], limit: int = 60) -> str:
    lines: List[str] = []
    for el in elements or []:
        if len(lines) >= int(limit):
            break
        name = str(el.get("name", "") or "")
        if not name:
            continue
        role = str(el.get("role", "") or "")
        if role.startswith("AX"):
            role = role[2:]
        lines.append(f'#{len(lines) + 1} {role} "{name}"')
    return "\n".join(lines)


class MacAX:
    def __init__(self, skip_pids: Optional[Iterable[int]] = None, skip_names: Iterable[str] = ("7 Live",),
                 max_depth: int = 14, max_count: int = 500, budget_s: float = 0.8) -> None:
        self.skip_pids = set(skip_pids or ())
        self.skip_names = set(skip_names or ())
        self.max_depth = max_depth
        self.max_count = max_count
        self.budget_s = budget_s
        self.last_ms = 0.0
        self.last_app = ""
        self._core: Optional[Dict[str, Any]] = None

    def _lib(self) -> Optional[Dict[str, Any]]:
        if self._core is not None:
            return self._core
        try:
            import ctypes
            import ctypes.util
            try:
                AS = ctypes.cdll.LoadLibrary(
                    "/System/Library/Frameworks/ApplicationServices.framework/ApplicationServices")
            except Exception:
                AS = ctypes.cdll.LoadLibrary(ctypes.util.find_library("ApplicationServices") or "")
            CF = ctypes.cdll.LoadLibrary(ctypes.util.find_library("CoreFoundation") or "")
        except Exception:
            return None
        try:
            vp = ctypes.c_void_p
            AS.AXIsProcessTrusted.restype = ctypes.c_bool
            AS.AXUIElementCreateApplication.restype = vp
            AS.AXUIElementCreateApplication.argtypes = [ctypes.c_int]
            AS.AXUIElementCopyAttributeValue.argtypes = [vp, vp, ctypes.POINTER(vp)]
            AS.AXUIElementCopyAttributeValue.restype = ctypes.c_int32
            AS.AXUIElementSetMessagingTimeout.argtypes = [vp, ctypes.c_float]
            AS.AXUIElementSetMessagingTimeout.restype = ctypes.c_int32
            AS.AXValueGetValue.argtypes = [vp, ctypes.c_int, vp]
            AS.AXValueGetValue.restype = ctypes.c_bool
            CF.CFStringCreateWithCString.restype = vp
            CF.CFStringCreateWithCString.argtypes = [vp, ctypes.c_char_p, ctypes.c_uint32]
            CF.CFStringGetCString.argtypes = [vp, ctypes.c_char_p, ctypes.c_long, ctypes.c_uint32]
            CF.CFStringGetCString.restype = ctypes.c_bool
            CF.CFGetTypeID.argtypes = [vp]
            CF.CFGetTypeID.restype = ctypes.c_ulong
            CF.CFStringGetTypeID.restype = ctypes.c_ulong
            CF.CFArrayGetTypeID.restype = ctypes.c_ulong
            CF.CFArrayGetCount.argtypes = [vp]
            CF.CFArrayGetCount.restype = ctypes.c_long
            CF.CFArrayGetValueAtIndex.argtypes = [vp, ctypes.c_long]
            CF.CFArrayGetValueAtIndex.restype = vp
            CF.CFRelease.argtypes = [vp]

            class _Point(ctypes.Structure):
                _fields_ = [("x", ctypes.c_double), ("y", ctypes.c_double)]

            UTF8 = 0x08000100
            keys: Dict[str, Any] = {}

            def key(name: str):
                if name not in keys:
                    keys[name] = CF.CFStringCreateWithCString(None, name.encode("utf-8"), UTF8)
                return keys[name]

            def attr(el, name: str):
                try:
                    out = vp()
                    err = AS.AXUIElementCopyAttributeValue(el, key(name), ctypes.byref(out))
                    return out.value if err == 0 else None
                except Exception:
                    return None

            def text(ref) -> str:
                try:
                    if not ref or CF.CFGetTypeID(ref) != CF.CFStringGetTypeID():
                        return ""
                    buf = ctypes.create_string_buffer(1024)
                    if CF.CFStringGetCString(ref, buf, 1024, UTF8):
                        return buf.value.decode("utf-8", "replace")
                    return ""
                except Exception:
                    return ""

            def pt(ref, kind: int):
                try:
                    if not ref:
                        return None
                    p = _Point()
                    if AS.AXValueGetValue(ref, kind, ctypes.byref(p)):
                        return (p.x, p.y)
                    return None
                except Exception:
                    return None

            def release(ref) -> None:
                try:
                    if ref:
                        CF.CFRelease(ref)
                except Exception:
                    pass

            def array_items(ref) -> List[Any]:
                try:
                    if not ref or CF.CFGetTypeID(ref) != CF.CFArrayGetTypeID():
                        return []
                    return [CF.CFArrayGetValueAtIndex(ref, i) for i in range(CF.CFArrayGetCount(ref))]
                except Exception:
                    return []

            self._core = {"ctypes": ctypes, "AS": AS, "CF": CF, "attr": attr, "text": text,
                          "pt": pt, "release": release, "array_items": array_items}
        except Exception:
            return None
        return self._core

    def trusted(self) -> bool:
        try:
            if sys.platform != "darwin":
                return False
            core = self._lib()
            if not core:
                return False
            return bool(core["AS"].AXIsProcessTrusted())
        except Exception:
            return False

    def front_app(self) -> Optional[Tuple[int, str]]:
        try:
            if sys.platform != "darwin":
                return None
            import os
            import re
            import subprocess
            listing = subprocess.run(["lsappinfo", "visibleProcessList"], capture_output=True,
                                     text=True, timeout=3).stdout or ""
            for tok in listing.split():
                m = re.search(r"ASN:0x[0-9a-fA-F]+-0x[0-9a-fA-F]+", tok)
                if not m:
                    continue
                asn = m.group(0)
                info = subprocess.run(["lsappinfo", "info", "-only", "pid", "-only", "name", asn],
                                      capture_output=True, text=True, timeout=3).stdout or ""
                pm = re.search(r"pid = (\d+)", info)
                if not pm:
                    continue
                pid = int(pm.group(1))
                nm = re.search(r'name="([^"]*)"', info)
                if nm:
                    name = nm.group(1)
                else:
                    nm = re.search(r'"([^"]*)"', info)
                    name = nm.group(1) if nm else ""
                if pid == os.getpid() or pid in self.skip_pids or name in self.skip_names:
                    continue
                return pid, name
            return None
        except Exception:
            return None

    def elements(self) -> List[Dict[str, Any]]:
        self.last_ms = 0.0
        self.last_app = ""
        try:
            if sys.platform != "darwin":
                return []
            core = self._lib()
            if not core:
                return []
            if not core["AS"].AXIsProcessTrusted():
                return []
            found = self.front_app()
            if not found:
                return []
            pid, app_name = found
            self.last_app = app_name
            t0 = time.perf_counter()
            ctypes = core["ctypes"]
            AS = core["AS"]
            attr = core["attr"]
            text = core["text"]
            pt = core["pt"]
            release = core["release"]
            array_items = core["array_items"]
            els: List[Dict[str, Any]] = []
            deadline = t0 + float(self.budget_s)
            try:
                app = AS.AXUIElementCreateApplication(int(pid))
                if not app:
                    return []
                try:
                    AS.AXUIElementSetMessagingTimeout(app, ctypes.c_float(0.5))

                    def name_of(node) -> str:
                        for aname in ("AXTitle", "AXDescription", "AXPlaceholderValue"):
                            ref = attr(node, aname)
                            val = text(ref)
                            release(ref)
                            if val:
                                return val
                        ref = attr(node, "AXValue")
                        val = text(ref)
                        release(ref)
                        return val if (val and len(val) <= 60) else ""

                    def walk(node, depth: int, dialog: str = "") -> None:
                        if node is None or depth > self.max_depth:
                            return
                        if len(els) >= self.max_count or time.perf_counter() > deadline:
                            return
                        role_ref = attr(node, "AXRole")
                        role = text(role_ref)
                        release(role_ref)
                        sub_ref = attr(node, "AXSubrole")
                        sub = text(sub_ref)
                        release(sub_ref)
                        here = dialog
                        if role in DIALOG_ROLES or sub in DIALOG_SUBROLES:
                            here = _collect_dialog(node, attr, text, release, array_items, deadline)
                        if role in INTERACTIVE:
                            pos_ref = attr(node, "AXPosition")
                            pos = pt(pos_ref, 1)
                            release(pos_ref)
                            size_ref = attr(node, "AXSize")
                            size = pt(size_ref, 2)
                            release(size_ref)
                            if pos and size and size[0] > 0 and size[1] > 0:
                                cx = pos[0] + size[0] / 2.0
                                cy = pos[1] + size[1] / 2.0
                                if cy >= 0:
                                    els.append({"role": role, "name": name_of(node),
                                                "x": int(cx), "y": int(cy),
                                                "w": int(size[0]), "h": int(size[1]),
                                                "dialog": here})
                        kids_ref = attr(node, "AXChildren")
                        if kids_ref:
                            for kid in array_items(kids_ref):
                                if len(els) >= self.max_count or time.perf_counter() > deadline:
                                    break
                                walk(kid, depth + 1, here)
                            release(kids_ref)

                    win = attr(app, "AXFocusedWindow")
                    if win:
                        walk(win, 0)
                        release(win)
                    else:
                        wins = attr(app, "AXWindows")
                        items = array_items(wins)
                        if items:
                            walk(items[0], 0)
                        release(wins)
                    menubar = attr(app, "AXMenuBar")
                    if menubar:
                        if len(els) < self.max_count and time.perf_counter() <= deadline:
                            walk(menubar, 0)
                        release(menubar)
                finally:
                    release(app)
            finally:
                self.last_ms = round((time.perf_counter() - t0) * 1000.0, 1)
            return els
        except Exception:
            return []

    def window_rects(self) -> List[List[int]]:
        """Front app's AXWindows as [[x, y, w, h], ...] in screen points (minimised / 0-size skipped)."""
        try:
            if sys.platform != "darwin":
                return []
            core = self._lib()
            if not core:
                return []
            if not core["AS"].AXIsProcessTrusted():
                return []
            found = self.front_app()
            if not found:
                return []
            pid, _app_name = found
            ctypes = core["ctypes"]
            AS = core["AS"]
            CF = core["CF"]
            attr = core["attr"]
            pt = core["pt"]
            release = core["release"]
            array_items = core["array_items"]
            try:
                CF.CFBooleanGetValue.argtypes = [ctypes.c_void_p]
                CF.CFBooleanGetValue.restype = ctypes.c_bool
            except Exception:
                pass
            app = AS.AXUIElementCreateApplication(int(pid))
            if not app:
                return []
            rects: List[List[int]] = []
            try:
                try:
                    AS.AXUIElementSetMessagingTimeout(app, ctypes.c_float(0.5))
                except Exception:
                    pass
                wins_ref = attr(app, "AXWindows")
                if not wins_ref:
                    return []
                try:
                    for win in array_items(wins_ref):
                        if not win:
                            continue
                        min_ref = attr(win, "AXMinimized")
                        minimized = False
                        try:
                            if min_ref:
                                minimized = bool(CF.CFBooleanGetValue(min_ref))
                        except Exception:
                            minimized = False
                        finally:
                            release(min_ref)
                        if minimized:
                            continue
                        pos_ref = attr(win, "AXPosition")
                        pos = pt(pos_ref, 1)
                        release(pos_ref)
                        size_ref = attr(win, "AXSize")
                        size = pt(size_ref, 2)
                        release(size_ref)
                        if not pos or not size or size[0] <= 0 or size[1] <= 0:
                            continue
                        rects.append([int(round(pos[0])), int(round(pos[1])),
                                      int(round(size[0])), int(round(size[1]))])
                finally:
                    release(wins_ref)
            finally:
                release(app)
            return rects
        except Exception:
            return []

    def focused(self) -> Optional[Dict[str, Any]]:
        try:
            if sys.platform != "darwin":
                return None
            core = self._lib()
            if not core:
                return None
            if not core["AS"].AXIsProcessTrusted():
                return None
            found = self.front_app()
            if not found:
                return None
            pid, app_name = found
            ctypes = core["ctypes"]
            AS = core["AS"]
            attr = core["attr"]
            text = core["text"]
            release = core["release"]
            app = AS.AXUIElementCreateApplication(int(pid))
            if not app:
                return None
            try:
                try:
                    AS.AXUIElementSetMessagingTimeout(app, ctypes.c_float(0.5))
                except Exception:
                    pass
                ref = attr(app, "AXFocusedUIElement")
                if not ref:
                    return None
                try:
                    role_ref = attr(ref, "AXRole")
                    role = text(role_ref)
                    release(role_ref)
                    name = ""
                    for aname in ("AXTitle", "AXDescription", "AXPlaceholderValue"):
                        nref = attr(ref, aname)
                        val = text(nref)
                        release(nref)
                        if val:
                            name = val
                            break
                    if not name:
                        vref = attr(ref, "AXValue")
                        val = text(vref)
                        release(vref)
                        if val and len(val) <= 60:
                            name = val
                    # M37e2: nearest sheet/dialog ancestor (AXParent, up to 12 levels)
                    dialog = ""
                    array_items = core["array_items"]
                    deadline = time.perf_counter() + float(self.budget_s)
                    parents: List[Any] = []
                    cur = ref
                    try:
                        # 12-16 real-Mac finding: in a Finder "Delete 5 files?" dialog the focused element IS the
                        # dialog window, so the walk must check the focused node itself before its parents
                        # (otherwise Return pressed the default OK without a yes).
                        if _is_dialog(ref, attr, text, release):
                            dialog = _collect_dialog(ref, attr, text, release, array_items, deadline)
                        for _ in range(0 if dialog else 12):
                            pref = attr(cur, "AXParent")
                            if not pref:
                                break
                            parents.append(pref)
                            if _is_dialog(pref, attr, text, release):
                                dialog = _collect_dialog(pref, attr, text, release, array_items, deadline)
                                break
                            cur = pref
                    finally:
                        for pref in parents:
                            release(pref)
                    return {"app": app_name, "role": role, "name": name, "dialog": dialog}
                finally:
                    release(ref)
            finally:
                release(app)
        except Exception:
            return None


def register_ax_tools(registry: Any, ax: Any) -> None:
    import asyncio
    from sentinel_orchestrator import Capability, RiskLevel, ToolSpec

    async def screen_elements(payload: Any) -> Dict[str, Any]:
        def work() -> Dict[str, Any]:
            try:
                elements = ax.elements() or []
                out: Dict[str, Any] = {"ok": True, "app": ax.last_app, "count": len(elements),
                                       "ms": ax.last_ms, "table": format_table(elements)}
                if not elements:
                    out["hint"] = "no accessible controls in this app; use screen_find (vision) instead"
                return out
            except Exception as exc:
                return {"ok": False, "error": str(exc)}
        return await asyncio.to_thread(work)

    registry.register(ToolSpec("screen_elements", screen_elements, RiskLevel.LOW, Capability.NONE))
