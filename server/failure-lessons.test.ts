import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { FailureLessons, failureSignature, lessonText, LESSON_WINDOW_MS, rememberLesson, repeatLine } from "./failure-lessons.ts";

const MCP = (n: number) => `The "computer" MCP server could not start after ${n} attempts (pid ${4000 + n}) in /Users/x/.khalsadarbar/task-workspaces/abc/def`;

describe("failureSignature", () => {
  it("treats the same cause with different numbers, ids and paths as one", () => {
    expect(failureSignature(MCP(2))).toBe(failureSignature(MCP(7)));
    expect(failureSignature("run 0bb740b8-e11e-464f-a0db-12f8e125db23 failed")).toBe(failureSignature("run 8cce58bc-0916-4817-9bcb-3ea3ea657d6a failed"));
  });

  it("keeps different causes apart", () => {
    expect(failureSignature(MCP(1))).not.toBe(failureSignature("DeepSeek balance is too low"));
  });
});

describe("FailureLessons", () => {
  const dhyan = { id: "dhyan", name: "Dhyan Kaur" };
  const parakh = { id: "parakh", name: "Parakh Singh" };

  it("teaches nobody on the first failure, every bot it hit on the second, and stops retries on the third", () => {
    const ledger = new FailureLessons();
    const first = ledger.note(dhyan, MCP(1))!;
    expect(first).toMatchObject({ count: 1, teach: [], stopRetrying: false });
    const second = ledger.note(parakh, MCP(2))!;
    expect(second.count).toBe(2);
    expect(second.teach.sort()).toEqual(["dhyan", "parakh"]);
    expect(second.stopRetrying).toBe(false);
    for (const id of second.teach) ledger.taught(second.signature, id);
    const third = ledger.note(dhyan, MCP(3))!;
    expect(third).toMatchObject({ count: 3, teach: [], stopRetrying: true });
    expect(third.botNames).toEqual(["Dhyan Kaur", "Parakh Singh"]);
  });

  it("forgets causes older than a week", () => {
    let now = 1_000_000;
    const ledger = new FailureLessons({ now: () => now });
    ledger.note(dhyan, MCP(1));
    now += LESSON_WINDOW_MS + 1;
    expect(ledger.note(dhyan, MCP(2))!.count).toBe(1);
  });

  it("survives a restart", () => {
    const path = join(mkdtempSync(join(tmpdir(), "lessons-")), "failure-lessons.json");
    new FailureLessons({ path }).note(dhyan, MCP(1));
    expect(JSON.parse(readFileSync(path, "utf8"))).toBeTypeOf("object");
    expect(new FailureLessons({ path }).note(parakh, MCP(2))!.count).toBe(2);
  });
});

describe("lesson and report text", () => {
  it("names the cause and tells the bot not to just retry", () => {
    const text = lessonText({ count: 2 }, MCP(1));
    expect(text).toContain("2 times");
    expect(text).toContain("computer");
    expect(text).toMatch(/instead of retrying/);
  });

  it("tells the Chief not to retry once the cause is known", () => {
    const line = repeatLine({ signature: "s", count: 3, botNames: ["Dhyan Kaur", "Parakh Singh"], teach: [], stopRetrying: true });
    expect(line).toMatch(/do not retry/);
    expect(line).toContain("Dhyan Kaur, Parakh Singh");
  });
});

describe("rememberLesson", () => {
  const io = () => {
    const files = new Map<string, string>();
    const rows: [string, string | null, string | null][] = [];
    return {
      files, rows,
      read: (id: string) => files.get(id) ?? null,
      append: (id: string, text: string) => { files.set(id, `${files.get(id) ?? ""}- ${text}\n`); return true; },
      journal: (id: string, before: string | null, after: string | null) => { rows.push([id, before, after]); },
    };
  };

  it("appends and journals the change", () => {
    const store = io();
    expect(rememberLesson({}, "dhyan", "Lesson: x", store)).toBe(true);
    expect(store.files.get("dhyan")).toContain("Lesson: x");
    expect(store.rows).toEqual([["dhyan", null, "- Lesson: x\n"]]);
  });

  it("writes nothing for a bot whose memory is off or that is gone", () => {
    const store = io();
    expect(rememberLesson({ memoryEnabled: false }, "dhyan", "Lesson: x", store)).toBe(false);
    expect(rememberLesson(null, "gone", "Lesson: x", store)).toBe(false);
    expect(store.files.size).toBe(0);
  });
});
