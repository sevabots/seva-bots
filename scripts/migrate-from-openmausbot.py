#!/usr/bin/env python3
"""Copy an OpenMausBot data folder into a fresh SevaBots test data folder.

  migrate-from-openmausbot.py migrate --src ~/.openmausbot --tasks ~/.khalsadarbar --dest DIR
  migrate-from-openmausbot.py verify  --src ~/.openmausbot --tasks ~/.khalsadarbar --dest DIR

Rules it keeps:
  * The source folders are only read. Databases are copied with the SQLite backup API,
    everything else with APFS clones (cp -c), so a running live app is never disturbed.
  * Routines, waits, the skip gate, MCP servers and unfinished delegations are switched off
    in the copy before the app ever starts on it.
  * Every path that points into the source folders (task folders, scorecard, ~/.openmausbot,
    ~/.khalsadarbar) is repointed to DEST, so test bots cannot write into the live files.
  * Secrets (env values named key/token/secret/password, telegram bridge, browser keys,
    hook tokens) are not copied; their names are listed in the report.
  * registry.db is not copied: it is a derived index the app rebuilds from bots.json.
Python 3 standard library only. macOS (APFS) only: clones need `cp -c`.
"""
import argparse, hashlib, json, os, re, shutil, sqlite3, subprocess, sys, time
from pathlib import Path

HOME = str(Path.home())
# Top-level entries never copied: big rebuildable/installed things, secrets, live-process state, derived index.
SKIP = {
    "providers", "tools", "live-build", "native", "agent-browser-profiles", "browser", "checkpoints",
    "backups", "backups-20261224", "always-allow-recovered", "hook-tokens", "github", "telegram-bridge.env",
    "browser-engine-key", "openmausbot-server.lease", "listen-url.json", "environment-id",
    "sessions.json", "sessions.json.open", "handoffs", "handed-people.json", "handed-turn-people.json",
    "handoff-files.json", "handoff-lines.json", "limit-holds.json", "limit-notices.json",
    "limit-takeover-holds.json", "limit-failovers.json", "sign-in-resume.json", "routine-checks.json",
    "task-workspaces", "scorecard.json",  # task-workspaces and scorecard come from --tasks
    "registry.db", "registry.db-shm", "registry.db-wal",
}
DBS = ["messages.db", "runtime.db", "bursts.db"]
# Settings/instruction files whose paths are repointed. History (jsonl, events, decisions, attachments,
# message rows, task files) is deliberately left as it was written.
REPOINT_TOP = re.compile(r"^[^/]+\.json$")
REPOINT_DIRS = ["workspaces", "bots", "skill-state", "skills-library", "claude-user-skills", "codex-instructions"]
REPOINT_EXT = {".json", ".md", ".txt", ".yaml", ".yml", ".toml", ".py", ".sh", ".mjs", ".js", ".ts"}
SECRET_NAME = re.compile(r"key|token|secret|password|cookie", re.I)


def path_re():
    return re.compile(r"(?:" + re.escape(HOME) + r"|~|\$HOME|\$\{HOME\})/\.(?:khalsadarbar|openmausbot)(?![\w-])")


def make_repoint(dest):
    rx = path_re()
    return lambda text: rx.sub(lambda _m: dest, text)


def run(cmd):
    subprocess.run(cmd, check=True)


def clone(src, dst):
    """APFS clone of a file or folder (copy-on-write, no extra disk)."""
    Path(dst).parent.mkdir(parents=True, exist_ok=True)
    run(["cp", "-c", "-R", "-p", str(src), str(dst)])


def clone_missing(src, dst):
    """Overlay: add only entries missing in dst."""
    # cp -n exits 1 when it skips files that already exist: that is the point here
    r = subprocess.run(["cp", "-c", "-R", "-p", "-n", str(src) + "/.", str(dst) + "/"], capture_output=True, text=True)
    if r.returncode not in (0, 1) or (r.returncode == 1 and "not overwritten" not in r.stderr and r.stderr.strip()):
        raise RuntimeError(r.stderr[-500:])


