import { describe, expect, it } from "vitest";
import { createTurnBudget, createTurnCounter, decideBudget, turnBudgetConfigSchema, type UsageSample } from "./turn-budget.ts";

const on = { enabled: true };
const sample = (over: Partial<UsageSample>): UsageSample => ({ threadId: "th", provider: "claudeAgent", input: 0, ...over });

describe("decideBudget", () => {
  it("is off for a new user and when switched off; on only with enabled: true", () => {
    expect(decideBudget({ config: undefined, trigger: "auto", used: 1_600_000, warned: true })).toEqual({ kind: "none" });
    expect(decideBudget({ config: {}, trigger: "auto", used: 1_600_000, warned: true })).toEqual({ kind: "none" });
    expect(decideBudget({ config: { enabled: false }, trigger: "auto", used: 50_000_000, warned: false })).toEqual({ kind: "none" });
    expect(decideBudget({ config: { enabled: true }, trigger: "auto", used: 1_600_000, warned: true })).toMatchObject({ kind: "stop" });
  });
  it("warns once at 70% and stops at the cap; bot/routine work gets the smaller cap", () => {
    expect(decideBudget({ config: on, trigger: "auto", used: 1_000_000, warned: false }).kind).toBe("none");
    const warn = decideBudget({ config: on, trigger: "auto", used: 1_050_000, warned: false });
    expect(warn.kind).toBe("warn");
    expect(warn.kind === "warn" && warn.note).toContain("what is left");
    expect(decideBudget({ config: on, trigger: "auto", used: 1_049_999, warned: false }).kind).toBe("none");
    expect(decideBudget({ config: on, trigger: "auto", used: 1_200_000, warned: true }).kind).toBe("none");
    expect(decideBudget({ config: on, trigger: "auto", used: 1_500_000, warned: true })).toMatchObject({ kind: "stop" });
    expect(decideBudget({ config: on, trigger: "owner", used: 1_500_000, warned: false }).kind).toBe("none");
    expect(decideBudget({ config: on, trigger: "owner", used: 2_100_000, warned: false }).kind).toBe("warn");
    expect(decideBudget({ config: on, trigger: "owner", used: 3_000_000, warned: true })).toMatchObject({ kind: "stop" });
  });
  it("takes caps and the warn point from config", () => {
    const cfg = { enabled: true, autoMax: 500_000, warnAtPercent: 50 };
    expect(decideBudget({ config: cfg, trigger: "auto", used: 260_000, warned: false }).kind).toBe("warn");
    expect(decideBudget({ config: cfg, trigger: "auto", used: 500_000, warned: true })).toMatchObject({ kind: "stop", cause: expect.stringContaining("0.5M") });
  });
  it("says plainly that the work is kept", () => {
    const stop = decideBudget({ config: on, trigger: "auto", used: 1_500_000, warned: true });
    expect(stop.kind === "stop" && stop.cause).toContain("token limit");
    expect(stop.kind === "stop" && stop.cause).toContain("kept");
  });
  it("never stops an engine that reported no tokens", () => {
    expect(decideBudget({ config: on, trigger: "auto", used: 0, warned: false })).toEqual({ kind: "none" });
  });
  it("refuses nonsense config", () => {
    expect(turnBudgetConfigSchema.safeParse({ enabled: true, autoMax: 10 }).success).toBe(false);
    expect(turnBudgetConfigSchema.safeParse({ enabled: true, extra: 1 }).success).toBe(false);
    expect(turnBudgetConfigSchema.safeParse({ ownerMax: 4_000_000, autoMax: 1_000_000 }).success).toBe(true);
  });
});

