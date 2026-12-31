"""Tests for the real-switch mode of migrate-from-openmausbot.py, on a made-up data folder only.
Run: python3 -m unittest scripts/test_switch_from_openmausbot.py -v   (macOS: the copy uses APFS clones)"""
import hashlib, json, os, socket, sqlite3, subprocess, sys, tempfile, unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("migrate-from-openmausbot.py")
HOME = str(Path.home())
SECRET = "sk-FIXTURE-secret-value-123456"
BOT = "bot-1"


def run(*args, ok=None):
    p = subprocess.run([sys.executable, str(SCRIPT), *map(str, args)], capture_output=True, text=True)
    if ok is not None:
        assert (p.returncode == 0) == ok, f"{args}\nrc={p.returncode}\n{p.stdout[-1500:]}\n{p.stderr[-800:]}"
    return p


def dead_pid():
    q = subprocess.Popen(["true"]); q.wait(); return q.pid


def make_db(path, sql):
    c = sqlite3.connect(path); c.executescript(sql); c.commit(); c.close()


def build_fixture(root, lease_pid):
    src, tasks = root / "old-omb", root / "old-kd"
    for d in (src, tasks):
        d.mkdir(mode=0o700)
    w = lambda p, t, mode=0o600: (p.parent.mkdir(parents=True, exist_ok=True), p.write_text(t), os.chmod(p, mode))
    j = lambda o: json.dumps(o)
    soul = f"Work in {HOME}/.openmausbot/workspaces/{BOT}"
    w(src / "bots.json", j([{"id": BOT, "soul": soul, "soulHash": "x", "tasks": [{"id": "t1"}, {"id": "t2"}]}]))
    w(src / "bots" / BOT / "SOUL.md", soul)
    w(src / "workspaces" / BOT / "MEMORY.md", "memory ~/.openmausbot/x\n")
    w(src / "workspaces" / BOT / "skills" / "s" / "SKILL.md", "skill\n")
    w(src / "config.json", j({"instances": {"claude": {"environment": {"ANTHROPIC_API_KEY": SECRET, "MODE": "x"}}},
        "mcpServers": {"a": {"type": "stdio", "enabled": True, "env": {"TOKEN": "tok-abcdef-123"}}, "b": {"type": "stdio", "enabled": False}},
        "automaticRecovery": {"enabled": True}, "doneGate": {}, "turnBudget": {}}))
    w(src / "routines.json", j({"version": 1, "routines": [
        {"id": "r1", "enabled": True, "prompt": f"check {HOME}/.khalsadarbar/a"}, {"id": "r2", "enabled": True, "prompt": "b"},
        {"id": "r3", "enabled": False, "prompt": "c"}]}))
    w(src / "routine-checks.json", j({"version": 1, "routines": {"r1": {"mailCursor": 5, "judged": ["a", "b"]}}}))
    w(src / "routine-skip-gate.json", j({"enabled": True}))
    w(src / "waits.json", j({"version": 1, "waits": [{"id": "w"}]}))
    w(src / "bot-api.json", j({"bots": [{"id": "api"}]}))
    w(src / "telegram-bridge.env", f"TELEGRAM_TOKEN={SECRET}\n"); w(src / "browser-engine-key", SECRET)
    w(src / "hook-tokens" / "h", SECRET); w(src / "github" / "git-credential", "#!/bin/sh\n", 0o700)
    w(src / "attachment-names.key", SECRET); w(src / "attachments" / "f.txt", "att\n", 0o644)
    w(src / "agent-browser-profiles" / "p1" / "Cookies", "cookies"); w(src / "agent-browser-profiles" / "p2" / "Cookies", "c2")
    w(src / "checkpoints" / BOT / "c", "ck"); w(src / "tools" / "agent-browser" / "bin", "tool", 0o755)
    w(src / "providers" / "ai-checks.json", "{}"); w(src / "live-build" / "projects.json", "[]"); w(src / "native" / "t.ndjson", "{}\n")
    w(src / "browser" / "chrome-launcher.sh", "#!/bin/sh\n", 0o755); w(src / "environment-id", "env-1\n")
    w(src / "backups" / "memlog", "m"); w(src / "backups-20261224" / "x.bak", "m"); w(src / "always-allow-recovered" / "a", "")
    w(src / "handoffs" / "h.md", "h"); [w(src / n, "{}") for n in ("handed-people.json", "handed-turn-people.json", "handoff-files.json",
        "handoff-lines.json", "limit-holds.json", "limit-notices.json", "limit-takeover-holds.json", "limit-failovers.json", "sign-in-resume.json")]
    w(src / "config.json.bak-old", j({"k": "v"}))
    w(src / "sessions.json", "{}"); w(src / "sessions.json.open", "open"); w(src / "listen-url.json", j({"pid": lease_pid}))
    w(src / "openmausbot-server.lease", j({"version": 1, "pid": lease_pid, "host": socket.gethostname()}))
    w(src / "registry.db", "not a real index")
    make_db(src / "messages.db", """create table messages(id); create table thread_state(id); create table command_receipts(id);
      create table chat_followups(id); create table memory_files(bot_id,path,text,search_text);
      create virtual table memory_fts using fts5(text);
      insert into messages values(1),(2),(3); insert into chat_followups values(1);
      insert into memory_files values('bot-1','MEMORY.md','see ~/.openmausbot/x','see ~/.openmausbot/x');""")
    make_db(src / "runtime.db", """create table assignments(id,status,finished_at); create table assignment_events(id); create table inbox(id,delivered_at);
      insert into assignments values(1,'running',null),(2,'completed',5); insert into inbox values(1,null);""")
    make_db(src / "bursts.db", "create table b(x); insert into b values(1),(2);")
    os.chmod(src / "messages.db", 0o600)
    w(tasks / "task-workspaces" / "t1" / "note.md", "n"); w(tasks / "scorecard.json", "{}")
    os.symlink(f"{HOME}/.khalsadarbar/task-workspaces/t1/note.md", tasks / "task-workspaces" / "t1" / "link")
    w(tasks / "only-here.json", "{}")
    return src, tasks


