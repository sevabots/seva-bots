import { z } from "zod";

const tokens = z.number().int().min(50_000).max(100_000_000);

/** The `turnBudget` section of config.json. Off unless `enabled` is true. Input tokens count cached reads, as the usage ledger counts them; cache writes are not counted. */
export const turnBudgetConfigSchema = z.object({
  enabled: z.boolean().optional(),
  /** Input tokens one turn started by a person may use; 3,000,000 when unset. */
  ownerMax: tokens.optional(),
  /** Input tokens one turn started by a bot or a routine may use; 1,500,000 when unset. */
  autoMax: tokens.optional(),
  /** Percent of the cap at which the bot is told to wrap up; 70 when unset. */
  warnAtPercent: z.number().int().min(10).max(95).optional(),
}).strict();
export type TurnBudgetConfig = z.output<typeof turnBudgetConfigSchema>;

export const DEFAULT_OWNER_MAX = 3_000_000;
export const DEFAULT_AUTO_MAX = 1_500_000;
export const DEFAULT_WARN_PERCENT = 70;

export type BudgetTrigger = "owner" | "auto";
export type BudgetAction = { kind: "none" } | { kind: "warn"; note: string } | { kind: "stop"; cause: string };

export function budgetCap(cfg: TurnBudgetConfig | undefined, trigger: BudgetTrigger): number {
  return trigger === "owner" ? cfg?.ownerMax ?? DEFAULT_OWNER_MAX : cfg?.autoMax ?? DEFAULT_AUTO_MAX;
}

const fmt = (n: number) => `${(n / 1_000_000).toFixed(1)}M`;

export function decideBudget(input: { config: TurnBudgetConfig | undefined; trigger: BudgetTrigger; used: number; warned: boolean }): BudgetAction {
  if (input.config?.enabled !== true || !(input.used > 0)) return { kind: "none" };
  const cap = budgetCap(input.config, input.trigger);
  if (input.used >= cap) {
    return { kind: "stop", cause: `Stopped at the token limit: this turn used ${fmt(input.used)} of its ${fmt(cap)} input tokens. The work it finished is kept.` };
  }
  const warnAt = cap * (input.config?.warnAtPercent ?? DEFAULT_WARN_PERCENT) / 100;
  if (!input.warned && input.used >= warnAt) {
    return {
      kind: "warn",
      note: `[Seva Bots token budget] This turn has used ${fmt(input.used)} of its ${fmt(cap)} input tokens. Wrap up now: `
        + "finish only the step you are on, start nothing new, then reply with what is done (with evidence), what is left, and the next step. "
        + "At the limit the turn is stopped.",
    };
  }
  return { kind: "none" };
}

/** What one `thread.token-usage.updated` event carries, plus the engine that sent it. */
export interface UsageSample {
  threadId: string;
  provider: string;
  input: number;
  /** Set when the engine reports each model call separately (Claude): the call this report belongs to. */
  itemId?: string;
  /** Context size of the latest call; ACP engines report only this until the turn ends. */
  contextTokens?: number;
}

interface TurnCount {
  calls: Map<string, number>;
  running: number;
  codex: number;
  acp: number;
  acpLast: number;
}

const fresh = (): TurnCount => ({ calls: new Map(), running: 0, codex: 0, acp: 0, acpLast: 0 });

/** Codex reports a running total for its app-server process; `lastTotal` outlives a turn so only the turn's own growth counts. */
export function createTurnCounter() {
  const turns = new Map<string, TurnCount>();
  const lastTotal = new Map<string, number>();
  return {
    /** Input tokens this turn has used so far; 0 while the engine has reported none. */
    add(sample: UsageSample): number {
      const turn = turns.get(sample.threadId) ?? fresh();
      turns.set(sample.threadId, turn);
      if (sample.itemId !== undefined && sample.input > 0) {
        turn.calls.set(sample.itemId, Math.max(turn.calls.get(sample.itemId) ?? 0, sample.input));
      } else if (sample.provider === "codex" && sample.input > 0) {
        const before = lastTotal.get(sample.threadId);
        lastTotal.set(sample.threadId, sample.input);
        turn.codex += before === undefined || sample.input < before ? sample.contextTokens ?? 0 : sample.input - before;
      } else if (sample.input > 0) {
        turn.running = Math.max(turn.running, sample.input);
      } else if ((sample.contextTokens ?? 0) > 0 && sample.contextTokens !== turn.acpLast) {
        turn.acpLast = sample.contextTokens!;
        turn.acp += turn.acpLast;
      }
      let calls = 0;
      for (const value of turn.calls.values()) calls += value;
      return calls + turn.codex + Math.max(turn.running, turn.acp);
    },
    ended(threadId: string): void {
      turns.delete(threadId);
    },
    forgetProcess(threadId: string): void {
      lastTotal.delete(threadId);
    },
  };
}

export interface TurnBudgetDeps {
  config(): TurnBudgetConfig | undefined;
  trigger(threadId: string): BudgetTrigger;
  canSteer(threadId: string): boolean;
  steer(threadId: string, note: string): Promise<unknown>;
  warn?(threadId: string, note: string): void;
  stop(threadId: string, cause: string): Promise<unknown>;
  log?(line: string): void;
}

export function createTurnBudget(deps: TurnBudgetDeps) {
  const counter = createTurnCounter();
  const warned = new Set<string>();
  const stopped = new Set<string>();
  return {
    usage(sample: UsageSample): void {
      const used = counter.add(sample);
      if (stopped.has(sample.threadId)) return;
      const action = decideBudget({ config: deps.config(), trigger: deps.trigger(sample.threadId), used, warned: warned.has(sample.threadId) });
      if (action.kind === "warn") {
        warned.add(sample.threadId);
        deps.warn?.(sample.threadId, action.note);
        if (deps.canSteer(sample.threadId)) void deps.steer(sample.threadId, action.note).catch(() => {});
        deps.log?.(`turn budget: warned ${sample.threadId} at ${used}`);
      } else if (action.kind === "stop") {
        stopped.add(sample.threadId);
        deps.log?.(`turn budget: stopped ${sample.threadId} at ${used}`);
        void deps.stop(sample.threadId, action.cause).catch(() => {});
      }
    },
    turnEnded(threadId: string): void {
      counter.ended(threadId);
      warned.delete(threadId);
      stopped.delete(threadId);
    },
    sessionEnded(threadId: string): void {
      counter.forgetProcess(threadId);
    },
  };
}