describe("createTurnCounter", () => {
  it("adds Claude's model calls, counting a repeated report of one call once", () => {
    const counter = createTurnCounter();
    expect(counter.add(sample({ itemId: "m1", input: 100_000 }))).toBe(100_000);
    expect(counter.add(sample({ itemId: "m1", input: 100_000 }))).toBe(100_000);
    expect(counter.add(sample({ itemId: "m2", input: 120_000 }))).toBe(220_000);
    counter.ended("th");
    expect(counter.add(sample({ itemId: "m3", input: 50_000 }))).toBe(50_000);
  });
  it("counts only a Codex turn's own growth of the process total", () => {
    const counter = createTurnCounter();
    const codex = (input: number, contextTokens?: number) => sample({ provider: "codex", input, contextTokens });
    expect(counter.add(codex(900_000, 40_000))).toBe(40_000);
    expect(counter.add(codex(960_000))).toBe(100_000);
    counter.ended("th");
    expect(counter.add(codex(1_000_000))).toBe(40_000);
    counter.ended("th");
    counter.forgetProcess("th");
    expect(counter.add(codex(30_000, 30_000))).toBe(30_000);
  });
  it("sums ACP context sizes mid-turn, ignores a repeat, and takes the reported total when it arrives", () => {
    const counter = createTurnCounter();
    const acp = (over: Partial<UsageSample>) => sample({ provider: "copilotAgent", ...over });
    expect(counter.add(acp({ contextTokens: 50_000 }))).toBe(50_000);
    expect(counter.add(acp({ contextTokens: 50_000 }))).toBe(50_000);
    expect(counter.add(acp({ contextTokens: 80_000 }))).toBe(130_000);
    expect(counter.add(acp({ input: 900_000 }))).toBe(900_000);
  });
  it("keeps the largest running total for chat engines", () => {
    const counter = createTurnCounter();
    expect(counter.add(sample({ provider: "openai-compat", input: 300_000 }))).toBe(300_000);
    expect(counter.add(sample({ provider: "openai-compat", input: 700_000 }))).toBe(700_000);
  });
  it("reports 0 for an engine with no tokens", () => {
    expect(createTurnCounter().add(sample({ provider: "museCode", input: 0 }))).toBe(0);
  });
});

describe("createTurnBudget", () => {
  const rig = (config: Parameters<typeof createTurnBudget>[0]["config"] = () => on, canSteer = () => true) => {
    const steers: string[] = [], warns: string[] = [], stops: string[] = [];
    const budget = createTurnBudget({ config, trigger: () => "auto", canSteer,
      steer: async (t) => { steers.push(t); }, warn: (t, note) => { warns.push(`${t}:${note}`); }, stop: async (t, cause) => { stops.push(`${t}:${cause}`); } });
    return { budget, steers, warns, stops };
  };
  it("warns at 70% and stops at the cap while the turn runs (ACP)", async () => {
    const { budget, steers, warns, stops } = rig();
    let total = 0, warnedAt = 0, stoppedAt = 0;
    for (let i = 1; i <= 40 && !stops.length; i++) {
      total += i * 50_000;
      budget.usage(sample({ provider: "copilotAgent", contextTokens: i * 50_000 }));
      budget.usage(sample({ provider: "copilotAgent", contextTokens: i * 50_000 }));
      await Promise.resolve();
      if (steers.length && !warnedAt) warnedAt = total;
      if (stops.length) stoppedAt = total;
    }
    expect(warnedAt).toBeGreaterThanOrEqual(1_050_000);
    expect(warnedAt).toBeLessThan(1_500_000);
    expect(stoppedAt).toBeGreaterThanOrEqual(1_500_000);
    expect(steers).toHaveLength(1);
    expect(warns).toHaveLength(1);
    expect(stops).toHaveLength(1);
  });
  it("steers once, warns once, stops once, and starts fresh on the next turn", async () => {
    const { budget, steers, warns, stops } = rig();
    for (const [i, input] of [200_000, 1_100_000, 1_300_000, 1_600_000, 2_000_000].entries()) budget.usage(sample({ provider: "openai-compat", input, itemId: undefined, contextTokens: i }));
    await Promise.resolve();
    expect(steers).toEqual(["th"]);
    expect(warns).toHaveLength(1);
    expect(stops).toHaveLength(1);
    budget.turnEnded("th");
    budget.usage(sample({ provider: "openai-compat", input: 1_100_000 }));
    await Promise.resolve();
    expect(steers).toEqual(["th", "th"]);
    expect(warns).toHaveLength(2);
  });
  it("still warns in chat once and stops a turn that cannot be steered", async () => {
    const { budget, steers, warns, stops } = rig(() => on, () => false);
    budget.usage(sample({ itemId: "a", input: 1_100_000 }));
    budget.usage(sample({ itemId: "a2", input: 100_000 }));
    budget.usage(sample({ itemId: "b", input: 450_000 }));
    await Promise.resolve();
    expect(steers).toEqual([]);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain("[Seva Bots token budget]");
    expect(stops).toHaveLength(1);
  });
  it("does nothing for an engine that reports no tokens, and when switched off", async () => {
    const quiet = rig();
    for (let i = 0; i < 5; i++) quiet.budget.usage(sample({ provider: "museCode", input: 0 }));
    const off = rig(() => ({ enabled: false }));
    off.budget.usage(sample({ itemId: "a", input: 9_000_000 }));
    await Promise.resolve();
    expect([quiet.steers, quiet.warns, quiet.stops, off.steers, off.warns, off.stops].flat()).toEqual([]);
  });
});