def sha(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for b in iter(lambda: f.read(1 << 20), b""):
            h.update(b)
    return h.hexdigest()


def open_ro(p):
    """Read only. After a clean quit there is no -wal file, and a WAL database then opens read-only only as immutable."""
    idle = not Path(f"{p}-wal").exists()
    return sqlite3.connect(f"file:{p}?mode=ro" + ("&immutable=1" if idle else ""), uri=True)


def db_backup(src_db, dst_db):
    s = open_ro(src_db)
    d = sqlite3.connect(dst_db)
    s.backup(d)
    d.close(); s.close()


def eligible_repoint(dest, p):
    rel = p.relative_to(dest)
    parts = rel.parts
    if parts[0] in REPOINT_DIRS and p.suffix in REPOINT_EXT:
        return True
    return len(parts) == 1 and bool(REPOINT_TOP.match(parts[0]))


def migrate(a):
    src, tasks, dest = Path(a.src).expanduser(), Path(a.tasks).expanduser(), Path(a.dest).expanduser().resolve()
    if dest.exists() and any(dest.iterdir()):
        sys.exit(f"refusing: {dest} exists and is not empty")
    for bad in (src.resolve(), tasks.resolve(), Path(HOME, ".sevabots")):
        if dest == bad or bad in dest.parents:
            sys.exit(f"refusing: dest {dest} is inside {bad}")
    rep = make_repoint(str(dest))
    t0 = time.time()
    dest.mkdir(parents=True, mode=0o700, exist_ok=True)
    report = {"src": str(src), "tasks": str(tasks), "dest": str(dest), "startedAt": time.strftime("%F %T")}

    # 1 clone plain files and folders (databases excluded, backup files excluded)
    copied = []
    for e in sorted(src.iterdir()):
        n = e.name
        if n in SKIP or ".bak" in n or n.endswith((".db", ".db-shm", ".db-wal")):
            continue
        clone(e, dest / n); copied.append(n)
    report["copiedTop"] = copied

    # 2 databases: consistent snapshot of live WAL databases
    for db in DBS:
        if (src / db).exists():
            db_backup(src / db, dest / db)

    # 3 task folders live in --tasks (old data folder); overlay anything only the new folder has
    clone(tasks / "task-workspaces", dest / "task-workspaces")
    if (src / "task-workspaces").is_dir():
        clone_missing(src / "task-workspaces", dest / "task-workspaces")
    sc = tasks / "scorecard.json"
    clone(sc if sc.exists() else src / "scorecard.json", dest / "scorecard.json")

    # 4 repoint paths in settings and instruction files
    changed = 0
    for p in dest.rglob("*"):
        if p.is_file() and not p.is_symlink() and eligible_repoint(dest, p):
            try:
                t = p.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            n = rep(t)
            if n != t:
                p.write_text(n, encoding="utf-8"); changed += 1
    report["repointedFiles"] = changed
    # symlinks (per-thread skill mounts in task folders) must not lead back into the live folders
    links = 0
    for p in dest.rglob("*"):
        if p.is_symlink():
            tgt = os.readlink(p)
            new = rep(tgt)
            if new != tgt:
                p.unlink(); os.symlink(new, p); links += 1
    report["symlinksRepointed"] = links

    # 5 bots.json: recompute soulHash for repointed souls (the app compares it with the SOUL.md mirror)
    bp = dest / "bots.json"
    bots = json.loads(bp.read_text())
    for b in bots:
        b["soulHash"] = hashlib.sha256((b.get("soul") or "").encode()).hexdigest()
        b["soulDrift"] = False
    bp.write_text(json.dumps(bots, ensure_ascii=False, separators=(",", ":")))

    # 6 switch everything outward-facing off
    off = {}
    rp = dest / "routines.json"
    r = json.loads(rp.read_text())
    was = sum(1 for x in r["routines"] if x.get("enabled"))
    for x in r["routines"]:
        x["enabled"] = False
    rp.write_text(json.dumps(r, ensure_ascii=False, indent=2))
    off["routinesDisabled"] = was
    for name, fn in (("skipGate", "routine-skip-gate.json"),):
        f = dest / fn
        if f.exists():
            j = json.loads(f.read_text()); j["enabled"] = False; f.write_text(json.dumps(j, indent=2))
    wf = dest / "waits.json"
    if wf.exists():
        wf.write_text(json.dumps({"version": 1, "waits": []}))
    baf = dest / "bot-api.json"
    if baf.exists():
        j = json.loads(baf.read_text()); off["botApiBotsDropped"] = len(j.get("bots", [])); j["bots"] = []
        baf.write_text(json.dumps(j, indent=2))
    off["appTriggersFilePresent"] = (dest / "app-triggers.json").exists()
    cp = dest / "config.json"
    c = json.loads(cp.read_text())
    stripped = []
    for iid, inst in (c.get("instances") or {}).items():
        env = inst.get("environment") or {}
        for k in list(env):
            if SECRET_NAME.search(k):
                del env[k]; stripped.append(f"instances.{iid}.environment.{k}")
    for name, m in (c.get("mcpServers") or {}).items():
        m["enabled"] = False
        for sect in ("env", "headers"):
            for k in list((m.get(sect) or {})):
                if SECRET_NAME.search(k):
                    del m[sect][k]; stripped.append(f"mcpServers.{name}.{sect}.{k}")
    if isinstance(c.get("automaticRecovery"), dict):
        c["automaticRecovery"]["enabled"] = False  # interrupted threads must not resume on their own
    cp.write_text(json.dumps(c, ensure_ascii=False, indent=2))
    off["secretsStrippedNames"] = stripped
    off["mcpServersDisabled"] = sorted((c.get("mcpServers") or {}))
    report["off"] = off

    # 7 databases: no unfinished delegations, repoint memory index
    rt = sqlite3.connect(dest / "runtime.db")
    now = int(time.time() * 1000)
    cur = rt.execute("UPDATE assignments SET status='cancelled', finished_at=? WHERE status NOT IN ('completed','failed','cancelled')", (now,))
    report["assignmentsCancelled"] = cur.rowcount
    cur = rt.execute("UPDATE inbox SET delivered_at=? WHERE delivered_at IS NULL", (now,))
    report["inboxMarkedDelivered"] = cur.rowcount
    rt.commit(); rt.close()
    md = sqlite3.connect(dest / "messages.db")
    report["chatFollowupsDropped"] = md.execute("DELETE FROM chat_followups").rowcount  # queued follow-ups would start turns at boot
    rx = path_re()
    n = 0
    for bot_id, p, t, st in md.execute("SELECT bot_id, path, text, search_text FROM memory_files").fetchall():
        nt, ns = rep(t), rep(st) if st else st
        if (nt, ns) != (t, st):
            md.execute("UPDATE memory_files SET text=?, search_text=? WHERE bot_id=? AND path=?", (nt, ns, bot_id, p)); n += 1
    try:
        md.execute("INSERT INTO memory_fts(memory_fts) VALUES('rebuild')"); report["memoryFtsRebuilt"] = True
    except sqlite3.Error as e:
        report["memoryFtsRebuilt"] = f"failed: {e}"
    md.commit(); md.close()
    report["memoryFilesRepointed"] = n

    report["seconds"] = round(time.time() - t0, 1)
    out = dest.parent / "migration-report.json"
    out.write_text(json.dumps(report, indent=2, ensure_ascii=False))
    print(json.dumps(report, indent=2, ensure_ascii=False))


def verify(a):
    src, tasks, dest = Path(a.src).expanduser(), Path(a.tasks).expanduser(), Path(a.dest).expanduser().resolve()
    rep = make_repoint(str(dest))
    res, ok = {}, True

    def check(name, cond, detail=None):
        nonlocal ok
        res[name] = {"pass": bool(cond), **({"detail": detail} if detail is not None else {})}
        ok &= bool(cond)

    sb = json.loads((src / "bots.json").read_text()); db_ = json.loads((dest / "bots.json").read_text())
    check("bots", len(sb) == len(db_), {"src": len(sb), "dest": len(db_)})
    st = sum(len(b.get("tasks", [])) for b in sb); dt = sum(len(b.get("tasks", [])) for b in db_)
    check("threads_in_bots_json", st == dt, {"src": st, "dest": dt})

    def q(p, sql):
        # the dest copy is ours (normal open); the live source is opened read-only
        c = open_ro(p) if str(p).startswith(str(src)) else sqlite3.connect(p)
        v = c.execute(sql).fetchone()[0]; c.close(); return v
    for tb in ("messages", "thread_state", "memory_files", "command_receipts"):
        s_, d_ = q(src / "messages.db", f"select count(*) from {tb}"), q(dest / "messages.db", f"select count(*) from {tb}")
        check(f"messages.db:{tb}", abs(d_ - s_) < 50, {"src": s_, "dest": d_})  # live source may have grown
    for tb in ("assignments", "assignment_events", "inbox"):
        s_, d_ = q(src / "runtime.db", f"select count(*) from {tb}"), q(dest / "runtime.db", f"select count(*) from {tb}")
        check(f"runtime.db:{tb}", abs(d_ - s_) < 50, {"src": s_, "dest": d_})
    check("integrity", all(q(dest / d, "pragma integrity_check") == "ok" for d in DBS))
    check("no_unfinished_assignments", q(dest / "runtime.db", "select count(*) from assignments where status not in ('completed','failed','cancelled')") == 0)

    # SOUL.md mirror and bots.json soul, MEMORY.md and topic notes, skills: hash after the same repoint
    def cmp_tree(rel, exts=None):
        s_root, d_root = src / rel, dest / rel
        n = bad = 0; examples = []
        if not s_root.exists():
            return 0, 0, []
        for p in s_root.rglob("*"):
            if not p.is_file() or p.is_symlink() or ".bak" in p.name:
                continue
            if exts and p.suffix not in exts:
                continue
            d = d_root / p.relative_to(s_root)
            n += 1
            if not d.exists():
                bad += 1; examples.append(str(p.relative_to(src))); continue
            try:
                want = hashlib.sha256(rep(p.read_text("utf-8")).encode()).hexdigest() if p.suffix in REPOINT_EXT else sha(p)
            except UnicodeDecodeError:
                want = sha(p)
            if want != sha(d):
                bad += 1; examples.append(str(p.relative_to(src)))
        return n, bad, examples[:5]
    # source files change while the live app runs: a handful of newer files is expected, so report count of differing files
    for name, rel in (("SOUL.md", "bots"), ("workspaces(MEMORY.md,topic notes,skills,logs)", "workspaces"), ("skill-state", "skill-state")):
        n, bad, ex = cmp_tree(rel)
        check(name, bad <= max(3, n // 500), {"files": n, "differ_or_missing": bad, "examples": ex})
    souls = sum(1 for b in db_ if hashlib.sha256((b.get("soul") or "").encode()).hexdigest() == b.get("soulHash") and (dest / "bots" / b["id"] / "SOUL.md").read_text() == b["soul"])
    check("soul_mirror_matches_bots_json", souls == len(db_), {"matching": souls, "of": len(db_)})
    sk = lambda root: sum(1 for p in root.glob("workspaces/*/skills/**/SKILL.md"))
    check("skills_count", sk(dest) == sk(src), {"src": sk(src), "dest": sk(dest)})

    # attachments
    def count(root):
        n = s = 0
        for p in root.rglob("*"):
            if p.is_file(): n += 1; s += p.stat().st_size
        return n, s
    check("attachments", count(src / "attachments") == count(dest / "attachments"), {"src": count(src / "attachments"), "dest": count(dest / "attachments")})

    # task folders: file counts
    sn = count(tasks / "task-workspaces")[0]; dn = count(dest / "task-workspaces")[0]
    check("task_workspaces_files", dn >= sn - 50, {"src_khalsadarbar": sn, "dest": dn})

    # routines and outward switches
    r = json.loads((dest / "routines.json").read_text()); sr = json.loads((src / "routines.json").read_text())
    check("routines_count", len(r["routines"]) == len(sr["routines"]), {"src": len(sr["routines"]), "dest": len(r["routines"])})
    check("routines_all_off", all(not x["enabled"] for x in r["routines"]), {"enabled": sum(1 for x in r["routines"] if x["enabled"])})
    c = json.loads((dest / "config.json").read_text())
    check("mcp_all_off", all(m.get("enabled") is False for m in c.get("mcpServers", {}).values()))
    check("skip_gate_off", not json.loads((dest / "routine-skip-gate.json").read_text()).get("enabled", False))
    check("waits_empty", json.loads((dest / "waits.json").read_text()).get("waits") == [])
    check("no_bot_api_bots_or_triggers", json.loads((dest / "bot-api.json").read_text()).get("bots") == [] and not (dest / "app-triggers.json").exists())
    check("no_secret_files", not any((dest / n).exists() for n in ("telegram-bridge.env", "browser-engine-key", "hook-tokens", "github", "providers", "agent-browser-profiles")))
    check("automatic_recovery_off", c.get("automaticRecovery", {}).get("enabled") is False)
    check("chat_followups_empty", q(dest / "messages.db", "select count(*) from chat_followups") == 0)
    check("github_credential_helpers_absent", not (dest / "github").exists())
    check("config_keeps_doneGate_turnBudget", "doneGate" in c and "turnBudget" in c)

    # zero live paths into the source folders in settings, instructions, SOUL, MEMORY, skills, routines
    rx = re.compile(r"(?:" + re.escape(HOME) + r"|~|\$HOME)/\.(?:khalsadarbar|openmausbot)(?![\w-])")
    hits = {}
    for p in dest.rglob("*"):
        if p.is_file() and not p.is_symlink() and eligible_repoint(dest, p):
            try:
                n = len(rx.findall(p.read_text("utf-8")))
            except UnicodeDecodeError:
                continue
            if n: hits[str(p.relative_to(dest))] = n
    check("zero_live_paths_in_settings", not hits, dict(list(hits.items())[:10]))
    sym = [str(p) for p in dest.rglob("*") if p.is_symlink() and re.search(r"\.(khalsadarbar|openmausbot)(?![\w-])", os.readlink(p))]
    check("no_symlinks_into_source", not sym, sym[:5])
    # registry rows (derived) are rebuilt by the app, so bots.json is the truth for threads
    check("registry_db_absent_for_rebuild", not (dest / "registry.db").exists())

    print(json.dumps({"ok": ok, "checks": res}, indent=2, ensure_ascii=False))
    (dest.parent / "verify-report.json").write_text(json.dumps({"ok": ok, "checks": res}, indent=2, ensure_ascii=False))
    sys.exit(0 if ok else 1)


# ---------------------------------------------------------------------------------------------------------------------
# Real switch: the one-time, lossless move from OpenMausBot to Seva Bots. Separate from the test copy above, which it
# does not change. The source is only read. Nothing here prints or logs a secret VALUE, only names.
#
#   switch --src S --tasks T --dest D [--dry-run] [--pause-routines]   copy everything the new app can use
#   switch-verify --src S --tasks T --dest D [--fast]                  counts, checksums, permissions, routine states
#   resume-routines --dest D                                          after --pause-routines: put routines back as they were
# ---------------------------------------------------------------------------------------------------------------------
import socket, stat as _stat

# A decision and a reason for every entry of SKIP (the test copy's list), plus the entries only the real switch meets.
SWITCH_DECISIONS = {
    "providers": ("copy", "engine installs and engine sign-in homes; leaving them out would cost a reinstall and maybe a login"),
    "tools": ("copy", "installed helper tools (agent-browser, ACP bridges); the new app can use them as they are"),
    "live-build": ("copy", "the owner's Live Build projects: user work, not a cache"),
    "native": ("copy", "per-thread native transcripts: chat history"),
    "agent-browser-profiles": ("copy", "browser profiles with their saved sign-ins (not tied to an app's keychain key)"),
    "browser": ("copy", "browser launcher and identity"),
    "checkpoints": ("copy", "rewind history of every bot folder"),
    "backups": ("copy", "old memory-log backups, small; kept so nothing is lost"),
    "backups-20261224": ("copy", "dated patch backups, small; kept so nothing is lost"),
    "always-allow-recovered": ("copy", "owner's recovered allow rules"),
    "hook-tokens": ("copy", "hook tokens: secret, same owner-only mode, never printed"),
    "github": ("copy", "git credential helper; the new app pushes the same way"),
    "telegram-bridge.env": ("copy", "Telegram bridge settings: secret, same owner-only mode, never printed"),
    "browser-engine-key": ("copy", "browser engine key: secret, same owner-only mode, never printed"),
    "openmausbot-server.lease": ("skip", "live-process state: names the stopped OpenMausBot process; the new app takes its own lease"),
    "listen-url.json": ("skip", "live-process state: the old server's address and pid"),
    "environment-id": ("copy", "install id; the new app continues the same install on this computer"),
    "sessions.json": ("skip", "live-process state: registry of running engine sessions, rebuilt by the app"),
    "sessions.json.open": ("skip", "live-process state: 'registry is open' marker"),
    "handoffs": ("copy", "captured hand-off notes"),
    "handed-people.json": ("copy", "who each hand-off belongs to"),
    "handed-turn-people.json": ("copy", "who each handed-off turn belongs to"),
    "handoff-files.json": ("copy", "files carried by hand-offs"),
    "handoff-lines.json": ("copy", "hand-off lines"),
    "limit-holds.json": ("copy", "usage-limit holds; dated, they expire by themselves"),
    "limit-notices.json": ("copy", "usage-limit notices already sent"),
    "limit-takeover-holds.json": ("copy", "usage-limit takeover holds; dated"),
    "limit-failovers.json": ("copy", "usage-limit failover record"),
    "sign-in-resume.json": ("copy", "sign-in waits and notices"),
    "routine-checks.json": ("copy", "mail cursor and judged mail ids: without it old mail is judged again"),
    "task-workspaces": ("copy", "thread folders; taken from --tasks, plus anything only the source has"),
    "scorecard.json": ("copy", "scorecard; taken from --tasks, else the source"),
    "registry.db": ("skip", "rebuildable index: the app rebuilds it from bots.json"),
    "registry.db-shm": ("skip", "rebuildable index"),
    "registry.db-wal": ("skip", "rebuildable index"),
}
SWITCH_SKIP = {n for n, (d, _) in SWITCH_DECISIONS.items() if d == "skip"}
assert set(SKIP) <= set(SWITCH_DECISIONS), "every SKIP entry needs a switch decision"
FROM_TASKS = {"task-workspaces", "scorecard.json"}
SECRET_FILES = {"config.json", "telegram-bridge.env", "browser-engine-key", "hook-tokens", "github", "attachment-names.key"}
# Held by the macOS keychain for the OLD app (Electron safeStorage): they never live in the data folder, so cannot be copied.
REAUTH_FIXED = [
    "Seva Bots cloud account sign-in (kept in the system keychain by the app, not in the data folder)",
    "Connected apps (Gmail, YouTube, Slack...): held by the original maker's connection service, connect each once under Apps",
]


def _alive(pid):
    try:
        os.kill(int(pid), 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    except (ValueError, OverflowError):
        return False
    return True


def running_reasons(src):
    """Why OpenMausBot cannot be treated as stopped; [] when it is."""
    why = []
    lease = src / "openmausbot-server.lease"
    if lease.exists():
        try:
            o = json.loads(lease.read_text())
        except (ValueError, OSError):
            return ["the data folder lease cannot be read; delete it only if you are sure OpenMausBot is stopped"]
        if o.get("host") != socket.gethostname():
            why.append(f"the lease names another computer ({o.get('host')})")
        elif _alive(o.get("pid", 0)):
            why.append(f"OpenMausBot's server is running (process {o.get('pid')})")
    lu = src / "listen-url.json"
    if lu.exists():
        try:
            pid = json.loads(lu.read_text()).get("pid")
            if pid and _alive(pid):
                why.append(f"a server is still listening for this folder (process {pid})")
        except (ValueError, OSError):
            pass
    return why


def dest_problems(src, tasks, dest):
    bad = []
    if dest.exists() and (not dest.is_dir() or any(dest.iterdir())):
        bad.append(f"destination {dest} exists and is not empty")
    for b in (src.resolve(), tasks.resolve()):
        if dest == b or b in dest.parents or dest in b.parents:
            bad.append(f"destination {dest} overlaps {b}")
    return bad


def switch_entries(src, tasks):
    out = []
    names = {e.name for e in src.iterdir()}
    for n in sorted(names):
        if n in SWITCH_SKIP:
            out.append((n, "skip", SWITCH_DECISIONS[n][1]))
        elif n.endswith((".db-shm", ".db-wal")):
            out.append((n, "skip", "folded into the database snapshot"))
        elif n.endswith(".db"):
            out.append((n, "snapshot", "SQLite backup API: one consistent file"))
        elif n in FROM_TASKS:
            out.append((n, "copy-from-tasks", SWITCH_DECISIONS[n][1]))
        else:
            out.append((n, "copy", SWITCH_DECISIONS.get(n, ("copy", "plain file or folder the new app can use"))[1]))
    for e in sorted(tasks.iterdir()) if tasks.is_dir() else []:
        if e.name not in names and e.name not in FROM_TASKS and not e.name.endswith((".db-shm", ".db-wal")):
            out.append((e.name, "copy-from-tasks", "only the older folder has it; copied so nothing is lost"))
    return out


def tree_stats(p):
    files = size = links = 0
    if p.is_symlink():
        return 0, 0, 1
    if p.is_file():
        return 1, p.stat().st_size, 0
    for r, ds, fs in os.walk(p):
        for f in fs:
            q = Path(r, f)
            if q.is_symlink():
                links += 1
            else:
                files += 1; size += q.stat().st_size
        links += sum(1 for d in ds if Path(r, d).is_symlink())
    return files, size, links


def fingerprint(root):
    """Names, sizes and modified times of everything in root: equal before and after proves nothing was written."""
    h = hashlib.sha256(); n = 0
    for r, ds, fs in os.walk(root):
        ds.sort()
        for f in sorted(fs):
            if f.endswith(".db-shm"):
                continue  # SQLite's shared-memory index: merely reading a database touches it
            q = os.path.join(r, f); st = os.lstat(q); n += 1
            h.update(f"{os.path.relpath(q, root)}\0{st.st_size}\0{st.st_mtime_ns}\n".encode())
    return {"files": n, "sha256": h.hexdigest()}


def secret_names(cfg):
    """Paths (names only) of non-empty secret-looking values in a settings object."""
    found = []

    def walk(o, path):
        if isinstance(o, dict):
            for k, v in o.items():
                if isinstance(v, str) and v and SECRET_NAME.search(k):
                    found.append(".".join(path + [k]))
                else:
                    walk(v, path + [k])
    walk(cfg, [])
    return found


def secret_values(cfg):
    vals = []

    def walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if isinstance(v, str) and v and SECRET_NAME.search(k):
                    if not k.endswith("Env"):  # apiKeyEnv holds the NAME of a variable, and the report lists names
                        vals.append(v)
                else:
                    walk(v)
    walk(cfg)
    return [v for v in vals if len(v) >= 6]


def reauth_list(src):
    # Browser profiles are not listed: the bots' browser runs with --use-mock-keychain, so their cookies are not tied to an app.
    return list(REAUTH_FIXED)


def pausable(dest):
    """(file, key path) of every list of routines/triggers whose entries carry an 'enabled' flag."""
    out = []
    rp = dest / "routines.json"
    if rp.exists():
        out.append((rp, "routines"))
    ap = dest / "app-triggers.json"
    if ap.exists():
        j = json.loads(ap.read_text())
        for k, v in j.items():
            if isinstance(v, list) and v and all(isinstance(x, dict) for x in v) and any("enabled" in x for x in v):
                out.append((ap, k))
    return out


def report_path(a, dest):
    return Path(a.report).expanduser() if getattr(a, "report", None) else dest.parent / f"{dest.name}-switch-report.json"


def switch(a):
    src, tasks, dest = Path(a.src).expanduser(), Path(a.tasks).expanduser(), Path(a.dest).expanduser().resolve()
    blockers = running_reasons(src) + dest_problems(src, tasks, dest)
    entries = switch_entries(src, tasks)
    cfg = json.loads((src / "config.json").read_text()) if (src / "config.json").exists() else {}
    rt = json.loads((src / "routines.json").read_text()) if (src / "routines.json").exists() else {"routines": []}
    on = [x["id"] for x in rt["routines"] if x.get("enabled")]
    plan = {
        "mode": "dry-run" if a.dry_run else "switch", "src": str(src), "tasks": str(tasks), "dest": str(dest),
        "blockers": blockers,
        "entries": [{"name": n, "decision": d, "why": w, **({} if d == "skip" else dict(zip(("files", "bytes", "symlinks"), tree_stats((tasks if d == "copy-from-tasks" and not (src / n).exists() else src) / n))))} for n, d, w in entries],
        "routines": {"total": len(rt["routines"]), "enabledInSource": len(on), "enabledAfterSwitch": 0 if a.pause_routines else len(on),
                     "pausedByFlag": bool(a.pause_routines)},
        "mcpServers": {k: bool(v.get("enabled", True)) for k, v in (cfg.get("mcpServers") or {}).items()},
        "secretsCarriedByName": secret_names(cfg),
        "reSignIn": reauth_list(src),
        "databases": [n for n, d, _ in entries if d == "snapshot"],
    }
    if a.dry_run or blockers:
        print(json.dumps(plan, indent=2, ensure_ascii=False))
        if blockers:
            print("refusing: " + "; ".join(blockers), file=sys.stderr)
        sys.exit(2 if blockers else 0)

    rep = make_repoint(str(dest))
    t0 = time.time()
    before = fingerprint(src)
    dest.mkdir(parents=True, mode=0o700, exist_ok=True)
    os.chmod(dest, 0o700)
    for n, d, _ in entries:
        if d == "copy":
            clone(src / n, dest / n)
        elif d == "snapshot":
            db_backup(src / n, dest / n)
            shutil.copymode(src / n, dest / n)
        elif d == "copy-from-tasks" and n not in FROM_TASKS:
            clone(tasks / n, dest / n)
    # thread folders and scorecard come from the older folder; anything only the source has is added
    clone(tasks / "task-workspaces", dest / "task-workspaces")
    if (src / "task-workspaces").is_dir():
        clone_missing(src / "task-workspaces", dest / "task-workspaces")
    sc = tasks / "scorecard.json"
    clone(sc if sc.exists() else src / "scorecard.json", dest / "scorecard.json")

    changed = links = 0
    for p in dest.rglob("*"):
        if p.is_symlink():
            tgt = os.readlink(p); new = rep(tgt)
            if new != tgt:
                p.unlink(); os.symlink(new, p); links += 1
        elif p.is_file() and eligible_repoint(dest, p):
            try:
                t = p.read_text(encoding="utf-8")
            except UnicodeDecodeError:
                continue
            n = rep(t)
            if n != t:
                p.write_text(n, encoding="utf-8"); changed += 1
    bp = dest / "bots.json"
    bots = json.loads(bp.read_text())
    for b in bots:
        b["soulHash"] = hashlib.sha256((b.get("soul") or "").encode()).hexdigest()
        b["soulDrift"] = False
    bp.write_text(json.dumps(bots, ensure_ascii=False, separators=(",", ":")))

    paused = {}
    if a.pause_routines:
        for f, key in pausable(dest):
            j = json.loads(f.read_text())
            for x in j[key]:
                if x.get("enabled"):
                    paused.setdefault(f.name, []).append(x["id"]); x["enabled"] = False
            f.write_text(json.dumps(j, ensure_ascii=False, indent=2))
    after = fingerprint(src)
    report = {"src": str(src), "tasks": str(tasks), "dest": str(dest), "startedAt": time.strftime("%F %T"),
              "entries": plan["entries"], "repointedFiles": changed, "symlinksRepointed": links,
              "routines": plan["routines"], "pausedRoutineIds": paused, "resumed": False,
              "mcpServers": plan["mcpServers"], "secretsCarriedByName": plan["secretsCarriedByName"],
              "reSignIn": plan["reSignIn"], "sourceFingerprintBefore": before, "sourceFingerprintAfter": after,
              "sourceUnchanged": before == after, "seconds": round(time.time() - t0, 1)}
    rp = report_path(a, dest)
    rp.write_text(json.dumps(report, indent=2, ensure_ascii=False)); os.chmod(rp, 0o600)
    print(json.dumps({k: v for k, v in report.items() if k != "entries"}, indent=2, ensure_ascii=False))
    print(f"copied {sum(1 for e in plan['entries'] if e['decision'] != 'skip')} entries, skipped "
          f"{sum(1 for e in plan['entries'] if e['decision'] == 'skip')}; report: {rp}", file=sys.stderr)
    if not report["sourceUnchanged"]:
        sys.exit("WARNING: the source changed while copying; do not rely on this copy, stop OpenMausBot and start again in a new empty folder")


def resume_routines(a):
    dest = Path(a.dest).expanduser().resolve()
    rp = report_path(a, dest)
    rep_ = json.loads(rp.read_text())
    why = running_reasons(Path(rep_["src"]))
    lease = dest / "openmausbot-server.lease"
    if lease.exists():
        try:
            if _alive(json.loads(lease.read_text()).get("pid", 0)):
                why.append("Seva Bots is running on the destination: close it first (its routine file would be overwritten)")
        except ValueError:
            pass
    if why:
        sys.exit("refusing: " + "; ".join(why))
    if rep_.get("resumed"):
        sys.exit("already resumed")
    n = 0
    for fname, ids in rep_["pausedRoutineIds"].items():
        f = dest / fname
        j = json.loads(f.read_text())
        key = "routines" if fname == "routines.json" else next(k for k, v in j.items() if isinstance(v, list) and v and isinstance(v[0], dict) and "enabled" in v[0])
        for x in j[key]:
            if x["id"] in ids:
                x["enabled"] = True; n += 1
        f.write_text(json.dumps(j, ensure_ascii=False, indent=2))
    rep_["resumed"] = True
    rp.write_text(json.dumps(rep_, indent=2, ensure_ascii=False))
    print(json.dumps({"resumed": n}))


def switch_verify(a):
    src, tasks, dest = Path(a.src).expanduser(), Path(a.tasks).expanduser(), Path(a.dest).expanduser().resolve()
    rep = make_repoint(str(dest))
    rpath = report_path(a, dest)
    report = json.loads(rpath.read_text()) if rpath.exists() else {}
    res, ok = {}, True

    def check(name, cond, detail=None):
        nonlocal ok
        res[name] = {"pass": bool(cond), **({"detail": detail} if detail is not None else {})}
        ok &= bool(cond)
    entries = switch_entries(src, tasks)
    copied = [(n, d) for n, d, _ in entries if d != "skip"]
    # 1 counts, per entry
    cnt = {}
    for n, d in copied:
        if d == "snapshot":
            continue
        s_root = (tasks / n) if d == "copy-from-tasks" else src / n
        want = tree_stats(s_root); got = tree_stats(dest / n)
        if n == "task-workspaces":  # the source's own extra files are overlaid on top
            cnt[n] = {"src": want[0], "dest": got[0]}
            if got[0] < want[0]: cnt[n]["short"] = True
        else:
            cnt[n] = {"src": want[0], "dest": got[0], "symlinks": [want[2], got[2]]}
            if want[0] != got[0] or want[2] != got[2]: cnt[n]["short"] = True
    check("counts", not any(v.get("short") for v in cnt.values()), {"entries": len(cnt), "files": sum(v["dest"] for v in cnt.values()),
          "short": [k for k, v in cnt.items() if v.get("short")]})
    # 2 skipped entries really absent
    check("skipped_entries_absent", not [n for n, d, _ in entries if d == "skip" and (dest / n).exists()])
    # 3 checksums
    semantic = {"bots.json", "routines.json", "app-triggers.json"}
    hashed = sized = bad = 0; examples = []
    for n, d in copied:
        if d == "snapshot":
            continue
        s_root = (tasks / n) if d == "copy-from-tasks" else src / n
        files = [s_root] if s_root.is_file() else [Path(r, f) for r, _, fs in os.walk(s_root) for f in fs]
        for p in files:
            rel = p.relative_to(s_root.parent if s_root.is_file() else s_root.parent)
            q = dest / rel
            if p.is_symlink():
                if not q.is_symlink() or os.readlink(q) != rep(os.readlink(p)): bad += 1; examples.append(str(rel))
                continue
            if not q.is_file(): bad += 1; examples.append(str(rel)); continue
            if str(rel) in semantic and d == "copy":
                continue  # compared as data below
            if a.fast and p.stat().st_size > (16 << 20):
                sized += 1
                if p.stat().st_size != q.stat().st_size: bad += 1; examples.append(str(rel))
                continue
            try:
                want = hashlib.sha256(rep(p.read_text("utf-8")).encode()).hexdigest() if eligible_repoint(dest, q) and p.suffix in REPOINT_EXT else sha(p)
            except UnicodeDecodeError:
                want = sha(p)
            hashed += 1
            if want != sha(q): bad += 1; examples.append(str(rel))
    check("checksums", bad == 0, {"hashed": hashed, "sizeOnly": sized, "differ_or_missing": bad, "examples": examples[:5]})
    # databases: integrity and every table's row count
    dbd = {}
    for n, d in copied:
        if d == "snapshot":
            s_ = open_ro(src / n); d_ = sqlite3.connect(dest / n)
            tabs = [r[0] for r in s_.execute("select name from sqlite_master where type='table' and name not like 'sqlite_%' and sql not like 'CREATE VIRTUAL%'")]
            rows = {t: (s_.execute(f'select count(*) from "{t}"').fetchone()[0], d_.execute(f'select count(*) from "{t}"').fetchone()[0]) for t in tabs}
            dbd[n] = {"integrity": d_.execute("pragma integrity_check").fetchone()[0], "tables": len(tabs), "rows": sum(v[1] for v in rows.values()),
                      "mismatch": [t for t, v in rows.items() if v[0] != v[1]]}
            s_.close(); d_.close()
    check("databases", bool(dbd) and all(v["integrity"] == "ok" and not v["mismatch"] for v in dbd.values()), dbd)
    # 4 permissions
    modes = []
    for n, d in copied:
        s_root = (tasks / n) if d == "copy-from-tasks" else src / n
        files = [s_root] if s_root.is_file() else [Path(r, f) for r, _, fs in os.walk(s_root) for f in fs]
        for p in files:
            q = dest / p.relative_to(s_root.parent)
            if q.is_symlink() or p.is_symlink() or not q.exists(): continue
            if _stat.S_IMODE(p.stat().st_mode) != _stat.S_IMODE(q.stat().st_mode):
                # task folder overlay may legitimately come from the source file of the same name; compare only what exists
                modes.append(str(p.relative_to(s_root.parent)))
    loose = [n for n in SECRET_FILES if (dest / n).exists() and any(
        _stat.S_IMODE(x.stat().st_mode) & 0o077 for x in ([dest / n] if (dest / n).is_file() else [q for q in (dest / n).rglob("*") if q.is_file()]))
        and not any(_stat.S_IMODE(x.stat().st_mode) & 0o077 for x in ([src / n] if (src / n).is_file() else [q for q in (src / n).rglob("*") if q.is_file()]))]
    check("permissions", not modes and not loose and _stat.S_IMODE(dest.stat().st_mode) & 0o077 == 0,
          {"modeDiffers": modes[:5], "secretFilesLooserThanSource": loose, "destFolder": oct(_stat.S_IMODE(dest.stat().st_mode))})
    # 5 routines, tool servers and other outward switches
    sr = json.loads((src / "routines.json").read_text())["routines"]; dr = json.loads((dest / "routines.json").read_text())["routines"]
    paused_ids = set(report.get("pausedRoutineIds", {}).get("routines.json", [])) if not report.get("resumed") else set()
    want_state = {x["id"]: bool(x.get("enabled")) and x["id"] not in paused_ids for x in sr}
    got_state = {x["id"]: bool(x.get("enabled")) for x in dr}
    check("routine_states", want_state == got_state, {"routines": len(sr), "enabledInSource": sum(1 for x in sr if x.get("enabled")),
          "enabledInDest": sum(got_state.values()), "pausedByFlag": len(paused_ids)})
    check("routine_fields_intact", all({k: v for k, v in x.items() if k != "enabled"} == {k: v for k, v in rep_obj.items() if k != "enabled"}
          for x, rep_obj in ((a_, json.loads(rep(json.dumps(b_)))) for a_, b_ in zip(dr, sr))))
    sc_, dc_ = json.loads((src / "config.json").read_text()), json.loads((dest / "config.json").read_text())
    st = lambda c: {k: bool(v.get("enabled", True)) for k, v in (c.get("mcpServers") or {}).items()}
    check("tool_servers_states", st(sc_) == st(dc_), {"servers": len(st(dc_)), "enabled": sum(st(dc_).values())})
    for fn in ("routine-skip-gate.json", "waits.json", "bot-api.json", "app-triggers.json"):
        if (src / fn).exists():
            s_j = json.loads((src / fn).read_text()); d_j = json.loads((dest / fn).read_text()) if (dest / fn).exists() else None
            if fn == "app-triggers.json" and report.get("pausedRoutineIds", {}).get(fn) and not report.get("resumed"):
                continue
            check(f"unchanged:{fn}", json.loads(rep(json.dumps(s_j))) == d_j)
    check("bots_and_threads", len(json.loads((src / "bots.json").read_text())) == len(json.loads((dest / "bots.json").read_text())))
    # 6 repoint, source untouched, no secret value in the report
    rx = re.compile(r"(?:" + re.escape(HOME) + r"|~|\$HOME)/\.(?:khalsadarbar|openmausbot)(?![\w-])")
    hits = {}
    for p in dest.rglob("*"):
        if p.is_file() and not p.is_symlink() and eligible_repoint(dest, p):
            try: k = len(rx.findall(p.read_text("utf-8")))
            except UnicodeDecodeError: continue
            if k: hits[str(p.relative_to(dest))] = k
    check("zero_live_paths_in_settings", not hits, dict(list(hits.items())[:10]))
    if report:
        check("source_untouched", fingerprint(src) == report.get("sourceFingerprintBefore"), {"files": report["sourceFingerprintBefore"]["files"]})
        txt = rpath.read_text()
        check("report_has_no_secret_values", not any(v in txt for v in secret_values(sc_)))
    else:
        check("switch_report_present", False, str(rpath))
    out = json.dumps({"ok": ok, "checks": res}, indent=2, ensure_ascii=False)
    print(out)
    vp = dest.parent / f"{dest.name}-switch-verify.json"
    vp.write_text(out); os.chmod(vp, 0o600)
    sys.exit(0 if ok else 1)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("cmd", choices=["migrate", "verify", "switch", "switch-verify", "resume-routines"])
    ap.add_argument("--src", default="~/.openmausbot")
    ap.add_argument("--tasks", default="~/.khalsadarbar")
    ap.add_argument("--dest", required=True)
    ap.add_argument("--dry-run", action="store_true", help="switch: list everything, change nothing")
    ap.add_argument("--pause-routines", action="store_true", help="switch: start with every routine and app trigger paused")
    ap.add_argument("--fast", action="store_true", help="switch-verify: size-only check for files over 16 MB")
    ap.add_argument("--report", help="where the switch report is written/read (default: beside DEST)")
    args = ap.parse_args()
    {"migrate": migrate, "verify": verify, "switch": switch, "switch-verify": switch_verify, "resume-routines": resume_routines}[args.cmd](args)
