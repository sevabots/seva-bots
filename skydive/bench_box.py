"""Same click, box off vs on (helper = a stub that reads and drops lines), fake 40-control table. python3 bench_box.py [runs]"""
import json, os, statistics, sys, tempfile, time
here = os.path.dirname(os.path.abspath(__file__)); sys.path.insert(0, here)
n = int(sys.argv[1]) if len(sys.argv) > 1 else 200
tbl = [{"role": "AXButton", "name": f"Item {i}", "x": 10 + i * 5, "y": 50 + i, "w": 40, "h": 20} for i in range(39)] + [{"role": "AXButton", "name": "Help", "x": 300, "y": 100, "w": 60, "h": 20}]
f = tempfile.NamedTemporaryFile("w", suffix=".json", delete=False); json.dump(tbl, f); f.close()
stub = tempfile.NamedTemporaryFile("w", suffix=".py", delete=False); stub.write("import sys\nfor l in sys.stdin: pass\n"); stub.close()
os.environ["SKYDIVE_FAKE"] = f.name
import skydive_mcp as m, thought
sd = m.build_fake()
def run(on):
    sd.box = thought.Box(enabled=on, lang="pa", cmd=[sys.executable, stub.name])
    for _ in range(10): sd.click("help")
    ts = []
    for _ in range(n):
        t = time.perf_counter(); r = sd.click("help"); ts.append((time.perf_counter() - t) * 1000); assert r["ok"]
    ts.sort(); return ts[len(ts) // 2], ts[int(len(ts) * .95) - 1]
for rnd in (1, 2):
    off, on = run(False), run(True)
    print(f"round {rnd}: off p50 {off[0]:.3f} p95 {off[1]:.3f} ms | on p50 {on[0]:.3f} p95 {on[1]:.3f} ms | added p50 {on[0]-off[0]:+.3f} ms  (runs {n})")
os.unlink(f.name); os.unlink(stub.name)
