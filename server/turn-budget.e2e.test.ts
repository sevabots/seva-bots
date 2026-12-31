import { spawn, type ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { removeTempDir, waitForExit } from "./testing/cleanup.ts";
import { workerPort } from "./testing/worker-port.ts";

const SERVER_DIR = dirname(fileURLToPath(import.meta.url));
const fake = (name: string) => join(SERVER_DIR, "testing", name);
const PORT = workerPort(22800, 1_000);
const BASE = `http://127.0.0.1:${PORT}`;
const posixOnly = describe.skipIf(process.platform === "win32");

interface Msg { role: string; kind: string; text?: string; tool?: { name: string; ok?: boolean } }

/** The fake engine reports usage while the turn is still held, so the budget must act during the turn, not at its end. */
posixOnly("turn budget e2e (config.turnBudget)", () => {
  let child: ChildProcess;
  let home: string;
  let stderr = "";
  const gate = () => join(home, "acp.gate");
  const started = () => join(home, "acp.started");
  const usage = () => join(home, "acp.usage.json");

  const api = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const res = await fetch(`${BASE}${path}`, { method, headers: body ? { "content-type": "application/json" } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: await res.json() };
  };
  const getBot = async (id: string) => ((await api("GET", "/api/bots")).body.bots as any[]).find((b) => b.id === id);
  const waitFor = async (predicate: () => Promise<boolean>, what: string, ms = 30_000) => {
    const deadline = Date.now() + ms;
    while (!(await predicate())) {
      if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}. stderr: ${stderr.slice(-3000)}`);
      await new Promise((r) => setTimeout(r, 200));
    }
  };
  const newBot = async () => {
    const bot = (await api("POST", "/api/bots")).body.bot;
    expect((await api("PATCH", `/api/bots/${bot.id}`, { modelSelection: { instanceId: "gated", model: "fake-model" } })).status).toBe(200);
    return bot;
  };
  /** Starts a turn held at the gate, with the engine reporting these context sizes the moment it arrives. */
  const startHeldTurn = async (botId: string, ...used: number[]) => {
    rmSync(gate(), { force: true }); rmSync(started(), { force: true });
    writeFileSync(usage(), JSON.stringify(used));
    { const sent = await api("POST", `/api/bots/${botId}/messages`, { text: "work on the report" }); expect(sent.status, JSON.stringify(sent.body)).toBe(202); }
    await waitFor(async () => existsSync(started()), "the turn to reach the engine");
  };
  const lines = async (botId: string) => ((await getBot(botId)).messages as Msg[]).map((m) => `${m.kind}:${m.tool?.name ?? m.text ?? ""}`);

  beforeAll(async () => {
    chmodSync(fake("fake-acp-cli.ts"), 0o755);
    home = mkdtempSync(join(tmpdir(), "omb-turnbudget-e2e-"));
    mkdirSync(join(home, ".sevabots"), { recursive: true });
    const instances = {
      gated: { driver: "grokAgent", environment: { FAKE_ACP_MODE: "echo-gated", FAKE_ACP_GATE_FILE: gate(), FAKE_ACP_STARTED_FILE: started(), FAKE_ACP_USAGE_UPDATES_FILE: usage(), FAKE_ACP_USAGE_AT_START: "1" }, config: { cli: fake("fake-acp-cli.ts"), fullAuto: true } },
    };
    writeFileSync(join(home, ".sevabots", "config.json"), JSON.stringify({ instances }));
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
  }, 30_000);

  afterAll(async () => {
    await waitForExit(child, { signal: "SIGTERM" });
    await removeTempDir(home);
  });

  it("off by default: a turn far over the cap is not stopped", async () => {
    const bot = await newBot();
    await startHeldTurn(bot.id, 80_000, 90_000);
    await new Promise((r) => setTimeout(r, 1500));
    expect((await lines(bot.id)).some((l) => l.includes("token limit"))).toBe(false);
    writeFileSync(gate(), "go");
    await waitFor(async () => !(await getBot(bot.id)).busy, "the turn to finish");
    expect((await lines(bot.id)).some((l) => l.includes("token limit"))).toBe(false);
  }, 60_000);

  it("posts the 70% warning to chat once mid-turn on an engine that cannot steer", async () => {
    expect((await api("PATCH", "/api/config", { turnBudget: { enabled: true, ownerMax: 50_000, autoMax: 50_000, warnAtPercent: 70 } })).status).toBe(200);
    const bot = await newBot();
    await startHeldTurn(bot.id, 36_000, 4_000);
    await waitFor(async () => (await lines(bot.id)).some((l) => l.includes("[Seva Bots token budget]")), "the 70% warning in chat");
    const warnsMidTurn = (await lines(bot.id)).filter((l) => l.includes("[Seva Bots token budget]"));
    expect(warnsMidTurn).toHaveLength(1);
    expect(existsSync(gate())).toBe(false);
    writeFileSync(gate(), "go");
    await waitFor(async () => !(await getBot(bot.id)).busy, "the warned turn to finish");
    const warnsAfter = (await lines(bot.id)).filter((l) => l.includes("[Seva Bots token budget]"));
    expect(warnsAfter).toHaveLength(1);
  }, 60_000);

  it("an owner turn is stopped at the cap while it is still running, with a plain message", async () => {
    expect((await api("PATCH", "/api/config", { turnBudget: { enabled: true, ownerMax: 50_000, autoMax: 50_000, warnAtPercent: 70 } })).status).toBe(200);
    const bot = await newBot();
    await startHeldTurn(bot.id, 36_000, 20_000);
    await waitFor(async () => (await lines(bot.id)).some((l) => l.includes("Stopped at the token limit")), "the stop message");
    const stopLine = (await lines(bot.id)).find((l) => l.includes("Stopped at the token limit"))!;
    expect(stopLine).toContain("The work it finished is kept");
    // the turn was still held at the gate, so the stop came mid-turn
    expect(existsSync(gate())).toBe(false);
    await waitFor(async () => !(await getBot(bot.id)).busy, "the stopped turn to settle");
  }, 60_000);
});
