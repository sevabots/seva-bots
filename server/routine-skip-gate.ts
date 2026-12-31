// @ts-nocheck

// Opt-in "skip the AI on a nothing-new inbox check" gate, ported from Agent 7's skip7. Off unless
// DATA_DIR/routine-skip-gate.json says {"enabled":true,"routineIds":[...]}. A cheap mail probe runs first; the run is
// skipped only when the probe is empty AND the routine has LEARNED that an empty probe means a "nothing new" answer.
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { writeFileAtomic } from "./atomic.ts";
export const MIN_RUNS = 10;
export const MIN_AGREE = 0.95;
export const MAX_SKIP_MS = 24 * 3600_000;
export const HISTORY_MAX = 200;
const LONG_ANSWER = 400;
const PHRASES = ["nothing_new", "nothing new", "no new", "nothing to report", "nothing important", "no unread", "inbox is empty", "inbox zero", "all clear", "ਕੁਝ ਨਵਾਂ ਨਹੀਂ", "ਕੋਈ ਨਵੀਂ", "ਕੋਈ ਨਵਾਂ"];
export function isNothingNew(text) {
    if (typeof text !== "string")
        return false;
    const t = text.trim();
    if (!t || t.length > LONG_ANSWER)
        return false;
    const lower = t.toLowerCase();
    return PHRASES.some((phrase) => lower.includes(phrase));
}
function readJson(file, fallback) {
    try {
        return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : fallback;
    }
    catch {
        return fallback;
    }
}
/** deps: { configFile, stateFile, probe(routine, sinceMs) -> true (empty) | false | null (unknown), now }. */
export function createSkipGate(deps) {
    const now = deps.now ?? Date.now;
    const enabledFor = (routineId) => {
        const config = readJson(deps.configFile, {});
        return config.enabled === true && Array.isArray(config.routineIds) && config.routineIds.includes(routineId);
    };
    const load = () => readJson(deps.stateFile, {});
    function save(all) {
        mkdirSync(dirname(deps.stateFile), { recursive: true });
        writeFileAtomic(deps.stateFile, JSON.stringify(all), { mode: 0o600 });
    }
    /** Learned history: this routine's past real (not skipped) completed runs that had a probe label. */
    function history(entry, runs, routineId) {
        const byId = new Map(runs.filter((run) => run.routineId === routineId).map((run) => [run.id, run]));
        const labelled = [];
        for (const [runId, probeEmpty] of Object.entries(entry.probes ?? {})) {
            const run = byId.get(runId);
            if (run && run.status === "completed" && !(entry.skipped ?? []).includes(runId))
                labelled.push({ ts: run.finishedAt ?? run.createdAt ?? 0, probeEmpty, nothingNew: isNothingNew(run.output) });
        }
        return labelled.sort((a, b) => a.ts - b.ts).slice(-HISTORY_MAX);
    }
    /** Never throws. { skip: boolean, reason }. A skip is recorded so it is not counted as a real run. */
    async function decide(routine, run, runs) {
        try {
            if (!enabledFor(routine.id))
                return { skip: false, reason: "gate off" };
            const at = now(), all = load(), entry = all[routine.id] ?? {};
            const real = history(entry, runs, routine.id);
            const lastReal = real.length ? real[real.length - 1].ts : 0;
            const since = lastReal > 0 && at - lastReal <= MAX_SKIP_MS ? lastReal : at - MAX_SKIP_MS;
            const empty = await deps.probe(routine, since);
            const keep = (probeEmpty) => {
                if (probeEmpty === true || probeEmpty === false) {
                    entry.probes = { ...(entry.probes ?? {}), [run.id]: probeEmpty };
                    const ids = Object.keys(entry.probes);
                    for (const id of ids.slice(0, Math.max(0, ids.length - HISTORY_MAX * 2)))
                        delete entry.probes[id];
                }
            };
            const finish = (result, probeEmpty) => {
                keep(probeEmpty);
                if (result.skip)
                    entry.skipped = [...(entry.skipped ?? []), run.id].slice(-HISTORY_MAX);
                all[routine.id] = entry;
                save(all);
                return result;
            };
            if (empty !== true && empty !== false)
                return { skip: false, reason: "probe unavailable" };
            if (empty === false)
                return finish({ skip: false, reason: "something new" }, false);
            const emptyRuns = real.filter((h) => h.probeEmpty);
            const agree = emptyRuns.filter((h) => h.nothingNew).length;
            if (emptyRuns.length < MIN_RUNS || real.length < MIN_RUNS)
                return finish({ skip: false, reason: `learning (${emptyRuns.length}/${MIN_RUNS})` }, true);
            if (agree / emptyRuns.length < MIN_AGREE)
                return finish({ skip: false, reason: "answers not reliably nothing-new" }, true);
            if (lastReal === 0 || at - lastReal > MAX_SKIP_MS)
                return finish({ skip: false, reason: "daily real run" }, true);
            return finish({ skip: true, reason: "nothing new since last run" }, true);
        }
        catch (error) {
            return { skip: false, reason: `skip gate error: ${error instanceof Error ? error.message : String(error)}` };
        }
    }
    return { decide, enabledFor };
}
