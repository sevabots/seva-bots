"""7 Live M37b — measure every screen action: where does the time go? (lever #7, after freefall's six clocks)

Every ScreenController action (find, click, type, key, scroll) is timed in phases and written as one JSON line, so
`summary()` can say e.g. "find: capture p50 180 ms, model p50 3100 ms, parse 0.1 ms". Later speed levers are judged
by these numbers (before/after).

PHASES = ("ax", "capture", "model", "parse", "dispatch")

ActionTimer(action, now=time.monotonic)
  action: "find" | "click" | "type" | "key" | "scroll" (any string is accepted).
  now: a function returning seconds (monotonic); tests pass a fake.
  The timer starts at construction (t0 = now()).
  phase(name) -> context manager. Time spent inside is ADDED (milliseconds) to phases[name]; entering the same phase
      again adds more (e.g. two model attempts). Unknown names are allowed. Exceptions inside still record the time
      and are re-raised.
  note(**fields)   remember extra fields for the record (later values overwrite earlier ones).
  finish(ok, error="") -> dict, the record:
      {"action": action, "ok": bool(ok), "error": error, "total_ms": round((now() - t0) * 1000, 1),
       "phases": {name: round(ms, 1) for every phase entered, in the order first entered}, **notes}
      finish() may be called once; a second call returns the same dict without changing it.

Clock7Log(path)
  path: a JSONL file (parent folders are created on first write).
  write(record)   append json.dumps(record, ensure_ascii=False) + "\n".
  read() -> list[dict]   every valid JSON line in order; blank or broken lines are skipped; missing file -> [].

summary(records) -> dict
  {action: {"n": count, "ok": count of ok records,
            "total": stats(total_ms values), phase: stats(that phase's values) for every phase seen for that action}}
  stats(values) -> {"n": len, "p50": median, "p95": nearest-rank 95th percentile, "max": max}, all floats rounded to 1;
  nearest-rank: sorted values, index = ceil(0.95 * n) - 1. p50 = statistics.median.
  Records without "action" are ignored.

format_table(summ) -> str
  One header line then one line per action (sorted by action name):
  "action  n  ok  total_p50  total_p95  ax_p50  capture_p50  model_p50  parse_p50  dispatch_p50"
  (M37e: PHASES = ("ax", "capture", "model", "parse", "dispatch"); one "<phase>_p50" column per phase, in that order)
  (M37k: PHASES = ("instant", "ax", "capture", "model", "parse", "dispatch"); instant_p50 comes first)
  numbers formatted with no decimals; a phase never seen for that action shows "-".
  Columns are separated by two or more spaces (alignment is free).
"""
from __future__ import annotations

import contextlib
import json
import math
from pathlib import Path
import statistics
import time
from typing import Any, Callable, Dict, List, Optional

PHASES = ("instant", "ax", "capture", "model", "parse", "dispatch")


class ActionTimer:
    def __init__(self, action: str, now: Callable[[], float] = time.monotonic) -> None:
        self._action = action
        self._now = now
        self._t0 = now()
        self._phases: Dict[str, float] = {}
        self._notes: Dict[str, Any] = {}
        self._record: Optional[Dict[str, Any]] = None

    @contextlib.contextmanager
    def phase(self, name: str):
        start = self._now()
        try:
            yield
        finally:
            elapsed_ms = (self._now() - start) * 1000.0
            self._phases[name] = self._phases.get(name, 0.0) + elapsed_ms

    def note(self, **fields: Any) -> None:
        self._notes.update(fields)

    def finish(self, ok: bool, error: str = "") -> Dict[str, Any]:
        if self._record is not None:
            return self._record
        total_ms = round((self._now() - self._t0) * 1000.0, 1)
        phases = {name: round(ms, 1) for name, ms in self._phases.items()}
        record: Dict[str, Any] = {
            "action": self._action,
            "ok": bool(ok),
            "error": error,
            "total_ms": total_ms,
            "phases": phases,
        }
        record.update(self._notes)
        self._record = record
        return self._record


class Clock7Log:
    def __init__(self, path) -> None:
        self.path = Path(path)

    def write(self, record: Dict[str, Any]) -> None:
        try:
            from live7.redact7 import redact_obj
            record = redact_obj(record)
        except Exception:
            pass
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self.path.open("a", encoding="utf-8") as fh:
            fh.write(json.dumps(record, ensure_ascii=False) + "\n")

    def read(self) -> List[Dict[str, Any]]:
        if not self.path.exists():
            return []
        records: List[Dict[str, Any]] = []
        with self.path.open("r", encoding="utf-8") as fh:
            for line in fh:
                stripped = line.strip()
                if not stripped:
                    continue
                try:
                    obj = json.loads(stripped)
                except json.JSONDecodeError:
                    continue
                if isinstance(obj, dict):
                    records.append(obj)
        return records


def _stats(values: List[float]) -> Dict[str, Any]:
    n = len(values)
    ordered = sorted(values)
    p50 = round(float(statistics.median(ordered)), 1)
    p95 = round(float(ordered[max(0, math.ceil(0.95 * n) - 1)]), 1)
    mx = round(float(ordered[-1]), 1)
    return {"n": n, "p50": p50, "p95": p95, "max": mx}


def summary(records: List[Dict[str, Any]]) -> Dict[str, Any]:
    grouped: Dict[str, List[Dict[str, Any]]] = {}
    for rec in records:
        if not isinstance(rec, dict) or "action" not in rec:
            continue
        grouped.setdefault(rec["action"], []).append(rec)

    result: Dict[str, Any] = {}
    for action, group in grouped.items():
        totals = [float(r["total_ms"]) for r in group if "total_ms" in r]
        phase_vals: Dict[str, List[float]] = {}
        for r in group:
            phases = r.get("phases")
            if isinstance(phases, dict):
                for pname, pval in phases.items():
                    phase_vals.setdefault(pname, []).append(float(pval))
        entry: Dict[str, Any] = {
            "n": len(group),
            "ok": sum(1 for r in group if r.get("ok")),
        }
        if totals:
            entry["total"] = _stats(totals)
        for pname, pvals in phase_vals.items():
            entry[pname] = _stats(pvals)
        result[action] = entry
    return result


def format_table(summ: Dict[str, Any]) -> str:
    headers = [
        "action",
        "n",
        "ok",
        "total_p50",
        "total_p95",
    ] + [f"{phase}_p50" for phase in PHASES]
    rows = [headers]
    for action in sorted(summ):
        entry = summ[action]
        total = entry.get("total")
        row = [
            str(action),
            str(entry.get("n", 0)),
            str(entry.get("ok", 0)),
            f"{total['p50']:.0f}" if total else "-",
            f"{total['p95']:.0f}" if total else "-",
        ]
        for phase in PHASES:
            pstat = entry.get(phase)
            row.append(f"{pstat['p50']:.0f}" if pstat else "-")
        rows.append(row)

    widths = [max(len(r[i]) for r in rows) for i in range(len(headers))]
    return "\n".join(
        "  ".join(cell.ljust(widths[i]) for i, cell in enumerate(row))
        for row in rows
    )
