import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join, relative } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { LiveBuildProjectState } from "../shared/live-build.ts";
import { createLiveBuild, readyScript, toolWriteFrom, writtenPaths, type LiveBuild } from "./live-build.ts";

const open: LiveBuild[] = [];
afterEach(() => { for (const one of open.splice(0)) one.stop(); });

function project() {
  const root = mkdtempSync(join(tmpdir(), "lb-project-"));
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>start</body></html>");
  writeFileSync(join(root, "livebuild.json"), JSON.stringify({ name: "Kirtan demo", build: "build", out: "dist", test: "test" }));
  return root;
}

/** Fake shell: "build" copies src/index.html to dist unless it contains BROKEN; "test" passes. */
function fakeShell(calls: string[]) {
  return async (command: string, cwd: string) => {
    calls.push(command);
    if (command === "build") {
      const { readFileSync } = await import("node:fs");
      const html = readFileSync(join(cwd, "src", "index.html"), "utf8");
      if (html.includes("BROKEN")) return { ok: false, output: "SyntaxError: Unexpected token in src/index.html" };
      mkdirSync(join(cwd, "dist"), { recursive: true });
      writeFileSync(join(cwd, "dist", "index.html"), html);
      return { ok: true, output: "built" };
    }
    return { ok: true, output: "1 passed" };
  };
}

async function until(read: () => LiveBuildProjectState | null, ok: (state: LiveBuildProjectState) => boolean, ms = 8_000) {
  const end = Date.now() + ms;
  for (;;) {
    const state = read();
    if (state && ok(state)) return state;
    if (Date.now() > end) throw new Error(`timed out; last state: ${JSON.stringify(state && { revisions: state.revisions.map((r) => [r.id, r.build.state, r.test.state]), candidate: state.candidate, onScreen: state.onScreen, lastError: state.lastError })}`);
    await new Promise((done) => setTimeout(done, 50));
  }
}

describe("writtenPaths", () => {
  it("reads Claude, Codex and patch-style tool inputs", () => {
    expect(writtenPaths(JSON.stringify({ file_path: "/p/a.ts", old_string: "x" }))).toEqual(["/p/a.ts"]);
    expect(writtenPaths(JSON.stringify([{ path: "/p/b.ts", kind: { type: "update" }, diff: "@@" }]))).toEqual(["/p/b.ts"]);
    expect(writtenPaths("*** Begin Patch\n*** Update File: /p/c.ts\n@@\n*** End Patch")).toEqual(["/p/c.ts"]);
  });
});

describe("toolWriteFrom", () => {
  const bot = () => ({ id: "khoj", name: "Khoj Singh" });
  it("turns a bot's edit activity into a write record", () => {
    const write = toolWriteFrom({ id: "m1", at: 5, kind: "activity", tool: { name: "edit", step: { activity: "edit" }, input: JSON.stringify([{ path: "/p/a.ts" }]) } }, "t1", bot);
    expect(write).toMatchObject({ botId: "khoj", botName: "Khoj Singh", threadId: "t1", messageId: "m1", paths: ["/p/a.ts"] });
  });
  it("ignores reads and plain text", () => {
    expect(toolWriteFrom({ id: "m1", at: 5, kind: "activity", tool: { name: "Read", step: { activity: "read" }, input: "{\"file_path\":\"/p/a\"}" } }, "t1", bot)).toBeNull();
    expect(toolWriteFrom({ id: "m1", at: 5, kind: "text" }, "t1", bot)).toBeNull();
  });
});

describe("readyScript", () => {
  it("names the revision it reports for", () => {
    expect(readyScript("abc1234567")).toContain('"abc1234567"');
  });
});

