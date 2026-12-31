"""Link overhead: the same call made directly in Python and through the stdio MCP server (same table, same process kind).
Fake control table (no real AX: macOS has not granted this shell Accessibility, and no grant is made here)."""
import json, os, statistics, subprocess, sys, tempfile, time
HERE = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, HERE)
os.environ["SKYDIVE_FAKE"] = f = os.path.join(tempfile.mkdtemp(), "t.json")
names = ["Save", "Save", "Open", "Close", "Cancel", "Next", "Back", "Help", "Send", "Delete", "\u0a38\u0a47\u0a35 \u0a15\u0a30\u0a4b", "\u0a2d\u0a47\u0a1c\u0a4b"] + [f"Item {i}" for i in range(28)]
json.dump([{"role": "AXButton", "name": n, "x": 20 + (i % 5) * 120, "y": 20 + (i // 5) * 40, "w": 100, "h": 30} for i, n in enumerate(names)], open(f, "w"))
import skydive_mcp as m
sd = m.build_fake()
N = int(sys.argv[1]) if len(sys.argv) > 1 else 200
env = dict(os.environ, PYTHONDONTWRITEBYTECODE="1")
p = subprocess.Popen([sys.executable, os.path.join(HERE, "skydive_mcp.py")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, env=env)
def rpc(name, args, i=[0]):
    i[0] += 1
    p.stdin.write(json.dumps({"jsonrpc": "2.0", "id": i[0], "method": "tools/call", "params": {"name": name, "arguments": args}}) + "\n"); p.stdin.flush()
    return json.loads(p.stdout.readline())
rpc("sky_parse", {"said": "x"})
def q(a, pc): a = sorted(a); return a[min(len(a) - 1, int(pc * len(a)) - 1 if pc < 1 else len(a) - 1)]
def run(fn):
    a = []
    for _ in range(N):
        t = time.perf_counter(); fn(); a.append((time.perf_counter() - t) * 1000)
    return q(a, .5), q(a, .95)
cases = [("parse a command", lambda: sd.parse("scroll down"), lambda: rpc("sky_parse", {"said": "scroll down"})),
         ("read controls (40)", lambda: sd.controls(), lambda: rpc("sky_controls", {})),
         ("find by name", lambda: sd.find("help"), lambda: rpc("sky_find", {"target": "help"}))]
print(f"runs per cell: {N}\n| case | direct p50 | direct p95 | MCP p50 | MCP p95 | added p50 |\n|---|---|---|---|---|---|")
worst = 0
for name, d, via in cases:
    a, b = run(d); c, e = run(via); worst = max(worst, c - a)
    print(f"| {name} | {a:.3f} ms | {b:.3f} ms | {c:.3f} ms | {e:.3f} ms | {c - a:.3f} ms |")
print("link adds <= 10 ms p50:", "PASS" if worst <= 10 else "FAIL", f"(worst {worst:.3f} ms)")
p.stdin.close(); p.wait(timeout=5)
