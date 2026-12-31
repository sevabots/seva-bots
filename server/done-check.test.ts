import { describe, expect, it } from "vitest";
import { CHECK_TITLE_PREFIX, checkPrompt, claimsDone, createDoneCheck, decideCheck, doneGateConfigSchema, parseDoneCheckHistory, parseVerdict, type CheckInput, type DoneCheckDeps } from "./done-check.ts";

const base: CheckInput = {
  config: { enabled: true, verifierBotId: "parakh" },
  botId: "codex", threadTitle: "Fix retry", reply: "Done: the retry limit is 3 and all tests pass.",
  files: ["src/retry.ts"], succeeded: true, now: 1_000_000_000, startedToday: [], lastForThread: undefined,
};

describe("claimsDone", () => {
  it("hears done in English, Gurmukhi and romanised Punjabi", () => {
    for (const reply of ["Fixed the bug.", "All tests passed.", "✅ shipped", "ਕੰਮ ਹੋ ਗਿਆ ਜੀ", "kamm ho gia ji", "Feature implemented"]) expect(claimsDone(reply), reply).toBe(true);
  });
  it("an honest not-finished is not a claim", () => {
    for (const reply of ["Not done yet: the test still fails.", "Blocked by the missing key.", "ਹਾਲੇ ਨਹੀਂ ਹੋਇਆ", "I couldn't run the tests.", "kamm hale nahi hoia"]) expect(claimsDone(reply), reply).toBe(false);
  });
  it("a fixed failure is still done, and only the conclusion is judged", () => {
    expect(claimsDone("Done: the test that failed before now passes.")).toBe(true);
    expect(claimsDone(`${"Earlier I could not run the tests. ".repeat(40)}Now fixed: all tests pass.`)).toBe(true);
    expect(claimsDone(`${"Fixed. ".repeat(10)}${"x".repeat(700)} Tests are still failing.`)).toBe(false);
  });
  it("plain chat is not a claim", () => {
    expect(claimsDone("Which folder should I use?")).toBe(false);
    expect(claimsDone("Sat Sri Akal ji")).toBe(false);
  });
});

describe("decideCheck", () => {
  it("checks a done claim with changed files", () => expect(decideCheck(base)).toEqual({ check: true }));
  it("is off for a new user: no config, no verifier, or enabled not true", () => {
    expect(decideCheck({ ...base, config: undefined })).toEqual({ check: false, why: "off" });
    expect(decideCheck({ ...base, config: { enabled: true } })).toEqual({ check: false, why: "off" });
    expect(decideCheck({ ...base, config: { verifierBotId: "parakh" } })).toEqual({ check: false, why: "off" });
    expect(decideCheck({ ...base, config: { enabled: false, verifierBotId: "parakh" } })).toEqual({ check: false, why: "off" });
  });
  it("never checks the verifier, its check threads or skipped bots (no loops)", () => {
    expect(decideCheck({ ...base, botId: "parakh" })).toMatchObject({ check: false, why: "verifier" });
    expect(decideCheck({ ...base, threadTitle: `${CHECK_TITLE_PREFIX} Codex · x` })).toMatchObject({ why: "check thread" });
    expect(decideCheck({ ...base, config: { enabled: true, verifierBotId: "parakh", skipBotIds: ["codex"] } })).toMatchObject({ why: "skipped bot" });
  });
  it("needs changed files, a claim and a turn that did not fail", () => {
    expect(decideCheck({ ...base, files: [] })).toMatchObject({ why: "no files changed" });
    expect(decideCheck({ ...base, reply: "Here is the plan." })).toMatchObject({ why: "no done claim" });
    expect(decideCheck({ ...base, reply: "Edited the file but it is not finished, blocked by the key." })).toMatchObject({ why: "no done claim" });
    expect(decideCheck({ ...base, succeeded: false })).toMatchObject({ why: "turn failed" });
  });
  it("respects the cooldown and the daily maximum", () => {
    expect(decideCheck({ ...base, lastForThread: base.now - 5 * 60_000 })).toMatchObject({ why: "cooldown" });
    expect(decideCheck({ ...base, lastForThread: base.now - 25 * 60_000 })).toEqual({ check: true });
    expect(decideCheck({ ...base, config: { enabled: true, verifierBotId: "parakh", cooldownMinutes: 60 }, lastForThread: base.now - 25 * 60_000 })).toMatchObject({ why: "cooldown" });
    const day = Array.from({ length: 20 }, (_, i) => base.now - i * 60_000);
    expect(decideCheck({ ...base, startedToday: day })).toMatchObject({ why: "daily limit" });
    expect(decideCheck({ ...base, startedToday: day.map(t => t - 25 * 3600_000) })).toEqual({ check: true });
    expect(decideCheck({ ...base, config: { enabled: true, verifierBotId: "parakh", maxPerDay: 2 }, startedToday: day.slice(0, 2) })).toMatchObject({ why: "daily limit" });
  });
});