@unittest.skipUnless(sys.platform == "darwin", "APFS clones (cp -c)")
class SwitchTests(unittest.TestCase):
    def setUp(self):
        self.t = tempfile.TemporaryDirectory(); self.root = Path(self.t.name)
        self.src, self.tasks = build_fixture(self.root, dead_pid()); self.dest = self.root / "new-seva"

    def tearDown(self):
        self.t.cleanup()

    def args(self, cmd, *extra):
        return [cmd, "--src", self.src, "--tasks", self.tasks, "--dest", self.dest, *extra]

    def sw(self, *extra):
        return run(*self.args("switch", *extra), ok=True)

    def routines(self):
        return {x["id"]: x["enabled"] for x in json.loads((self.dest / "routines.json").read_text())["routines"]}

    def test_every_skip_entry_has_a_decision(self):
        sys.path.insert(0, str(SCRIPT.parent))
        import importlib.util
        spec = importlib.util.spec_from_file_location("m", SCRIPT); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m)
        self.assertEqual(set(m.SKIP) - set(m.SWITCH_DECISIONS), set())
        self.assertTrue(all(w for _, w in m.SWITCH_DECISIONS.values()))

    def test_databases_left_by_a_clean_quit_are_read(self):
        # Quitting removes -wal and -shm but the file stays in WAL mode: a plain read-only open then fails.
        import sqlite3
        f = self.src / "runtime.db"
        c = sqlite3.connect(f); c.execute("pragma journal_mode=wal"); c.execute("create table t2(a)"); c.execute("insert into t2 values(7)"); c.commit(); c.close()
        for x in ("-wal", "-shm"):
            Path(f"{f}{x}").unlink(missing_ok=True)
        self.sw()
        self.assertEqual(sqlite3.connect(self.dest / "runtime.db").execute("select a from t2").fetchall(), [(7,)])
        self.assertTrue(json.loads(run(*self.args("switch-verify"), ok=True).stdout)["ok"])

    def test_a_variable_name_in_the_report_is_not_a_leak(self):
        f = self.src / "config.json"; c = json.loads(f.read_text())
        c.setdefault("instances", {})["local"] = {"config": {"apiKeyEnv": "MADE_UP_LOCAL_KEY"}, "environment": {"MADE_UP_LOCAL_KEY": "made-up-value-123"}}
        f.write_text(json.dumps(c))
        self.sw()
        out = json.loads(run(*self.args("switch-verify"), ok=True).stdout)
        self.assertTrue(out["checks"]["report_has_no_secret_values"]["pass"])
        r = next(self.root.glob("*switch-report.json")); r.write_text(r.read_text().replace("{", '{"x": "made-up-value-123",', 1))
        self.assertFalse(json.loads(run(*self.args("switch-verify")).stdout)["checks"]["report_has_no_secret_values"]["pass"])

    def test_refuses_while_openmausbot_runs(self):
        (self.src / "openmausbot-server.lease").write_text(json.dumps({"pid": os.getpid(), "host": socket.gethostname()}))
        p = run(*self.args("switch")); self.assertEqual(p.returncode, 2); self.assertIn("running", p.stderr)
        self.assertFalse(self.dest.exists())
        p = run(*self.args("switch", "--dry-run")); self.assertEqual(p.returncode, 2)  # lists, but flags the blocker
        self.assertIn("blockers", p.stdout)

    def test_refuses_nonempty_destination(self):
        self.dest.mkdir(); (self.dest / "x").write_text("1")
        p = run(*self.args("switch")); self.assertEqual(p.returncode, 2); self.assertIn("not empty", p.stderr)
        self.assertEqual([x.name for x in self.dest.iterdir()], ["x"])

    def test_dry_run_changes_nothing_and_lists_everything(self):
        p = run(*self.args("switch", "--dry-run"), ok=True); plan = json.loads(p.stdout)
        self.assertFalse(self.dest.exists()); self.assertEqual(plan["blockers"], [])
        names = {e["name"]: e for e in plan["entries"]}
        for n in ("routine-checks.json", "agent-browser-profiles", "checkpoints", "tools", "only-here.json"):
            self.assertIn(names[n]["decision"], ("copy", "copy-from-tasks"))
        for n in ("openmausbot-server.lease", "listen-url.json", "sessions.json", "registry.db"):
            self.assertEqual(names[n]["decision"], "skip"); self.assertTrue(names[n]["why"])
        self.assertEqual(plan["routines"], {"total": 3, "enabledInSource": 2, "enabledAfterSwitch": 2, "pausedByFlag": False})
        self.assertIn("instances.claude.environment.ANTHROPIC_API_KEY", plan["secretsCarriedByName"])
        self.assertEqual([r for r in plan["reSignIn"] if "profile" in r], [])  # not tied to an app: they come along
        self.assertTrue(any("Connected apps" in r for r in plan["reSignIn"]))
        self.assertNotIn(SECRET, p.stdout)

    def test_switch_then_verify_and_keeps_states_and_secrets(self):
        p = self.sw(); self.assertNotIn(SECRET, p.stdout + p.stderr); self.assertNotIn("tok-abcdef-123", p.stdout + p.stderr)
        self.assertEqual(self.routines(), {"r1": True, "r2": True, "r3": False})
        c = json.loads((self.dest / "config.json").read_text())
        self.assertEqual(c["mcpServers"]["a"]["enabled"], True); self.assertEqual(c["mcpServers"]["b"]["enabled"], False)
        self.assertEqual(c["instances"]["claude"]["environment"]["ANTHROPIC_API_KEY"], SECRET)  # carried, not stripped
        for n in ("config.json", "telegram-bridge.env", "browser-engine-key", "messages.db", "attachment-names.key"):
            self.assertEqual(oct((self.dest / n).stat().st_mode & 0o777), oct((self.src / n).stat().st_mode & 0o777), n)
        for n in ("openmausbot-server.lease", "listen-url.json", "sessions.json", "registry.db"):
            self.assertFalse((self.dest / n).exists(), n)
        for n in ("routine-checks.json", "config.json.bak-old", "only-here.json"):
            self.assertTrue((self.dest / n).exists(), n)
        self.assertEqual((self.dest / "agent-browser-profiles" / "p1" / "Cookies").read_text(), "cookies")
        self.assertNotIn(".openmausbot", (self.dest / "workspaces" / BOT / "MEMORY.md").read_text())
        self.assertEqual(sqlite3.connect(self.dest / "runtime.db").execute("select count(*) from assignments where status='running'").fetchone()[0], 1)
        v = run(*self.args("switch-verify"), ok=True); out = json.loads(v.stdout)
        self.assertTrue(out["ok"], out); self.assertEqual(out["checks"]["routine_states"]["detail"]["enabledInDest"], 2)
        print("\n  verify counts:", json.dumps({k: out["checks"][k].get("detail") for k in ("counts", "checksums", "databases", "permissions", "routine_states")}))

    def test_pause_routines_then_resume(self):
        self.sw("--pause-routines"); self.assertEqual(self.routines(), {"r1": False, "r2": False, "r3": False})
        c = json.loads((self.dest / "config.json").read_text()); self.assertTrue(c["mcpServers"]["a"]["enabled"])  # tool servers keep state
        out = json.loads(run(*self.args("switch-verify"), ok=True).stdout); self.assertEqual(out["checks"]["routine_states"]["detail"]["pausedByFlag"], 2)
        run("resume-routines", "--dest", self.dest, ok=True); self.assertEqual(self.routines(), {"r1": True, "r2": True, "r3": False})
        self.assertTrue(json.loads(run(*self.args("switch-verify"), ok=True).stdout)["ok"])
        self.assertEqual(run("resume-routines", "--dest", self.dest).returncode, 1)  # not twice

    def test_source_is_only_read(self):
        def snap():
            return sorted((str(p), p.lstat().st_size, p.lstat().st_mtime_ns) for p in self.src.rglob("*"))
        before = snap(); self.sw(); self.assertEqual(before, snap())

    def test_verify_catches_damage(self):
        self.sw()
        cases = {
            "content": lambda: (self.dest / "workspaces" / BOT / "skills" / "s" / "SKILL.md").write_text("changed\n"),
            "missing": lambda: (self.dest / "checkpoints" / BOT / "c").unlink(),
            "perm": lambda: os.chmod(self.dest / "config.json", 0o644),
            "routine": lambda: self._flip_routine(),
            "mcp": lambda: self._flip_mcp(),
            "db": lambda: sqlite3.connect(self.dest / "messages.db").execute("insert into messages values(9)").connection.commit(),
        }
        for name, damage in cases.items():
            with self.subTest(name):
                self.setUp() if False else None
                damage(); p = run(*self.args("switch-verify")); self.assertEqual(p.returncode, 1, name)
                self.tearDown(); self.setUp(); self.sw()

    def _flip_routine(self):
        f = self.dest / "routines.json"; j = json.loads(f.read_text()); j["routines"][2]["enabled"] = True; f.write_text(json.dumps(j))

    def _flip_mcp(self):
        f = self.dest / "config.json"; j = json.loads(f.read_text()); j["mcpServers"]["b"]["enabled"] = True; f.write_text(json.dumps(j)); os.chmod(f, 0o600)

    def test_test_copy_mode_unchanged(self):
        run("migrate", "--src", self.src, "--tasks", self.tasks, "--dest", self.dest, ok=True)
        self.assertFalse((self.dest / "agent-browser-profiles").exists())
        self.assertFalse((self.dest / "routine-checks.json").exists())
        self.assertEqual(self.routines(), {"r1": False, "r2": False, "r3": False})
        c = json.loads((self.dest / "config.json").read_text())
        self.assertNotIn("ANTHROPIC_API_KEY", c["instances"]["claude"]["environment"])
        v = run("verify", "--src", self.src, "--tasks", self.tasks, "--dest", self.dest)
        failed = [k for k, x in json.loads(v.stdout)["checks"].items() if not x["pass"]]
        self.assertEqual(failed, [], v.stdout[-800:])


if __name__ == "__main__":
    unittest.main()
