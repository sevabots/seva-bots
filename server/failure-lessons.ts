// Team-wide memory of failures. The incident ledger counts one thread's failures for an hour; this counts the same cause
// across every bot and thread for a week, so a broken tool that fails five bots reads as one known problem, not five
// fresh surprises. Each bot the failure hit gets the lesson in its own memory once, and the Chief stops retrying it.
import { existsSync, readFileSync } from "node:fs";
import { writeFileAtomic } from "./atomic.ts";

export const LESSON_WINDOW_MS = 7 * 24 * 60 * 60_000;
/** The same cause this many times writes the lesson into memory. */
export const LESSON_AT = 2;
/** The same cause this many times makes retries pointless: the Chief is told to fix the cause or ask the person. */
export const STOP_RETRY_AT = 3;
const MAX_SIGNATURES = 300;

/** The cause without what changes run to run: ids, numbers, paths, quoted names, durations. */
export function failureSignature(detail: string): string {
  return detail
    .toLowerCase()
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, "<id>")
    .replace(/(?:~|\/)[\w.@+-]+(?:\/[\w.@+-]+)+/g, "<path>")
    .replace(/https?:\/\/\S+/g, "<url>")
    .replace(/\b[0-9a-f]{16,}\b/g, "<hex>")
    .replace(/\d+(?:[.,]\d+)*/g, "<n>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 160);
}

export interface FailureRecord {
  detail: string;
  times: number[];
  bots: Record<string, string>;
  /** Bots whose memory already holds this lesson. */
  taught: string[];
}

export interface FailureNote {
  signature: string;
  count: number;
  botNames: string[];
  /** Bots that should get the lesson now: hit by it and not yet taught. */
  teach: string[];
  stopRetrying: boolean;
}

export class FailureLessons {
  private records: Record<string, FailureRecord> = {};
  private readonly path?: string;
  private readonly now: () => number;

  constructor(options: { path?: string; now?: () => number } = {}) {
    this.path = options.path;
    this.now = options.now ?? Date.now;
    if (this.path && existsSync(this.path)) {
      try {
        const parsed = JSON.parse(readFileSync(this.path, "utf8")) as unknown;
        if (parsed && typeof parsed === "object") this.records = parsed as Record<string, FailureRecord>;
      } catch {
        this.records = {};
      }
    }
  }

  note(bot: { id: string; name: string }, detail: string): FailureNote | null {
    const signature = failureSignature(detail);
    if (!signature) return null;
    const now = this.now();
    const record = this.records[signature] ?? { detail: detail.slice(0, 400), times: [], bots: {}, taught: [] };
    record.times = record.times.filter((at) => now - at < LESSON_WINDOW_MS);
    record.times.push(now);
    record.bots[bot.id] = bot.name;
    record.detail = detail.slice(0, 400);
    this.records[signature] = record;
    this.prune(now);
    const count = record.times.length;
    const teach = count >= LESSON_AT ? Object.keys(record.bots).filter((id) => !record.taught.includes(id)) : [];
    this.save();
    return { signature, count, botNames: Object.values(record.bots), teach, stopRetrying: count >= STOP_RETRY_AT };
  }

  /** The lesson is in this bot's memory now; it is not written again for the same cause. */
  taught(signature: string, botId: string): void {
    const record = this.records[signature];
    if (!record || record.taught.includes(botId)) return;
    record.taught.push(botId);
    this.save();
  }

  private prune(now: number): void {
    for (const [key, record] of Object.entries(this.records)) {
      if (!record.times.some((at) => now - at < LESSON_WINDOW_MS)) delete this.records[key];
    }
    const keys = Object.keys(this.records);
    if (keys.length <= MAX_SIGNATURES) return;
    keys
      .sort((a, b) => Math.max(...this.records[a]!.times) - Math.max(...this.records[b]!.times))
      .slice(0, keys.length - MAX_SIGNATURES)
      .forEach((key) => delete this.records[key]);
  }

  private save(): void {
    if (!this.path) return;
    try {
      writeFileAtomic(this.path, JSON.stringify(this.records), { mode: 0o600 });
    } catch {
      // Advisory: losing the ledger only means a lesson may be learned a little later.
    }
  }
}

const fold = (text: string, max: number): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
};

/** One memory fact, short enough for MEMORY.md. */
export function lessonText(note: Pick<FailureNote, "count">, detail: string): string {
  return `Lesson: this failure has happened ${note.count} times on the team this week: "${fold(detail, 150)}". `
    + "Before using that tool or route again, check whether its cause is fixed; if not, use another way or tell the person what is broken instead of retrying.";
}

/** The line the Chief's incident report gets when the cause is already known. */
export function repeatLine(note: FailureNote): string {
  const who = note.botNames.length > 1 ? ` (bots: ${note.botNames.slice(0, 6).join(", ")})` : "";
  return note.stopRetrying
    ? `This same failure has happened ${note.count} times across the team this week${who}. It is a known problem, not bad luck: do not retry. Find and fix its cause if you can, otherwise tell the person in one or two sentences what is broken.`
    : `This same failure has happened ${note.count} times across the team this week${who}; it is now in the affected bots' memory as a lesson.`;
}

/** Appends a lesson to a bot's MEMORY.md through the normal memory path, journaled like upkeep's own notes, so the
 * person sees it in the memory history and can undo it. False when the bot keeps no memory or the write failed. */
export function rememberLesson(
  bot: { memoryEnabled?: boolean } | null | undefined,
  botId: string,
  text: string,
  io: {
    read(botId: string): string | null;
    append(botId: string, text: string): boolean;
    journal(botId: string, before: string | null, after: string | null): void;
  },
): boolean {
  if (!bot || bot.memoryEnabled === false) return false;
  const before = io.read(botId);
  if (!io.append(botId, text)) return false;
  io.journal(botId, before, io.read(botId));
  return true;
}