describe("Live Build", () => {
  it("attributes saved files to their bots, builds each snapshot, and keeps the last good revision on a broken build", async () => {
    const root = project();
    const calls: string[] = [];
    const frames: LiveBuildProjectState[] = [];
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: (state) => frames.push(state), runCommand: fakeShell(calls), settleMs: 100 });
    open.push(lb);
    const first = await lb.open(root);
    const id = first.id;

    // The starting point builds and waits for the viewer.
    let state = await until(() => lb.state(id), (s) => s.candidate !== null);
    const start = state.candidate!;
    expect(lb.promote(id, start)).toBe(true);
    expect(lb.state(id)!.onScreen).toBe(start);

    // Bot one writes the track list.
    lb.noteToolWrite({ botId: "khoj", botName: "Khoj Singh", threadId: "t1", messageId: "m1", tool: "edit", paths: [join(root, "src", "index.html")], at: Date.now() });
    expect(lb.state(id)!.activity[0]).toMatchObject({ botName: "Khoj Singh", stage: "writing" });
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body><ol><li>Asa di Vaar</li></ol></body></html>");
    await new Promise((done) => setTimeout(done, 300));
    await lb.settled(id);
    state = await until(() => lb.state(id), (s) => s.candidate !== null && s.candidate !== start);
    const trackList = state.candidate!;
    const change = state.changes.find((one) => one.revision === trackList)!;
    expect(change).toMatchObject({ file: "src/index.html", botName: "Khoj Singh", attributed: true, messageId: "m1" });
    expect(change.diff).toContain("+<html><head></head><body><ol><li>Asa di Vaar</li></ol></body></html>");
    expect(change.added).toBe(1);
    expect(lb.state(id)!.onScreen).toBe(start); // not on screen until the viewer confirms
    expect(lb.promote(id, trackList)).toBe(true);

    // An unattributed edit that breaks the build: the track list stays on screen with the error.
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>BROKEN</body></html>");
    await new Promise((done) => setTimeout(done, 300));
    await lb.settled(id);
    state = await until(() => lb.state(id), (s) => s.lastError !== null);
    const broken = state.revisions[0]!;
    expect(broken.build.state).toBe("failed");
    expect(state.onScreen).toBe(trackList);
    expect(state.lastError!.revision).toBe(broken.id);
    expect(state.lastError!.message).toContain("SyntaxError");
    expect(state.changes.find((one) => one.revision === broken.id)).toMatchObject({ attributed: false, botName: null });

    // Fixed: the new revision builds, launches and clears the error once confirmed.
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body><ol><li>Asa di Vaar</li><li>Anand Sahib</li></ol></body></html>");
    await new Promise((done) => setTimeout(done, 300));
    await lb.settled(id);
    state = await until(() => lb.state(id), (s) => s.candidate !== null && s.candidate !== trackList);
    expect(lb.promote(id, state.candidate!)).toBe(true);
    expect(lb.state(id)!.lastError).toBeNull();
    expect(frames.length).toBeGreaterThan(0);
  }, 30_000);

  it("ignores a stale confirmation and a confirmation for a revision that is not the candidate", async () => {
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(project());
    const state = await until(() => lb.state(id), (s) => s.candidate !== null);
    expect(lb.promote(id, "0000000000")).toBe(false);
    expect(lb.reject(id, state.candidate!, "TypeError: x is undefined")).toBe(true);
    expect(lb.state(id)!.onScreen).toBeNull();
    expect(lb.state(id)!.lastError!.message).toContain("did not start");
  }, 15_000);

  it("serves only built revision files from the isolated preview server, with the ready script", async () => {
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(project());
    const state = await until(() => lb.state(id), (s) => s.candidate !== null);
    const origin = lb.previewOrigin()!;
    const page = await fetch(`${origin}/p/${id}/${state.candidate}/`);
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain("livebuild");
    expect(html).toContain("start");
    expect((await fetch(`${origin}/p/${id}/${state.candidate}/../../../../etc/passwd`)).status).not.toBe(200);
    expect((await fetch(`${origin}/p/${id}/${state.candidate}/livebuild.json`)).status).toBe(404);
  }, 15_000);
});

