import { describe, it } from "vitest";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSkipGate } from "./routine-skip-gate.ts";
const H = 3600_000, NOW = 1_800_000_000_000, R: any = { id: "r1" };
function setup({ enabled = true, n = 12, agreeAll = true, lastAgo = 2 * H, probe = true as boolean | null }: { enabled?: boolean; n?: number; agreeAll?: boolean; lastAgo?: number; probe?: boolean | null }) {
  const d = mkdtempSync(join(tmpdir(), "gate-"));
  const cfg = join(d, "c.json"), st = join(d, "s.json");
  writeFileSync(cfg, JSON.stringify({ enabled, routineIds: ["r1"] }));
  const probes: Record<string, boolean> = {}, runs: any[] = [];
  for (let i = 0; i < n; i++) {
    const ago = lastAgo + (n - 1 - i) * 3 * H; // newest is lastAgo old
    runs.push({ id: "x" + i, routineId: "r1", status: "completed", finishedAt: NOW - ago, output: agreeAll || i % 2 ? "NOTHING_NEW" : "Long real report about 3 emails" });
    probes["x" + i] = true;
  }
  writeFileSync(st, JSON.stringify({ r1: { probes } }));
  return { gate: createSkipGate({ configFile: cfg, stateFile: st, probe: async () => probe, now: () => NOW }), runs };
}
const run = { id: "new" };
const cases: Record<string, () => Promise<void>> = {
  "learned-empty -> skip": async () => { const s = setup({}); assert.equal((await s.gate.decide(R, run, s.runs)).skip, true); },
  "under-10-runs -> no skip": async () => { const s = setup({ n: 9 }); const v = await s.gate.decide(R, run, s.runs); assert.equal(v.skip, false); assert.match(v.reason, /learning/); },
  "stale >24h -> no skip": async () => { const s = setup({ lastAgo: 25 * H }); assert.equal((await s.gate.decide(R, run, s.runs)).skip, false); },
  "flag off -> no skip": async () => { const s = setup({ enabled: false }); const v = await s.gate.decide(R, run, s.runs); assert.equal(v.skip, false); assert.equal(v.reason, "gate off"); },
  "probe says something new -> no skip": async () => { const s = setup({ probe: false }); assert.equal((await s.gate.decide(R, run, s.runs)).skip, false); },
  "probe unknown -> no skip": async () => { const s = setup({ probe: null }); assert.equal((await s.gate.decide(R, run, s.runs)).skip, false); },
  "answers disagree (<95%) -> no skip": async () => { const s = setup({ agreeAll: false }); assert.equal((await s.gate.decide(R, run, s.runs)).skip, false); },
  "routine not listed -> no skip": async () => { const s = setup({}); assert.equal((await s.gate.decide({ id: "other" }, run, s.runs)).skip, false); },
};
describe("routine skip gate", () => { for (const [name, fn] of Object.entries(cases)) it(name, fn); });
