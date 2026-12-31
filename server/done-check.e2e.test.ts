import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { workerPort } from "./testing/worker-port.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const fake = (name: string) => join(SERVER_DIR, "testing", name);
const PORT = workerPort(21800, 1_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");

interface Msg { id: string; role: string; kind: string; text?: string; tool?: { name: string; ok?: boolean }; threadRef?: { botId: string; threadId: string; title: string } }

/** The fake engine echoes the prompt, so "…done" in the prompt makes a reply that claims done. */
posixOnly("done check e2e (config.doneGate)", () => {
  let child: ChildProcess;
  let home: string;
  let stderr = "";
  let verifierId = "";
  let firstWorkerId = "";
  let firstProject = "";
  const gate = () => join(home, "acp.gate");
  const started = () => join(home, "acp.started");

  const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${BASE}${path}`, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const opened = () => {
    const file = join(home, ".sevabots", "done-checks.jsonl");
    return !existsSync(file) ? [] : readFileSync(file, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)).filter((r) => r.files);
  };
  const bots = async () => (await api("GET", "/api/bots")).body.bots as any[];
  const getBot = async (id: string) => (await bots()).find((b: any) => b.id === id);
  const waitFor = async (predicate: () => Promise<boolean>, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };

  const startServer = async () => {
    const env: NodeJS.ProcessEnv = { HOME: home, USERPROFILE: home, OMB_PORT: String(PORT) };
    if (process.env.PATH) env.PATH = process.env.PATH;
    child = spawn(process.execPath, [join(SERVER_DIR, "index.ts")], { cwd: join(SERVER_DIR, ".."), env, stdio: ["ignore", "pipe", "pipe"] });
    child.stderr!.on("data", (c) => (stderr += c));
    const deadline = Date.now() + 20_000;
    for (;;) {
      try { if ((await fetch(`${BASE}/api/health`)).ok) break; } catch {}
      if (Date.now() > deadline) throw new Error(`server never came up. stderr:\n${stderr}`);
      if (child.exitCode !== null) throw new Error(`server exited ${child.exitCode}. stderr:\n${stderr}`);
      await new Promise((r) => setTimeout(r, 150));
    }
  };

  beforeAll(async () => {
    chmodSync(fake("fake-acp-cli.ts"), 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-donegate-e2e-"));
    mkdirSync(join(home, ".sevabots"), { recursive: true });
    const instances = {
      gated: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "echo-gated", FAKE_ACP_GATE_FILE: gate(), FAKE_ACP_STARTED_FILE: started() }, config: { cli: fake("fake-acp-cli.ts"), fullAuto: true } },
      echo: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "echo-gated" }, config: { cli: fake("fake-acp-cli.ts"), fullAuto: true } },
    };
    writeFileSync(join(home, ".sevabots", "config.json"), JSON.stringify({ instances }));
    await startServer();
  }, 30_000);

  afterAll(async () => {
    await waitForExit(child, { signal: "SIGTERM" });
    if (firstProject) await removeTempDir(firstProject);
    await removeTempDir(home);
  });

  const turnWithFile = async (botId: string, project: string, text: string, file: string) => {
    const digestsBefore = ((await getBot(botId)).messages as Msg[]).filter((m) => m.kind === "digest").length;
    rmSync(gate(), { force: true }); rmSync(started(), { force: true });
    { const sent = await api("POST", `/api/bots/${botId}/messages`, { text }); expect(sent.status, JSON.stringify(sent.body)).toBe(202); }
    await waitFor(async () => existsSync(started()), "the turn to reach the engine");
    writeFileSync(join(project, file), "export const RETRY_LIMIT = 5;");
    writeFileSync(gate(), "go");
    await waitFor(async () => {
      const b = await getBot(botId);
      return !b.busy && b.messages.filter((m: Msg) => m.kind === "digest").length >= digestsBefore + 1;
    }, "the turn to settle");
  };

  it("a done claim with changed files starts a check thread on the verifier, and the claim thread links to it", async () => {
    const verifier = (await api("POST", "/api/bots")).body.bot;
    verifierId = verifier.id;
    expect((await api("PATCH", `/api/bots/${verifier.id}`, { modelSelection: { instanceId: "echo", model: "fake-model" } })).status).toBe(200);
    expect((await api("PATCH", "/api/config", { doneGate: { enabled: true, verifierBotId: verifier.id } })).status).toBe(200);

    const project = mkdtempSync(join(tmpdir(), "omb-donegate-project-"));
    firstProject = project;
    writeFileSync(join(project, "README.md"), "hello");
    const worker = (await api("POST", "/api/bots")).body.bot;
    firstWorkerId = worker.id;
    expect((await api("PATCH", `/api/bots/${worker.id}`, { cwd: project })).status).toBe(200);
    expect((await api("PATCH", `/api/bots/${worker.id}`, { modelSelection: { instanceId: "gated", model: "fake-model" } })).status).toBe(200);

    await turnWithFile(worker.id, project, "raise the retry limit, all done", "retry.ts");

    await waitFor(async () => (await getBot(worker.id)).messages.some((m: Msg) => m.threadRef?.botId === verifier.id), "the check chip on the claim thread");
    const chip: Msg = (await getBot(worker.id)).messages.find((m: Msg) => m.threadRef?.botId === verifier.id);
    expect(chip.tool?.name).toContain("checking this done claim");
    expect(chip.threadRef?.title.startsWith("Done check:")).toBe(true);

    // the verifier got the check in its own thread (the echo engine repeats the prompt back)
    await waitFor(async () => {
      const v = await getBot(verifier.id);
      return (v.tasks ?? []).some((t: any) => t.threadId === chip.threadRef!.threadId) || JSON.stringify(v).includes("Automatic done check");
    }, "the verifier's check thread");
    const claims = opened();
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ botId: worker.id, checkThreadId: chip.threadRef!.threadId, files: ["retry.ts"] });

    // the verifier's own done claim never starts another check (no loop), and a cooldown holds the claim thread
    await new Promise((r) => setTimeout(r, 1500));
    expect(opened()).toHaveLength(1);
    const verifierThreads = ((await getBot(verifier.id)).tasks ?? []).filter((t: any) => String(t.title).startsWith("Done check:"));
    expect(verifierThreads).toHaveLength(1);
  }, 90_000);

  it("a reply without a done claim, or with no changed files, starts nothing", async () => {
    const project = mkdtempSync(join(tmpdir(), "omb-donegate-project2-"));
    writeFileSync(join(project, "README.md"), "hello");
    const worker = (await api("POST", "/api/bots")).body.bot;
    expect((await api("PATCH", `/api/bots/${worker.id}`, { cwd: project })).status).toBe(200);
    expect((await api("PATCH", `/api/bots/${worker.id}`, { modelSelection: { instanceId: "gated", model: "fake-model" } })).status).toBe(200);
    const before = opened().length;

    await turnWithFile(worker.id, project, "look at the retry code and tell me what you see", "notes.ts");
    await new Promise((r) => setTimeout(r, 1500));
    expect((await getBot(worker.id)).messages.some((m: Msg) => m.threadRef)).toBe(false);
    expect(opened()).toHaveLength(before);
    await removeTempDir(project);
  }, 60_000);

  it("an honest 'not finished' with changed files opens no check, and maxPerDay holds the next claim", async () => {
    const project = mkdtempSync(join(tmpdir(), "omb-donegate-project3-"));
    writeFileSync(join(project, "README.md"), "hello");
    const worker = (await api("POST", "/api/bots")).body.bot;
    expect((await api("PATCH", `/api/bots/${worker.id}`, { cwd: project })).status).toBe(200);
    expect((await api("PATCH", `/api/bots/${worker.id}`, { modelSelection: { instanceId: "gated", model: "fake-model" } })).status).toBe(200);
    const before = opened().length;

    await turnWithFile(worker.id, project, "the retry change is not finished, blocked by the failing test", "half.ts");
    await new Promise((r) => setTimeout(r, 1500));
    expect((await getBot(worker.id)).messages.some((m: Msg) => m.threadRef)).toBe(false);
    expect(opened()).toHaveLength(before);

    // the first test used the one allowed check of the day once maxPerDay is 1
    expect((await api("PATCH", "/api/config", { doneGate: { enabled: true, verifierBotId: verifierId, maxPerDay: 1 } })).status).toBe(200);
    await turnWithFile(worker.id, project, "raise the limit again, all done", "again.ts");
    await new Promise((r) => setTimeout(r, 1500));
    expect((await getBot(worker.id)).messages.some((m: Msg) => m.threadRef)).toBe(false);
    expect(opened()).toHaveLength(before);
    await removeTempDir(project);
  }, 90_000);

  it("keeps maxPerDay and per-thread cooldown across a server restart", async () => {
    // Restart server on the same home/data dir (done-checks.jsonl already has 1 opened check from firstWorkerId).
    await waitForExit(child, { signal: "SIGTERM" });
    await startServer();
    expect(opened()).toHaveLength(1);

    // 1. maxPerDay=1 still blocks a brand new thread after restart.
    const project = mkdtempSync(join(tmpdir(), "omb-donegate-restart-"));
    writeFileSync(join(project, "README.md"), "hello");
    const freshWorker = (await api("POST", "/api/bots")).body.bot;
    expect((await api("PATCH", `/api/bots/${freshWorker.id}`, { cwd: project })).status).toBe(200);
    expect((await api("PATCH", `/api/bots/${freshWorker.id}`, { modelSelection: { instanceId: "gated", model: "fake-model" } })).status).toBe(200);
    await turnWithFile(freshWorker.id, project, "restart daily limit check, all done", "after-restart.ts");
    await new Promise((r) => setTimeout(r, 1500));
    expect(opened()).toHaveLength(1);
    expect((await getBot(freshWorker.id)).messages.some((m: Msg) => m.threadRef)).toBe(false);

    // 2. Raising maxPerDay to 5 still keeps cooldown on firstWorkerId's thread after restart.
    expect((await api("PATCH", "/api/config", { doneGate: { enabled: true, verifierBotId: verifierId, maxPerDay: 5, cooldownMinutes: 20 } })).status).toBe(200);
    const refsBefore = ((await getBot(firstWorkerId)).messages as Msg[]).filter((m) => m.threadRef).length;
    await turnWithFile(firstWorkerId, firstProject, "second fix on same thread after restart, all done", "retry2.ts");
    await new Promise((r) => setTimeout(r, 1500));
    expect(opened()).toHaveLength(1);
    expect(((await getBot(firstWorkerId)).messages as Msg[]).filter((m) => m.threadRef)).toHaveLength(refsBefore);
    await removeTempDir(project);
  }, 90_000);
});