describe("shell writes", () => {
  it("reads redirect, tee, Python and cp targets, resolved against the command's cwd", async () => {
    const { shellWrittenPaths } = await import("./live-build.ts");
    const command = `cat > src/app.js <<'EOF'\nx\nEOF\npython3 - <<'PY'\np = Path("src/index.html")\np.write_text("y")\nPY\necho hi | tee test/a.txt\ncp dist/x.js /tmp/out.js\nnode --test test/ 2>/dev/null`;
    expect(shellWrittenPaths(command, "/p").sort()).toEqual(["/p/src/app.js", "/p/src/index.html", "/p/test/a.txt", "/tmp/out.js"].sort());
  });

  it("credits a bot's shell command that wrote a file", () => {
    const write = toolWriteFrom({ id: "m9", at: 1, kind: "activity", tool: { name: "/bin/zsh -lc ...", step: { activity: "command" }, input: JSON.stringify({ command: "cat > src/app.js <<'EOF'\nx\nEOF", cwd: "/p" }) } }, "t2", () => ({ id: "parakh", name: "Parakh Singh" }));
    expect(write).toMatchObject({ botName: "Parakh Singh", tool: "shell", paths: ["/p/src/app.js"] });
  });

  it("keeps one record per message, so a patched message cannot credit the same save twice", async () => {
    const root = project();
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    await until(() => lb.state(id), (s) => s.candidate !== null);
    const file = join(root, "src", "index.html");
    lb.noteToolWrite({ botId: "khoj", botName: "Khoj Singh", threadId: "t1", messageId: "m1", tool: "edit", paths: [file], at: Date.now() });
    writeFileSync(file, "<html><head></head><body>one</body></html>");
    await new Promise((done) => setTimeout(done, 300));
    await lb.settled(id);
    // The same message arrives again as a patch (its result came in); a later save by someone else must stay unattributed.
    lb.noteToolWrite({ botId: "khoj", botName: "Khoj Singh", threadId: "t1", messageId: "m1", tool: "edit", paths: [file], ok: true, at: Date.now() });
    writeFileSync(file, "<html><head></head><body>two</body></html>");
    await new Promise((done) => setTimeout(done, 300));
    await lb.settled(id);
    const [latest] = lb.state(id)!.changes;
    expect(latest).toMatchObject({ file: "src/index.html", attributed: false });
  }, 15_000);
});

describe("Xcode projects", () => {
  it("leaves Xcode caches and build folders out of snapshots and survives an unreadable file", async () => {
    const root = project();
    mkdirSync(join(root, "App-iOS-QA", "CompilationCache.noindex", "generic"), { recursive: true });
    writeFileSync(join(root, "App-iOS-QA", "CompilationCache.noindex", "generic", "data.v1"), "cache");
    mkdirSync(join(root, "Thing.xcodeproj", "xcuserdata"), { recursive: true });
    writeFileSync(join(root, "Thing.xcodeproj", "xcuserdata", "state.plist"), "x");
    writeFileSync(join(root, "unreadable.txt"), "secret");
    const { chmodSync } = await import("node:fs");
    chmodSync(join(root, "unreadable.txt"), 0o000);
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    const state = await until(() => lb.state(id), (s) => s.candidate !== null);
    expect(state.revisions[0]!.build.state).toBe("passed");
    writeFileSync(join(root, "App-iOS-QA", "CompilationCache.noindex", "generic", "data.v1"), "cache changed");
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>after</body></html>");
    await new Promise((done) => setTimeout(done, 300));
    await lb.settled(id);
    const files = lb.state(id)!.changes.map((change) => change.file);
    expect(files).toContain("src/index.html");
    expect(files.some((file) => file.includes(".noindex") || file.includes("xcuserdata"))).toBe(false);
    chmodSync(join(root, "unreadable.txt"), 0o600);
  }, 15_000);
});