describe("config and prompt", () => {
  it("accepts the doneGate settings already saved by older versions and refuses unknown keys", () => {
    expect(doneGateConfigSchema.safeParse({ enabled: true, verifierBotId: "b", maxPerDay: 500, cooldownMinutes: 0, skipBotIds: ["x"] }).success).toBe(true);
    expect(doneGateConfigSchema.safeParse({ enabled: true, extra: 1 }).success).toBe(false);
  });
  it("fences the bot's words as data and caps long lists", () => {
    const p = checkPrompt({ botName: "Codex", threadTitle: "T", cwd: "/w/app", files: Array.from({ length: 50 }, (_, i) => `f${i}.ts`), reply: "Done." });
    expect(p).toContain("Folder: /w/app");
    expect(p).toContain("… and 10 more");
    expect(p).toContain("<<<\nDone.\n>>>");
  });
  it("reads the verifier's last verdict", () => {
    expect(parseVerdict("looked\nFALSE DONE: no test ran")?.verdict).toBe("FALSE DONE");
    expect(parseVerdict("PASS: 12 tests")?.verdict).toBe("PASS");
    expect(parseVerdict("no verdict")).toBeNull();
  });
});

describe("createDoneCheck", () => {
  const rig = (config: DoneCheckDeps["config"], now = { t: 1_000_000_000 }) => {
    const opened: string[] = [], posts: { thread: string; text: string; ref?: unknown }[] = [], runs: string[] = [];
    const titles: Record<string, string> = { w1: "Fix retry", w2: "Other", chk: `${CHECK_TITLE_PREFIX} Codex · Fix retry` };
    const check = createDoneCheck({
      config, now: () => now.t,
      bot: (id) => ({ id, name: id === "parakh" ? "Parakh" : "Codex", engine: id === "parakh" ? "a" : "b" }),
      titleOf: (_b, thread) => titles[thread] ?? "",
      open: (_v, title) => { opened.push(title); return { threadId: `chk${opened.length}`, title }; },
      post: (thread, line) => void posts.push({ thread, text: line.text, ref: line.ref }),
      record: () => {},
      run: async (_v, thread) => { runs.push(thread); return { text: "PASS: ran it" }; },
    });
    const turn = (over: Partial<Parameters<typeof check.turnFinished>[0]> = {}) => check.turnFinished({ botId: "codex", threadId: "w1", turnId: "t", cwd: "/w", reply: "All done, tests pass.", files: ["a.ts"], succeeded: true, ...over });
    return { check, turn, opened, posts, runs, now };
  };
  const on = () => ({ enabled: true, verifierBotId: "parakh" });
  const settle = () => new Promise((r) => setTimeout(r, 0));

  it("a done claim with changed files opens one Done check thread and links it from the claim", async () => {
    const r = rig(on);
    expect(await r.turn()).toEqual({ check: true });
    await settle();
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]).toMatch(/^Done check:/);
    expect(r.posts[0]).toMatchObject({ thread: "w1", ref: { botId: "parakh", threadId: "chk1" } });
    expect(r.runs).toEqual(["chk1"]);
    expect(r.posts.at(-1)?.text).toContain("PASS");
  });
  it("an honest not-finished opens nothing", async () => {
    const r = rig(on);
    expect(await r.turn({ reply: "Edited two files but it is not finished: blocked by the missing key." })).toMatchObject({ check: false });
    expect(r.opened).toHaveLength(0);
  });
  it("the verifier's own turns never open a check, even with a done claim", async () => {
    const r = rig(on);
    expect(await r.turn({ botId: "parakh", threadId: "chk" })).toMatchObject({ check: false, why: "verifier" });
    expect(await r.turn({ botId: "codex", threadId: "chk" })).toMatchObject({ check: false, why: "check thread" });
    expect(r.opened).toHaveLength(0);
  });
  it("cooldown holds the same thread; the daily maximum holds every thread", async () => {
    const r = rig(() => ({ ...on(), maxPerDay: 2, cooldownMinutes: 20 }));
    expect((await r.turn()).check).toBe(true);
    expect(await r.turn()).toMatchObject({ why: "cooldown" });
    expect((await r.turn({ threadId: "w2" })).check).toBe(true);
    expect(await r.turn({ threadId: "w3" })).toMatchObject({ why: "daily limit" });
    r.now.t += 25 * 3600_000;
    expect((await r.turn({ threadId: "w3" })).check).toBe(true);
    expect(r.opened).toHaveLength(3);
  });
  it("opens nothing when off", async () => {
    const r = rig(() => undefined);
    expect(await r.turn()).toEqual({ check: false, why: "off" });
    expect(r.opened).toHaveLength(0);
  });
  it("hydrates daily limit and cooldown from persisted done-checks.jsonl across restarts", async () => {
    const now = 1_000_000_000;
    const raw = [
      "not valid json",
      JSON.stringify({ at: now - 25 * 3600_000, threadId: "old", files: ["old.ts"] }),
      JSON.stringify({ at: now - 5 * 60_000, threadId: "w1", files: ["a.ts"] }),
      JSON.stringify({ at: now - 4 * 60_000, threadId: "w1", verdict: "PASS" }),
      JSON.stringify({ at: now - 2 * 60_000, threadId: "w2", files: ["b.ts"] }),
    ].join("\n");
    const history = parseDoneCheckHistory(raw, now);
    expect(history.started).toEqual([now - 5 * 60_000, now - 2 * 60_000]);
    expect(history.lastByThread.get("w1")).toBe(now - 5 * 60_000);
    expect(history.lastByThread.get("w2")).toBe(now - 2 * 60_000);

    const opened: string[] = [];
    const hydrated = createDoneCheck({
      config: () => ({ enabled: true, verifierBotId: "parakh", maxPerDay: 2, cooldownMinutes: 20 }),
      now: () => now,
      initial: history,
      bot: (id) => ({ id, name: id === "parakh" ? "Parakh" : "Codex", engine: id === "parakh" ? "a" : "b" }),
      titleOf: () => "Fix",
      open: (_v, title) => { opened.push(title); return { threadId: `chk${opened.length}`, title }; },
      post: () => {},
      record: () => {},
      run: async () => ({ text: "PASS: ok" }),
    });
    expect(await hydrated.turnFinished({ botId: "codex", threadId: "w1", turnId: "t1", cwd: "/w", reply: "All done.", files: ["a.ts"], succeeded: true })).toMatchObject({ check: false, why: "cooldown" });
    expect(await hydrated.turnFinished({ botId: "codex", threadId: "w3", turnId: "t2", cwd: "/w", reply: "All done.", files: ["c.ts"], succeeded: true })).toMatchObject({ check: false, why: "daily limit" });
    expect(opened).toHaveLength(0);
  });
});