describe("restart", () => {
  it("launches again a built revision that never reached the screen", async () => {
    const root = project();
    const dataDir = mkdtempSync(join(tmpdir(), "lb-data-"));
    const first = createLiveBuild({ dataDir, onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    const { id } = await first.open(root);
    const built = await until(() => first.state(id), (s) => s.candidate !== null);
    await new Promise((done) => setTimeout(done, 400)); // let the state file be written
    first.stop();
    const second = createLiveBuild({ dataDir, onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(second);
    expect(second.state(id)!.candidate).toBe(built.candidate);
  }, 15_000);
});

describe("leftover shadow", () => {
  it("opens a project whose earlier first snapshot never committed", async () => {
    const root = project();
    const dataDir = mkdtempSync(join(tmpdir(), "lb-data-"));
    const { execFileSync } = await import("node:child_process");
    const { projectIdFor } = await import("./live-build.ts");
    const gitDir = join(dataDir, "live-build", projectIdFor(root), "shadow.git");
    mkdirSync(gitDir, { recursive: true });
    execFileSync("git", [`--git-dir=${gitDir}`, "init", "-q"]);
    const lb = createLiveBuild({ dataDir, onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    const state = await until(() => lb.state(id), (s) => s.candidate !== null);
    expect(state.revisions[0]!.build.state).toBe("passed");
  }, 15_000);
});

describe("rebuild", () => {
  it("drops the error from the revision's earlier attempt when it is built again", async () => {
    const root = project();
    writeFileSync(join(root, "src", "index.html"), "<html><body>BROKEN</body></html>");
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    const failed = await until(() => lb.state(id), (s) => s.lastError !== null);
    expect(lb.rebuild(id, failed.lastError!.revision)).toBe(true);
    expect(lb.state(id)!.lastError).toBeNull();
    await until(() => lb.state(id), (s) => s.lastError !== null);
  }, 15_000);
});

describe("iPhone restart", () => {
  it("starts the on-screen phone app again after a restart and drops its old error once it runs", async () => {
    const root = project();
    writeFileSync(join(root, "livebuild.json"), JSON.stringify({ name: "Phone", kind: "ios", ios: { scheme: "App", bundleId: "x.app" } }));
    const dataDir = mkdtempSync(join(tmpdir(), "lb-data-"));
    const runs: string[] = [];
    const running = (revision: string) => ({ udid: "U", deviceName: "iPhone", runtime: "iOS", scheme: "App", bundleId: "x.app", state: "running", revision, message: "ok", input: "available" }) as never;
    const ios = { run: async (_p: unknown, _src: string, revision: string) => { runs.push(revision); return running(revision); }, status: () => null, stop: () => {} };
    const first = createLiveBuild({ dataDir, onState: () => {}, runCommand: fakeShell([]), settleMs: 100, ios });
    const { id } = await first.open(root);
    const shown = await until(() => first.state(id), (s) => s.onScreen !== null);
    await new Promise((done) => setTimeout(done, 400));
    first.stop();
    const { readFileSync } = await import("node:fs");
    const statePath = join(dataDir, "live-build", id, "state.json");
    const saved = JSON.parse(readFileSync(statePath, "utf8"));
    saved.lastError = { revision: shown.onScreen, message: "old failure", at: 1 };
    writeFileSync(statePath, JSON.stringify(saved));
    runs.length = 0;
    const second = createLiveBuild({ dataDir, onState: () => {}, runCommand: fakeShell([]), settleMs: 100, ios });
    open.push(second);
    await until(() => second.state(id), (s) => s.lastError === null);
    expect(runs).toEqual([shown.onScreen]);
  }, 15_000);
});

describe("what Live Build may touch", () => {
  it("does nothing until a folder is chosen: no preview server, no watcher, no files in its data folder", () => {
    const dataDir = mkdtempSync(join(tmpdir(), "lb-data-"));
    const lb = createLiveBuild({ dataDir, onState: () => {}, runCommand: fakeShell([]) });
    open.push(lb);
    expect(lb.list()).toEqual([]);
    expect(lb.previewOrigin()).toBeNull();
    expect(readdirSync(dataDir)).toEqual([]);
  });

  it("listens on 127.0.0.1 only", async () => {
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    await lb.open(project());
    const origin = new URL(lb.previewOrigin()!);
    expect(origin.hostname).toBe("127.0.0.1");
    const lan = Object.values(networkInterfaces()).flat().find((one) => one && !one.internal && one.family === "IPv4");
    if (lan) await expect(fetch(`http://${lan.address}:${origin.port}/`, { signal: AbortSignal.timeout(2_000) })).rejects.toThrow();
  });

  it("builds in a copy: the project folder holds exactly what the person put there, through edits and a broken build", async () => {
    const root = project();
    const before = treeOf(root);
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    await until(() => lb.state(id), (s) => s.candidate !== null);
    expect(treeOf(root)).toEqual(before);
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>BROKEN</body></html>");
    await until(() => lb.state(id), (s) => s.lastError !== null);
    expect(treeOf(root)).toEqual({ ...before, "src/index.html": expect.any(String) });
    expect(Object.keys(treeOf(root)).sort()).toEqual(Object.keys(before).sort());
  }, 20_000);

  it("gives a build its own copy of node_modules: a script that writes into it leaves the project folder unchanged", async () => {
    const root = project();
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    mkdirSync(join(root, "node_modules", ".bin"));
    writeFileSync(join(root, "node_modules", "pkg", "index.js"), "module.exports = 1");
    symlinkSync("../pkg/index.js", join(root, "node_modules", ".bin", "pkg"));
    const before = treeOf(root);
    const seen: string[] = [];
    const runCommand = async (command: string, cwd: string) => {
      if (command !== "build") return { ok: true, output: "ok" };
      const modules = join(cwd, "node_modules");
      seen.push(readFileSync(join(modules, "pkg", "index.js"), "utf8"), String(lstatSync(join(modules, ".bin", "pkg")).isSymbolicLink()), String(lstatSync(modules).isSymbolicLink()));
      mkdirSync(join(modules, ".cache"), { recursive: true });
      writeFileSync(join(modules, ".cache", "built.txt"), "written by the build");
      writeFileSync(join(modules, "pkg", "index.js"), "module.exports = 'patched'");
      mkdirSync(join(cwd, "dist"), { recursive: true });
      writeFileSync(join(cwd, "dist", "index.html"), "<html><head></head><body>ok</body></html>");
      return { ok: true, output: "built" };
    };
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand, settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    await until(() => lb.state(id), (s) => s.candidate !== null);
    expect(seen).toEqual(["module.exports = 1", "true", "false"]); // readable, links kept as links, a real folder and not a link to the project's
    expect(existsSync(join(root, "node_modules", ".cache"))).toBe(false);
    expect(treeOf(root)).toEqual(before);
  }, 20_000);
});

function treeOf(root: string): Record<string, string> {
  const found: Record<string, string> = {};
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else found[relative(root, path)] = readFileSync(path, "utf8");
    }
  };
  walk(root);
  return found;
}

describe("Live Build streaming output", () => {
  it("shows the build log while the step runs, redacts a secret split across chunks, and keeps the size limit", async () => {
    const SECRET = "sk-ant-abcdefghijklmnopqrstuvwxyz0123456789";
    let release!: () => void;
    const gate = new Promise<void>((done) => { release = done; });
    let halfSent!: () => void;
    const half = new Promise<void>((done) => { halfSent = done; });
    const shell = async (command: string, cwd: string, _signal: AbortSignal, onOutput?: (text: string) => void) => {
      if (command !== "build") return { ok: true, output: "1 passed" };
      let text = "compiling\nkey=sk-ant-abcdefghij";
      onOutput?.(text);
      halfSent();
      await gate;
      text += "klmnopqrstuvwxyz0123456789\n";
      onOutput?.(text);
      text += "x".repeat(40_000);
      onOutput?.(text);
      mkdirSync(join(cwd, "dist"), { recursive: true });
      writeFileSync(join(cwd, "dist", "index.html"), "<html></html>");
      return { ok: true, output: text };
    };
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: shell, settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(project());
    await half;
    // Mid-step: the first half of the key is already on screen? It must not be, nor the whole key after the second chunk.
    const mid = await until(() => lb.state(id), (s) => s.revisions[0]!.build.state === "running" && s.revisions[0]!.build.log.includes("compiling"));
    expect(mid.revisions[0]!.build.log).not.toContain("sk-ant-abcdefghij\n");
    release();
    const done = await until(() => lb.state(id), (s) => s.revisions[0]!.build.state === "passed");
    expect(done.revisions[0]!.build.log).not.toContain(SECRET);
    expect(done.revisions[0]!.build.log).not.toContain("klmnopqrstuvwxyz");
    expect(done.revisions[0]!.build.log.length).toBeLessThanOrEqual(12_001);
  }, 20_000);

  it("shows output of a real shell command before it ends", async () => {
    const root = project();
    writeFileSync(join(root, "livebuild.json"), JSON.stringify({ name: "Stream", build: "echo first-line; sleep 2; mkdir -p dist; echo ok > dist/index.html; echo last-line", out: "dist" }));
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    const running = await until(() => lb.state(id), (s) => s.revisions[0]!.build.state === "running" && s.revisions[0]!.build.log.includes("first-line"), 8_000);
    expect(running.revisions[0]!.build.log).not.toContain("last-line");
    await until(() => lb.state(id), (s) => s.revisions[0]!.build.state === "passed", 8_000);
    expect(lb.state(id)!.revisions[0]!.build.log).toContain("last-line");
  }, 20_000);
});

describe("Live Build restore (undo / go back to an earlier version)", () => {
  it("restores modified files, removes files added later, preserves history, clears errors, and rebuilds", async () => {
    const root = project();
    mkdirSync(join(root, "node_modules", "pkg"), { recursive: true });
    writeFileSync(join(root, "node_modules", "pkg", "index.js"), "module.exports = 1;");
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(root);
    const firstState = await until(() => lb.state(id), (s) => s.candidate !== null);
    const rev1 = firstState.candidate!;
    expect(lb.promote(id, rev1)).toBe(true);

    // Edit index.html and add a new file that breaks the build.
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>BROKEN</body></html>");
    writeFileSync(join(root, "src", "extra.txt"), "added later");
    await new Promise((done) => setTimeout(done, 250));
    await lb.settled(id);
    const brokenState = await until(() => lb.state(id), (s) => s.lastError !== null);
    expect(brokenState.onScreen).toBe(rev1);

    // Restore back to rev1.
    const restored = await lb.restore(id, rev1);
    expect(restored.ok).toBe(true);
    if (!restored.ok) throw new Error(restored.error);
    expect(readFileSync(join(root, "src", "index.html"), "utf8")).toContain("start");
    expect(existsSync(join(root, "src", "extra.txt"))).toBe(false);
    // Ignored folders like node_modules are untouched.
    expect(readFileSync(join(root, "node_modules", "pkg", "index.js"), "utf8")).toBe("module.exports = 1;");
    // A new revision is recorded (history preserved) and builds cleanly.
    const rebuilt = await until(() => lb.state(id), (s) => s.candidate === restored.revision);
    expect(rebuilt.lastError).toBeNull();
    expect(rebuilt.revisions.length).toBeGreaterThanOrEqual(3);
    expect(lb.promote(id, restored.revision)).toBe(true);
    expect(lb.state(id)!.onScreen).toBe(restored.revision);
  }, 20_000);

  it("returns 404 for unknown project or unknown revision", async () => {
    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: fakeShell([]), settleMs: 100 });
    open.push(lb);
    const { id } = await lb.open(project());
    expect(await lb.restore("000000000000", "abcdef0")).toMatchObject({ ok: false, status: 404 });
    expect(await lb.restore(id, "0000000000")).toMatchObject({ ok: false, status: 404 });
  }, 15_000);
});

describe("livebuild.json reload on add, edit, and delete", () => {
  it("applies adding, changing, and deleting livebuild.json on that same change", async () => {
    const root = mkdtempSync(join(tmpdir(), "lb-noconfig-"));
    mkdirSync(join(root, "src"));
    writeFileSync(join(root, "src", "index.html"), "<html><head></head><body>hello</body></html>");

    const calls: string[] = [];
    const shell = async (command: string, cwd: string) => {
      calls.push(command);
      if (command === "build-v1") {
        mkdirSync(join(cwd, "dist"), { recursive: true });
        writeFileSync(join(cwd, "dist", "index.html"), "<html><head></head><body>v1</body></html>");
        return { ok: true, output: "built v1" };
      }
      if (command === "build-v2") {
        mkdirSync(join(cwd, "out-v2"), { recursive: true });
        writeFileSync(join(cwd, "out-v2", "index.html"), "<html><head></head><body>v2</body></html>");
        return { ok: true, output: "built v2" };
      }
      return { ok: true, output: `ran ${command}` };
    };

    const lb = createLiveBuild({ dataDir: mkdtempSync(join(tmpdir(), "lb-data-")), onState: () => {}, runCommand: shell, settleMs: 100 });
    open.push(lb);

    // 1. Open without livebuild.json: initial build fails with missing dist/index.html.
    const { id } = await lb.open(root);
    const initial = await until(() => lb.state(id), (s) => s.lastError !== null);
    expect(initial.revisions[0]!.build.state).toBe("failed");
    expect(initial.revisions[0]!.build.log).toContain("No dist/index.html after the build.");
    expect(calls).toEqual([]);

    // 2. Add livebuild.json: takes effect on that same change.
    writeFileSync(join(root, "livebuild.json"), JSON.stringify({ name: "Added Config", build: "build-v1", out: "dist", test: "test-v1" }));
    await new Promise((done) => setTimeout(done, 250));
    await lb.settled(id);
    const afterAdd = await until(() => lb.state(id), (s) => s.candidate !== null && s.revisions[0]!.test.state === "passed");
    expect(afterAdd.name).toBe("Added Config");
    expect(afterAdd.revisions[0]!.build.state).toBe("passed");
    expect(afterAdd.revisions[0]!.build.command).toBe("build-v1");
    expect(calls).toEqual(["build-v1", "test-v1"]);
    expect(lb.promote(id, afterAdd.candidate!)).toBe(true);

    // 3. Change livebuild.json (new build command, out folder, test, name): takes effect on that same change.
    writeFileSync(join(root, "livebuild.json"), JSON.stringify({ name: "Updated Config", build: "build-v2", out: "out-v2", test: "test-v2" }));
    await new Promise((done) => setTimeout(done, 250));
    await lb.settled(id);
    const afterEdit = await until(() => lb.state(id), (s) => s.candidate !== null && s.candidate !== afterAdd.candidate && s.revisions[0]!.test.state === "passed");
    expect(afterEdit.name).toBe("Updated Config");
    expect(afterEdit.revisions[0]!.build.command).toBe("build-v2");
    expect(calls).toEqual(["build-v1", "test-v1", "build-v2", "test-v2"]);
    const page = await fetch(`${lb.previewOrigin()!}/p/${id}/${afterEdit.candidate}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("v2");
    expect(lb.promote(id, afterEdit.candidate!)).toBe(true);

    // 4. Delete livebuild.json: reverts to empty config on that same change (no build command runs).
    const countBeforeDelete = afterEdit.revisions.length;
    rmSync(join(root, "livebuild.json"));
    await new Promise((done) => setTimeout(done, 250));
    await lb.settled(id);
    const afterDelete = await until(() => lb.state(id), (s) => s.revisions.length > countBeforeDelete && s.lastError !== null);
    expect(afterDelete.revisions[0]!.build.command).toBeUndefined();
    expect(afterDelete.revisions[0]!.build.log).toContain("No dist/index.html after the build.");
    expect(afterDelete.name).toBe(root.split("/").at(-1));
    expect(calls).toEqual(["build-v1", "test-v1", "build-v2", "test-v2"]);
  }, 30_000);
});

